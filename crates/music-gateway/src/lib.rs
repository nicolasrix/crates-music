//! Gateway between music clients and the upstream Navidrome (Subsonic) server.
//!
//! Public surface is intentionally small:
//! - [`Config`] — TOML-parsed configuration.
//! - [`AppState`] — shared runtime state (bearer token, upstream creds).
//! - [`build_router`] — constructs the axum router for both production and tests.

pub mod admin;
pub mod app;
pub mod auth;
pub mod auto_projection;
pub mod config;
pub mod covers;
pub mod diagnostics;
pub mod discovery;
pub mod embedder;
pub mod events;
pub mod guest_codes;
pub mod ingest;
pub mod library_rating;
pub mod listen_session;
pub mod lyrics;
pub mod oauth;
pub mod playlists;
pub mod principal;
pub mod proxy;
pub mod ratelimit;
pub mod readyz;
pub mod recommend;
pub mod recommend_feedback;
pub mod scrobble;
pub mod search;
pub mod state;
pub mod sync;
pub mod users;
pub mod whitening_text;

pub use app::build_router;
pub use config::Config;
pub use state::AppState;
