//! Ingest enqueue and whitening refit.

use std::collections::HashSet;
use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use music_core::TrackId;
use music_recommend::ingest::rebuild_ann_from_store;
use music_recommend::{EmbeddingKey, Whitening, default_k};
use serde::{Deserialize, Serialize};

use super::MAX_ENQUEUE_IDS;
use super::provenance::now_unix_ms;
use crate::state::AppState;
use crate::whitening_text;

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
