//! Sharper album covers.
//!
//! Most covers in a library are whatever was embedded in the files, often
//! 300–600 px, while the record page shows them across half a screen. This
//! module looks for a larger copy of **the same picture** in public
//! catalogues and serves it in place of the original.
//!
//! * [`matching`] decides whether two images are the same picture.
//! * [`providers`] asks the catalogues.
//! * [`scout`] walks the library in the background.
//! * [`store`] keeps the results, in a database of its own.
//! * [`serve`] answers `/rest/getCoverArt` for albums that have one.
//! * [`handlers`] is the admin surface for the uncertain matches.
//!
//! Music files and Navidrome are never written to. Off by default, because
//! looking covers up sends artist and album names to those catalogues.

pub mod handlers;
pub mod matching;
pub mod providers;
pub mod scout;
pub mod serve;
pub mod store;

pub use scout::{CoverScout, spawn_cover_scout};
pub use store::{CoverStatus, CoverStore};
