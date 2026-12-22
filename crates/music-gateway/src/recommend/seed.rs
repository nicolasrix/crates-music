//! Seed embedding lookup.

use music_core::TrackId;
use music_recommend::ann::AnnIndex;
use music_recommend::types::ModelVersion;
use music_recommend::{EmbeddingKey, EmbeddingStore};

/// Look up the seed's embedding. The ANN owns query-time state, so we
/// hit it first — that's the cheap path and avoids a SQLite read on
/// every recommend call. SQLite is the durable fallback in case the
/// ANN is mid-rebuild.
///
/// Returns `(vector, source)` where `source` is one of `"ann"`,
/// `"sqlite"`, or `"missing"` — recorded as a span field so
/// /diagnostics can show fallback rate at a glance.
pub(super) async fn lookup_seed_vector(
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
