import { ComponentType, useEffect, useState, type CSSProperties } from "react";

import { useAuth } from "./auth/AuthContext";
import { AudioCacheProvider } from "./cache/AudioCacheContext";
import { readableOn } from "./color/inks";
import { useCoverInk } from "./color/inkStore";
import { MOVE_MS } from "./motion/timing";
import { isTravelling } from "./motion/travel";
import { Artist } from "./pages/Artist";
import { Callback } from "./pages/Callback";
import { Crates } from "./pages/Crates";
import { Downloads } from "./pages/Downloads";
import { Ingest } from "./pages/diagnostics/Ingest";
import { Listening } from "./pages/diagnostics/Listening";
import { Recommender } from "./pages/diagnostics/Recommender";
import { Rum } from "./pages/diagnostics/Rum";
import { Tracing } from "./pages/diagnostics/Tracing";
import { LatentSpace } from "./pages/LatentSpace";
import { LikedSongs } from "./pages/LikedSongs";
import { Playlist } from "./pages/Playlist";
import { Queue } from "./pages/Queue";
import { Search } from "./pages/Search";
import { SearchBucket } from "./pages/SearchBucket";
import { Shelf } from "./pages/Shelf";
import { SignIn } from "./pages/SignIn";
import { Sleeve } from "./pages/Sleeve";
import { Station } from "./pages/Station";
import { Tracks } from "./pages/Tracks";
import { AutoplayProvider } from "./player/AutoplayContext";
import { PlayModeProvider } from "./player/PlayModeContext";
import { PlayerBar } from "./player/PlayerBar";
import { PlayerProvider, usePlayer } from "./player/PlayerContext";
import { detailId, movedTo, sleeveHasPlayer } from "./recordPages";
import { modeFromSlug } from "./pages/listMode";
import { useRoute } from "./router";
import { initRum } from "./rum";
import { useLocalOwnerReconcile } from "./auth/useLocalOwnerReconcile";
import { useIsAdmin } from "./auth/useWhoami";
import { DEFAULT_PANEL, panelVisible } from "./settings/nav";
import { AboutPanel } from "./settings/panels/AboutPanel";
import { AccountPanel } from "./settings/panels/AccountPanel";
import { AppearancePanel } from "./settings/panels/AppearancePanel";
import { AutoplayPanel } from "./settings/panels/AutoplayPanel";
import { CoversPanel } from "./settings/panels/CoversPanel";
import { GuestsPanel } from "./settings/panels/GuestsPanel";
import { PlaybackPanel } from "./settings/panels/PlaybackPanel";
import { StoragePanel } from "./settings/panels/StoragePanel";
import { SettingsShell } from "./settings/SettingsShell";
import { SyncProvider } from "./sync/SyncContext";
import { ToastProvider } from "./toast/ToastContext";

export function App() {
  const { path } = useRoute();
  const { tokens } = useAuth();

  // Claims the offline cache + prefs for whoever just signed in, wiping
  // them first if they belonged to a different user. Called before the
  // early returns below so the hook order stays stable across routes.
  useLocalOwnerReconcile();

  useEffect(() => {
    if (tokens) initRum();
  }, [tokens]);

  if (path === "/oauth/callback") return <Callback />;
  if (!tokens) return <SignIn />;

  return (
    // ToastProvider sits outside SyncProvider so the sync layer can
    // surface rejected ops (`op_error`) as toasts.
    <ToastProvider>
      <SyncProvider>
        <AudioCacheProvider>
          <PlayerProvider>
            <AutoplayProvider>
              {/* PlayModeProvider is inside AutoplayProvider: smart
                  shuffle marks its mixed-in tracks as recommendations
                  through the same provenance set autoplay uses. */}
              <PlayModeProvider>
                <Shell path={path} />
              </PlayModeProvider>
            </AutoplayProvider>
          </PlayerProvider>
        </AudioCacheProvider>
      </SyncProvider>
    </ToastProvider>
  );
}

// The whole app stands in the light of the playing record: its ink tints the
// background of every page. A sleeve showing the playing album has the controls
// in its track list, so the player bar steps aside there.
function Shell({ path }: { path: string }) {
  const { nowPlaying } = usePlayer();
  const { ground } = useCoverInk(
    nowPlaying?.coverArt,
    nowPlaying?.album ?? nowPlaying?.title ?? "",
  );
  return (
    <div
      className="shell"
      style={
        (nowPlaying
          ? { "--ground": ground, "--on-ground": readableOn(ground) }
          : {}) as CSSProperties
      }
    >
      <Routed path={path} />
      <Bar shown={!sleeveHasPlayer(path, nowPlaying?.albumId)} />
    </div>
  );
}

/** Leaves downwards when the record on the page starts to play. Page changes
 *  move the bar themselves. */
function Bar({ shown }: { shown: boolean }) {
  const [state, setState] = useState({ shown, leaving: false });
  if (state.shown !== shown) {
    setState({ shown, leaving: !shown && !isTravelling() });
  }
  useEffect(() => {
    if (!state.leaving) return;
    const timer = setTimeout(
      () => setState((s) => ({ ...s, leaving: false })),
      MOVE_MS,
    );
    return () => clearTimeout(timer);
  }, [state.leaving]);
  return shown || state.leaving ? <PlayerBar leaving={!shown} /> : null;
}

function Routed({ path }: { path: string }) {
  const moved = movedTo(path);
  if (moved) return <Redirect to={moved} />;

  const albumId = detailId(path, "albums");
  if (albumId) return <Sleeve albumId={albumId} />;
  const artistId = detailId(path, "artists");
  if (artistId) return <Artist id={artistId} />;

  let m = path.match(/^\/tracks(?:\/(recent|most-played|random))?$/);
  if (m) return <Tracks mode={modeFromSlug(m[1])} />;

  // /playlists/:id → playlist detail
  m = path.match(/^\/playlists\/([^/]+)$/);
  if (m && m[1]) return <Playlist id={m[1]} />;

  if (path === "/sleeve") return <Sleeve albumId={null} />;
  if (path === "/crates") return <Crates />;
  if (path === "/search") return <Search />;
  if (path === "/search/artists") return <SearchBucket bucket="artists" />;
  if (path === "/search/albums") return <SearchBucket bucket="albums" />;
  if (path === "/search/tracks") return <SearchBucket bucket="tracks" />;
  if (path === "/queue") return <Queue />;
  if (path === "/liked") return <LikedSongs />;
  if (path === "/downloads") return <Downloads />;
  if (path === "/station") return <Station />;
  // Settings shell — /settings and /settings/<panel>. Bare /settings renders
  // the default panel without redirecting (no history churn); an unknown
  // panel falls back to the default too.
  m = path.match(/^\/settings(?:\/([^/]+))?$/);
  if (m) {
    const id = m[1] && SETTINGS_PANELS[m[1]] ? m[1] : DEFAULT_PANEL;
    return <SettingsRoute id={id} />;
  }

  // Legacy /diagnostics/* → /settings/* (old bookmarks / external links).
  m = path.match(/^\/diagnostics(?:\/([^/]+))?$/);
  if (m) {
    const target = m[1] && SETTINGS_PANELS[m[1]] ? m[1] : "recommender";
    return <Redirect to={`/settings/${target}`} />;
  }

  return <Shelf />;
}

// Renders a settings panel, downgrading admin-only ("observe") panels to
// the default for non-admins. Kept as its own component so the role hook
// runs unconditionally (Routed's body has conditional early returns).
// Fails closed: while whoami is still resolving, `useIsAdmin()` is false,
// so a deep-linked observe panel shows the default panel until identity
// confirms admin — never the reverse.
function SettingsRoute({ id }: { id: string }) {
  const isAdmin = useIsAdmin();
  const effectiveId = panelVisible(id, isAdmin) ? id : DEFAULT_PANEL;
  const Panel = SETTINGS_PANELS[effectiveId]!;
  return (
    <SettingsShell active={effectiveId}>
      <Panel />
    </SettingsShell>
  );
}

// Maps a settings/diagnostics panel id (also the URL slug) to its component.
// Single source for the router; the rail's order + labels live in
// settings/nav, keyed by the same ids.
const SETTINGS_PANELS: Record<string, ComponentType> = {
  account: AccountPanel,
  guests: GuestsPanel,
  playback: PlaybackPanel,
  appearance: AppearancePanel,
  autoplay: AutoplayPanel,
  storage: StoragePanel,
  covers: CoversPanel,
  about: AboutPanel,
  recommender: Recommender,
  listening: Listening,
  latent: LatentSpace,
  ingest: Ingest,
  tracing: Tracing,
  rum: Rum,
};

// URL-replace redirect (no extra history entry, so Back doesn't bounce off
// the old path straight back to where the user came from).
function Redirect({ to }: { to: string }) {
  useEffect(() => {
    history.replaceState(null, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, [to]);
  return null;
}
