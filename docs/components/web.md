# web

**Path:** `apps/web/`
**Type:** Vite + React 19 single-page app, installable as a PWA
**Test count:** 528 (Vitest, 57 files)

The browser client — and, installed to a phone's home screen as a
PWA, *the* mobile client (native mobile was retired; see
[PLATFORM-PARITY.md](../PLATFORM-PARITY.md)). Talks to the gateway
over HTTPS for both REST calls (`/rest/*`, `/v1/*`) and the sync
WebSocket (`/v1/sync`).

## Stack

- **React 19** — concurrent rendering, server components not used (we're a client SPA).
- **TypeScript 6** — strict mode.
- **Vite 8** — build tool. Dev server on port 5173 with HMR.
- **TanStack Query 5** — request caching + retries + invalidation.
- **Tailwind 3** — styling; **lucide-react** for icons.
- **Plain `<audio>` element** — playback. MSE (Media Source Extensions)
  for gapless playback is deferred until basic boundary handoff
  proves audibly gappy in real use.
- **vite-plugin-pwa** (`registerType: autoUpdate`) — service worker
  precaches the app shell; `/v1`, `/rest`, `/oauth` are NetworkOnly
  and audio never touches the SW.
- **idb** — IndexedDB offline audio cache (`src/cache/`), a TS
  reimplementation of the `music-cache` contract.
- **three / @react-three/fiber** — the 3-D latent-space view only,
  code-split into a lazy chunk so it never weighs down the main bundle.

No state management library beyond TanStack Query + React context.
No routing library — `router.tsx` is ~30 lines of `useState` +
`useEffect` over the History API (`location.pathname` +
`pushState`). We'll lift in `react-router` if routing complexity
grows.

## Layout

```
apps/web/
├── package.json
├── vite.config.ts
├── tsconfig.json
├── tailwind.config.js
├── index.html
└── src/
    ├── main.tsx              # entry: ReactDOM.createRoot
    ├── App.tsx               # provider tree
    ├── router.tsx            # History API routing
    ├── api/                  # gateway client (REST, playlists, users, diagnostics)
    ├── auth/                 # OAuth flow + AuthContext + whoami/role hooks
    ├── cache/                # IndexedDB offline audio cache + AudioCacheContext
    ├── components/           # shared UI primitives
    ├── pages/                # route components — see below
    ├── player/               # PlayerProvider + bottom-bar UI (thumbs feedback)
    ├── pwa/                  # beforeinstallprompt capture + install button
    ├── rum/                  # web-vitals + markEvent + flush loop
    ├── settings/             # settings shell: nav model, rail, panels
    ├── styles/               # Tailwind + design-bundle CSS
    ├── sync/                 # WebSocket client + SyncContext
    └── utils/                # shared helpers
```

Pages today (`apps/web/src/pages/`):

- `Shelf` (home), `Sleeve` (album and now playing), `Artist`, `Tracks` — catalog.
  `Artist` carries a **"most played"** chart above the discography,
  ranked by our own play counts and hidden entirely for an artist
  that's never been played. It does *not* come from `getTopSongs`:
  Navidrome backs that endpoint with Last.fm's top-tracks chart mapped
  onto local files, and its rows mostly carry no `playCount` at all.
  Real counts only ride `search3` song rows, so the section pulls the
  artist's catalog via `searchArtistSongs` and ranks client-side in
  `sync/mostPlayed.ts` — Subsonic has no "this artist's songs, by
  plays" endpoint. The hero's play button still uses `getTopSongs`,
  which is the right source for "start with the hits."
- `Search`, `SearchBucket`, `searchRanking.ts`, `listMode.ts` —
  search with bucketed top-results re-ranking.
- `Playlist` — playlist view + management.
- `Queue` — what plays next, as records lying flat in their cover inks.
  Drag the handle to reorder; on a phone, swipe a row left to remove it
  or right to play it next.
- `LikedSongs` (`/liked`) — liked tracks/albums/artists, with
  bulk-cache-into-the-auto-budget buttons.
- `Downloads` (`/downloads`) — offline cache stats, pinned list,
  "free up space" (evict).
- `LatentSpace` / `LatentSpace3D` + `latentSpace.ts`/`.test.ts` —
  2D and 3D UMAP plot views (read
  `/v1/diagnostics/recommend/latent_space`). 2-D / 3-D toggle is
  decoupled from the colour mode.
- `diagnostics/` — topical diagnostics subpages: `Recommender`
  (per-feature dashboards), `LatentSpace` (above), `Ingest` (queue
  + ingest worker state), `Tracing` (M0 span ring), `Rum` (browser
  RUM events), `Listening` (recommend-session reconstruction with
  per-session events panel). These no longer have their own
  top-level page — they render inside the settings shell (below);
  old `/diagnostics/*` URLs redirect to `/settings/*`.
- `SignIn`, `Callback` — OAuth PKCE flow. Sign-in passes
  `prompt=login` and offers a "sign in as a different user" link so
  a lingering gateway `gw_session` cookie can't silently re-auth
  the previous account.

## Settings shell (`settings/`)

`/settings/<panel>` renders every settings *and* diagnostics surface
inside one shell (`SettingsShell` + `SettingsRail`). `nav.tsx` is the
single source of truth: a grouped list of panels, each `kind:
"config"` (a knob) or `kind: "observe"` (a diagnostic), interleaved
by concern so e.g. the recommender dashboards sit next to the
autoplay knobs. The rail, the mobile `<select>`, and App.tsx's route
table all derive from it — adding a panel is a one-line change.

Config panels: `Account`, `Guests` (guest-code management),
`Playback` (streaming/download quality + the per-device audio-output
toggle), `Appearance` (theme), `Autoplay` (tethered-drift params),
`Storage` (cache budgets), `About`, and the admin-only `UsersAdmin`.
`Covers` (doubtful larger covers side by side, plus undo for replaced
ones) is filed as an observe panel because its endpoint is admin-only.
Observe (diagnostics) panels are admin-only and fail closed: while
`whoami` is still resolving, a deep-linked observe panel shows the
default panel, never the reverse.

## Provider tree

```tsx
<QueryClientProvider client={queryClient}>   {/* main.tsx */}
  <AuthProvider>            {/* AuthContext.tsx — OAuth tokens, refresh */}
    <SyncProvider>          {/* WebSocket sub, optimistic state */}
      <AudioCacheProvider>  {/* IndexedDB cache, trackId → blob: URL map */}
        <PlayerProvider>    {/* current track, audio element */}
          <AutoplayProvider>{/* tethered-drift autoplay refill */}
            <PlayModeProvider>{/* shuffle modes + context memory */}
              <ArtworkProvider>{/* extracted cover palette */}
                ...
              </ArtworkProvider>
            </PlayModeProvider>
          </AutoplayProvider>
        </PlayerProvider>
      </AudioCacheProvider>
    </SyncProvider>
  </AuthProvider>
</QueryClientProvider>
```

`AuthProvider` is the outermost runtime provider — every other
provider needs an access token to do anything useful. Tokens are
stored in `localStorage` and refreshed automatically when they're
within 60 s of expiry.

The `auth/` module splits the work: `pkce.ts` generates verifier +
challenge, `oauth.ts` runs the redirect dance, `tokens.ts` handles
storage + refresh, `AuthContext.tsx` exposes the React surface.

## OAuth flow

Authorization Code + PKCE.

1. User clicks "Sign in" → `auth.startLogin()`.
2. We generate a `code_verifier` (base64url of 32 random bytes), a
   `code_challenge` (`base64url(sha256(verifier))`), and a `state`.
   All three are stashed in `sessionStorage`.
3. We redirect to `/oauth/authorize?client_id=web&...&code_challenge=<challenge>&state=<state>`.
4. Gateway shows the login form, then redirects back to
   `/oauth/callback?code=<code>&state=<state>`.
5. The callback page checks `state` matches what we stashed, then
   POSTs to `/oauth/token` with `code_verifier` to exchange the code
   for an access token + refresh token.

Tokens are stored in localStorage. **This is not the most secure
option** — XSS would let an attacker steal tokens. The mitigation is
that the SPA is self-hosted and we control every dependency. For a
public deployment we'd move to httpOnly cookies and CSRF tokens, but
that requires the gateway to serve the SPA from the same origin
(which the dev proxy already simulates).

## Vite dev server

`vite.config.ts` proxies API calls to the gateway:

```ts
server: {
  port: 5173,
  proxy: {
    '/oauth': { target: 'https://gateway.local:8443', secure: false, changeOrigin: true },
    '/rest':  { target: 'https://gateway.local:8443', secure: false },
    '/v1':    { target: 'https://gateway.local:8443', secure: false, ws: true },
  }
}
```

`secure: false` skips TLS cert verification on the proxy. The
gateway uses a mkcert cert; mkcert's CA is in your system trust
store, but Node has its own bundled trust store that doesn't see it.
Skipping verification on the dev proxy avoids dragging the user
through `NODE_EXTRA_CA_CERTS` setup.

## Player

`PlayerProvider` owns:
- The `<audio>` element (mounted once at the bottom of the layout).
- Current track + queue + position.
- "Time-to-skip" event throttling.
- The player-bar **"rate rec"** thumbs (distinct from the **"rate
  track"** EntityRating control beside them — see [Library
  ratings](#library-ratings-likedislike)). Clicks POST to
  `/v1/recommend/feedback` with the active recommend session id and
  re-render with the returned `(up, down)` counts. Clicking an
  already-active thumb clears the vote. Shown only when the queue item's
  `source` is `autoplay` or `smart_shuffle` (rating a self-picked track
  would feed misleading recommender signal). Votes are remembered per
  listening session in `localStorage` (`player/votes.ts`).
- **Repeat** (`player/repeat.ts`): off, whole queue, or this song. Kept per
  device; the device that plays the sound decides what follows. While it is
  on, autoplay adds nothing, or the queue would never come round.
- The `playback.start` RUM mark (measured from `src` set → first
  `playing` event — the user-perceived latency, not `loadedmetadata`
  which fires too early).

When you click play on a track:
1. Resolve the src: if the track is in the offline cache,
   `AudioCacheContext`'s warmed `trackId → blob:` URL map answers
   **synchronously** (gesture-critical — `audio.play()` must happen in
   the click handler); otherwise compute the stream URL
   `/rest/stream?id=<track>&access_token=<...>`. (The token goes via
   query param because `<audio src>` can't set headers — see
   [API.md](../API.md#auth-model).)
2. Set `audioEl.src`. The browser starts buffering (or seeks locally
   against the stored blob).
3. `audioEl.play()`.

Position updates fire on `timeupdate` (~4 Hz). Likes / skips /
scrobbles are batched into `/v1/events` every 5s. Media Session
action handlers (play/pause/next/prev/seek) + `setPositionState`
drive lock-screen / notification controls on phones.

### Play modes (`player/playMode.ts`, `playModePlan.ts`, `PlayModeContext.tsx`)

Clicking a track inside *any* list — album, playlist, liked songs, an
artist's top songs, search results, downloads — queues **that whole
list** as the current *context*, anchored on the track you clicked.
`usePlayback.playList` is the single funnel; `playSingle` survives only
for surfaces with no list around the track (the latent-space plots).

The player bar's shuffle button is tri-state, cycling
`in order → shuffle → shuffle + recommendations`:

| Mode | Queue |
|---|---|
| `in_order` | the context as it stands |
| `shuffle` | clicked track first, the rest reordered |
| `smart_shuffle` | as `shuffle`, plus one recommendation mixed in after every 4 context tracks |

Three things carry the design:

- **The click never waits.** `audio.play()` only counts while the
  gesture is live, so a context starts playing immediately, already
  shuffled. Smart shuffle's recommendations are fetched *afterwards*
  (`/v1/recommend/from-seeds`, seeded by the whole context) and folded
  in with a second op. They're registered through
  `AutoplayContext.markRecommendations`, so the player-bar thumbs treat
  a mixed-in track exactly like an autoplay-refilled one.
- **Only the queue tail is rewritten**, via the `replace_upcoming` sync
  op. Flipping shuffle mid-song must not restart the song — on this
  device or any other one watching the room.
- **The context is remembered client-side** (`playMode.ts`'s stored
  context: session id + the original id order, in `localStorage`). The
  server queue is the *shuffled* result and has no memory of what it
  was shuffled from, so without this "shuffle off" could not restore
  anything. It survives a reload; a queue started on another device has
  no local memory, and there `in_order` declines to re-plan rather than
  inventing an order (it still applies to the next thing you start).

The ordering maths — start order, re-plan on a flip, interleave, how
many recommendations to ask for — is pure and lives in
`playModePlan.ts` with unit tests. `PlayModeContext` is only the
plumbing: state, persistence, the recommender call, and the race
guards.

Distinct from autoplay, which is about the queue running *out*:
autoplay appends a station at the end, smart shuffle salts the list
you're already playing. Both can be on.

### Two notions of "the current track"

`PlayerContext` tracks these separately, and the distinction is
load-bearing:

- **`currentTrackId`** — `queue.items[now_playing_index]`, i.e. what
  *sync state* says the room is on. Drives queue mechanics: dislike
  auto-skip, next/prev bounds, the auto-advance index.
- **`loadedTrackId`** (`claimTrack`) — what this device's `<audio>`
  element is actually pointed at. Drives everything that describes
  what you can *hear*: player bar, Media Session metadata, scrobbles,
  the skip signal, the `playback.start` mark.

They agree whenever sync is healthy. They diverge whenever it isn't,
because step 1 above is synchronous while the matching sync op takes a
WS round-trip — so a click during an outage plays the right audio
against a stale cursor. Reading the cursor for playback identity is how
a play of one track ended up on another track's play count (and in the
recommender's recency clock) on 2026-08-03. `claimTrack` is called at
every `src` assignment and also resets the per-track scrobble flags, so
those two can't drift apart either.

A silent remote (`outputEnabled` false) never loads audio, so
`loadedTrackId` stays null and both notions fall back to the cursor —
which is correct: it should display and report the room's track.

### Per-device audio output (`player/outputDevice.ts`)

Two devices signed into the same account share one room and both obey
`is_playing`, so they already play in lockstep. A per-device
**"Play audio on this device"** toggle (PlayerBar button + Playback
settings panel, persisted in `localStorage`, default on) lets either
device opt out of producing sound while still driving the shared
queue — a silenced phone becomes a remote control; both on = synced
multi-room playback. Implemented purely client-side as a gate in
front of `audio.play()`; crucially the divergence-sync listeners
(which submit `set_playing` on local `<audio>` pause/play) are guarded
by the same flag, so a silenced remote never broadcasts its mute and
pauses the actual speaker. No gateway or sync-protocol changes.

## Shelf, records and the shared look

Browsing is one page, the shelf at `/`. `recordPages.ts` holds its views, the
paths of records and artists, and the redirects from retired routes (`/shelf`,
`/albums`, `/artists`, `/sleeve/:id` and their sub-lists).
`styles/records.css` holds the look of the whole app.

- **Shelf** (`pages/Shelf.tsx`, `shelf/`): every album as a spine. `?by=` picks
  the view: colour, genre, artist, year, playlists, added, played, random or
  singles. `shelfLayout.ts` is pure: it orders the albums and packs rows to the
  exact page width. Clicking a spine turns the record around, clicking the cover
  opens it.
- **Genres** (`shelf/genres.ts`): tags spell one genre many ways, so they are
  filed under a short list of families; the first matching pattern wins.
- **Playlists** (`shelf/PlaylistShelves.tsx`): one scrolling row of records per
  playlist. A playlist costs one request per song, so a row loads only when it
  comes near the screen. Playing a record from a row plays the playlist from
  that record's first song.
- **Record** (`pages/Sleeve.tsx`): `/albums/:id` shows an album, `/sleeve`
  follows what is playing. When the album is the playing one, its song becomes a
  band that is also the seek bar, and the player bar is not rendered.
- **Artist** (`pages/Artist.tsx`) and **playlist** (`pages/Playlist.tsx`) use
  the same layout and their own shelf.
- **Inks** (`color/inks.ts`, `color/inkStore.ts`): colours are read from a
  small copy of each cover in the browser, snapped to one shared set, and kept
  in `localStorage`. Until all covers are read the shelf keeps a fixed order.
  The playing record's ink also tints every page (`--ground`, set in `App.tsx`).
- **Header and drawer** (`components/SiteHead.tsx`, `Sidebar.tsx`): the header's
  search box filters the shelf, and Enter searches everything. While a song is
  dragged, the drawer opens by itself and shows only the playlists.

Volume is applied by `VolumeControl` when it mounts, so any page that drops the
player bar has to render `PlayerTools` itself.

## Library ratings (like/dislike)

Distinct from the player-bar *recommendation* thumbs above: this is the
durable **like/dislike of an entity itself** (track, album, or artist),
backed by `PUT`/`GET /v1/library/rating(s)`. The UI uses thumbs-up /
thumbs-down icons (a filled heart read as a like even for a dislike, so
the earlier `Heart`/`HeartCrack` pair was replaced).

- **`components/EntityRating.tsx`** — the shared tri-state control
  (like / neutral / dislike; clicking the active verdict clears it).
  Kind-aware copy and aria labels, reused by the player bar (track) and
  the album and artist pages.
- **`player/useRatings.ts`** — `useRatingsMaps()` fetches all ratings once
  (TanStack Query key `["library","ratings"]`) and splits them into three
  `Map<id, "like"|"dislike">` (tracks / albums / artists);
  `useEntityRating(kind, id)` is the optimistic mutation (patches the maps
  on `onMutate`, rolls back on error, invalidates on settle).
- **Auto-skip** — `player/autoSkip.ts` holds the pure predicates
  `isDislikedEntity(trackId, parents, maps)` (disliked if the track **or**
  its album **or** its artist is disliked) and `nextPlayableIndex(...)`.
  An effect in `PlayerContext.tsx` fires only on a genuine queue *advance*
  onto a new track — disliking the **currently-playing** track leaves it
  playing rather than yanking it. A direct single-track click overrides the
  skip (`directPlayRef`).
- **`pages/LikedSongs.tsx`** (`/liked`) — liked tracks, albums, and artists
  in sections, hydrated client-side from the id-only ratings list.

Enforcement is *also* server-side and always-on (dislikes are excluded from
recommendations, likes boost them) — the client maps only drive the UI and
the optimistic auto-skip.

## Lyrics (`player/LyricsPanel.tsx`)

A button in the player bar's right cluster opens a panel over the main
area — the current track's lyrics, the line being sung highlighted, and
any timed line clickable to seek there. It follows track changes, and
closes on Escape.

- **`api/lyrics.ts`** wraps `GET /v1/lyrics/:trackId` and
  `POST /v1/lyrics/:trackId/refresh`. The gateway normalizes every
  source, so the client never sees LRC text — only
  `lines: [{start_ms, text}]`.
- **`player/activeLine.ts`** is the whole highlight: a binary search for
  the last line started by the current position. Pure, unit-tested, and
  cheap enough to run on every animation frame.
- **`player/useLyrics.ts`** is the TanStack Query wrapper. `staleTime` is
  an hour — the gateway already owns the real cache policy (a hit lives
  for months, a confirmed absence for a week), so a second client-side
  TTL would only add round-trips.

Four things are load-bearing:

- **Only the index changes trigger a render.** The panel reads
  `audio.currentTime` on `requestAnimationFrame`, like the scrubber, but
  compares the computed line index against a ref and calls `setState`
  only when it differs. A naive version re-renders the whole lyric list
  60×/s for a value that changes every few seconds.
- **The panel portals to `<body>`.** `.player` sets `backdrop-filter`,
  which makes it a containing block for fixed-position descendants — a
  `position: fixed` child would anchor to the 92px bar, not the viewport.
- **Auto-scroll yields to the user on `wheel`/`touchmove`, not
  `scroll`.** `scrollIntoView` fires `scroll` too, so a `scroll`-based
  detector would switch following off the first time the panel scrolled
  on the user's behalf. A pill offers the way back.
- **"No lyrics" and "couldn't check" are different screens.** A
  confirmed absence (`source: "none"`) offers *look again*; a 503 offers
  *try again*; a disabled gateway says so and stops. Merging them would
  render a transient outage as a permanent absence.

The refresh button re-resolves server-side and is the escape hatch when a
fuzzy provider match landed on the wrong song — the footer names the
source, so a "closest match by title and length" attribution is what
makes that button meaningful. Guests are 403'd there (it rewrites a row
the whole household reads) and get a toast.

### Offline, prefetch, and the timing nudge

- **`cache/lyricsCache.ts`** is a small IndexedDB store, keyed by track,
  in its own database. Downloading a track captures its lyrics;
  unpinning or evicting the audio drops them. That lifetime is the whole
  bound on the store's size — there is no eviction pass, because the
  audio budget already caps how many rows can exist. A user *switch*
  wipes it alongside the audio cache, in its own `try` so one failure
  can't skip the other — see "Whose cache is it" below.
- **Whose cache is it.** The audio and lyrics databases are
  origin-scoped, so nothing in them records who downloaded what.
  `auth/localOwner.ts` tags them with the owning user id (`gw_local_owner`,
  deliberately outside the `crates-music.` namespace that `clearUserData`
  sweeps) and reconciles at sign-in: a *different* user signing in wipes
  first, the same user signing back in keeps everything. Sign-out itself
  no longer wipes — it is not an identity change, and on a phone the next
  person to sign in is the same person. The cost is that the data sits on
  disk while signed out; it stays origin-scoped and the signed-out SPA
  holds no token to serve it, but devtools on that browser could read the
  DB in that window. An untagged database is *adopted*, not wiped, so the
  upgrade to tagging doesn't cost anyone their downloads once.
- **Only downloaded tracks persist.** Lyrics you merely looked at live in
  the Query cache for the session. Persisting those too would grow
  without bound and would send a whole listening history's worth of
  titles to the provider, which is what `[lyrics] external_lookup =
  false` exists to let you refuse.
- **The read path is network-first, offline-fallback.** Reading local
  first would be faster but would pin a download to whatever its lyrics
  were the day it was saved, including a wrong fuzzy match a later
  refresh already fixed. A successful fetch writes through to rows that
  *already* exist, so a download stays current without every browsed
  track creating one. When the fallback is what's on screen, the footer
  says `saved copy` and refresh is disabled.
- **Prefetch is gated on the panel being open**, and warms only the next
  queue item. Firing on every track change would send the artist and
  title of everything played to lrclib.net for tracks nobody asked to
  read.
- **`player/lyricsOffset.ts`** is a ±0.25 s per-track nudge for LRC files
  that run early or late, capped at ±5 s (past that it's the wrong song,
  and *look again* is the real fix). One localStorage key holding a
  pruned map, not a key per track. The offset is *added to the position*
  before a line is looked up, so seeking to a line subtracts it — get
  that backwards and clicking a line on a nudged track lands somewhere
  the highlight immediately corrects away from.

## Row menus (`components/RowMenu.tsx`)

The "⋯" popover carried by every result surface — track rows, album rows,
shelf covers and artist photos. One shell, three action
lists.

- **`RowMenu`** owns the trigger, placement, portalling, and dismissal.
  Callers pass entries through a render prop that receives `close`.
- **`rowMenuCoords.ts`** is the placement rule, split out so it can be
  unit-tested as arithmetic. It right-aligns the panel to the trigger,
  flips it *above* when it wouldn't fit below, and clamps into the
  viewport. The flip anchors by `bottom` rather than `top` specifically
  so the panel's real height never has to be predicted — it varies from
  3 entries (player) to ~9 (album menu), and one `MENU_H_GUESS` can't
  serve both.
- **`RowMenuItem` / `RowMenuSep` / `RowMenuExtras`** are the entry
  primitives. `RowMenuExtras` renders caller-supplied entries plus their
  trailing separator, or nothing — the Queue page uses it for reorder
  actions, which are the only touch-reachable path on phones.
- **`PlaylistPicker.tsx`** holds the "add to playlist…" submenu *and*
  `usePlaylistAdd`, the mutation shared by all three menus. The submenu
  replaces the root body in place rather than opening a second floating
  panel — nested fixed-position elements fight both outside-click
  detection and the viewport clamping above. Its toast copy comes from
  `utils/playlistAddMessage.ts`, shared with the sidebar drop target and
  the playlist page's suggestions so a duplicate ("already in “X”") reads
  the same on all three — the wording is driven by the gateway's
  `{ added, skipped }` counts, never by how many ids we submitted.

Two things that look incidental but aren't:

- **The panel body mounts only while open.** That's what makes the
  playlist submenu reset to the root view on every open without the
  shell knowing such state exists.
- **The menus resolve their tracklist at click time, not at render.**
  An album row only holds an `Album`; every action needs songs. Each one
  fetches through the shared `["album", id]` query key, which is the
  album page's own — so a warm cache resolves in a microtask and the
  click's transient user activation survives into `audio.play()`.
  Resolving eagerly instead would fire a `getAlbum` per visible row.

Artist menus are deliberately shorter than album menus: an artist has no
canonical tracklist (`sync/artistTracks.ts` synthesises one from top
songs, falling back to a bounded slice of the discography), which is
right for "play" and "queue" but a surprising thing to silently pin to
disk or paste into a playlist. Those stay album-level.

## RUM (`rum/`)

Browser-side performance telemetry. Two emitters feed
`POST /v1/diagnostics/client_events`:

- `web-vitals` 4.x — LCP / INP / CLS / FCP / TTFB → marks named
  `web-vital.<NAME>` with the library's `rating` bucket attached.
- `markEvent(name, {value_ms?, rating?, fields?})` — public API for
  custom marks. Currently used for `playback.start`.

Batched: 10 s interval flush via `fetch`, plus `pagehide` /
`visibilitychange→hidden` flush via `fetch(..., {keepalive: true})`.
In-memory cap of 50 events drops oldest. Session id is one per
page-load, persisted in `sessionStorage`.

## Sync

`SyncProvider` opens a WebSocket to `/v1/sync`, keeps the gateway's
confirmed state from `Snapshot` / `Applied` frames, and exposes
`submit(op)`.

Optimistic updates: `submit` applies the op locally at once and keeps it
in a pending ledger (`sync/pending.ts`) until its `applied`, `ack` or
`op_error` comes back carrying its `op_id`. The rendered state is the
confirmed state with the pending ops folded over it, so nothing a user
or the player does waits on the network — in particular, a track that
ends while the phone has no connectivity still advances. See
[music-sync](music-sync.md#optimistic-updates-on-the-client) for the
protocol side.

After a PWA relaunch-from-snapshot, queue items arrive as bare ids; a
`getSong` backfill effect re-hydrates `trackMeta` so the player bar,
Media Session, and row menus aren't blank.

**Reconnect.** `onclose` schedules a retry on the backoff in
`sync/reconnect.ts` (500 ms doubling to a 30 s cap, with equal jitter so
devices that dropped together don't return together), and `online` /
`visibilitychange→visible` reconnect immediately rather than waiting the
backoff out. This is not optional polish: a phone changes network
constantly, and without it a single WiFi→cellular handover wedged the tab
on a stale snapshot permanently. Every pending op is resent on each
`onopen`; the gateway de-duplicates by `op_id`.

**Heartbeat.** A socket whose network vanished — a phone asleep on Wi-Fi
power save — still reads `OPEN`, never fires `onclose`, and swallows
every `send()`. `sync/heartbeat.ts` pings every 15 s and writes the
socket off when a ping goes 10 s unanswered; returning to the foreground
or coming `online` sends a probe with a 5 s deadline. A written-off
socket is detached and replaced right away, without waiting for the
browser's own `close` to finish.

**Listening events.** `skip` and `complete` go through a durable outbox
(`api/eventOutbox.ts`, wired up in `api/eventDelivery.ts`) rather than a
one-shot POST: each event is written to localStorage with a
`client_event_id` first, then sent in batches of up to 50, and leaves the
outbox only on a 2xx. A failed request (no network) or a 408/429/5xx
keeps the batch for the next attempt — `online`, back to the foreground,
or every 30 s. Any other 4xx drops it, so one bad batch can't block the
rest. The gateway de-duplicates by `client_event_id`, so a batch that
landed but whose response was lost isn't counted twice. Delivery starts
only after the sign-in owner check, and the outbox key lives under
`crates-music.`, so a different user's leftovers are wiped, never sent.

## Offline cache + PWA (`cache/`, `pwa/`)

`cache/audioCache.ts` is an IndexedDB reimplementation of the
`crates/music-cache` contract: content-addressed by `(trackId,
bitrate, codec)`, two-budget LRU (a regular auto-cached budget plus a
separate never-evicted pinned budget), `put/get/touch/pin/unpin/
listPinned/stats/evict`. Audio is stored as whole-file blobs and
served to `<audio>` via `URL.createObjectURL` — chosen over a
Service-Worker + Cache-API approach because the gateway stream
endpoint has no HTTP Range support, so the browser must seek locally
against a stored file.

Tracks around the cursor are auto-cached (regular budget); "save for
offline" pins (pinned budget) — mirroring CLI semantics.
`downloadQuality` (original | opus128 | mp3128, in `cacheSettings.ts`)
transcodes-to-fit via the `/rest/*` proxy's `format`/`maxBitRate`
params. Budget sliders live in the Storage settings panel; lowering a
cap evicts immediately.

### The download pass, and why it isn't cache-on-play

Auto-caching runs as a debounced pass over the queue window
(`DOWNLOAD_AHEAD` items ahead, `PREFETCH_BEHIND` behind), not on the
track you just started. The selection rule is
`cache/prefetchWindow.ts:downloadTargets`.

It used to fetch on play, which meant an uncached track was pulled
**twice at once** — the `<audio>` element streaming it, and the cache
downloading it — racing each other for the same link. On mobile data
that showed up as two 2,026,005-byte requests for one 2 MB song, one
carrying `access_token` (the element) and one not (the cache).

So the pass deliberately **skips the track at the cursor while it is not
blob-backed**: that means the element is streaming it right now, and
downloading it is precisely the duplicate. It becomes eligible on the
next advance, when it falls into the behind-window and its stream has
finished. Fetching one track *ahead* costs the same bytes as fetching
the current one late, except those bytes replace the next streaming
fetch instead of duplicating this one — so steady-state playback through
a queue is one fetch per track instead of two.

`DOWNLOAD_SETTLE_MS` debounces the pass so skipping through six tracks
downloads only where you land, and `cacheTrack` is inflight-deduped so
the pass, a bulk "cache liked" sweep and a manual download can't each
pull the same file.

The service worker (vite-plugin-pwa, `autoUpdate`) precaches the app
shell only — API routes are NetworkOnly and audio bypasses the SW
entirely. `pwa/installPrompt.ts` captures `beforeinstallprompt` at
module load (Chromium fires it once, early) and surfaces an "Install
as app" button in Settings; iOS gets a Share → Add to Home Screen
hint instead.

### System bars and `--safe-b`

`index.html` sets `viewport-fit=cover`, so the app paints **behind** the
system chrome — the iPhone notch and home indicator, Android's
gesture-nav pill. Nothing in the layout shrinks to avoid them: `.shell`
is a full `100dvh` grid and the player bar pads *itself* back out. That
makes the inset value load-bearing.

Every bottom-anchored rule reads `--safe-b` (`tokens.css`), never raw
`env(safe-area-inset-bottom)` — the player bar's height and padding, the
toast stack's offset, the mobile sidebar drawer. Change the token, not
the call sites.

The token exists because **Chrome on Android reports
`env(safe-area-inset-bottom): 0` for the gesture bar in an installed
PWA** while still honouring `viewport-fit=cover`: we opt into
edge-to-edge and then compensate by zero, so the pill lands on top of the
player bar (reported on a Pixel, 2026-08-03 — the whole bar was
unreachable). No API reports the real height when `env()` lies, so
`--safe-b` applies a **floor** of 32px instead, scoped to
`(display-mode: standalone) and (pointer: coarse)`:

- iOS reports a true 34px, which is larger, so `max()` leaves it alone.
- A desktop browser or an ordinary mobile tab — where Chrome insets the
  viewport itself and 0 *is* correct — never matches the query.
- 32px covers Android gesture nav (24–32dp). A device on three-button
  navigation (48dp) would still clip; bump the floor if that turns up.

The top inset is deliberately not compensated — Chrome lays the PWA out
below the status bar in practice, and padding it too would double the
gap. If content ever appears under the status bar, that's the same bug
at the other end and wants a matching `--safe-t`.

## Build

```bash
npm run build
# Outputs to apps/web/dist/
# Main bundle: ~151 KB JS gzipped; the 3-D latent-space view is
# code-split into a lazy ~246 KB chunk (three.js) loaded on demand.
```

In production the gateway serves `dist/` itself: set
`server.static_dir` in `gateway.toml` and the gateway hosts the SPA
(with an SPA fallback for client-routed paths) from the same origin —
which is what the OAuth redirect URIs and the PWA manifest/SW assume.
The docker gateway image bakes the built SPA in.

## Tests

289 Vitest tests across 32 files at last count — pure-logic helpers
(search ranking, latent-space binning, sync reducer, recommend
filter shape, scrobble/skip producers, autoplay seeds + settings,
auto-skip predicates, output-device preference, install prompt,
settings nav, row-menu placement, bulk-download outcomes,
most-played ranking, active lyric line, lyric timing offsets) plus the
IndexedDB audio- and lyrics-cache suites (fake-indexeddb).
React-component tests and Playwright end-to-end suites are not yet
in. The build still runs `tsc -b` which catches refactor breakage.

```bash
cd apps/web && npx vitest run
```

## Known gaps

- **Real-device PWA verification.** Install-to-home-screen,
  airplane-mode offline launch + playback, and screen-off background
  audio can't be tested headless and are still open.
- **No keyboard shortcuts.** No spacebar-to-play, no arrow-key
  seek. Listenable to-do.
- **No accessibility audit.** Tailwind's default focus rings are
  retained, but we haven't audited keyboard navigation or
  screen-reader behaviour.
- **No internationalization.** Strings are hardcoded English.
- **No analytics in the marketing sense.** RUM is internal-only
  (feeds `/diagnostics`); no third-party trackers.
- **No React-component tests.** Vitest covers logic helpers; the
  components are eyeball-tested.
