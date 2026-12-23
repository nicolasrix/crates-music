//! The background walk over the library.
//!
//! Stateless like [`crate::discovery`]: each pass lists every album and the
//! store says which ones still need looking at. One album at a time, paced by
//! the catalogues' own limits, so a first run over a thousand albums takes an
//! hour or two and later ones only list.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use image::DynamicImage;
use music_cache::etag_for;
use music_core::Album;
use music_subsonic::{AlbumListType, Client as SubsonicClient, Credentials};
use tokio::task::JoinHandle;

use super::matching::{self, Fingerprint, Likeness, SMALL_PX, TARGET_PX, Verdict};
use super::providers::{Candidate, Provider, Providers};
use super::store::{CoverRow, CoverStatus, CoverStore, Finding, Replacement, now_ms};
use crate::config::CoversConfig;
use crate::state::AppState;

const PAGE: u32 = 500;
const MAX_PAGES: u32 = 100;
/// Full-size files to download per catalogue and album.
const FULL_PER_PROVIDER: usize = 2;
const FULL_QUALITY: u8 = 90;
const SMALL_QUALITY: u8 = 88;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScoutStats {
    pub albums: u64,
    pub checked: u64,
    pub replaced: u64,
    pub to_review: u64,
}

#[derive(Debug)]
pub struct CoverScout {
    state: AppState,
    client: SubsonicClient,
    store: CoverStore,
    providers: Providers,
}

/// The current cover in the forms the comparison needs.
struct Current {
    size: (u32, u32),
    print: Fingerprint,
    detail: f32,
}

/// A downloaded candidate that passed.
struct Match {
    candidate: Candidate,
    image: DynamicImage,
    likeness: Likeness,
    verdict: Verdict,
}

impl CoverScout {
    pub fn new(state: AppState, store: CoverStore, providers: Providers) -> Result<Self> {
        let upstream = &state.config().upstream;
        let client = SubsonicClient::new(
            &upstream.navidrome_url,
            Credentials {
                username: upstream.username.clone(),
                password: upstream.password.clone(),
            },
        )
        .context("constructing Subsonic client for covers")?;
        Ok(Self { state, client, store, providers })
    }

    /// One pass over the library.
    pub async fn scan(&self) -> Result<ScoutStats> {
        let known = self.store.all().await.context("covers: reading results")?;
        let mut totals = ScoutStats::default();
        for page in 0..MAX_PAGES {
            let albums = self
                .client
                .get_album_list2(AlbumListType::AlphabeticalByName, Some(PAGE), Some(page * PAGE))
                .await
                .context("covers: listing albums")?;
            for album in &albums {
                totals.albums += 1;
                let Some(cover_id) = album.cover_art_id.as_deref() else { continue };
                let row = known.get(album.id.as_str());
                if row.is_some_and(|r| r.cover_art_id == cover_id && !r.is_due(now_ms())) {
                    continue;
                }
                if self.providers.all_paused() {
                    tracing::warn!("covers: no catalogue reachable; stopping this pass");
                    return Ok(totals);
                }
                match self.check(album, cover_id, row).await {
                    Ok(status) => {
                        totals.checked += 1;
                        totals.replaced += u64::from(status == CoverStatus::Auto);
                        totals.to_review += u64::from(status == CoverStatus::Review);
                    }
                    // Not recorded, so the next pass tries it again.
                    Err(e) => tracing::warn!(album = %album.id, error = %format!("{e:#}"), "covers: album skipped"),
                }
            }
            if albums.len() < PAGE as usize {
                break;
            }
        }
        Ok(totals)
    }

    async fn check(&self, album: &Album, cover_id: &str, row: Option<&CoverRow>) -> Result<CoverStatus> {
        let bytes = self.current_cover(cover_id).await?;
        let source_etag = etag_for(&bytes);
        if let Some(row) = row
            && row.source_etag == source_etag
            && !row.is_due(now_ms())
        {
            self.store.rekey(&row.album_id, cover_id).await?;
            return Ok(row.status);
        }
        let artist = album.artist_name.clone().unwrap_or_default();
        let current = blocking(move || {
            let image = matching::decode(&bytes).ok()?;
            Some(Current {
                size: (image.width(), image.height()),
                print: Fingerprint::of(&image),
                detail: matching::detail(&image),
            })
        })
        .await?;
        let (status, size, replacement) = match current {
            // Nothing to compare with, so nothing can be matched safely.
            None => (CoverStatus::None, (0, 0), None),
            Some(c) if c.size.0.min(c.size.1) >= TARGET_PX => (CoverStatus::Fine, c.size, None),
            Some(c) => {
                let size = c.size;
                let (status, replacement) = self.look_up(&artist, &album.name, Arc::new(c)).await?;
                (status, size, replacement)
            }
        };
        self.store
            .put(&Finding {
                album_id: album.id.as_str().to_owned(),
                cover_art_id: cover_id.to_owned(),
                source_etag,
                name: album.name.clone(),
                artist,
                status,
                current: size,
                replacement,
            })
            .await?;
        Ok(status)
    }

    /// Navidrome's own copy, at its original size.
    async fn current_cover(&self, cover_id: &str) -> Result<Vec<u8>> {
        match crate::proxy::original_cover(&self.state, cover_id).await {
            Some(bytes) => Ok(bytes.to_vec()),
            None => bail!("Navidrome did not return the current cover"),
        }
    }

    async fn look_up(
        &self,
        artist: &str,
        name: &str,
        current: Arc<Current>,
    ) -> Result<(CoverStatus, Option<Replacement>)> {
        let mut unreachable = false;
        let mut unsure: Option<Match> = None;
        // Apple and Deezer first and together, since their pictures differ in
        // size and crop; MusicBrainz only when neither has it.
        for group in [&[Provider::Apple, Provider::Deezer][..], &[Provider::MusicBrainz]] {
            let mut same = Vec::new();
            for provider in group {
                let (found, complete) = self.matches(*provider, artist, name, &current).await?;
                unreachable |= !complete;
                for m in found {
                    if m.verdict == Verdict::Same {
                        same.push(m);
                    } else if unsure
                        .as_ref()
                        .is_none_or(|u| m.likeness.correlation > u.likeness.correlation)
                    {
                        unsure = Some(m);
                    }
                }
            }
            if let Some(best) = closest(same) {
                return Ok((CoverStatus::Auto, Some(finish(best).await?)));
            }
        }
        Ok(match unsure {
            Some(m) => (CoverStatus::Review, Some(finish(m).await?)),
            None if unreachable => (CoverStatus::Retry, None),
            None => (CoverStatus::None, None),
        })
    }

    /// Candidates from one catalogue that passed, and whether every question
    /// got an answer.
    async fn matches(
        &self,
        provider: Provider,
        artist: &str,
        name: &str,
        current: &Arc<Current>,
    ) -> Result<(Vec<Match>, bool)> {
        let Ok(candidates) = self.providers.search(provider, artist, name).await else {
            return Ok((Vec::new(), false));
        };
        let mut complete = true;
        let mut close: Vec<(f32, Candidate)> = Vec::new();
        for candidate in candidates {
            // The same artwork often appears under several editions.
            if close.iter().any(|(_, c)| c.full == candidate.full) {
                continue;
            }
            match self.providers.image(&candidate.preview).await {
                Ok(Some(bytes)) => {
                    let current = Arc::clone(current);
                    let likeness = blocking(move || {
                        let image = matching::decode(&bytes).ok()?;
                        Some(current.print.compare(&Fingerprint::of(&image)))
                    })
                    .await?;
                    if let Some(l) = likeness.filter(|l| l.is_possible()) {
                        close.push((l.correlation, candidate));
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    tracing::debug!(error = %e, "covers: preview failed");
                    complete = false;
                }
            }
        }
        close.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut found = Vec::new();
        for (_, candidate) in close.into_iter().take(FULL_PER_PROVIDER) {
            let bytes = match self.providers.image(&candidate.full).await {
                Ok(Some(bytes)) => bytes,
                Ok(None) => continue,
                Err(e) => {
                    tracing::debug!(error = %e, "covers: download failed");
                    complete = false;
                    continue;
                }
            };
            let current = Arc::clone(current);
            let judged = blocking(move || {
                let image = matching::decode(&bytes).ok()?;
                let likeness = current.print.compare(&Fingerprint::of(&image));
                let gain = matching::detail(&image) / current.detail.max(f32::EPSILON);
                let verdict = matching::judge(&image, likeness, gain);
                (verdict != Verdict::No).then_some((image, likeness, verdict))
            })
            .await?;
            if let Some((image, likeness, verdict)) = judged {
                found.push(Match { candidate, image, likeness, verdict });
            }
        }
        Ok((found, complete))
    }
}

/// Of several good matches, the one closest in colour; of equally close ones,
/// the largest.
fn closest(matches: Vec<Match>) -> Option<Match> {
    let step = |m: &Match| (m.likeness.colour_diff / 3.0).round();
    matches.into_iter().min_by(|a, b| {
        step(a)
            .total_cmp(&step(b))
            .then_with(|| matching::short_side(&b.image).cmp(&matching::short_side(&a.image)))
    })
}

async fn finish(m: Match) -> Result<Replacement> {
    blocking(move || {
        Ok(Replacement {
            provider: m.candidate.provider.label(),
            title: m.candidate.title,
            size: (m.image.width(), m.image.height()),
            correlation: m.likeness.correlation,
            colour_diff: m.likeness.colour_diff,
            full: matching::to_jpeg(&m.image, TARGET_PX, FULL_QUALITY)?,
            small: matching::to_jpeg(&m.image, SMALL_PX, SMALL_QUALITY)?,
        })
    })
    .await?
}

/// Image work off the async threads.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.context("image task failed")
}

/// Run a pass now and then every `interval_seconds`. `None` when lookups are
/// off; covers found earlier are still served.
pub fn spawn_cover_scout(scout: CoverScout, cfg: &CoversConfig) -> Option<JoinHandle<()>> {
    if !cfg.enabled || !cfg.external_lookup {
        return None;
    }
    let interval = Duration::from_secs(cfg.interval_seconds.max(60));
    Some(tokio::spawn(async move {
        loop {
            match scout.scan().await {
                Ok(s) if s.checked > 0 => tracing::info!(
                    albums = s.albums,
                    checked = s.checked,
                    replaced = s.replaced,
                    to_review = s.to_review,
                    "covers: pass finished"
                ),
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %format!("{e:#}"), "covers: pass failed; trying again later"),
            }
            tokio::time::sleep(interval).await;
        }
    }))
}
