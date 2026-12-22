//! `POST /v1/recommend/from-seeds`: multi-seed stations.

use std::collections::HashSet;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use music_core::TrackId;
use music_recommend::LeashParams;
use music_recommend::aggregate::sample_indices;
use music_recommend::provenance::{RecommendationItemRecord, RecommendationKind};
use music_recommend::queue_filter::{DiversityMode, QueueFilterConfig};
use rand::SeedableRng;
use rand::rngs::SmallRng;
use serde::{Deserialize, Serialize};

use super::filter_stats::{FilterStats, record_call_summary, record_filter_stats};
use super::preference::{disliked_exclusions, recency_exclusions, rescore_ctx, seed_weight_total};
use super::provenance::record_provenance;
use super::seed::lookup_seed_vector;
use super::slate::{apply_anchor_leash, apply_exploration, apply_queue_filter_to_aggregate};
use super::{
    DEFAULT_PER_SEED_N, DEFAULT_SAMPLE_SIZE, DEFAULT_TOP_N, FILTER_BUFFER_FACTOR, MAX_EXCLUDE,
    MAX_N, MAX_QUEUE, MAX_SEEDS, RecommendItem,
};
use crate::principal::AuthPrincipal;
use crate::state::AppState;

// --- /v1/recommend/from-seeds ----------------------------------------
//
// Multi-seed station: client hands us a set of track ids (typically a
// playlist's tracks), we sample, fan out per-seed ANN queries, and
// fold them with Σ-similarity scoring. Replaces the per-seed fan-out
// the web client used to do by hand.

#[derive(Debug, Deserialize)]
pub struct FromSeedsRequest {
    pub seeds: Vec<String>,
    /// Optional per-seed weights for Σ-similarity aggregation. When
    /// supplied, the array length MUST match `seeds.len()` (400 on
    /// mismatch). Each seed's per-hit similarity is scaled by its
    /// weight before being folded into the per-track score. Use this
    /// to bias toward an anchored track (weight 3) over user-picked
    /// items (weight 2) over scrobbles (weight 1). Negative values
    /// clamp to 0 server-side; zero-weight seeds contribute nothing.
    #[serde(default)]
    pub seed_weights: Option<Vec<f32>>,
    /// Per-seed top-K from the ANN. Defaults to 20.
    pub per_seed_n: Option<usize>,
    /// Max seeds to actually query (random sample). Defaults to 8.
    pub sample_size: Option<usize>,
    /// Final cap on aggregated results. Defaults to 20, capped at MAX_N.
    pub top_n: Option<usize>,
    /// Extra ids to drop from results (already-added tracks, dismissed).
    /// The seed set is excluded automatically — don't repeat it here.
    #[serde(default)]
    pub exclude_track_ids: Vec<String>,
    /// Optional queue snapshot to apply diversity filtering against.
    /// When `Some`, the server applies the per-artist cap and title
    /// dedup defined by the queue + the candidate's metadata; when
    /// `None`, results pass through unfiltered (legacy behaviour).
    #[serde(default)]
    pub queue_context: Option<QueueContext>,
    /// Recommend-session id. When supplied, tracks downvoted within
    /// this session are added to the exclusion set so the user
    /// doesn't see them again for the rest of the same session.
    /// Downvotes in *other* sessions are not consulted — the user
    /// might have been in a different mood.
    #[serde(default)]
    pub session_id: Option<String>,
    /// Anchor-leash references. When non-empty, every aggregated candidate is
    /// demoted by `λ·max(0, τ − sim(candidate, nearest anchor))²` (whitened
    /// cosine) before the final top-N walk — keeping a *travelling* autoplay
    /// station (one that re-seeds from its own recent output) within a soft
    /// boundary of the user's anchored tracks. These ids are normally a
    /// subset of `seeds` (the high-weight, user-picked seeds); the
    /// low-weight recency frontier is deliberately *not* listed here so it
    /// steers direction without widening the leash. Empty / absent ⇒ no leash
    /// (legacy behaviour). Capped at `MAX_SEEDS`.
    #[serde(default)]
    pub anchor_track_ids: Vec<String>,
    /// Per-request override for the leash radius `τ`. `None` ⇒ the
    /// `[recommend] leash_tau` server default. Ignored when
    /// `anchor_track_ids` is empty.
    #[serde(default)]
    pub leash_tau: Option<f32>,
    /// Per-request override for the leash strength `λ`. `None` ⇒ the
    /// `[recommend] leash_lambda` server default. `<= 0` disables the leash.
    #[serde(default)]
    pub leash_lambda: Option<f32>,
}

/// Client-supplied queue snapshot for diversity filtering. Sent on
/// every refill — small (a few dozen ids × ~36 bytes) compared to
/// what's already on the wire for a recommend response.
///
/// The `now_playing_track_id` *counts* toward artist/title state but
/// is not itself excluded from results; everything else in
/// `queue_track_ids` is both counted and excluded.
#[derive(Debug, Default, Deserialize)]
pub struct QueueContext {
    #[serde(default)]
    pub queue_track_ids: Vec<String>,
    #[serde(default)]
    pub now_playing_track_id: Option<String>,
    /// `None` ⇒ server default (currently 0 = disabled). `Some(0)`
    /// also disables; non-zero values enable the legacy hard cap as
    /// an emergency knob alongside the soft penalty.
    #[serde(default)]
    pub max_per_artist: Option<u32>,
    /// `None` ⇒ default true.
    #[serde(default)]
    pub dedup_titles: Option<bool>,
    /// Selection algorithm. `None` ⇒ default (`hard_cap`). Accepted
    /// values match [`DiversityMode`] in lower-snake-case form.
    /// Marker is the `Option` itself, not the inner enum's `Default`,
    /// so a future redefinition of the default doesn't silently
    /// migrate old clients off the existing behaviour.
    #[serde(default)]
    pub diversity_mode: Option<DiversityModeWire>,
    /// MMR λ in [0, 1]. Only consulted when `diversity_mode == "mmr"`.
    /// Out-of-range values are clamped server-side rather than rejected.
    #[serde(default)]
    pub mmr_lambda: Option<f32>,
    /// Soft same-artist penalty `μ` applied to the MMR score. `None`
    /// ⇒ server default (currently 0.15). Negative values are clamped
    /// to 0 server-side. Only consulted when `diversity_mode == "mmr"`.
    #[serde(default)]
    pub artist_penalty_weight: Option<f32>,
}

/// Wire-format mirror of [`DiversityMode`]. Lives in the HTTP layer so
/// the recommend crate doesn't take a serde dependency for a single
/// enum.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DiversityModeWire {
    #[default]
    HardCap,
    Mmr,
    Off,
}

impl From<DiversityModeWire> for DiversityMode {
    fn from(w: DiversityModeWire) -> Self {
        match w {
            DiversityModeWire::HardCap => DiversityMode::HardCap,
            DiversityModeWire::Mmr => DiversityMode::Mmr,
            DiversityModeWire::Off => DiversityMode::Off,
        }
    }
}

impl QueueContext {
    pub(super) fn config(&self) -> QueueFilterConfig {
        let defaults = QueueFilterConfig::default();
        QueueFilterConfig {
            diversity_mode: self
                .diversity_mode
                .map_or(defaults.diversity_mode, Into::into),
            mmr_lambda: self.mmr_lambda.unwrap_or(defaults.mmr_lambda),
            artist_penalty_weight: self
                .artist_penalty_weight
                .unwrap_or(defaults.artist_penalty_weight),
            max_per_artist: self.max_per_artist.unwrap_or(defaults.max_per_artist),
            dedup_titles: self.dedup_titles.unwrap_or(defaults.dedup_titles),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct FromSeedsResponse {
    pub model_version: Option<String>,
    pub degraded: bool,
    pub results: Vec<RecommendItem>,
    /// `true` when *every* sampled seed was unindexed. Lets the UI
    /// distinguish "playlist hasn't been embedded yet" from "we just
    /// don't have anything more to suggest." Mirrors the field of the
    /// same name in the web client's old `PlaylistSuggestionResult`.
    pub all_seeds_unindexed: bool,
}

#[tracing::instrument(
    name = "recommend.from_seeds",
    skip_all,
    fields(
        seeds_total = tracing::field::Empty,
        seeds_sampled = tracing::field::Empty,
        seeds_indexed = tracing::field::Empty,
        requested_n = tracing::field::Empty,
        results = tracing::field::Empty,
        leash_anchors = tracing::field::Empty,
        leash_measured = tracing::field::Empty,
        leash_demoted = tracing::field::Empty,
        leash_min_sim = tracing::field::Empty,
        leash_max_sim = tracing::field::Empty,
        shortfall_reason = tracing::field::Empty,
        result_track_ids_json = tracing::field::Empty,
        filter_capped = tracing::field::Empty,
        filter_dropped_artist = tracing::field::Empty,
        filter_dropped_dedup = tracing::field::Empty,
        filter_dropped_max_sim = tracing::field::Empty,
        filter_admitted_min_sim = tracing::field::Empty,
        filter_admitted_max_sim = tracing::field::Empty,
        filter_sim_gap = tracing::field::Empty,
        filter_admitted_sims_json = tracing::field::Empty,
        filter_dropped_sims_json = tracing::field::Empty,
    ),
)]
#[allow(clippy::too_many_lines)] // Validation + ANN fan-out + filter
// dispatch + serialization are tightly
// coupled at the HTTP boundary and
// splitting them obscures the request
// lifecycle.
pub async fn from_seeds(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    payload: Result<Json<FromSeedsRequest>, JsonRejection>,
) -> Result<Json<FromSeedsResponse>, (StatusCode, &'static str)> {
    let Json(req) = payload.map_err(|_| (StatusCode::BAD_REQUEST, "invalid JSON body"))?;
    // Taste reads scoped to the room's host user (PR E).
    let room = principal.room_id();

    if req.seeds.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "seeds must not be empty"));
    }
    if req.seeds.len() > MAX_SEEDS {
        return Err((StatusCode::BAD_REQUEST, "too many seeds"));
    }
    if let Some(w) = &req.seed_weights
        && w.len() != req.seeds.len()
    {
        return Err((
            StatusCode::BAD_REQUEST,
            "seed_weights length must match seeds length",
        ));
    }
    if req.exclude_track_ids.len() > MAX_EXCLUDE {
        return Err((StatusCode::BAD_REQUEST, "too many exclude_track_ids"));
    }
    if req.anchor_track_ids.len() > MAX_SEEDS {
        return Err((StatusCode::BAD_REQUEST, "too many anchor_track_ids"));
    }
    if let Some(qc) = &req.queue_context
        && qc.queue_track_ids.len() > MAX_QUEUE
    {
        return Err((StatusCode::BAD_REQUEST, "too many queue_track_ids"));
    }

    let per_seed_n = req.per_seed_n.unwrap_or(DEFAULT_PER_SEED_N).clamp(1, MAX_N);
    let sample_size = req
        .sample_size
        .unwrap_or(DEFAULT_SAMPLE_SIZE)
        .clamp(1, req.seeds.len());
    let top_n = req.top_n.unwrap_or(DEFAULT_TOP_N).clamp(1, MAX_N);
    // When a queue_context is present, ask the aggregator for more
    // than top_n so the post-filter walk has spare candidates to skip
    // past. Capped at MAX_N so we never blow the response.
    let internal_top_n = if req.queue_context.is_some() {
        top_n.saturating_mul(FILTER_BUFFER_FACTOR).min(MAX_N)
    } else {
        top_n
    };

    tracing::Span::current().record("seeds_total", req.seeds.len());
    tracing::Span::current().record("seeds_sampled", sample_size);

    let model_version = state.recommend_model_version().clone();

    // Pick `sample_size` random seed indices. RNG is request-scoped —
    // no shared state, no Mutex contention. Indices are kept around so
    // we can pull the matching weight for each sampled seed when the
    // request supplied a `seed_weights` array.
    let mut rng = SmallRng::from_entropy();
    let sampled_indices = sample_indices(&mut rng, req.seeds.len(), sample_size);
    let sampled: Vec<&str> = sampled_indices
        .iter()
        .map(|&i| req.seeds[i].as_str())
        .collect();
    let sampled_weights: Vec<f32> = match &req.seed_weights {
        Some(w) => sampled_indices.iter().map(|&i| w[i]).collect(),
        None => vec![1.0; sampled.len()],
    };

    // Build the seed exclusion set up front so it covers BOTH the
    // sampled and the unsampled seeds — a track that's a non-sampled
    // playlist member shouldn't surface as a recommendation either.
    // Queue ids also flow into the same set so the aggregator never
    // even surfaces them; the QueueFilter then enforces the artist
    // cap + title dedup on what survives.
    let mut exclude: HashSet<TrackId> = req
        .seeds
        .iter()
        .map(|s| TrackId::from(s.as_str()))
        .collect();
    for id in &req.exclude_track_ids {
        exclude.insert(TrackId::from(id.as_str()));
    }
    if let Some(qc) = &req.queue_context {
        for id in &qc.queue_track_ids {
            // The now-playing track is *not* excluded — it counts toward
            // the artist cap (built later) but might surface as its own
            // close neighbour without being a problem.
            if Some(id.as_str()) != qc.now_playing_track_id.as_deref() {
                exclude.insert(TrackId::from(id.as_str()));
            }
        }
    }
    // Per-session downvote exclusion: tracks the user thumbs-downed in
    // *this* session don't get re-recommended. Fetched once per
    // request; SQLite handles it in microseconds for any realistic
    // downvote count.
    if let Some(sid) = req.session_id.as_deref()
        && !sid.is_empty()
    {
        // A feedback lookup failure shouldn't fail the recommend request —
        // surface fewer "fresh" candidates rather than nothing. The user's
        // vote is durably stored; the exclusion just doesn't apply this round.
        if let Ok(downvoted) = state.feedback().downvoted_in_session(sid).await {
            for id in downvoted {
                exclude.insert(id);
            }
        }
    }
    // Disliked tracks are hard-excluded from all candidate generation
    // (always-on, independent of preference).
    exclude.extend(disliked_exclusions(&state, room).await);
    // Recently-played + recently-served suppression. The client already sends
    // the *visible* queue (a handful of ids) in `queue_context`; this adds the
    // tracks that scrolled off it — the real fix for the same song reappearing
    // every few minutes. `recency_count` is recorded in provenance below.
    let recency_excluded = recency_exclusions(&state, room).await;
    let recency_count = recency_excluded.len();
    exclude.extend(recency_excluded);

    // Per-seed ANN queries. Each seed lookup is short and CPU-bound,
    // and the ANN takes its own internal RwLock; running these in
    // parallel via tokio tasks would not help. Sequential is simpler
    // and the cost is sample_size × ann.query (~100 µs at N=5000).
    //
    // `weights_for_results` is built alongside `per_seed_results` so
    // the two slices align by position — a seed that isn't indexed
    // drops out of *both* lists at the same index.
    let mut per_seed_results: Vec<Vec<music_recommend::ann::AnnQueryResult>> =
        Vec::with_capacity(sampled.len());
    let mut weights_for_results: Vec<f32> = Vec::with_capacity(sampled.len());
    let mut seeds_indexed = 0usize;
    for (idx, seed_str) in sampled.iter().enumerate() {
        let seed_id = TrackId::from(*seed_str);
        let (vec, _src) = lookup_seed_vector(
            state.ann(),
            state.embedding_store(),
            &seed_id,
            &model_version,
        )
        .await;
        let Some(vector) = vec else {
            continue;
        };
        seeds_indexed += 1;
        match state.ann().query(&vector, per_seed_n) {
            Ok(hits) => {
                per_seed_results.push(hits);
                weights_for_results.push(sampled_weights[idx]);
            }
            Err(_) => return Err((StatusCode::INTERNAL_SERVER_ERROR, "ann query failed")),
        }
    }
    tracing::Span::current().record("seeds_indexed", seeds_indexed);

    let mut aggregated = music_recommend::aggregate::aggregate_seed_results_weighted(
        &per_seed_results,
        &weights_for_results,
        &exclude,
        internal_top_n,
    );

    // Anchor leash: demote candidates that stray past `τ` from their nearest
    // anchor, so a station that re-seeds from its own recent output travels
    // smoothly outward instead of wandering off. Adjusts the Σ-similarity
    // scores in place, then re-sorts. No-op when no anchors are supplied or
    // none resolve to an embedded vector (degrades to the legacy ranking).
    let leash_params = LeashParams {
        tau: req.leash_tau.unwrap_or(state.leash_params().tau),
        lambda: req.leash_lambda.unwrap_or(state.leash_params().lambda),
    };
    apply_anchor_leash(
        &mut aggregated,
        state.ann(),
        &req.anchor_track_ids,
        leash_params,
    );

    // Exploration: sample the final pick from softmax(score/T) instead of a
    // deterministic argmax (Gumbel-max), so a travelling station stops
    // re-picking the identical neighbour every refill. Reuses the
    // request-scoped RNG. Applied *after* the leash so out-of-boundary
    // candidates (heavily penalised) stay demoted — only the relevant head is
    // reshuffled. No-op when `explore_temperature <= 0`.
    let explore_temperature = state.explore_temperature();
    apply_exploration(&mut aggregated, &mut rng, explore_temperature);

    // Bonuses are cosine-scale; this path's score is Σ wᵢ·simᵢ. Convert.
    let bonus_scale = seed_weight_total(&weights_for_results);
    let rescore = rescore_ctx(&state, room)
        .await
        .with_bonus_scale(bonus_scale);
    let (filtered, filter_stats) = match &req.queue_context {
        Some(qc) => {
            apply_queue_filter_to_aggregate(
                state.metadata_store(),
                state.ann(),
                qc,
                aggregated,
                top_n,
                &rescore,
            )
            .await
        }
        None => (aggregated, FilterStats::default()),
    };
    tracing::Span::current().record("results", filtered.len());
    record_filter_stats(&filter_stats);
    let result_ids: Vec<&str> = filtered.iter().map(|a| a.track_id.as_str()).collect();
    record_call_summary(top_n, &result_ids, &filter_stats);

    let qc = req.queue_context.as_ref();
    let diversity_mode = qc.and_then(|c| c.diversity_mode.as_ref()).map(|m| match m {
        DiversityModeWire::HardCap => "hard_cap",
        DiversityModeWire::Mmr => "mmr",
        DiversityModeWire::Off => "off",
    });
    let prov_params = serde_json::json!({
        "requested_n": top_n,
        "per_seed_n": per_seed_n,
        "sample_size": sample_size,
        "seeds_total": req.seeds.len(),
        "exclude_count": req.exclude_track_ids.len(),
        "recency_excluded": recency_count,
        "explore_temperature": explore_temperature,
        // Without the scale, a logged bonus can't be read against a logged
        // score — they'd be in different units.
        "preference": {
            "enabled": state.preference_params().is_some(),
            "bonus_scale": bonus_scale,
        },
        "leash": {
            "tau": leash_params.tau,
            "lambda": leash_params.lambda,
            "anchors": req.anchor_track_ids.len(),
            "active": !req.anchor_track_ids.is_empty() && leash_params.lambda > 0.0,
        },
        "diversity": {
            "mode": diversity_mode,
            "mmr_lambda": qc.and_then(|c| c.mmr_lambda),
            "artist_penalty_weight": qc.and_then(|c| c.artist_penalty_weight),
            "max_per_artist": qc.and_then(|c| c.max_per_artist),
            "queue_len": qc.map(|c| c.queue_track_ids.len()),
        },
    });
    let prov_items = filtered
        .iter()
        .map(|a| {
            RecommendationItemRecord::new(a.track_id.as_str(), Some(a.score))
                .with_features(serde_json::json!({ "score": a.score, "seed_hits": a.seed_hits }))
        })
        .collect();
    record_provenance(
        &state,
        room,
        RecommendationKind::FromSeeds,
        req.session_id.clone(),
        Some(req.seeds.clone()),
        None,
        prov_params,
        seeds_indexed == 0,
        prov_items,
    )
    .await;

    Ok(Json(FromSeedsResponse {
        model_version: Some(model_version.as_str().to_string()),
        degraded: false,
        results: filtered
            .into_iter()
            .map(|a| RecommendItem {
                track_id: a.track_id.into_inner(),
                similarity: a.score,
            })
            .collect(),
        all_seeds_unindexed: seeds_indexed == 0,
    }))
}
