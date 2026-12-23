-- One row per album the cover lookup has examined. Its own database file:
-- everything in it can be fetched again, and deleting it undoes the feature.
CREATE TABLE album_covers (
    album_id      TEXT PRIMARY KEY NOT NULL,
    -- Navidrome's cover id. Changes when the files change.
    cover_art_id  TEXT NOT NULL,
    -- Hash of the cover this result was compared with.
    source_etag   TEXT NOT NULL,
    name          TEXT NOT NULL,
    artist        TEXT NOT NULL,
    status        TEXT NOT NULL CHECK (status IN
        ('fine', 'auto', 'review', 'approved', 'rejected', 'none', 'retry')),
    current_w     INTEGER NOT NULL DEFAULT 0,
    current_h     INTEGER NOT NULL DEFAULT 0,
    -- The candidate; NULL unless one was kept.
    provider      TEXT,
    title         TEXT,
    new_w         INTEGER,
    new_h         INTEGER,
    correlation   REAL,
    colour_diff   REAL,
    version       TEXT,   -- hash of `full`, part of the derived-image cache key
    full          BLOB,   -- JPEG, short side at most 1200 px
    small         BLOB,   -- JPEG, short side at most 400 px, source for thumbnails
    checked_ms    INTEGER NOT NULL
);
CREATE INDEX album_covers_status ON album_covers (status, name);
