//! Slate selection: queue filter, diversity walks, leash, exploration.

use std::collections::{HashMap, HashSet};

use music_core::TrackId;
use music_recommend::ann::AnnIndex;
use music_recommend::metadata::MetadataStore;
use music_recommend::queue_filter::{DiversityMode, FilterDecision, QueueFilter};
use music_recommend::{LeashCandidate, LeashParams};
use rand::rngs::SmallRng;

use super::filter_stats::FilterStats;
use super::from_seeds::QueueContext;
use super::preference::{Rescore, affinity_bonuses};

/// Build a [`QueueFilter`] from a request's `queue_context` plus the
/// metadata store. One SQLite round-trip — the union of queue ids and
/// candidate ids — feeds both queue-state seeding and per-candidate
/// gating.
async fn build_filter_with_metadata(
    metadata_store: &MetadataStore,
    qc: &QueueContext,
    candidate_ids: &[TrackId],
) -> (
    QueueFilter,
    std::collections::HashMap<TrackId, music_recommend::TrackMetadata>,
) {
    let queue_ids: Vec<TrackId> = qc
        .queue_track_ids
        .iter()
        .map(|s| TrackId::from(s.as_str()))
        .collect();

    // Single fetch that covers queue + candidates. Misses fall through
    // to "no metadata" → the filter passes the candidate, which is the
    // safe default during the cache backfill window.
    let mut needed: Vec<TrackId> = Vec::with_capacity(queue_ids.len() + candidate_ids.len());
    needed.extend(queue_ids.iter().cloned());
    needed.extend(candidate_ids.iter().cloned());
    // De-dupe to avoid useless work in the IN-clause; HashSet is cheap
    // at this scale.
    let dedup: HashSet<TrackId> = needed.into_iter().collect();
    let lookup_ids: Vec<TrackId> = dedup.into_iter().collect();

    let metadata = metadata_store
        .get_many(&lookup_ids)
        .await
        .unwrap_or_else(|err| {
            // SQLite hiccup: log and degrade to "no metadata cached".
            // Filter still works — it just admits everything that the
            // queue exclusion didn't catch.
            tracing::warn!(error = %err, "metadata lookup failed; degrading queue_filter");
            std::collections::HashMap::new()
        });

    let now_playing = qc.now_playing_track_id.as_deref().map(TrackId::from);
    let filter = QueueFilter::build(&queue_ids, now_playing.as_ref(), &metadata, qc.config());
    (filter, metadata)
}

/// Field-name-agnostic view over the two recommendation candidate
/// types. Lets [`apply_queue_filter_generic`] handle both
/// `AggregatedResult` (multi-seed `from-seeds`) and `AnnQueryResult`
/// (single-seed `from-any`) without duplicating the diversity-mode
/// match for each.
trait CandidateLike: Clone {
    fn track_id(&self) -> &TrackId;
    fn sim(&self) -> f32;
}

impl CandidateLike for music_recommend::aggregate::AggregatedResult {
    fn track_id(&self) -> &TrackId {
        &self.track_id
    }
    fn sim(&self) -> f32 {
        self.score
    }
}

impl CandidateLike for music_recommend::ann::AnnQueryResult {
    fn track_id(&self) -> &TrackId {
        &self.track_id
    }
    fn sim(&self) -> f32 {
        self.similarity
    }
}

/// How much of the over-fetched candidate pool MMR is allowed to consider.
/// MMR runs greedy on `top_n × this_factor` post-exclusion candidates so
/// the artist-cap safety net (run *after* MMR) has room to drop without
/// starving the slate. Kept conservative — MMR is `O(top_n × pool ×
/// dim)`, so a too-large pool would dominate the per-call latency. With
/// `top_n=20`, `dim=512`, factor=2, pool=40, the inner loop is ~400 K
/// float ops, still well under the 1.5 ms budget.
pub(super) const MMR_POOL_BUFFER_FACTOR: usize = 2;

/// Diversity-mode-aware slate selection. Owns the `match` over
/// [`DiversityMode`] so the two HTTP handlers don't each re-implement
/// the dispatch.
async fn apply_queue_filter_generic<C: CandidateLike>(
    metadata_store: &MetadataStore,
    ann: &AnnIndex,
    qc: &QueueContext,
    candidates: Vec<C>,
    top_n: usize,
    rescore: &Rescore<'_>,
) -> (Vec<C>, FilterStats) {
    let candidate_ids: Vec<TrackId> = candidates.iter().map(|c| c.track_id().clone()).collect();
    let (filter, metadata) = build_filter_with_metadata(metadata_store, qc, &candidate_ids).await;
    let cfg = qc.config();

    match cfg.diversity_mode {
        // HardCap admits in relevance order, so preference is applied by
        // pre-sorting the pool by `sim + bonus` before the walk. (Empty
        // bonuses → stable sort is a no-op → identical to legacy order.)
        DiversityMode::HardCap => {
            let bonuses = affinity_bonuses(rescore, &candidate_ids).await;
            let candidates = presort_by_preference(candidates, &bonuses);
            walk_hard_cap(candidates, &metadata, filter, top_n)
        }
        // MMR folds the bonus directly into its relevance term.
        DiversityMode::Mmr => {
            let bonuses = affinity_bonuses(rescore, &candidate_ids).await;
            walk_mmr(
                candidates,
                &metadata,
                filter,
                ann,
                cfg.mmr_lambda,
                cfg.artist_penalty_weight,
                top_n,
                &bonuses,
            )
        }
        // Off is the deliberate raw-input A/B baseline — left untouched
        // by preference so it stays a clean control.
        DiversityMode::Off => walk_off(candidates, &filter, top_n),
    }
}

/// Stable re-rank of a candidate pool by `sim + preference bonus`,
/// descending — the HardCap path's preference lever. An empty bonus map
/// (feature off / cold start / none of these candidates engaged) short-
/// circuits to preserve the incoming ANN/aggregate order exactly.
fn presort_by_preference<C: CandidateLike>(
    mut candidates: Vec<C>,
    bonuses: &HashMap<TrackId, f32>,
) -> Vec<C> {
    if bonuses.is_empty() {
        return candidates;
    }
    candidates.sort_by(|a, b| {
        let blended = |c: &C| c.sim() + bonuses.get(c.track_id()).copied().unwrap_or(0.0);
        blended(b)
            .partial_cmp(&blended(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    candidates
}

/// Hard-cap (legacy) path: walk candidates in input/relevance order,
/// admit each that survives [`QueueFilter::try_accept`]. Behaviourally
/// identical to the pre-MMR implementation — kept as the default.
fn walk_hard_cap<C: CandidateLike>(
    candidates: Vec<C>,
    metadata: &HashMap<TrackId, music_recommend::TrackMetadata>,
    mut filter: QueueFilter,
    top_n: usize,
) -> (Vec<C>, FilterStats) {
    let mut out = Vec::with_capacity(top_n);
    let mut stats = FilterStats::default();
    for c in candidates {
        if out.len() >= top_n {
            break;
        }
        if filter.is_excluded(c.track_id()) {
            continue;
        }
        match filter.try_accept(metadata.get(c.track_id())) {
            FilterDecision::Accept => {
                stats.record_admit(c.sim());
                out.push(c);
            }
            d => stats.record_drop(d, c.sim()),
        }
    }
    (out, stats)
}

/// MMR path: re-rank surviving candidates with the soft artist penalty
/// folded into the score, then run the queue filter as a safety net for
/// title dedup and (optionally) the hard cap.
///
/// Vector lookup is per-id via [`AnnIndex::get_vector`] — a missed
/// lookup leaves the candidate's diversity term at 0, scoring on
/// relevance alone. That's the same fail-open behaviour the cap path
/// has for missing metadata.
///
/// Artist key lookup pulls from the same `metadata` map already used by
/// the post-rerank filter, so there's no extra DB hit. A candidate with
/// no cached metadata gets `artist_key = None` and pays no penalty —
/// which is what the filter would do for the same case anyway.
#[allow(clippy::too_many_arguments)] // diversity knobs + the bonus map;
// bundling them adds ceremony without cutting coupling.
fn walk_mmr<C: CandidateLike>(
    candidates: Vec<C>,
    metadata: &HashMap<TrackId, music_recommend::TrackMetadata>,
    mut filter: QueueFilter,
    ann: &AnnIndex,
    lambda: f32,
    artist_penalty_weight: f32,
    top_n: usize,
    affinity_bonuses: &HashMap<TrackId, f32>,
) -> (Vec<C>, FilterStats) {
    // 1. Drop excluded candidates up front. No point spending the
    //    vector lookup on tracks the user already has queued.
    let surviving: Vec<C> = candidates
        .into_iter()
        .filter(|c| !filter.is_excluded(c.track_id()))
        .collect();

    // 2. Hydrate vectors + artist keys. ANN holds vectors in mmap'd
    //    HNSW (~80 µs per call at typical pool sizes); artist key is
    //    a HashMap lookup against already-loaded metadata.
    let mmr_inputs: Vec<music_recommend::MmrCandidate> = surviving
        .iter()
        .map(|c| music_recommend::MmrCandidate {
            track_id: c.track_id().clone(),
            sim_to_seed: c.sim(),
            vector: ann.get_vector(c.track_id()).ok().flatten(),
            artist_key: metadata.get(c.track_id()).map(QueueFilter::artist_key_for),
            relevance_bonus: affinity_bonuses.get(c.track_id()).copied().unwrap_or(0.0),
        })
        .collect();

    // 3. Re-rank. Ask for `top_n × MMR_POOL_BUFFER_FACTOR` so the
    //    safety-net try_accept walk below has spare candidates to skip
    //    past on a dedup hit.
    let want = top_n.saturating_mul(MMR_POOL_BUFFER_FACTOR);
    let order = music_recommend::mmr_rerank(
        &mmr_inputs,
        lambda,
        want,
        artist_penalty_weight,
        filter.artist_counts(),
    );

    // 4. Apply dedup (+ optional hard-cap fallback) safety net in
    //    MMR-ordered sequence. The artist penalty already shaped the
    //    MMR output, so under the default `max_per_artist=0` the cap
    //    branch is a no-op; non-zero values still act as a ceiling.
    let mut out = Vec::with_capacity(top_n);
    let mut stats = FilterStats::default();
    for idx in order {
        if out.len() >= top_n {
            break;
        }
        let c = &surviving[idx];
        match filter.try_accept(metadata.get(c.track_id())) {
            FilterDecision::Accept => {
                stats.record_admit(c.sim());
                out.push(c.clone());
            }
            d => stats.record_drop(d, c.sim()),
        }
    }
    (out, stats)
}

/// Off path: no diversity gating beyond the queue exclusion list.
/// Useful as an A/B baseline when measuring whether MMR or HardCap is
/// pulling its weight.
fn walk_off<C: CandidateLike>(
    candidates: Vec<C>,
    filter: &QueueFilter,
    top_n: usize,
) -> (Vec<C>, FilterStats) {
    let mut out = Vec::with_capacity(top_n);
    let mut stats = FilterStats::default();
    for c in candidates {
        if out.len() >= top_n {
            break;
        }
        if filter.is_excluded(c.track_id()) {
            continue;
        }
        stats.record_admit(c.sim());
        out.push(c);
    }
    (out, stats)
}

/// Demote aggregated candidates by the anchor leash, mutating their scores in
/// place and re-sorting (highest adjusted score first). Records leash stats on
/// the current span.
///
/// Vectors come from the ANN's stored (whitened) copies via
/// [`AnnIndex::get_vector`] — the same space the Σ-similarity scores live in,
/// so the penalty is comparable to the score it subtracts from. A candidate
/// or anchor with no stored vector is skipped (fail-open, no penalty), matching
/// the MMR path's behaviour for missing vectors.
///
/// No-op (and no vector fetches) when `anchor_ids` is empty or the params are
/// inactive (`λ <= 0`).
pub(super) fn apply_anchor_leash(
    aggregated: &mut [music_recommend::aggregate::AggregatedResult],
    ann: &AnnIndex,
    anchor_ids: &[String],
    params: LeashParams,
) {
    if anchor_ids.is_empty() || !params.is_active() || aggregated.is_empty() {
        return;
    }

    // Resolve anchor vectors once. De-dup ids so a repeated anchor doesn't pay
    // for repeated fetches. An anchor not in the ANN (not embedded yet) is
    // simply dropped — fewer constraints, never a spurious penalty.
    let mut seen = HashSet::new();
    let anchor_vecs: Vec<Vec<f32>> = anchor_ids
        .iter()
        .filter(|id| seen.insert(id.as_str()))
        .filter_map(|id| ann.get_vector(&TrackId::from(id.as_str())).ok().flatten())
        .collect();

    tracing::Span::current().record("leash_anchors", anchor_vecs.len());
    if anchor_vecs.is_empty() {
        return; // No embedded anchors → leash inert.
    }

    // Hydrate candidate vectors (whitened) and compute penalties.
    let cand_vecs: Vec<Option<Vec<f32>>> = aggregated
        .iter()
        .map(|c| ann.get_vector(&c.track_id).ok().flatten())
        .collect();
    let candidates: Vec<LeashCandidate<'_>> = aggregated
        .iter()
        .zip(&cand_vecs)
        .map(|(c, v)| LeashCandidate {
            track_id: &c.track_id,
            vector: v.as_deref(),
        })
        .collect();
    let (adjustments, stats) = music_recommend::leash::apply(&candidates, &anchor_vecs, params);

    tracing::Span::current().record("leash_measured", stats.measured);
    tracing::Span::current().record("leash_demoted", stats.demoted);
    if stats.measured > 0 {
        tracing::Span::current().record("leash_min_sim", stats.min_sim);
        tracing::Span::current().record("leash_max_sim", stats.max_sim);
    }

    // Subtract penalties (adjustments align with `aggregated` by index — both
    // built from the same iteration order) and re-rank.
    for (c, adj) in aggregated.iter_mut().zip(&adjustments) {
        c.score -= adj.penalty;
    }
    aggregated.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.seed_hits.cmp(&a.seed_hits))
            .then_with(|| a.track_id.as_str().cmp(b.track_id.as_str()))
    });
}

/// Perturb aggregated relevance scores with Gumbel jitter and re-sort, so the
/// top-of-list pick is a *sample* from `softmax(score / temperature)` rather
/// than a deterministic argmax. The re-sort uses the same comparator as the
/// leash (score desc, then seed_hits, then id) so ties stay deterministic
/// within a fixed perturbation. No-op for `temperature <= 0` or fewer than two
/// candidates. See [`music_recommend::explore`].
pub(super) fn apply_exploration(
    aggregated: &mut [music_recommend::aggregate::AggregatedResult],
    rng: &mut SmallRng,
    temperature: f32,
) {
    if temperature <= 0.0 || aggregated.len() < 2 {
        return;
    }
    let mut scores: Vec<f32> = aggregated.iter().map(|a| a.score).collect();
    music_recommend::explore::perturb_scores(&mut scores, rng, temperature);
    for (c, s) in aggregated.iter_mut().zip(scores) {
        c.score = s;
    }
    aggregated.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.seed_hits.cmp(&a.seed_hits))
            .then_with(|| a.track_id.as_str().cmp(b.track_id.as_str()))
    });
}

/// Apply the [`QueueFilter`] to aggregated `from-seeds` results. Returns
/// the surviving items truncated to `top_n`, plus per-request
/// [`FilterStats`] for the request span.
pub(super) async fn apply_queue_filter_to_aggregate(
    metadata_store: &MetadataStore,
    ann: &AnnIndex,
    qc: &QueueContext,
    candidates: Vec<music_recommend::aggregate::AggregatedResult>,
    top_n: usize,
    rescore: &Rescore<'_>,
) -> (
    Vec<music_recommend::aggregate::AggregatedResult>,
    FilterStats,
) {
    apply_queue_filter_generic(metadata_store, ann, qc, candidates, top_n, rescore).await
}

/// Apply the [`QueueFilter`] to ANN `from-any` results. Same shape as
/// [`apply_queue_filter_to_aggregate`] but typed for `AnnQueryResult`.
pub(super) async fn apply_queue_filter_to_ann(
    metadata_store: &MetadataStore,
    ann: &AnnIndex,
    qc: &QueueContext,
    candidates: Vec<music_recommend::ann::AnnQueryResult>,
    top_n: usize,
    rescore: &Rescore<'_>,
) -> (Vec<music_recommend::ann::AnnQueryResult>, FilterStats) {
    apply_queue_filter_generic(metadata_store, ann, qc, candidates, top_n, rescore).await
}
