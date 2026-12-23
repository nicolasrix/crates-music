//! What the lookup found, per album. Images live in the database too: a few
//! hundred files of ~300 KB are well within what SQLite handles, and one file
//! is easier to back up or throw away than a directory.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow};
use sqlx::{Row, SqlitePool};

static MIGRATIONS: sqlx::migrate::Migrator = sqlx::migrate!("./migrations-covers");

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// A catalogue was unreachable: ask again soon.
const RETRY_AFTER_MS: i64 = 2 * DAY_MS;
/// Nothing found: catalogues grow, so ask again eventually.
const NONE_AFTER_MS: i64 = 90 * DAY_MS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CoverStatus {
    /// The current cover is large enough.
    Fine,
    /// Replaced without asking.
    Auto,
    /// A likely match waiting for a person.
    Review,
    /// A person chose the new cover.
    Approved,
    /// A person kept the old cover.
    Rejected,
    /// Nothing better found.
    None,
    /// A catalogue could not be asked.
    Retry,
}

impl CoverStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fine => "fine",
            Self::Auto => "auto",
            Self::Review => "review",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::None => "none",
            Self::Retry => "retry",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "fine" => Self::Fine,
            "auto" => Self::Auto,
            "review" => Self::Review,
            "approved" => Self::Approved,
            "rejected" => Self::Rejected,
            "none" => Self::None,
            // The CHECK constraint leaves only "retry", which is also the
            // harmless reading of anything unexpected.
            _ => Self::Retry,
        }
    }

    fn recheck_after_ms(self) -> Option<i64> {
        match self {
            Self::Retry => Some(RETRY_AFTER_MS),
            Self::None => Some(NONE_AFTER_MS),
            _ => Option::None,
        }
    }
}

/// A larger copy, ready to store.
#[derive(Clone, Debug)]
pub struct Replacement {
    pub provider: &'static str,
    pub title: String,
    pub size: (u32, u32),
    pub correlation: f32,
    pub colour_diff: f32,
    pub full: Vec<u8>,
    pub small: Vec<u8>,
}

/// The outcome of examining one album.
#[derive(Clone, Debug)]
pub struct Finding {
    pub album_id: String,
    pub cover_art_id: String,
    pub source_etag: String,
    pub name: String,
    pub artist: String,
    pub status: CoverStatus,
    pub current: (u32, u32),
    pub replacement: Option<Replacement>,
}

/// A row without its images.
#[derive(Clone, Debug, Serialize)]
pub struct CoverRow {
    pub album_id: String,
    pub name: String,
    pub artist: String,
    pub status: CoverStatus,
    pub current: (i64, i64),
    pub new: Option<(i64, i64)>,
    pub provider: Option<String>,
    pub title: Option<String>,
    #[serde(rename = "cover_art")]
    pub cover_art_id: String,
    #[serde(skip)]
    pub source_etag: String,
    #[serde(skip)]
    pub checked_ms: i64,
}

impl CoverRow {
    /// Whether a scan should look at this album again.
    pub fn is_due(&self, now: i64) -> bool {
        self.status
            .recheck_after_ms()
            .is_some_and(|wait| now - self.checked_ms >= wait)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageSize {
    Full,
    Small,
}

/// Cover ids currently replaced → version of the replacement. Consulted on
/// every cover request, so it lives in memory; the table is the truth.
type Active = Arc<RwLock<HashMap<String, Arc<str>>>>;

#[derive(Clone, Debug)]
pub struct CoverStore {
    pool: SqlitePool,
    active: Active,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

impl CoverStore {
    pub async fn open(path: &Path) -> sqlx::Result<Self> {
        let opts = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(5));
        Self::connect(SqlitePoolOptions::new().max_connections(4), opts).await
    }

    pub async fn open_in_memory() -> sqlx::Result<Self> {
        let opts = SqliteConnectOptions::new().in_memory(true);
        Self::connect(SqlitePoolOptions::new().max_connections(1), opts).await
    }

    async fn connect(pool: SqlitePoolOptions, opts: SqliteConnectOptions) -> sqlx::Result<Self> {
        let pool = pool.connect_with(opts).await?;
        MIGRATIONS.run(&pool).await?;
        let store = Self {
            pool,
            active: Active::default(),
        };
        store.reload_active().await?;
        Ok(store)
    }

    /// Rebuilt whole after each write: a few hundred short rows, and it
    /// cannot drift from the table.
    async fn reload_active(&self) -> sqlx::Result<()> {
        let rows = sqlx::query(
            "SELECT cover_art_id, version FROM album_covers
             WHERE status IN ('auto', 'approved') AND version IS NOT NULL",
        )
        .fetch_all(&self.pool)
        .await?;
        let map = rows
            .iter()
            .map(|r| Ok((r.try_get(0)?, Arc::from(r.try_get::<String, _>(1)?))))
            .collect::<sqlx::Result<HashMap<String, Arc<str>>>>()?;
        if let Ok(mut active) = self.active.write() {
            *active = map;
        }
        Ok(())
    }

    /// Version of the replacement for this cover id, if one is in use.
    pub fn active_version(&self, cover_art_id: &str) -> Option<Arc<str>> {
        self.active.read().ok()?.get(cover_art_id).cloned()
    }

    pub async fn put(&self, f: &Finding) -> sqlx::Result<()> {
        let r = f.replacement.as_ref();
        sqlx::query(
            "INSERT OR REPLACE INTO album_covers
                (album_id, cover_art_id, source_etag, name, artist, status,
                 current_w, current_h, provider, title, new_w, new_h,
                 correlation, colour_diff, version, full, small, checked_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&f.album_id)
        .bind(&f.cover_art_id)
        .bind(&f.source_etag)
        .bind(&f.name)
        .bind(&f.artist)
        .bind(f.status.as_str())
        .bind(f.current.0)
        .bind(f.current.1)
        .bind(r.map(|r| r.provider))
        .bind(r.map(|r| r.title.as_str()))
        .bind(r.map(|r| r.size.0))
        .bind(r.map(|r| r.size.1))
        .bind(r.map(|r| r.correlation))
        .bind(r.map(|r| r.colour_diff))
        .bind(r.map(|r| music_cache::etag_for(&r.full)))
        .bind(r.map(|r| r.full.as_slice()))
        .bind(r.map(|r| r.small.as_slice()))
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        self.reload_active().await
    }

    /// The album's cover id changed but the picture did not: keep the result.
    pub async fn rekey(&self, album_id: &str, cover_art_id: &str) -> sqlx::Result<()> {
        sqlx::query("UPDATE album_covers SET cover_art_id = ? WHERE album_id = ?")
            .bind(cover_art_id)
            .bind(album_id)
            .execute(&self.pool)
            .await?;
        self.reload_active().await
    }

    /// Record a person's choice. `false` when there is nothing to choose:
    /// unknown album, or one without a replacement.
    pub async fn decide(&self, album_id: &str, use_new: bool) -> sqlx::Result<bool> {
        let status = if use_new { CoverStatus::Approved } else { CoverStatus::Rejected };
        let done = sqlx::query(
            "UPDATE album_covers SET status = ? WHERE album_id = ? AND version IS NOT NULL",
        )
        .bind(status.as_str())
        .bind(album_id)
        .execute(&self.pool)
        .await?;
        self.reload_active().await?;
        Ok(done.rows_affected() > 0)
    }

    pub async fn get(&self, album_id: &str) -> sqlx::Result<Option<CoverRow>> {
        sqlx::query(&format!("{SELECT_ROW} WHERE album_id = ?"))
            .bind(album_id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(to_row)
            .transpose()
    }

    /// Every examined album, keyed by id. Loaded once per scan.
    pub async fn all(&self) -> sqlx::Result<HashMap<String, CoverRow>> {
        let rows = sqlx::query(SELECT_ROW).fetch_all(&self.pool).await?;
        rows.iter()
            .map(|r| to_row(r).map(|row| (row.album_id.clone(), row)))
            .collect()
    }

    /// Albums that have a replacement, decided or not, by name.
    pub async fn with_replacement(&self) -> sqlx::Result<Vec<CoverRow>> {
        let rows = sqlx::query(&format!(
            "{SELECT_ROW} WHERE version IS NOT NULL ORDER BY name COLLATE NOCASE"
        ))
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(to_row).collect()
    }

    pub async fn counts(&self) -> sqlx::Result<HashMap<String, i64>> {
        let rows = sqlx::query("SELECT status, COUNT(*) FROM album_covers GROUP BY status")
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(|r| Ok((r.try_get(0)?, r.try_get(1)?))).collect()
    }

    pub async fn image(&self, album_id: &str, size: ImageSize) -> sqlx::Result<Option<Vec<u8>>> {
        self.blob("album_id", album_id, size).await
    }

    /// As [`Self::image`], by cover id. Cover ids name one album each.
    pub async fn image_for_cover(
        &self,
        cover_art_id: &str,
        size: ImageSize,
    ) -> sqlx::Result<Option<Vec<u8>>> {
        self.blob("cover_art_id", cover_art_id, size).await
    }

    async fn blob(
        &self,
        key: &'static str,
        value: &str,
        size: ImageSize,
    ) -> sqlx::Result<Option<Vec<u8>>> {
        let column = match size {
            ImageSize::Full => "full",
            ImageSize::Small => "small",
        };
        let row = sqlx::query(&format!("SELECT {column} FROM album_covers WHERE {key} = ?"))
            .bind(value)
            .fetch_optional(&self.pool)
            .await?;
        row.map_or(Ok(None), |r| r.try_get(0))
    }
}

const SELECT_ROW: &str = "SELECT album_id, name, artist, status, current_w, current_h,
    new_w, new_h, provider, title, cover_art_id, source_etag, checked_ms FROM album_covers";

fn to_row(r: &SqliteRow) -> sqlx::Result<CoverRow> {
    let new_w: Option<i64> = r.try_get("new_w")?;
    let new_h: Option<i64> = r.try_get("new_h")?;
    Ok(CoverRow {
        album_id: r.try_get("album_id")?,
        name: r.try_get("name")?,
        artist: r.try_get("artist")?,
        status: CoverStatus::parse(r.try_get("status")?),
        current: (r.try_get("current_w")?, r.try_get("current_h")?),
        new: new_w.zip(new_h),
        provider: r.try_get("provider")?,
        title: r.try_get("title")?,
        cover_art_id: r.try_get("cover_art_id")?,
        source_etag: r.try_get("source_etag")?,
        checked_ms: r.try_get("checked_ms")?,
    })
}
