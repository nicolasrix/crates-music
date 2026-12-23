//! Serving a replacement in place of Navidrome's cover.

use std::time::{Duration, SystemTime};

use bytes::Bytes;
use music_cache::{Entry, etag_for};

use super::matching::{self, SMALL_PX, TARGET_PX};
use super::store::ImageSize;
use crate::state::AppState;

const QUALITY: u8 = 86;

/// The replacement for `cover_id` at `size` px, if one is in use. Any failure
/// is `None`: the caller falls through to the original cover.
pub async fn replacement(
    state: &AppState,
    cover_id: &str,
    size: Option<u32>,
    ttl: Duration,
) -> Option<Entry> {
    let store = state.covers()?;
    let version = store.active_version(cover_id)?;
    let size = size.filter(|s| *s > 0 && *s < TARGET_PX).unwrap_or(TARGET_PX);
    // The version is in the key, so a new picture never meets an old thumbnail.
    let key = format!("betterCover|id={cover_id}|v={version}|size={size}");
    let now = SystemTime::now();
    if let Ok(Some(entry)) = state.cache().get(&key).await
        && entry.is_fresh(now)
    {
        return Some(entry);
    }
    let from = if size <= SMALL_PX { ImageSize::Small } else { ImageSize::Full };
    let stored = store
        .image_for_cover(cover_id, from)
        .await
        .inspect_err(|e| tracing::warn!(error = %e, "covers: reading a replacement failed"))
        .ok()??;
    let body = if size == TARGET_PX {
        stored
    } else {
        tokio::task::spawn_blocking(move || {
            matching::to_jpeg(&matching::decode(&stored)?, size, QUALITY)
        })
        .await
        .ok()?
        .inspect_err(|e| tracing::warn!(error = %e, "covers: resizing a replacement failed"))
        .ok()?
    };
    let body = Bytes::from(body);
    if let Err(e) = state.cache().put(&key, body.clone(), ttl).await {
        tracing::warn!(error = %e, "covers: cache write failed");
    }
    Some(Entry { key, etag: etag_for(&body), body, fetched_at: now, ttl })
}
