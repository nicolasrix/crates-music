//! Per-user taste: ratings, recency and affinity bonuses.

use std::collections::{HashMap, HashSet};

use music_core::TrackId;
use music_recommend::RatedKind;
use music_recommend::metadata::MetadataStore;

use super::provenance::now_unix_ms;
use crate::state::{AppState, PreferenceParams};

/// Everything [`walk_mmr`] needs to turn each candidate's stored
/// affinity into a relevance bonus. Built from [`AppState`] only when the
/// preference feature is enabled (see [`preference_lookup`]); `None`
/// throughout means "preference off / cold start → no bonus".
struct PreferenceLookup<'a> {
    store: &'a music_recommend::TrackAffinityStore,
    /// User whose affinity counter to read — the room's host user, so a
    /// guest scores against the host's taste (PR E).
    user_id: i64,
    params: PreferenceParams,
    now_ms: i64,
}

/// Resolve the preference lookup for this request, or `None` when the
/// feature is disabled. Stamps a single `now_ms` so every candidate in
/// the call decays to the same instant. `user_id` is the room's host
/// user (`Principal::room_id`).
fn preference_lookup(state: &AppState, user_id: i64) -> Option<PreferenceLookup<'_>> {
    state.preference_params().map(|params| PreferenceLookup {
        store: state.track_affinity(),
        user_id,
        params,
        now_ms: now_unix_ms(),
    })
}

/// Everything the recommend rescoring needs, built once per request:
/// the *gated* decayed-affinity preference lookup (`None` when the
/// feature is off) plus the *always-on* durable-like boost. Disliked
/// tracks are handled separately (hard-excluded upstream), so only the
/// likes feed scoring here.
pub(super) struct Rescore<'a> {
    pref: Option<PreferenceLookup<'a>>,
    ratings: &'a music_recommend::RatingStore,
    /// Room's host user — the taste profile every read in this rescore is
    /// scoped to (PR E). For a real account this is the caller; for a
    /// guest it's their host.
    user_id: i64,
    metadata: &'a MetadataStore,
    like_bonus: f32,
    /// Liked album/artist ids, fetched once per request. A candidate whose
    /// `album_id` / `artist_id` is in these sets earns the corresponding
    /// additive bonus on top of any direct track like (track > album >
    /// artist; the bonuses stack).
    liked_albums: HashSet<String>,
    liked_artists: HashSet<String>,
    album_bonus: f32,
    artist_bonus: f32,
    /// Multiplier converting a *cosine-scale* bonus into the units of the
    /// score it is added to. See [`seed_weight_total`].
    ///
    /// Every bonus here (like, album, artist, decayed affinity) is tuned on
    /// the cosine scale — they are meant to read as "this candidate is
    /// `bonus` more similar than it measured". That is directly comparable
    /// on the single-seed paths (`/next`, `from-any`), whose score *is* one
    /// cosine, so they leave this at `1.0`.
    ///
    /// `from-seeds` scores `Σ wᵢ·simᵢ` instead, so a raw cosine bonus is in
    /// the wrong units there — and, because the tethered-drift weights span
    /// 3.0 (anchor) to ~0.05 (frontier tail), *inconsistently* so: the flat
    /// bonus barely moves a candidate several heavily-weighted seeds agree
    /// on, while overwhelming one surfaced only by a faint frontier seed.
    /// Backwards, since the latter has the weaker acoustic evidence.
    bonus_scale: f32,
}

impl Rescore<'_> {
    /// Set the cosine→score-units conversion factor (see `bonus_scale`).
    pub(super) fn with_bonus_scale(mut self, scale: f32) -> Self {
        self.bonus_scale = scale;
        self
    }
}

/// Build the per-request rescoring context. The like boost is always
/// present (explicit ratings apply regardless of `preference_enabled`);
/// only the decayed-affinity preference half is config-gated. The liked
/// album/artist sets are read once here; a lookup failure degrades to an
/// empty set (no album/artist boost this round) rather than failing.
pub(super) async fn rescore_ctx(state: &AppState, user_id: i64) -> Rescore<'_> {
    let ratings = state.ratings();
    let liked_albums = liked_set(ratings, user_id, RatedKind::Album).await;
    let liked_artists = liked_set(ratings, user_id, RatedKind::Artist).await;
    Rescore {
        pref: preference_lookup(state, user_id),
        ratings,
        user_id,
        metadata: state.metadata_store(),
        like_bonus: state.like_bonus(),
        liked_albums,
        liked_artists,
        album_bonus: state.like_bonus_album(),
        artist_bonus: state.like_bonus_artist(),
        // Single-cosine default; the multi-seed path overrides it.
        bonus_scale: 1.0,
    }
}

/// Total weight of the seeds that actually produced ANN results — the
/// factor that converts a cosine-scale bonus into `from-seeds`' Σ-similarity
/// units.
///
/// The identity: since `score = Σ wᵢ·simᵢ`, adding `b` to *every* seed's
/// similarity adds `b·Σwᵢ` to the score. So scaling a bonus by this makes it
/// mean exactly what it means on `/next` — "as if this candidate measured
/// `b` more similar" — no matter how many seeds are in play or how they are
/// weighted.
///
/// Summing over *all* queried seeds rather than only the ones that surfaced
/// a given candidate is deliberate: it makes the factor request-constant, so
/// preference lifts every candidate by the same absolute amount. Scaling per
/// candidate would instead scale with centrality, amplifying exactly the
/// candidates the aggregation is already most confident about.
///
/// Guarded to a floor of 1.0. An all-zero-weight request scores everything
/// at 0.0, and a 0.0 factor there would silently drop the bonus channel on a
/// pool where it is the only remaining signal.
pub(super) fn seed_weight_total(weights: &[f32]) -> f32 {
    let total: f32 = weights.iter().filter(|w| w.is_finite()).sum();
    total.max(1.0)
}

/// Liked entity ids of a kind as a membership set, degrading to empty on
/// error (the album/artist boost is an enhancement, not a correctness
/// requirement). Scoped to the room's host `user_id` (PR E).
async fn liked_set(
    ratings: &music_recommend::RatingStore,
    user_id: i64,
    kind: RatedKind,
) -> HashSet<String> {
    match ratings.liked_ids(user_id, kind).await {
        Ok(ids) => ids.into_iter().collect(),
        Err(err) => {
            tracing::warn!(error = %err, kind = kind.as_str(), "liked-parent lookup failed; recommending without its boost");
            HashSet::new()
        }
    }
}

/// All track ids excluded by a dislike, fetched once per recommend request
/// — the always-on hard exclusion (not gated by `preference_enabled`). The
/// union of three sources:
///
/// * disliked **tracks** (directly),
/// * every cached track of a disliked **album**,
/// * every cached track of a disliked **artist**.
///
/// A disliked album/artist thus excludes the whole entity from play, the
/// "dislike excludes from play entirely" semantic. Any lookup failing
/// degrades to "exclude nothing from that source" rather than failing the
/// request: the durable ratings are still stored and the exclusion just
/// doesn't fully apply this round.
pub(super) async fn disliked_exclusions(state: &AppState, user_id: i64) -> HashSet<TrackId> {
    let ratings = state.ratings();
    let mut excluded: HashSet<TrackId> = HashSet::new();

    // Disliked tracks, directly.
    match ratings.disliked_ids(user_id, RatedKind::Track).await {
        Ok(ids) => excluded.extend(ids.into_iter().map(TrackId::from)),
        Err(err) => {
            tracing::warn!(error = %err, "disliked-track lookup failed; recommending without track dislike exclusion");
        }
    }

    // Disliked albums / artists → expand to their member tracks via the
    // metadata cache (indexed on album_id / artist_id).
    let metadata = state.metadata_store();
    expand_disliked_parents(ratings, user_id, RatedKind::Album, metadata, &mut excluded).await;
    expand_disliked_parents(ratings, user_id, RatedKind::Artist, metadata, &mut excluded).await;

    excluded
}

/// Autoplay anti-repetition exclusion: the union of
///
/// * **recently played** — tracks the user heard within
///   `[recommend] recently_played_exclude_hours` (from `play_history`), and
/// * **recently served** — tracks offered by a track-valued recommendation
///   within `[recommend] served_cooldown_hours` (from the provenance log).
///
/// Both windows are config-gated; a zero window disables that source. The
/// serve-cooldown additionally requires provenance logging to be on, since it
/// reads the `recommendation` log. Every lookup degrades to "exclude nothing
/// from that source" on error — a stale recency clock must never fail an
/// autoplay refill. Scoped to the room's host `user_id` (PR E).
pub(super) async fn recency_exclusions(state: &AppState, user_id: i64) -> HashSet<TrackId> {
    let mut excluded: HashSet<TrackId> = HashSet::new();
    let now = now_unix_ms();

    if let Some(window) = state.recently_played_exclude_ms() {
        match state
            .play_history()
            .played_since(user_id, now - window)
            .await
        {
            Ok(ids) => excluded.extend(ids),
            Err(err) => {
                tracing::warn!(error = %err, "played_since lookup failed; autoplay without recently-played exclusion");
            }
        }
    }

    // Serve-cooldown reads the provenance log; skip entirely when logging is
    // off (there is nothing to read) so we don't run a guaranteed-empty query.
    if state.provenance_enabled()
        && let Some(window) = state.served_cooldown_ms()
    {
        match state
            .recommendation_log()
            .served_since(user_id, now - window)
            .await
        {
            Ok(ids) => excluded.extend(ids),
            Err(err) => {
                tracing::warn!(error = %err, "served_since lookup failed; autoplay without serve-cooldown");
            }
        }
    }

    excluded
}

/// Fold the tracks of every disliked album-or-artist (per `kind`) into
/// `excluded`. Each step degrades to a warn-and-skip on error. Scoped to
/// the room's host `user_id` (PR E).
async fn expand_disliked_parents(
    ratings: &music_recommend::RatingStore,
    user_id: i64,
    kind: RatedKind,
    metadata: &MetadataStore,
    excluded: &mut HashSet<TrackId>,
) {
    let parent_ids = match ratings.disliked_ids(user_id, kind).await {
        Ok(ids) if !ids.is_empty() => ids.into_iter().collect::<Vec<_>>(),
        Ok(_) => return,
        Err(err) => {
            tracing::warn!(error = %err, kind = kind.as_str(), "disliked-parent lookup failed; skipping its exclusion");
            return;
        }
    };
    let tracks = match kind {
        RatedKind::Album => metadata.track_ids_for_albums(&parent_ids).await,
        RatedKind::Artist => metadata.track_ids_for_artists(&parent_ids).await,
        RatedKind::Track => return,
    };
    match tracks {
        Ok(ids) => excluded.extend(ids),
        Err(err) => {
            tracing::warn!(error = %err, kind = kind.as_str(), "disliked-parent track expansion failed; skipping its exclusion");
        }
    }
}

/// Per-candidate additive relevance bonus keyed by track id, merging two
/// independent channels:
///
/// * **durable like-boost** — always-on. Every liked candidate earns
///   `+like_bonus`. Independent of `preference_enabled`, so a fresh
///   install with likes but the preference feature off still surfaces a
///   non-empty map (which keeps `presort_by_preference`'s `is_empty()`
///   short-circuit from firing).
/// * **decayed-affinity preference** (`β · affinity`) — only when the
///   feature is enabled.
///
/// Absent entries are an implicit `0.0`. Either lookup failing degrades to
/// "no bonus from that channel" rather than failing the request — scoring
/// is an enhancement, not a correctness requirement.
pub(super) async fn affinity_bonuses(
    rescore: &Rescore<'_>,
    candidate_ids: &[TrackId],
) -> HashMap<TrackId, f32> {
    let mut out: HashMap<TrackId, f32> = HashMap::new();

    // Always-on durable-like boost.
    match rescore
        .ratings
        .liked_bonus_many(rescore.user_id, candidate_ids, rescore.like_bonus)
        .await
    {
        Ok(map) => {
            for (id, bonus) in map {
                *out.entry(id).or_insert(0.0) += bonus;
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, "like lookup failed; recommending without like boost");
        }
    }

    // Always-on liked-album / liked-artist boost. A candidate belonging to
    // a liked album earns `album_bonus`; to a liked artist, `artist_bonus`;
    // these stack with each other and with a direct track like. Skipped
    // entirely when nothing is liked at those levels (the common case),
    // avoiding the metadata fetch.
    if !rescore.liked_albums.is_empty() || !rescore.liked_artists.is_empty() {
        match rescore.metadata.get_many(candidate_ids).await {
            Ok(meta) => {
                for (id, m) in &meta {
                    if let Some(album_id) = &m.album_id
                        && rescore.liked_albums.contains(album_id)
                    {
                        *out.entry(id.clone()).or_insert(0.0) += rescore.album_bonus;
                    }
                    if let Some(artist_id) = &m.artist_id
                        && rescore.liked_artists.contains(artist_id)
                    {
                        *out.entry(id.clone()).or_insert(0.0) += rescore.artist_bonus;
                    }
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "metadata lookup failed; recommending without album/artist boost");
            }
        }
    }

    // Gated decayed-affinity preference bonus.
    if let Some(p) = &rescore.pref {
        match p
            .store
            .affinity_many(p.user_id, candidate_ids, p.now_ms, p.params.half_life_ms)
            .await
        {
            Ok(map) => {
                for (id, aff) in map {
                    *out.entry(id).or_insert(0.0) +=
                        music_recommend::preference_bonus(aff, p.params.weight);
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "affinity lookup failed; recommending without preference bonus");
            }
        }
    }

    // Convert every channel from cosine units into the caller's score units
    // in one place — they are all tuned on the same scale, so they all take
    // the same factor. A no-op at the single-seed default of 1.0.
    if rescore.bonus_scale != 1.0 {
        for bonus in out.values_mut() {
            *bonus *= rescore.bonus_scale;
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_weight_total_sums_the_supplied_weights() {
        // The autoplay shape: anchor 3.0, user-picked 2.0, frontier tail.
        assert!((seed_weight_total(&[3.0, 2.0, 0.15, 0.08]) - 5.23).abs() < 1e-5);
    }

    #[test]
    fn seed_weight_total_counts_unweighted_seeds_as_one_each() {
        // No `seed_weights` in the request → every seed defaults to 1.0, so
        // the factor degrades to the seed count.
        assert!((seed_weight_total(&[1.0, 1.0, 1.0]) - 3.0).abs() < 1e-6);
    }

    #[test]
    fn seed_weight_total_is_one_for_a_single_unweighted_seed() {
        // The single-cosine case: scaling must be a no-op, matching /next.
        assert!((seed_weight_total(&[1.0]) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn seed_weight_total_floors_at_one() {
        // An all-zero-weight request scores every candidate 0.0; a 0.0
        // factor would zero the bonus too, dropping the only signal left.
        assert!((seed_weight_total(&[0.0, 0.0]) - 1.0).abs() < 1e-6);
        assert!((seed_weight_total(&[]) - 1.0).abs() < 1e-6);
        // Sub-unit frontier-only weights floor rather than shrink the bonus.
        assert!((seed_weight_total(&[0.15, 0.08]) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn seed_weight_total_ignores_non_finite_weights() {
        // Weights arrive over the wire; one NaN must not poison the factor
        // into NaN and silently blank every bonus.
        let total = seed_weight_total(&[3.0, f32::NAN, 2.0, f32::INFINITY]);
        assert!(total.is_finite(), "factor stayed finite");
        assert!((total - 5.0).abs() < 1e-6);
    }
}
