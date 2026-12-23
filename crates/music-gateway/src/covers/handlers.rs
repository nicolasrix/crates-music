//! `/v1/admin/covers` — what the lookup did, and the person's say in it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::store::{CoverStore, ImageSize};
use crate::state::AppState;

fn internal(e: &sqlx::Error) -> StatusCode {
    tracing::error!(error = %e, "covers: database error");
    StatusCode::INTERNAL_SERVER_ERROR
}

/// 404 while the feature is off, like the lyrics routes.
fn store(state: &AppState) -> Result<&CoverStore, StatusCode> {
    state.covers().ok_or(StatusCode::NOT_FOUND)
}

/// Unlike the other routes this answers when the feature is off, so the page
/// can say so.
pub async fn list(State(state): State<AppState>) -> Result<Response, StatusCode> {
    let Some(store) = state.covers() else {
        return Ok(Json(json!({ "enabled": false, "counts": {}, "covers": [] })).into_response());
    };
    let counts = store.counts().await.map_err(|e| internal(&e))?;
    let covers = store.with_replacement().await.map_err(|e| internal(&e))?;
    Ok(Json(json!({ "enabled": true, "counts": counts, "covers": covers })).into_response())
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    Current,
    New,
}

/// One side of the comparison, at full size.
pub async fn image(
    State(state): State<AppState>,
    Path((album_id, which)): Path<(String, Which)>,
) -> Result<Response, StatusCode> {
    let store = store(&state)?;
    let body = match which {
        Which::New => store
            .image(&album_id, ImageSize::Full)
            .await
            .map_err(|e| internal(&e))?
            .ok_or(StatusCode::NOT_FOUND)?,
        Which::Current => {
            let row = store
                .get(&album_id)
                .await
                .map_err(|e| internal(&e))?
                .ok_or(StatusCode::NOT_FOUND)?;
            crate::proxy::original_cover(&state, &row.cover_art_id)
                .await
                .ok_or(StatusCode::BAD_GATEWAY)?
                .to_vec()
        }
    };
    let content_type = crate::proxy::guess_image_content_type(&body);
    Ok((
        [(CONTENT_TYPE, content_type), (CACHE_CONTROL, "private, max-age=300".parse().expect("static"))],
        body,
    )
        .into_response())
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    New,
    Current,
}

#[derive(Debug, Deserialize)]
pub struct Decision {
    pub r#use: Choice,
}

/// Also accepted for covers that were replaced automatically, to undo one.
pub async fn decide(
    State(state): State<AppState>,
    Path(album_id): Path<String>,
    Json(decision): Json<Decision>,
) -> Result<StatusCode, StatusCode> {
    let known = store(&state)?
        .decide(&album_id, matches!(decision.r#use, Choice::New))
        .await
        .map_err(|e| internal(&e))?;
    if known { Ok(StatusCode::NO_CONTENT) } else { Err(StatusCode::NOT_FOUND) }
}
