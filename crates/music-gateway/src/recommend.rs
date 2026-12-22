//! Recommend endpoints + ingest glue for the gateway.
//!
//! - `GET /v1/recommend/next?seed=<id>&n=<N>` — top-N similar tracks.
//!   Returns 404 if the seed isn't in the ANN. Caps `n` at MAX_N to
//!   keep responses bounded.
//! - `GET /v1/recommend/station?text=<q>&n=<N>` — natural-language
//!   playlist. Calls the embedder's text encoder once and queries
//!   the same ANN as `/next`. Returns 503 if the embedder isn't
//!   ready (degraded mode has no text fallback — there's no seed
//!   track to read tags from).
//! - `POST /v1/recommend/enqueue {track_ids: [...]}` — admin-style
//!   enqueue for the ingest queue. Idempotent on (track_id,
//!   model_version): duplicates collapse via the store's
//!   INSERT-OR-IGNORE.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use axum::{
    Json,
    extract::{Query, State, rejection::JsonRejection},
    http::StatusCode,
    response::IntoResponse,
};
use music_core::TrackId;
use music_recommend::aggregate::sample_indices;
use music_recommend::ingest::rebuild_ann_from_store;
use music_recommend::metadata::MetadataStore;
use music_recommend::provenance::{
    RecommendationItemRecord, RecommendationKind, RecommendationRecord,
};
use music_recommend::queue_filter::{
    DiversityMode, FilterDecision, QueueFilter, QueueFilterConfig,
};
use music_recommend::types::ModelVersion;
use music_recommend::{
    EmbeddingKey, EmbeddingStore, LeashCandidate, LeashParams, RatedKind, Whitening, ann::AnnIndex,
    default_k,
};
use rand::SeedableRng;
use rand::rngs::SmallRng;
use serde::{Deserialize, Serialize};

use crate::principal::AuthPrincipal;
use crate::state::{AppState, PreferenceParams};
use crate::whitening_text;

const MAX_N: usize = 100;
/// Hard cap on inputs to /v1/recommend/from-seeds. Refuse rather than
/// truncate — a client passing 10k seeds is buggy, not legitimate.
const MAX_SEEDS: usize = 200;
/// Hard cap on `exclude_track_ids`. Above this we 400 — same rationale.
const MAX_EXCLUDE: usize = 1000;
/// Hard cap on `queue_context.queue_track_ids`. A queue this long is
/// pathological — under any normal flow the upcoming queue is bounded
/// by `MIN_UPCOMING + history` (handful of items). 400 protects the
/// SQLite IN-clause and request payload.
const MAX_QUEUE: usize = 400;
/// Hard cap on `track_ids` to /v1/recommend/enqueue. Each id is a SQLite
/// write in a loop; an unbounded array lets an authenticated client flood
/// the ingest queue and stall normal ingest. A full-library re-embed is
/// driven by the ingest worker, not a single enqueue call.
const MAX_ENQUEUE_IDS: usize = 1000;
const DEFAULT_SAMPLE_SIZE: usize = 8;
const DEFAULT_PER_SEED_N: usize = 20;
const DEFAULT_TOP_N: usize = 20;
/// Buffer factor: when a queue_context is supplied we ask the ANN /
/// aggregator for `top_n × FILTER_BUFFER_FACTOR` candidates so the
/// post-filter walk has headroom for cap/dedup rejects without a
/// second round-trip. Mirrors the web client's old `FETCH_BUFFER =
/// MIN_UPCOMING × 4`.
const FILTER_BUFFER_FACTOR: usize = 4;

#[derive(Debug, Deserialize)]
pub struct RecommendNextQuery {
    pub seed: String,
    #[serde(default = "default_n")]
    pub n: usize,
}

fn default_n() -> usize {
    20
}

#[derive(Debug, Serialize)]
pub struct RecommendNextResponse {
    pub seed: String,
    pub model_version: Option<String>,
    pub degraded: bool,
    pub results: Vec<RecommendItem>,
}

#[derive(Debug, Serialize)]
pub struct RecommendItem {
    pub track_id: String,
    pub similarity: f32,
}

#[tracing::instrument(
    name = "recommend.next",
    skip_all,
    fields(
        seed = %q.seed,
        n = tracing::field::Empty,
        seed_source = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn next(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    Query(q): Query<RecommendNextQuery>,
) -> Result<Json<RecommendNextResponse>, (StatusCode, &'static str)> {
    if q.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    // All taste reads are scoped to the room's host user, so a guest gets
    // the host's personalised recs read-only (PR E).
    let room = principal.room_id();
    let n = q.n.min(MAX_N);
    tracing::Span::current().record("n", n);
    let seed_id = TrackId::from(q.seed.clone());
    let model_version = state.recommend_model_version().clone();

    let (seed_vector, source) = lookup_seed_vector(
        state.ann(),
        state.embedding_store(),
        &seed_id,
        &model_version,
    )
    .await;
    tracing::Span::current().record("seed_source", source);
    let Some(vector) = seed_vector else {
        return Err((StatusCode::NOT_FOUND, "seed not embedded"));
    };

    // `/next` is the raw acoustic top-K path (no MMR). We always over-fetch
    // and re-rank by `similarity + bonus` (durable-like boost, always-on,
    // plus the gated decayed-affinity preference), then truncate — so a
    // track the listener loves that sits just outside the raw top-N can be
    // pulled in. The bonus map is empty only when nothing in the pool is
    // liked *and* preference is off, in which case the stable sort is a
    // no-op and results are the plain acoustic top-N.
    //
    // The seed itself is always excluded; disliked tracks are hard-excluded
    // here too (always-on, independent of preference).
    let rescore = rescore_ctx(&state, room).await;
    let mut exclude: Vec<TrackId> = vec![seed_id.clone()];
    exclude.extend(disliked_exclusions(&state, room).await);
    // NB: the autoplay recency/serve-cooldown exclusion is deliberately NOT
    // applied here. `/next` is a one-shot "more like this seed" surface that
    // clients re-invoke on the same seed; suppressing everything it just
    // served would empty the pool. Anti-repetition lives on the autoplay
    // refill path (`from-seeds`) instead.
    let fetch_n = n.saturating_mul(MMR_POOL_BUFFER_FACTOR);
    let mut results = state
        .ann()
        .query_excluding(&vector, fetch_n, &exclude)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;

    let ids: Vec<TrackId> = results.iter().map(|r| r.track_id.clone()).collect();
    let bonuses = affinity_bonuses(&rescore, &ids).await;
    rescore_ann_by_preference(&mut results, &bonuses);
    results.truncate(n);
    tracing::Span::current().record("results", results.len());

    let prov_items = results
        .iter()
        .map(|r| {
            let bonus = bonuses.get(&r.track_id).copied().unwrap_or(0.0);
            RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity + bonus))
                .with_features(serde_json::json!({
                    "similarity": r.similarity,
                    "affinity_bonus": bonus,
                }))
        })
        .collect();
    record_provenance(
        &state,
        room,
        RecommendationKind::Next,
        None,
        Some(vec![q.seed.clone()]),
        None,
        serde_json::json!({ "n": n }),
        false,
        prov_items,
    )
    .await;

    Ok(Json(RecommendNextResponse {
        seed: q.seed,
        model_version: Some(model_version.as_str().to_string()),
        degraded: false,
        results: results
            .into_iter()
            .map(|r| RecommendItem {
                track_id: r.track_id.into_inner(),
                similarity: r.similarity,
            })
            .collect(),
    }))
}

/// Stable re-rank of raw ANN results by `similarity + preference bonus`,
/// descending. Used by the non-MMR `/next` path. The sort is stable, so
/// candidates that tie on the blended score keep their ANN
/// (similarity-descending) order — preference only reorders genuine
/// near-ties, never reshuffles the relevance backbone.
fn rescore_ann_by_preference(
    results: &mut [music_recommend::ann::AnnQueryResult],
    bonuses: &HashMap<TrackId, f32>,
) {
    results.sort_by(|a, b| {
        let blended = |r: &music_recommend::ann::AnnQueryResult| {
            r.similarity + bonuses.get(&r.track_id).copied().unwrap_or(0.0)
        };
        blended(b)
            .partial_cmp(&blended(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
}

// --- /v1/recommend/station -------------------------------------------
//
// "Give me a playlist for `sunny afternoon`." We embed the text on the
// hot path (single round-trip to the sidecar) and reuse the same
// content-ANN as /next.
//
// Length cap: the CLAP text encoder is happy with short prompts; long
// essays don't make better playlists. Refuse at 500 chars so a bad
// client can't push large bodies through.

const MAX_TEXT_LEN: usize = 500;

#[derive(Debug, Deserialize)]
pub struct RecommendStationQuery {
    pub text: String,
    #[serde(default = "default_n")]
    pub n: usize,
}

#[derive(Debug, Serialize)]
pub struct RecommendStationResponse {
    pub query: String,
    pub model_version: Option<String>,
    pub results: Vec<RecommendItem>,
}

#[tracing::instrument(
    name = "recommend.station",
    skip_all,
    fields(
        text_len = q.text.len(),
        n = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn station(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    Query(q): Query<RecommendStationQuery>,
) -> Result<Json<RecommendStationResponse>, (StatusCode, &'static str)> {
    // Dislike exclusions + provenance are scoped to the room's host user
    // (PR E); a guest reads the host's profile read-only.
    let room = principal.room_id();
    let trimmed = q.text.trim();
    if trimmed.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "text must not be empty"));
    }
    if trimmed.len() > MAX_TEXT_LEN {
        return Err((StatusCode::BAD_REQUEST, "text too long"));
    }
    if q.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    let n = q.n.min(MAX_N);
    tracing::Span::current().record("n", n);

    // Embedder must be reachable AND loaded. We could also accept a
    // probed-but-loading sidecar and let the embed call return 503,
    // but the explicit upfront check gives the client a clearer error.
    let Some(client) = state.embedder().client() else {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "embedder not configured"));
    };
    if !state.embedder().ready() {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "embedder not ready"));
    }

    let model_version = state.recommend_model_version().clone();
    let embed = client.embed_text(trimmed).await.map_err(|e| {
        tracing::warn!(error = %e, "recommend.station: embed_text failed");
        (StatusCode::BAD_GATEWAY, "embedder error")
    })?;

    // Text path: whiten via the cross-modal text mean so the query lands
    // in the same whitened space as the stored audio vectors. Falls back
    // to the audio transform (and to identity) when whitening / text_mean
    // aren't installed. Disliked tracks are hard-excluded (always-on).
    let exclude: Vec<TrackId> = disliked_exclusions(&state, room)
        .await
        .into_iter()
        .collect();
    let results = state
        .ann()
        .query_text(&embed.vector, n, &exclude)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;
    tracing::Span::current().record("results", results.len());

    let prov_items = results
        .iter()
        .map(|r| {
            RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity))
                .with_features(serde_json::json!({ "similarity": r.similarity }))
        })
        .collect();
    record_provenance(
        &state,
        room,
        RecommendationKind::Station,
        None,
        None,
        Some(trimmed.to_string()),
        serde_json::json!({ "n": n }),
        false,
        prov_items,
    )
    .await;

    Ok(Json(RecommendStationResponse {
        query: trimmed.to_string(),
        model_version: Some(model_version.as_str().to_string()),
        results: results
            .into_iter()
            .map(|r| RecommendItem {
                track_id: r.track_id.into_inner(),
                similarity: r.similarity,
            })
            .collect(),
    }))
}

#[derive(Debug, Deserialize)]
pub struct EnqueueRequest {
    pub track_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct EnqueueResponse {
    pub enqueued: u64,
}

pub async fn enqueue(
    State(state): State<AppState>,
    payload: Result<Json<EnqueueRequest>, JsonRejection>,
) -> impl IntoResponse {
    let Ok(Json(req)) = payload else {
        return (StatusCode::BAD_REQUEST, "invalid JSON body").into_response();
    };
    if req.track_ids.len() > MAX_ENQUEUE_IDS {
        return (StatusCode::BAD_REQUEST, "too many track_ids").into_response();
    }
    // Without a known model identity these rows would be stamped with the
    // unknown-model sentinel and never drain. Refuse rather than accrue
    // junk the operator has to find and delete later.
    if !state.recommend_writes_enabled() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "embedder unreachable at boot; model_version unknown — retry once it is up",
        )
            .into_response();
    }
    // Dedupe inside a single request. The store's INSERT OR IGNORE
    // handles cross-request idempotency on (track_id, model_version).
    let unique: HashSet<&str> = req.track_ids.iter().map(String::as_str).collect();
    let model_version = state.recommend_model_version().clone();
    let mut enqueued = 0u64;
    for id in unique {
        let key = EmbeddingKey::new(TrackId::from(id), model_version.clone());
        if state.embedding_store().enqueue(&key).await.is_ok() {
            enqueued += 1;
        }
    }
    // The "enqueued" count is the number of inserts attempted; the
    // store's idempotency means re-enqueueing an existing key isn't
    // an error but also doesn't bump the queue length. The test
    // suite asserts behaviour on `counts`, not on this scalar.
    (StatusCode::ACCEPTED, Json(EnqueueResponse { enqueued })).into_response()
}

// --- /v1/recommend/refit_whitening -----------------------------------
//
// Admin: refit the ABTT whitening transform from the current corpus,
// persist it, install it on the ANN, and rebuild the index so stored
// vectors are re-whitened. Use after a large batch of new embeddings, or
// to (re)enable whitening on a previously un-whitened index. The corpus
// mean drifts slowly, so this is occasional maintenance, not per-upsert.

#[derive(Debug, Serialize)]
pub struct RefitWhiteningResponse {
    pub model_version: String,
    pub n_samples: usize,
    pub k: usize,
    pub dim: usize,
    pub fitted_at_ms: i64,
    /// Whether the cross-modal text mean was fitted (requires the embedder
    /// to be reachable). False → text stations fall back to the audio mean.
    pub has_text_mean: bool,
    /// Fraction of each principal direction removed — the
    /// `[recommend] whitening_strength` applied to the new fit.
    pub strength: f32,
}

#[tracing::instrument(name = "recommend.refit_whitening", skip_all)]
pub async fn refit_whitening(
    State(state): State<AppState>,
) -> Result<Json<RefitWhiteningResponse>, (StatusCode, &'static str)> {
    // Serialise refits: a single permit means a second concurrent caller
    // gets a fast 429 instead of duplicating the whole-corpus fit and
    // racing on the persisted transform. The permit is held for the
    // duration of this handler (dropped on return).
    let _permit = state.refit_gate().try_acquire().map_err(|_| {
        (
            StatusCode::TOO_MANY_REQUESTS,
            "a whitening refit is already in progress",
        )
    })?;

    let model_version = state.recommend_model_version().clone();
    let corpus = state
        .embedding_store()
        .list_done_embeddings(&model_version)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "listing embeddings failed",
            )
        })?;
    if corpus.is_empty() {
        return Err((StatusCode::CONFLICT, "no embeddings to fit on"));
    }
    let n_samples = corpus.len();
    let vectors: Vec<Vec<f32>> = corpus.into_iter().map(|e| e.vector).collect();
    let dim = vectors[0].len();
    let k = default_k(dim);
    let mut whitening = Whitening::fit(&vectors, k)
        .and_then(|w| w.with_strength(state.whitening_strength()))
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "fitting whitening failed",
            )
        })?;

    // Cross-modal text mean (best-effort): center text station queries by
    // the text-modality mean so they don't collapse against audio. Needs
    // the embedder to embed a prompt corpus; on failure we keep the
    // audio-only transform rather than fail the refit.
    if let Some(client) = state.embedder().client() {
        match whitening_text::fit_text_mean(client, dim).await {
            Ok(text_mean) => match whitening.clone().with_text_mean(text_mean) {
                Ok(updated) => whitening = updated,
                Err(e) => tracing::warn!(error = %e, "refit: text mean dim mismatch; audio-only"),
            },
            Err(e) => tracing::warn!(error = %e, "refit: text-mean fit failed; audio-only"),
        }
    }

    let fitted_at_ms = now_unix_ms();
    state
        .whitening_store()
        .upsert(&model_version, &whitening, n_samples, fitted_at_ms)
        .await
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "persisting whitening failed",
            )
        })?;

    let resp = RefitWhiteningResponse {
        model_version: model_version.as_str().to_string(),
        n_samples,
        k: whitening.k(),
        dim,
        fitted_at_ms,
        has_text_mean: whitening.has_text_mean(),
        strength: whitening.strength(),
    };

    // Install the new transform, then rebuild the ANN so every stored
    // vector is re-whitened to match. Order matters: set_whitening first,
    // so rebuild_from applies the new transform.
    state
        .ann()
        .set_whitening(Some(Arc::new(whitening)))
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "installing whitening failed",
            )
        })?;
    rebuild_ann_from_store(state.embedding_store(), state.ann(), &model_version)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "rebuilding ANN failed"))?;
    // Best-effort persist; the periodic persister will catch it otherwise.
    let _ = state.ann().persist();

    tracing::info!(
        model = %model_version,
        n_samples,
        k = resp.k,
        "recommend: refit whitening + rebuilt ANN"
    );
    Ok(Json(resp))
}

fn now_unix_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Persist a served recommendation for future model training (see
/// `music_recommend::provenance`). Best-effort: a logging failure must
/// never fail the recommendation that the user is waiting on, so errors
/// are warned and swallowed. No-op when `log_provenance` is off.
///
/// Called inline after the final slate is decided. The write is a small
/// SQLite transaction (one parent row + ~20 item rows) on the WAL pool —
/// sub-millisecond at single-user scale, well inside the response budget.
// The arg list mirrors the `RecommendationRecord` fields one-to-one;
// bundling them into a struct just to satisfy the lint adds ceremony.
#[allow(clippy::too_many_arguments)]
async fn record_provenance(
    state: &AppState,
    user_id: i64,
    kind: RecommendationKind,
    session_id: Option<String>,
    seeds: Option<Vec<String>>,
    text_query: Option<String>,
    params: serde_json::Value,
    degraded: bool,
    items: Vec<RecommendationItemRecord>,
) {
    if !state.provenance_enabled() {
        return;
    }
    let record = RecommendationRecord {
        kind,
        session_id,
        model_version: state.recommend_model_version().as_str().to_string(),
        seeds,
        text_query,
        params,
        degraded,
        items,
    };
    if let Err(e) = state.recommendation_log().record(user_id, &record).await {
        tracing::warn!(error = %e, kind = kind.as_str(), "failed to log recommendation provenance");
    }
}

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
    fn config(&self) -> QueueFilterConfig {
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
    let rescore = rescore_ctx(&state, room).await.with_bonus_scale(bonus_scale);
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

// --- /v1/recommend/from-any ------------------------------------------
//
// First-indexed-wins single-seed fallback. The web client previously
// did this by looping over candidates and catching SeedNotEmbeddedError
// from each. Move the loop server-side so a 12-track album is one
// round-trip, not up to 12.

#[derive(Debug, Deserialize)]
pub struct FromAnyRequest {
    pub candidate_seeds: Vec<String>,
    #[serde(default = "default_n")]
    pub n: usize,
    /// See [`QueueContext`] — same semantics as in [`FromSeedsRequest`].
    #[serde(default)]
    pub queue_context: Option<QueueContext>,
    /// See `session_id` on [`FromSeedsRequest`].
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FromAnyResponse {
    pub seed_used: String,
    pub model_version: Option<String>,
    pub degraded: bool,
    pub results: Vec<RecommendItem>,
}

#[tracing::instrument(
    name = "recommend.from_any",
    skip_all,
    fields(
        candidates_total = tracing::field::Empty,
        candidates_tried = tracing::field::Empty,
        seed_used = tracing::field::Empty,
        requested_n = tracing::field::Empty,
        results = tracing::field::Empty,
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
#[allow(clippy::too_many_lines)] // First-wins loop + filter dispatch +
// provenance capture + serialization at the HTTP boundary; splitting
// obscures the request lifecycle.
pub async fn from_any(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    payload: Result<Json<FromAnyRequest>, JsonRejection>,
) -> Result<Json<FromAnyResponse>, (StatusCode, &'static str)> {
    let Json(req) = payload.map_err(|_| (StatusCode::BAD_REQUEST, "invalid JSON body"))?;
    // Taste reads scoped to the room's host user (PR E).
    let room = principal.room_id();

    if req.candidate_seeds.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "candidate_seeds must not be empty"));
    }
    if req.candidate_seeds.len() > MAX_SEEDS {
        return Err((StatusCode::BAD_REQUEST, "too many candidate_seeds"));
    }
    if req.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    if let Some(qc) = &req.queue_context
        && qc.queue_track_ids.len() > MAX_QUEUE
    {
        return Err((StatusCode::BAD_REQUEST, "too many queue_track_ids"));
    }
    let n = req.n.min(MAX_N);
    // Same buffer rationale as in from_seeds: ask the ANN for a wider
    // top-K so the post-filter walk has room.
    let internal_n = if req.queue_context.is_some() {
        n.saturating_mul(FILTER_BUFFER_FACTOR).min(MAX_N)
    } else {
        n
    };
    tracing::Span::current().record("candidates_total", req.candidate_seeds.len());

    let model_version = state.recommend_model_version().clone();

    // Build the ANN exclusion list once: the chosen seed *plus* any
    // queue ids the client gave us (minus now-playing) *plus* any
    // tracks downvoted in the current recommend-session. Snapshot
    // once — `query_excluding` takes a slice.
    let mut queue_excludes: Vec<TrackId> = match &req.queue_context {
        Some(qc) => qc
            .queue_track_ids
            .iter()
            .filter(|id| Some(id.as_str()) != qc.now_playing_track_id.as_deref())
            .map(|s| TrackId::from(s.as_str()))
            .collect(),
        None => Vec::new(),
    };
    if let Some(sid) = req.session_id.as_deref()
        && !sid.is_empty()
    {
        // Same best-effort policy as in from_seeds: a feedback lookup
        // failure must not surface to the user.
        if let Ok(downvoted) = state.feedback().downvoted_in_session(sid).await {
            queue_excludes.extend(downvoted);
        }
    }
    // Disliked tracks are hard-excluded (always-on, independent of preference).
    queue_excludes.extend(disliked_exclusions(&state, room).await);

    // Try candidates in order, return first one with an ANN entry. Mirrors
    // the TS `startStationFromAny` semantics exactly: first-wins.
    let mut tried = 0usize;
    for cand in &req.candidate_seeds {
        tried += 1;
        let seed_id = TrackId::from(cand.as_str());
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

        // Build the exclude slice for this query: seed + queue items.
        let mut excludes_for_query: Vec<TrackId> = Vec::with_capacity(queue_excludes.len() + 1);
        excludes_for_query.push(seed_id.clone());
        excludes_for_query.extend(queue_excludes.iter().cloned());

        let results = state
            .ann()
            .query_excluding(&vector, internal_n, &excludes_for_query)
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;

        let rescore = rescore_ctx(&state, room).await;
        let (filtered, filter_stats) = match &req.queue_context {
            Some(qc) => {
                apply_queue_filter_to_ann(
                    state.metadata_store(),
                    state.ann(),
                    qc,
                    results,
                    n,
                    &rescore,
                )
                .await
            }
            None => (results, FilterStats::default()),
        };

        tracing::Span::current().record("candidates_tried", tried);
        tracing::Span::current().record("seed_used", cand.as_str());
        tracing::Span::current().record("results", filtered.len());
        record_filter_stats(&filter_stats);
        let result_ids: Vec<&str> = filtered.iter().map(|r| r.track_id.as_str()).collect();
        record_call_summary(n, &result_ids, &filter_stats);

        let qc = req.queue_context.as_ref();
        let diversity_mode = qc.and_then(|c| c.diversity_mode.as_ref()).map(|m| match m {
            DiversityModeWire::HardCap => "hard_cap",
            DiversityModeWire::Mmr => "mmr",
            DiversityModeWire::Off => "off",
        });
        let prov_params = serde_json::json!({
            "requested_n": n,
            "candidates_total": req.candidate_seeds.len(),
            "seed_used": cand,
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
            .map(|r| {
                RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity))
                    .with_features(serde_json::json!({ "similarity": r.similarity }))
            })
            .collect();
        record_provenance(
            &state,
            room,
            RecommendationKind::FromAny,
            req.session_id.clone(),
            Some(req.candidate_seeds.clone()),
            None,
            prov_params,
            false,
            prov_items,
        )
        .await;

        return Ok(Json(FromAnyResponse {
            seed_used: cand.clone(),
            model_version: Some(model_version.as_str().to_string()),
            degraded: false,
            results: filtered
                .into_iter()
                .map(|r| RecommendItem {
                    track_id: r.track_id.into_inner(),
                    similarity: r.similarity,
                })
                .collect(),
        }));
    }

    tracing::Span::current().record("candidates_tried", tried);
    Err((StatusCode::NOT_FOUND, "no candidate seed is indexed"))
}

// --- /v1/recommend/similar_albums + similar_artists -----------------
//
// Both endpoints take a list of seed track ids (typically every track
// on the current album), fan out per-seed ANN queries, then aggregate
// hits by a metadata key — `album_id` for similar_albums, `artist_id`
// for similar_artists. Score per group is the sum of per-hit
// similarities; `supporting_tracks` is the count of distinct hits in
// that group. Same group-key for the seed set is stripped via the
// caller-supplied `exclude_*_ids` (the seed album/artist would
// otherwise dominate trivially — every seed is a member of its own
// group).

/// Caller-friendly default: a page wants enough cards for a row and a
/// table strip below it without paginating.
const DEFAULT_GROUPED_N: usize = 10;
/// Per-seed ANN top-K before grouping. Generous because the collapse
/// from track → album drops the cardinality by ~10× on a typical
/// catalogue.
const DEFAULT_GROUPED_PER_SEED_N: usize = 50;

#[derive(Clone, Copy)]
enum GroupBy {
    Album,
    Artist,
}

fn default_grouped_n() -> usize {
    DEFAULT_GROUPED_N
}

#[derive(Debug, Deserialize)]
pub struct SimilarAlbumsRequest {
    pub seed_track_ids: Vec<String>,
    /// Group ids to drop from the result — typically the seed album.
    #[serde(default)]
    pub exclude_album_ids: Vec<String>,
    #[serde(default = "default_grouped_n")]
    pub n: usize,
    /// Per-seed ANN top-K. Defaults to [`DEFAULT_GROUPED_PER_SEED_N`].
    pub per_seed_n: Option<usize>,
    /// Random sample over `seed_track_ids` (caps the ANN fan-out).
    /// Defaults to [`DEFAULT_SAMPLE_SIZE`].
    pub sample_size: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct SimilarAlbumItem {
    pub album_id: String,
    pub score: f32,
    pub supporting_tracks: usize,
}

#[derive(Debug, Serialize)]
pub struct SimilarAlbumsResponse {
    pub model_version: Option<String>,
    pub results: Vec<SimilarAlbumItem>,
    pub all_seeds_unindexed: bool,
}

#[derive(Debug, Deserialize)]
pub struct SimilarArtistsRequest {
    pub seed_track_ids: Vec<String>,
    #[serde(default)]
    pub exclude_artist_ids: Vec<String>,
    #[serde(default = "default_grouped_n")]
    pub n: usize,
    pub per_seed_n: Option<usize>,
    pub sample_size: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct SimilarArtistItem {
    pub artist_id: String,
    pub score: f32,
    pub supporting_tracks: usize,
}

#[derive(Debug, Serialize)]
pub struct SimilarArtistsResponse {
    pub model_version: Option<String>,
    pub results: Vec<SimilarArtistItem>,
    pub all_seeds_unindexed: bool,
}

#[derive(Debug)]
struct GroupedResult {
    key: String,
    score: f32,
    supporting_tracks: usize,
}

/// Shared core for the two endpoints. ANN fan-out → metadata lookup →
/// group + sum → top-N. Returns `(groups, all_seeds_unindexed)`. The
/// `bool` mirrors [`FromSeedsResponse::all_seeds_unindexed`] so the
/// frontend can distinguish "no neighbours yet" from "you haven't
/// finished indexing this album".
#[allow(clippy::too_many_lines)] // Validation + per-seed ANN fan-out +
// metadata grouping + provenance capture; one linear request lifecycle.
#[allow(clippy::too_many_arguments)] // +user_id for per-user taste scoping (PR E).
async fn group_similar_by(
    state: &AppState,
    user_id: i64,
    seed_track_ids: &[String],
    exclude_group_ids: &[String],
    per_seed_n: Option<usize>,
    sample_size: Option<usize>,
    n: usize,
    group_by: GroupBy,
) -> Result<(Vec<GroupedResult>, bool), (StatusCode, &'static str)> {
    if seed_track_ids.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "seed_track_ids must not be empty"));
    }
    if seed_track_ids.len() > MAX_SEEDS {
        return Err((StatusCode::BAD_REQUEST, "too many seed_track_ids"));
    }
    if n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }

    let n = n.min(MAX_N);
    let per_seed_n = per_seed_n
        .unwrap_or(DEFAULT_GROUPED_PER_SEED_N)
        .clamp(1, MAX_N);
    let sample_size = sample_size
        .unwrap_or(DEFAULT_SAMPLE_SIZE)
        .clamp(1, seed_track_ids.len());

    let model_version = state.recommend_model_version().clone();

    // Pick `sample_size` random seed indices. RNG is request-scoped —
    // no shared state, no Mutex contention.
    let mut rng = SmallRng::from_entropy();
    let sampled_indices = sample_indices(&mut rng, seed_track_ids.len(), sample_size);
    let sampled: Vec<&str> = sampled_indices
        .iter()
        .map(|&i| seed_track_ids[i].as_str())
        .collect();

    // Exclude every seed track (self-ranks at 1.0, would dominate its own
    // group) plus all disliked tracks (always-on; dupes in the slice are ok).
    let mut seed_excl_vec: Vec<TrackId> = seed_track_ids
        .iter()
        .map(|s| TrackId::from(s.as_str()))
        .collect();
    seed_excl_vec.extend(disliked_exclusions(state, user_id).await);

    let mut seeds_indexed = 0usize;
    let mut all_hits: Vec<music_recommend::ann::AnnQueryResult> = Vec::new();
    for seed_str in &sampled {
        let seed_id = TrackId::from(*seed_str);
        let (vec, _src) = lookup_seed_vector(
            state.ann(),
            state.embedding_store(),
            &seed_id,
            &model_version,
        )
        .await;
        let Some(vector) = vec else { continue };
        seeds_indexed += 1;
        match state
            .ann()
            .query_excluding(&vector, per_seed_n, &seed_excl_vec)
        {
            Ok(hits) => all_hits.extend(hits),
            Err(_) => return Err((StatusCode::INTERNAL_SERVER_ERROR, "ann query failed")),
        }
    }

    let prov_kind = match group_by {
        GroupBy::Album => RecommendationKind::SimilarAlbums,
        GroupBy::Artist => RecommendationKind::SimilarArtists,
    };
    let prov_params = serde_json::json!({
        "requested_n": n,
        "per_seed_n": per_seed_n,
        "sample_size": sample_size,
        "seeds_total": seed_track_ids.len(),
    });

    if seeds_indexed == 0 {
        record_provenance(
            state,
            user_id,
            prov_kind,
            None,
            Some(seed_track_ids.to_vec()),
            None,
            prov_params,
            true,
            vec![],
        )
        .await;
        return Ok((Vec::new(), true));
    }

    // Bulk metadata fetch for the unique candidates.
    let hit_ids: Vec<TrackId> = all_hits
        .iter()
        .map(|h| h.track_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let metadata = state
        .metadata_store()
        .get_many(&hit_ids)
        .await
        .unwrap_or_default();

    // Aggregate. `groups: key → (sum_score, set_of_contributing_tracks)`.
    let exclude_set: HashSet<&str> = exclude_group_ids.iter().map(String::as_str).collect();
    let mut groups: HashMap<String, (f32, HashSet<TrackId>)> = HashMap::new();
    for hit in &all_hits {
        let Some(m) = metadata.get(&hit.track_id) else {
            continue;
        };
        let key = match group_by {
            GroupBy::Album => m.album_id.as_deref(),
            GroupBy::Artist => m.artist_id.as_deref(),
        };
        let Some(key) = key else { continue };
        if exclude_set.contains(key) {
            continue;
        }
        let entry = groups
            .entry(key.to_string())
            .or_insert((0.0, HashSet::new()));
        entry.0 += hit.similarity;
        entry.1.insert(hit.track_id.clone());
    }

    let mut results: Vec<GroupedResult> = groups
        .into_iter()
        .map(|(key, (score, supporters))| GroupedResult {
            key,
            score,
            supporting_tracks: supporters.len(),
        })
        .collect();
    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    results.truncate(n);

    let prov_items = results
        .iter()
        .map(|r| {
            RecommendationItemRecord::new(r.key.as_str(), Some(r.score)).with_features(
                serde_json::json!({ "score": r.score, "supporting_tracks": r.supporting_tracks }),
            )
        })
        .collect();
    record_provenance(
        state,
        user_id,
        prov_kind,
        None,
        Some(seed_track_ids.to_vec()),
        None,
        prov_params,
        false,
        prov_items,
    )
    .await;

    Ok((results, false))
}

#[tracing::instrument(
    name = "recommend.similar_albums",
    skip_all,
    fields(
        seeds_total = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn similar_albums(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    payload: Result<Json<SimilarAlbumsRequest>, JsonRejection>,
) -> Result<Json<SimilarAlbumsResponse>, (StatusCode, &'static str)> {
    let Json(req) = payload.map_err(|_| (StatusCode::BAD_REQUEST, "invalid JSON body"))?;
    tracing::Span::current().record("seeds_total", req.seed_track_ids.len());

    let (grouped, all_unindexed) = group_similar_by(
        &state,
        principal.room_id(),
        &req.seed_track_ids,
        &req.exclude_album_ids,
        req.per_seed_n,
        req.sample_size,
        req.n,
        GroupBy::Album,
    )
    .await?;

    let model_version = state.recommend_model_version().clone();
    let results: Vec<SimilarAlbumItem> = grouped
        .into_iter()
        .map(|g| SimilarAlbumItem {
            album_id: g.key,
            score: g.score,
            supporting_tracks: g.supporting_tracks,
        })
        .collect();
    tracing::Span::current().record("results", results.len());

    Ok(Json(SimilarAlbumsResponse {
        model_version: Some(model_version.as_str().to_string()),
        results,
        all_seeds_unindexed: all_unindexed,
    }))
}

#[tracing::instrument(
    name = "recommend.similar_artists",
    skip_all,
    fields(
        seeds_total = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn similar_artists(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    payload: Result<Json<SimilarArtistsRequest>, JsonRejection>,
) -> Result<Json<SimilarArtistsResponse>, (StatusCode, &'static str)> {
    let Json(req) = payload.map_err(|_| (StatusCode::BAD_REQUEST, "invalid JSON body"))?;
    tracing::Span::current().record("seeds_total", req.seed_track_ids.len());

    let (grouped, all_unindexed) = group_similar_by(
        &state,
        principal.room_id(),
        &req.seed_track_ids,
        &req.exclude_artist_ids,
        req.per_seed_n,
        req.sample_size,
        req.n,
        GroupBy::Artist,
    )
    .await?;

    let model_version = state.recommend_model_version().clone();
    let results: Vec<SimilarArtistItem> = grouped
        .into_iter()
        .map(|g| SimilarArtistItem {
            artist_id: g.key,
            score: g.score,
            supporting_tracks: g.supporting_tracks,
        })
        .collect();
    tracing::Span::current().record("results", results.len());

    Ok(Json(SimilarArtistsResponse {
        model_version: Some(model_version.as_str().to_string()),
        results,
        all_seeds_unindexed: all_unindexed,
    }))
}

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

    fn record_admit(&mut self, sim: f32) {
        self.admitted_sims.push(sim);
    }

    fn record_drop(&mut self, decision: FilterDecision, sim: f32) {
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
fn record_call_summary(requested_n: usize, result_track_ids: &[&str], stats: &FilterStats) {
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
fn record_filter_stats(stats: &FilterStats) {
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
const MMR_POOL_BUFFER_FACTOR: usize = 2;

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
struct Rescore<'a> {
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
    fn with_bonus_scale(mut self, scale: f32) -> Self {
        self.bonus_scale = scale;
        self
    }
}

/// Build the per-request rescoring context. The like boost is always
/// present (explicit ratings apply regardless of `preference_enabled`);
/// only the decayed-affinity preference half is config-gated. The liked
/// album/artist sets are read once here; a lookup failure degrades to an
/// empty set (no album/artist boost this round) rather than failing.
async fn rescore_ctx(state: &AppState, user_id: i64) -> Rescore<'_> {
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
fn seed_weight_total(weights: &[f32]) -> f32 {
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
async fn disliked_exclusions(state: &AppState, user_id: i64) -> HashSet<TrackId> {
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
async fn recency_exclusions(state: &AppState, user_id: i64) -> HashSet<TrackId> {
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
async fn affinity_bonuses(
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
fn apply_anchor_leash(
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
fn apply_exploration(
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
async fn apply_queue_filter_to_aggregate(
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
async fn apply_queue_filter_to_ann(
    metadata_store: &MetadataStore,
    ann: &AnnIndex,
    qc: &QueueContext,
    candidates: Vec<music_recommend::ann::AnnQueryResult>,
    top_n: usize,
    rescore: &Rescore<'_>,
) -> (Vec<music_recommend::ann::AnnQueryResult>, FilterStats) {
    apply_queue_filter_generic(metadata_store, ann, qc, candidates, top_n, rescore).await
}

/// Look up the seed's embedding. The ANN owns query-time state, so we
/// hit it first — that's the cheap path and avoids a SQLite read on
/// every recommend call. SQLite is the durable fallback in case the
/// ANN is mid-rebuild.
///
/// Returns `(vector, source)` where `source` is one of `"ann"`,
/// `"sqlite"`, or `"missing"` — recorded as a span field so
/// /diagnostics can show fallback rate at a glance.
async fn lookup_seed_vector(
    ann: &AnnIndex,
    store: &EmbeddingStore,
    seed: &TrackId,
    model_version: &ModelVersion,
) -> (Option<Vec<f32>>, &'static str) {
    // When whitening is active the ANN holds *whitened* vectors; feeding
    // one back into `query` (which whitens) would double-apply. So pull the
    // *raw* row from SQLite and let `query` whiten it exactly once. With
    // whitening off, the ANN vector is identical to the raw row, and the
    // in-memory fast path saves a SQLite hop.
    if !ann.has_whitening()
        && let Ok(Some(v)) = ann.get_vector(seed)
    {
        return (Some(v), "ann");
    }
    let key = EmbeddingKey::new(seed.clone(), model_version.clone());
    match store.get(&key).await.ok().flatten() {
        Some(emb) => (Some(emb.vector), "sqlite"),
        None => (None, "missing"),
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
