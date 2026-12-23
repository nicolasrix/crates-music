//! The public catalogues: Apple, Deezer, and MusicBrainz with the Cover Art
//! Archive. All keyless. What is sent is one search per album: artist and
//! album name, nothing about the listener.
//!
//! Results are *candidates*. Search returns other editions and other albums
//! as a matter of course; [`super::matching`] looks at the pictures.

use std::collections::HashMap;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::StatusCode;
use serde_json::Value;
use tokio::sync::Mutex;
use url::Url;

use crate::config::CoversConfig;

/// Largest file worth reading. Apple's 3000 px originals are 2–4 MB.
const MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024;
const MAX_JSON_BYTES: usize = 2 * 1024 * 1024;
/// How long a catalogue that refused or timed out is left alone.
const PAUSE: Duration = Duration::from_secs(600);
/// Where images may come from. The addresses are taken from the catalogues'
/// answers, so they are checked, including after redirects.
const IMAGE_HOSTS: &[&str] = &["mzstatic.com", "dzcdn.net", "coverartarchive.org", "archive.org"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Provider {
    Apple,
    Deezer,
    MusicBrainz,
}

impl Provider {
    pub const ALL: [Self; 3] = [Self::Apple, Self::Deezer, Self::MusicBrainz];

    pub fn label(self) -> &'static str {
        match self {
            Self::Apple => "Apple",
            Self::Deezer => "Deezer",
            Self::MusicBrainz => "MusicBrainz",
        }
    }

    /// Minimum gap between searches: Apple allows about 20 a minute,
    /// MusicBrainz one a second.
    fn gap(self) -> Duration {
        match self {
            Self::Apple => Duration::from_millis(3200),
            Self::Deezer => Duration::from_millis(300),
            Self::MusicBrainz => Duration::from_millis(1200),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub provider: Provider,
    pub title: String,
    /// Around 500 px, for the first comparison.
    pub preview: String,
    pub full: String,
}

/// The catalogue could not be asked. Never to be read as "no such album".
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct Unavailable(String);

#[derive(Debug)]
pub struct Providers {
    http: reqwest::Client,
    apple: String,
    deezer: String,
    musicbrainz: String,
    archive: String,
    /// Tests serve images from localhost.
    any_host: bool,
    paced: bool,
    last: Mutex<HashMap<Provider, Instant>>,
    paused: StdMutex<HashMap<Provider, Instant>>,
}

impl Providers {
    pub fn new(cfg: &CoversConfig) -> reqwest::Result<Self> {
        let redirects = reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || !is_image_host(attempt.url()) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        });
        let http = reqwest::Client::builder()
            .user_agent(&cfg.user_agent)
            .timeout(Duration::from_secs(cfg.timeout_seconds))
            .redirect(redirects)
            .build()?;
        Ok(Self {
            http,
            apple: "https://itunes.apple.com".into(),
            deezer: "https://api.deezer.com".into(),
            musicbrainz: "https://musicbrainz.org".into(),
            archive: "https://coverartarchive.org".into(),
            any_host: false,
            paced: true,
            last: Mutex::default(),
            paused: StdMutex::default(),
        })
    }

    /// Point every catalogue at one mock server, without waiting between
    /// requests.
    #[must_use]
    pub fn for_tests(cfg: &CoversConfig, base: &str) -> Self {
        Self {
            apple: base.into(),
            deezer: base.into(),
            musicbrainz: base.into(),
            archive: base.into(),
            any_host: true,
            paced: false,
            ..Self::new(cfg).expect("test client builds")
        }
    }

    /// True once every catalogue is being left alone: a scan may as well stop.
    pub fn all_paused(&self) -> bool {
        Provider::ALL.iter().all(|p| self.is_paused(*p))
    }

    fn is_paused(&self, provider: Provider) -> bool {
        self.paused
            .lock()
            .is_ok_and(|m| m.get(&provider).is_some_and(|until| Instant::now() < *until))
    }

    pub async fn search(
        &self,
        provider: Provider,
        artist: &str,
        album: &str,
    ) -> Result<Vec<Candidate>, Unavailable> {
        if self.is_paused(provider) {
            return Err(Unavailable(format!("{} is paused", provider.label())));
        }
        self.wait_turn(provider).await;
        let (artist, album) = (main_artist(artist), plain_title(album));
        let result = self.json(self.search_url(provider, &artist, &album)).await;
        match result {
            Ok(body) => Ok(self.candidates(provider, &body)),
            Err(e) => {
                tracing::warn!(provider = provider.label(), error = %e, "covers: search failed; pausing it");
                if let Ok(mut m) = self.paused.lock() {
                    m.insert(provider, Instant::now() + PAUSE);
                }
                Err(e)
            }
        }
    }

    async fn wait_turn(&self, provider: Provider) {
        if !self.paced {
            return;
        }
        let mut last = self.last.lock().await;
        if let Some(at) = last.get(&provider) {
            tokio::time::sleep((*at + provider.gap()).saturating_duration_since(Instant::now())).await;
        }
        last.insert(provider, Instant::now());
    }

    fn search_url(&self, provider: Provider, artist: &str, album: &str) -> Result<Url, Unavailable> {
        let term = format!("{artist} {album}");
        let (base, params): (String, Vec<(&str, String)>) = match provider {
            Provider::Apple => (
                format!("{}/search", self.apple),
                vec![
                    ("entity", "album".into()),
                    ("country", "US".into()),
                    ("limit", "8".into()),
                    ("term", term),
                ],
            ),
            Provider::Deezer => (
                format!("{}/search/album", self.deezer),
                vec![("limit", "8".into()), ("q", term)],
            ),
            Provider::MusicBrainz => (
                format!("{}/ws/2/release-group", self.musicbrainz),
                vec![
                    ("fmt", "json".into()),
                    ("limit", "4".into()),
                    (
                        "query",
                        format!("artist:\"{}\" AND releasegroup:\"{}\"", lucene(artist), lucene(album)),
                    ),
                ],
            ),
        };
        Url::parse_with_params(&base, params).map_err(|e| Unavailable(e.to_string()))
    }

    fn candidates(&self, provider: Provider, body: &Value) -> Vec<Candidate> {
        let list = |key: &str| body[key].as_array().cloned().unwrap_or_default();
        let text = |v: &Value| v.as_str().unwrap_or_default().to_owned();
        match provider {
            Provider::Apple => list("results")
                .iter()
                .filter_map(|r| {
                    let art = r["artworkUrl100"].as_str()?;
                    Some(Candidate {
                        provider,
                        title: format!("{} – {}", text(&r["artistName"]), text(&r["collectionName"])),
                        preview: art.replace("100x100bb", "600x600bb"),
                        full: art.replace("100x100bb", "3000x3000bb"),
                    })
                })
                .collect(),
            Provider::Deezer => list("data")
                .iter()
                .filter_map(|r| {
                    let art = r["cover_xl"].as_str()?;
                    // An empty hash is Deezer's "no picture" image.
                    (!art.contains("/cover//")).then(|| Candidate {
                        provider,
                        title: format!("{} – {}", text(&r["artist"]["name"]), text(&r["title"])),
                        preview: art.replace("1000x1000", "500x500"),
                        full: art.replace("1000x1000", "1900x1900"),
                    })
                })
                .collect(),
            Provider::MusicBrainz => list("release-groups")
                .iter()
                .filter_map(|r| {
                    let id = r["id"].as_str()?;
                    let base = format!("{}/release-group/{id}/front", self.archive);
                    Some(Candidate {
                        provider,
                        title: text(&r["title"]),
                        preview: format!("{base}-500"),
                        full: base,
                    })
                })
                .collect(),
        }
    }

    async fn json(&self, url: Result<Url, Unavailable>) -> Result<Value, Unavailable> {
        let body = self
            .fetch(url?, MAX_JSON_BYTES)
            .await?
            .ok_or_else(|| Unavailable("search endpoint not found".into()))?;
        let value: Value = serde_json::from_slice(&body).map_err(|e| Unavailable(e.to_string()))?;
        // Deezer reports its rate limit as 200 with an error object.
        if value.get("error").is_some() {
            return Err(Unavailable(format!("search error: {}", value["error"])));
        }
        Ok(value)
    }

    /// An image, or `None` when the catalogue has none at that address.
    pub async fn image(&self, address: &str) -> Result<Option<Vec<u8>>, Unavailable> {
        let url = Url::parse(address).map_err(|e| Unavailable(e.to_string()))?;
        if !self.any_host && !is_image_host(&url) {
            return Err(Unavailable(format!("unexpected image host in {address}")));
        }
        self.fetch(url, MAX_IMAGE_BYTES).await
    }

    async fn fetch(&self, url: Url, max: usize) -> Result<Option<Vec<u8>>, Unavailable> {
        let failed = |e: reqwest::Error| Unavailable(e.without_url().to_string());
        let response = self.http.get(url).send().await.map_err(failed)?;
        match response.status() {
            StatusCode::NOT_FOUND => return Ok(None),
            s if !s.is_success() => return Err(Unavailable(format!("status {s}"))),
            _ => {}
        }
        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            body.extend_from_slice(&chunk.map_err(failed)?);
            if body.len() > max {
                return Err(Unavailable("response too large".into()));
            }
        }
        Ok(Some(body))
    }
}

fn is_image_host(url: &Url) -> bool {
    // Archive.org redirects through plain http for some mirrors; those are
    // refused rather than followed.
    url.scheme() == "https"
        && url.host_str().is_some_and(|host| {
            IMAGE_HOSTS
                .iter()
                .any(|h| host == *h || host.strip_suffix(h).is_some_and(|p| p.ends_with('.')))
        })
}

/// The first credited artist. Catalogues list guests differently.
fn main_artist(artist: &str) -> String {
    let lower = artist.to_lowercase();
    let end = [", ", " feat. ", " feat ", " ft. ", " & "]
        .iter()
        .filter_map(|sep| lower.find(sep))
        .filter(|at| *at > 0 && artist.is_char_boundary(*at))
        .min()
        .unwrap_or(artist.len());
    artist[..end].trim().to_owned()
}

/// The album name without "(Deluxe Edition)" and "[Explicit]", which stop a
/// search from matching. Falls back to the full name when nothing is left.
fn plain_title(name: &str) -> String {
    let mut depth = 0_u32;
    let kept: String = name
        .chars()
        .filter(|c| match c {
            '(' | '[' => {
                depth += 1;
                false
            }
            ')' | ']' => {
                depth = depth.saturating_sub(1);
                false
            }
            _ => depth == 0,
        })
        .collect();
    let kept = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    if kept.is_empty() { name.trim().to_owned() } else { kept }
}

/// Quotes and backslashes would end the phrase in a MusicBrainz query.
fn lucene(s: &str) -> String {
    s.replace(['"', '\\'], " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_lose_their_edition() {
        assert_eq!(plain_title("First Light (10th Anniversary) [Explicit]"), "First Light");
        assert_eq!(plain_title("Second Light (20th (x) Edition) (1)"), "Second Light");
        assert_eq!(plain_title("(Not) The End?"), "The End?");
        assert_eq!(plain_title("[untitled]"), "[untitled]");
        assert_eq!(plain_title("1234"), "1234");
    }

    #[test]
    fn artists_lose_their_guests() {
        assert_eq!(main_artist("First Act, Second Act & Third"), "First Act");
        assert_eq!(main_artist("Main Act feat. Mr. Guest"), "Main Act");
        assert_eq!(main_artist("İ Act & Co"), "İ Act");
        assert_eq!(main_artist("Solo"), "Solo");
    }

    #[test]
    fn only_catalogue_image_hosts_are_fetched() {
        let ok = |s: &str| is_image_host(&Url::parse(s).unwrap());
        assert!(ok("https://is1-ssl.mzstatic.com/image/a.jpg"));
        assert!(ok("https://ia800.us.archive.org/x.jpg"));
        assert!(!ok("http://is1-ssl.mzstatic.com/a.jpg"));
        assert!(!ok("https://evilmzstatic.com/a.jpg"));
        assert!(!ok("https://127.0.0.1/a.jpg"));
        assert!(!ok("https://mzstatic.com.evil.example/a.jpg"));
    }
}
