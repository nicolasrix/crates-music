//! Best-effort logging of served recommendations.

use music_recommend::provenance::{
    RecommendationItemRecord, RecommendationKind, RecommendationRecord,
};

use crate::state::AppState;

pub(super) fn now_unix_ms() -> i64 {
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
pub(super) async fn record_provenance(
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
