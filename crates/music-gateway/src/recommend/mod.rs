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

mod filter_stats;
mod from_any;
mod from_seeds;
mod maintenance;
mod next;
mod preference;
mod provenance;
mod seed;
mod similar;
mod slate;
mod station;

use serde::Serialize;

pub use from_any::from_any;
pub use from_seeds::from_seeds;
pub use maintenance::{enqueue, refit_whitening};
pub use next::next;
pub use similar::{similar_albums, similar_artists};
pub use station::station;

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

fn default_n() -> usize {
    20
}

#[derive(Debug, Serialize)]
pub struct RecommendItem {
    pub track_id: String,
    pub similarity: f32,
}
