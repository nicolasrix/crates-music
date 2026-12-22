//! Queue-filter outcome stats, recorded as span fields.

use music_recommend::queue_filter::FilterDecision;

/// Per-request filter telemetry. Captured during the post-filter walk
/// and recorded onto the request span so /diagnostics can show "did
/// the filter cost us anything in this slate?".
///
/// Two layers of detail end up on the span:
///
/// 1. **Scalars** — `dropped_artist`, `dropped_dedup`,
///    `admitted_min_sim`, `admitted_max_sim`, `dropped_max_sim`,
///    `sim_gap`. Kept as direct span fields so the existing
///    /diagnostics histograms can `json_extract` them in O(1) without
///    iterating an array.
/// 2. **Per-track arrays** — `admitted_sims_json`, `dropped_sims_json`.
///    Recorded as compact JSON arrays of f32. Lets ad-hoc queries
///    compute any aggregate (mean, p50, p95, stdev) over the slate
///    distribution after the fact, without baking each new aggregate
///    into the recorder.
///
/// The headline scalar is [`Self::sim_gap`]: when positive, the filter
/// rejected a candidate stronger than the worst we admitted — a direct
/// proxy for the "genre jump" symptom we're trying to characterise
/// before tuning the algorithm.
#[derive(Debug, Default)]
pub(crate) struct FilterStats {
    dropped_artist: u32,
    dropped_dedup: u32,
    /// Per-admit similarity-to-seed. Length equals the admitted slate
    /// size (≤ `top_n`).
    admitted_sims: Vec<f32>,
    /// Per-drop similarity-to-seed. Length equals `total_dropped()`.
    /// Bounded by `internal_top_n - admitted` ≤ MAX_N - top_n.
    dropped_sims: Vec<f32>,
}

impl FilterStats {
    fn total_dropped(&self) -> u32 {
        self.dropped_artist + self.dropped_dedup
    }

    pub(super) fn record_admit(&mut self, sim: f32) {
        self.admitted_sims.push(sim);
    }

    pub(super) fn record_drop(&mut self, decision: FilterDecision, sim: f32) {
        match decision {
            FilterDecision::RejectArtistCap => self.dropped_artist += 1,
            FilterDecision::RejectDedup => self.dropped_dedup += 1,
            // Accept never reaches here — the apply loop only forwards
            // rejection decisions to `record_drop`. Defensive no-op.
            FilterDecision::Accept => return,
        }
        self.dropped_sims.push(sim);
    }

    /// Lowest similarity in the admitted slate. `None` when no admits.
    fn admitted_min(&self) -> Option<f32> {
        self.admitted_sims.iter().copied().reduce(f32::min)
    }

    /// Highest similarity in the admitted slate. `None` when no admits.
    fn admitted_max(&self) -> Option<f32> {
        self.admitted_sims.iter().copied().reduce(f32::max)
    }

    /// Highest similarity rejected by artist cap or dedup. `None` when
    /// nothing was dropped this request.
    fn dropped_max(&self) -> Option<f32> {
        self.dropped_sims.iter().copied().reduce(f32::max)
    }

    /// Spread between best dropped and worst admitted. Positive when
    /// the filter forced a worse pick than something it rejected.
    fn sim_gap(&self) -> Option<f32> {
        match (self.dropped_max(), self.admitted_min()) {
            (Some(d), Some(a)) => Some(d - a),
            _ => None,
        }
    }
}

/// Compact JSON array formatter for an `&[f32]`. Hand-rolled (rather
/// than `serde_json`) so the seam stays dependency-light and the
/// formatting is deterministic — `format!("{v:.6}")` always emits
/// fixed-decimal notation, no scientific-notation switching at the
/// edges of the f32 range.
///
/// 6 decimal places exceeds the effective precision of cosine sims
/// computed from 512-dim CLAP embeddings (which are themselves stored
/// as f32 to begin with), so no information is lost.
fn sims_as_json(sims: &[f32]) -> String {
    use std::fmt::Write as _;
    // ~9 chars per value plus brackets and commas. Slight over-estimate
    // is fine; saves the realloc on the common 20-element case.
    let mut out = String::with_capacity(sims.len() * 10 + 2);
    out.push('[');
    for (i, v) in sims.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(out, "{v:.6}");
    }
    out.push(']');
    out
}

/// Why a recommend call returned fewer results than the caller asked
/// for. The verdict is computed from the post-walk [`FilterStats`] plus
/// the requested vs. delivered counts; it's stored verbatim on the
/// request span as `shortfall_reason` so /diagnostics can `GROUP BY`
/// without re-deriving the rule.
///
/// Three real cases plus the "no shortfall" sentinel:
/// - `None` — full slate delivered (also: over-delivered, which
///   shouldn't happen but mustn't mis-classify).
/// - `PoolExhausted` — ANN/aggregator gave us fewer candidates than
///   requested; the filter dropped nothing on top of that. The fix lives
///   on the embedding side: ingest more tracks, or relax the seed
///   exclusion list.
/// - `FilterStarvedArtist` / `FilterStarvedDedup` — the candidate pool
///   was big enough but the diversity filter rejected too many. The
///   dominant rejection reason names the variant so a glance at the
///   shortfall chart points at the right knob.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ShortfallReason {
    None,
    PoolExhausted,
    FilterStarvedArtist,
    FilterStarvedDedup,
}

impl ShortfallReason {
    /// Wire form. snake_case so a future serde rename doesn't quietly
    /// break the diagnostics SQL filter.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::PoolExhausted => "pool_exhausted",
            Self::FilterStarvedArtist => "filter_starved_artist",
            Self::FilterStarvedDedup => "filter_starved_dedup",
        }
    }
}

/// Classify the shortfall (or lack thereof) for a recommend slate. Pure
/// function of the already-collected stats — no IO, no clock — so the
/// caller can record the verdict at the same moment it records the
/// underlying counters.
///
/// Tie-breaker: equal artist vs. dedup drops resolve to artist. Artist
/// is the user-visible knob being tuned (`artist_penalty_weight` /
/// `max_per_artist`), so attributing the tie there matches what the
/// operator will then go investigate.
pub(crate) fn classify_shortfall(
    results: usize,
    requested_n: usize,
    stats: &FilterStats,
) -> ShortfallReason {
    if results >= requested_n {
        return ShortfallReason::None;
    }
    if stats.total_dropped() == 0 {
        return ShortfallReason::PoolExhausted;
    }
    if stats.dropped_artist >= stats.dropped_dedup {
        ShortfallReason::FilterStarvedArtist
    } else {
        ShortfallReason::FilterStarvedDedup
    }
}

/// Compact JSON array of track ids. Same formatter rationale as
/// [`sims_as_json`] — deterministic, dependency-free, and stable enough
/// for `json_extract` consumers in the diagnostics SQL.
///
/// Each id is double-quoted; embedded quotes/backslashes are escaped.
/// Track ids in this project are Subsonic-style opaque strings (no
/// control chars in practice) but escaping costs almost nothing and
/// rules out a class of injection / malformed-JSON bugs at the seam.
fn ids_as_json(ids: &[&str]) -> String {
    let mut out = String::with_capacity(
        // ~38 bytes per id (quotes + comma + 32-char nanoid-ish), plus brackets.
        ids.iter().map(|s| s.len() + 4).sum::<usize>() + 2,
    );
    out.push('[');
    for (i, id) in ids.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('"');
        for c in id.chars() {
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                _ => out.push(c),
            }
        }
        out.push('"');
    }
    out.push(']');
    out
}

/// Top-level summary recorder for a recommend call. Sets the three
/// post-walk fields the diagnostics aggregator looks at: `requested_n`
/// (so we can compute fill ratio without re-deriving from sibling
/// fields), `shortfall_reason` (the classifier verdict), and
/// `result_track_ids_json` (the slate, for the top-results aggregation).
///
/// `result_track_ids_json` is omitted when the slate is empty so the
/// "field present" predicate is meaningful in `json_extract` queries.
pub(super) fn record_call_summary(
    requested_n: usize,
    result_track_ids: &[&str],
    stats: &FilterStats,
) {
    let span = tracing::Span::current();
    let results = result_track_ids.len();
    span.record("requested_n", requested_n);
    span.record(
        "shortfall_reason",
        classify_shortfall(results, requested_n, stats).as_str(),
    );
    if !result_track_ids.is_empty() {
        span.record(
            "result_track_ids_json",
            ids_as_json(result_track_ids).as_str(),
        );
    }
}

/// Push every collected stat onto the current span. Optional fields are
/// only recorded when populated, so old-shape consumers / empty-result
/// requests don't see misleading zeros for "best-dropped similarity".
pub(super) fn record_filter_stats(stats: &FilterStats) {
    let span = tracing::Span::current();
    span.record("filter_capped", stats.total_dropped());
    span.record("filter_dropped_artist", stats.dropped_artist);
    span.record("filter_dropped_dedup", stats.dropped_dedup);
    // tracing's `Value` impl covers f64 but not f32 — cast at the seam.
    if let Some(v) = stats.dropped_max() {
        span.record("filter_dropped_max_sim", f64::from(v));
    }
    if let Some(v) = stats.admitted_min() {
        span.record("filter_admitted_min_sim", f64::from(v));
    }
    if let Some(v) = stats.admitted_max() {
        span.record("filter_admitted_max_sim", f64::from(v));
    }
    if let Some(v) = stats.sim_gap() {
        span.record("filter_sim_gap", f64::from(v));
    }
    // Per-track arrays only get recorded when non-empty. Empty arrays
    // would still be valid JSON (`"[]"`) but adding a second
    // distinguishable case (field present + empty vs. absent) to the
    // diagnostics queries buys nothing.
    if !stats.admitted_sims.is_empty() {
        span.record(
            "filter_admitted_sims_json",
            sims_as_json(&stats.admitted_sims).as_str(),
        );
    }
    if !stats.dropped_sims.is_empty() {
        span.record(
            "filter_dropped_sims_json",
            sims_as_json(&stats.dropped_sims).as_str(),
        );
    }
}

#[cfg(test)]
mod tests {
    //! Pure-Rust tests for the diagnostics helpers. The handler-level
    //! integration coverage lives in `tests/recommend.rs`; here we only
    //! exercise the stat-aggregation seam that decides what ends up in
    //! the trace store's `fields_json`.
    use super::*;

    #[test]
    fn sims_as_json_empty_returns_bracket_pair() {
        assert_eq!(sims_as_json(&[]), "[]");
    }

    #[test]
    fn sims_as_json_single_value_uses_six_decimals() {
        assert_eq!(sims_as_json(&[0.5_f32]), "[0.500000]");
    }

    #[test]
    fn sims_as_json_multiple_values_are_comma_separated_no_spaces() {
        // Compactness matters: this string lands in fields_json; spaces
        // are wasted bytes at 100k-row scale. Trailing zeros come from
        // the `{:.6}` formatter, not from the literals.
        assert_eq!(
            sims_as_json(&[0.84_f32, 0.8125_f32, 0.5_f32]),
            "[0.840000,0.812500,0.500000]"
        );
    }

    #[test]
    fn sims_as_json_handles_negative_values() {
        // Cosine sims are bounded in [-1, 1]; negatives are legal.
        assert_eq!(sims_as_json(&[-0.25_f32, 0.75_f32]), "[-0.250000,0.750000]");
    }

    #[test]
    fn filter_stats_default_has_no_admits_or_drops() {
        let s = FilterStats::default();
        assert!(s.admitted_sims.is_empty());
        assert!(s.dropped_sims.is_empty());
        assert_eq!(s.total_dropped(), 0);
        assert!(s.admitted_min().is_none());
        assert!(s.admitted_max().is_none());
        assert!(s.dropped_max().is_none());
        assert!(s.sim_gap().is_none());
    }

    #[test]
    fn record_admit_appends_to_admitted_sims() {
        let mut s = FilterStats::default();
        s.record_admit(0.9);
        s.record_admit(0.7);
        s.record_admit(0.8);
        assert_eq!(s.admitted_sims, vec![0.9, 0.7, 0.8]);
    }

    #[test]
    fn admitted_min_max_track_extremes_across_admits() {
        let mut s = FilterStats::default();
        for v in [0.9_f32, 0.7, 0.85, 0.6, 0.95] {
            s.record_admit(v);
        }
        // Comparisons are on f32 so we use exact-equal: inputs are
        // small fractions with exact f32 representations of the
        // float-literal kind, which is true of the chosen values.
        assert_eq!(s.admitted_min(), Some(0.6));
        assert_eq!(s.admitted_max(), Some(0.95));
    }

    #[test]
    fn record_drop_increments_per_decision_counter() {
        let mut s = FilterStats::default();
        s.record_drop(FilterDecision::RejectArtistCap, 0.85);
        s.record_drop(FilterDecision::RejectArtistCap, 0.80);
        s.record_drop(FilterDecision::RejectDedup, 0.78);
        assert_eq!(s.dropped_artist, 2);
        assert_eq!(s.dropped_dedup, 1);
        assert_eq!(s.total_dropped(), 3);
        assert_eq!(s.dropped_sims, vec![0.85, 0.80, 0.78]);
        assert_eq!(s.dropped_max(), Some(0.85));
    }

    #[test]
    fn record_drop_accept_variant_is_a_noop() {
        // Defensive: if a caller ever forwards an Accept here, it
        // shouldn't mutate counters. The apply loop already handles
        // Accept separately, but the contract should hold.
        let mut s = FilterStats::default();
        s.record_drop(FilterDecision::Accept, 0.5);
        assert_eq!(s.total_dropped(), 0);
        assert!(s.dropped_sims.is_empty());
    }

    #[test]
    fn sim_gap_is_dropped_max_minus_admitted_min() {
        let mut s = FilterStats::default();
        s.record_admit(0.7);
        s.record_admit(0.8);
        s.record_drop(FilterDecision::RejectArtistCap, 0.85);
        s.record_drop(FilterDecision::RejectArtistCap, 0.82);
        // best dropped (0.85) - worst admitted (0.7) = 0.15
        let gap = s.sim_gap().expect("gap defined");
        assert!((gap - 0.15_f32).abs() < 1e-6, "expected ~0.15, got {gap}");
    }

    #[test]
    fn sim_gap_is_none_when_either_side_is_empty() {
        // Admits but no drops → no gap.
        let mut a = FilterStats::default();
        a.record_admit(0.7);
        assert!(a.sim_gap().is_none());

        // Drops but no admits → no gap (the "filter starved the slate"
        // case the user is investigating).
        let mut b = FilterStats::default();
        b.record_drop(FilterDecision::RejectArtistCap, 0.85);
        assert!(b.sim_gap().is_none());
    }

    // --- shortfall_reason classifier --------------------------------------
    //
    // Discriminates *why* a recommend call returned fewer results than
    // asked for. The classifier is a pure function of what's already on
    // the span; persisting its verdict instead of recomputing later lets
    // /diagnostics/recommend/shortfall do a cheap GROUP BY.

    #[test]
    fn shortfall_none_when_full_slate_delivered() {
        let stats = FilterStats::default();
        // requested 20, delivered 20 → no shortfall regardless of drops.
        let r = classify_shortfall(20, 20, &stats);
        assert_eq!(r, ShortfallReason::None);
    }

    #[test]
    fn shortfall_none_when_over_delivered() {
        // Defensive: results > requested shouldn't happen but mustn't
        // mis-classify as a shortfall.
        let stats = FilterStats::default();
        let r = classify_shortfall(25, 20, &stats);
        assert_eq!(r, ShortfallReason::None);
    }

    #[test]
    fn shortfall_pool_exhausted_when_filter_dropped_nothing() {
        // ANN gave us 5 candidates; filter dropped none; user asked 20.
        // The pool itself was small — that's an ANN-side starvation,
        // not a filter problem.
        let mut s = FilterStats::default();
        for _ in 0..5 {
            s.record_admit(0.7);
        }
        let r = classify_shortfall(5, 20, &s);
        assert_eq!(r, ShortfallReason::PoolExhausted);
    }

    #[test]
    fn shortfall_filter_starved_artist_when_artist_drops_dominate() {
        // Big artist drops, small dedup drops, came up short.
        let mut s = FilterStats::default();
        for _ in 0..3 {
            s.record_admit(0.7);
        }
        for _ in 0..15 {
            s.record_drop(FilterDecision::RejectArtistCap, 0.8);
        }
        s.record_drop(FilterDecision::RejectDedup, 0.75);
        let r = classify_shortfall(3, 20, &s);
        assert_eq!(r, ShortfallReason::FilterStarvedArtist);
    }

    #[test]
    fn shortfall_filter_starved_dedup_when_dedup_drops_dominate() {
        let mut s = FilterStats::default();
        for _ in 0..3 {
            s.record_admit(0.7);
        }
        s.record_drop(FilterDecision::RejectArtistCap, 0.75);
        for _ in 0..10 {
            s.record_drop(FilterDecision::RejectDedup, 0.8);
        }
        let r = classify_shortfall(3, 20, &s);
        assert_eq!(r, ShortfallReason::FilterStarvedDedup);
    }

    #[test]
    fn shortfall_filter_starved_ties_break_to_artist() {
        // Ties happen rarely in practice but the tie-breaker has to be
        // deterministic — artist wins by convention because it's the
        // user-visible knob being tuned.
        let mut s = FilterStats::default();
        s.record_admit(0.7);
        s.record_drop(FilterDecision::RejectArtistCap, 0.8);
        s.record_drop(FilterDecision::RejectDedup, 0.8);
        let r = classify_shortfall(1, 5, &s);
        assert_eq!(r, ShortfallReason::FilterStarvedArtist);
    }

    #[test]
    fn ids_as_json_empty_is_bracket_pair() {
        assert_eq!(ids_as_json(&[]), "[]");
    }

    #[test]
    fn ids_as_json_single_string_is_quoted() {
        assert_eq!(ids_as_json(&["abc123"]), "[\"abc123\"]");
    }

    #[test]
    fn ids_as_json_multiple_are_comma_separated() {
        assert_eq!(ids_as_json(&["a", "b", "c"]), "[\"a\",\"b\",\"c\"]");
    }

    #[test]
    fn ids_as_json_escapes_quotes_and_backslashes() {
        // Defensive: track ids are opaque, so we treat them as untrusted
        // strings at the JSON serialization seam.
        assert_eq!(ids_as_json(&["a\"b", "c\\d"]), "[\"a\\\"b\",\"c\\\\d\"]");
    }

    #[test]
    fn shortfall_reason_serializes_to_snake_case_str() {
        // The string form lands in fields_json and SQL `WHERE
        // shortfall_reason = ?` queries hit it; locking the wire format
        // here so a future enum rename can't silently break the
        // diagnostics page.
        assert_eq!(ShortfallReason::None.as_str(), "none");
        assert_eq!(ShortfallReason::PoolExhausted.as_str(), "pool_exhausted");
        assert_eq!(
            ShortfallReason::FilterStarvedArtist.as_str(),
            "filter_starved_artist"
        );
        assert_eq!(
            ShortfallReason::FilterStarvedDedup.as_str(),
            "filter_starved_dedup"
        );
    }
}
