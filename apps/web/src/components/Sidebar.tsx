// The navigation drawer: search, pages, playlists, settings. It slides in over
// every page and closes after a click. Browsing lives on the shelf, so this
// holds what isn't a shelf. While a song is being dragged Layout opens it by
// itself, because the playlists in it are the drop targets.
//
// Sub-items match the URL exactly; their parent stays active for any sub-page.

import { Boxes, Disc, Download, Heart, Library, ListMusic, ListOrdered, LogOut, Radio, Search, Plus, SlidersHorizontal } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { addTrackToPlaylist, listPlaylists } from "../api/playlists";
import { getTrackDragData, isTrackDrag } from "../dnd/trackDrag";
import { Link, navigate, useRoute } from "../router";
import { useToast } from "../toast/ToastContext";
import { playlistAddMessage } from "../utils/playlistAddMessage";
import { useAuth } from "../auth/AuthContext";
import { BrandMark } from "./BrandMark";
import { useCreatePlaylist } from "./useCreatePlaylist";

interface SubItem {
  to: string;
  label: string;
}

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  /** When set, the item is active for any path that starts with this
   *  prefix (so /albums/abc still highlights "albums"). */
  prefix?: string;
  /** Sub-items rendered below the parent. They share the parent's prefix
   *  for active highlighting; matching uses exact path equality. */
  subs?: readonly SubItem[];
}

const SECTION_SUBS = [
  { to: "/recent", label: "recently added" },
  { to: "/most-played", label: "most played" },
  { to: "/random", label: "random" },
] as const;

const BROWSE: NavItem[] = [
  { to: "/", label: "shelf", icon: <Library size={18} strokeWidth={1.5} /> },
  {
    to: "/sleeve",
    label: "now playing",
    icon: <Disc size={18} strokeWidth={1.5} />,
  },
  {
    to: "/queue",
    label: "queue",
    icon: <ListOrdered size={18} strokeWidth={1.5} />,
  },
  {
    to: "/tracks",
    label: "all songs",
    icon: <ListMusic size={18} strokeWidth={1.5} />,
    prefix: "/tracks",
    subs: SECTION_SUBS.map((s) => ({ to: `/tracks${s.to}`, label: s.label })),
  },
  {
    to: "/liked",
    label: "liked",
    icon: <Heart size={18} strokeWidth={1.5} />,
  },
  {
    to: "/station",
    label: "station",
    icon: <Radio size={18} strokeWidth={1.5} />,
  },
  {
    to: "/crates",
    label: "dig through crates",
    icon: <Boxes size={18} strokeWidth={1.5} />,
  },
  {
    to: "/downloads",
    label: "downloads",
    icon: <Download size={18} strokeWidth={1.5} />,
  },
];

const SYSTEM: NavItem[] = [
  {
    // Settings now also hosts diagnostics (interleaved by domain in the
    // settings rail), so the sidebar's "system" group is a single link.
    to: "/settings/account",
    label: "settings",
    icon: <SlidersHorizontal size={18} strokeWidth={1.5} />,
    prefix: "/settings",
  },
];

interface SidebarProps {
  /** A song is being dragged: open, and show only what it can be dropped on. */
  dropping?: boolean;
  open?: boolean;
  /** Called when a navigation inside the sidebar should dismiss the
   *  drawer (same-page navigations don't remount Layout, so closing
   *  can't rely on remount alone). */
  onClose?: () => void;
}

export function Sidebar({
  open = false,
  dropping = false,
  onClose,
}: SidebarProps = {}) {
  const { path, search } = useRoute();
  const isParentActive = (item: NavItem) => {
    if (item.prefix && (path === item.prefix || path.startsWith(item.prefix + "/"))) return true;
    return path === item.to;
  };
  // Sub-rows match the URL exactly. The bare section path (e.g. /albums)
  // is the "all" view and lights up the parent only — no sub gets the
  // active state on bare paths.
  const isSubActive = (_parent: NavItem, sub: SubItem) => path === sub.to;

  // Keep the input controlled. When the user is on /search?q=foo, mirror
  // that into the input so back/forward in browser history reflects in the
  // box. We don't navigate per keystroke — only on Enter — so live typing
  // doesn't push history entries.
  const initial =
    path === "/search"
      ? (new URLSearchParams(search).get("q") ?? "")
      : "";
  const [query, setQuery] = useState(initial);
  useEffect(() => {
    if (path === "/search") {
      setQuery(new URLSearchParams(search).get("q") ?? "");
    }
  }, [path, search]);

  function submitSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q.length === 0) return;
    navigate(`/search?q=${encodeURIComponent(q)}`);
    onClose?.(); // it's a navigation — dismiss the drawer like a link click
  }

  const queryClient = useQueryClient();
  const toast = useToast();
  // Playlist id currently under a track drag (desktop DnD) — drives the
  // drop-target highlight. See dnd/trackDrag; touch never starts a drag.
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  async function handleDropOnPlaylist(
    e: React.DragEvent,
    playlistId: string,
    playlistName: string,
  ) {
    e.preventDefault();
    setDropTargetId(null);
    const trackId = getTrackDragData(e.dataTransfer);
    if (!trackId) return;
    try {
      const result = await addTrackToPlaylist(playlistId, trackId);
      const { message, variant } = playlistAddMessage(playlistName, result);
      toast(message, { variant });
      // Refresh the target playlist if it's open, plus the list (counts).
      await queryClient.invalidateQueries({ queryKey: ["playlist", playlistId] });
      await queryClient.invalidateQueries({ queryKey: ["playlists"] });
    } catch (err) {
      toast(`couldn't add to ${playlistName}: ${(err as Error).message}`, {
        variant: "error",
      });
    }
  }
  // Shared cache key with TrackRowMenu's playlist picker — both surfaces
  // refetch via the same `["playlists"]` invalidation after a create or
  // edit, so navigating away and back doesn't cause a redundant fetch.
  const playlistsQ = useQuery({
    queryKey: ["playlists"],
    queryFn: listPlaylists,
    staleTime: 60_000,
  });
  const { create: newPlaylist, creating } = useCreatePlaylist();
  const { logout } = useAuth();

  return (
    <aside
      className={`sidebar ${open || dropping ? "is-open" : ""} ${dropping ? "is-dropping" : ""}`}
      // Delegated close-on-navigate: any anchor click inside the drawer
      // (nav items, sub-items, playlists) dismisses it. Buttons (search
      // submit, new-playlist) intentionally keep it open.
      onClick={(e) => {
        if (onClose && (e.target as HTMLElement).closest("a")) onClose();
      }}
    >
      <div className="brand">
        <BrandMark size={28} />
        <span className="word">crates</span>
      </div>

      <div className="search-box">
        <form onSubmit={submitSearch} className="relative">
          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-fg-faint pointer-events-none">
            <Search size={14} strokeWidth={1.5} />
          </span>
          <input
            type="search"
            placeholder="search albums, artists, tracks…"
            className="search-input"
            aria-label="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>
      </div>

      <div className="nav-group">browse</div>
      {BROWSE.map((item) => (
        <div key={item.to}>
          <Link
            to={item.to}
            className={`nav-item ${isParentActive(item) ? "is-active" : ""}`}
          >
            {item.icon}
            <span>{item.label}</span>
          </Link>
          {item.subs && (
            <div
              className={`nav-subs ${isParentActive(item) ? "" : "is-collapsed"}`.trim()}
            >
              {item.subs.map((sub) => (
                <Link
                  key={sub.to}
                  to={sub.to}
                  className={`nav-item is-sub ${isSubActive(item, sub) ? "is-active" : ""}`}
                >
                  <span>{sub.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      ))}

      <div className="nav-group for-drop">
        {dropping ? "drop it on a playlist" : "playlists"}
      </div>
      <button
        className="nav-item nav-item-button"
        onClick={() => void newPlaylist()}
        disabled={creating}
        type="button"
      >
        <Plus size={18} strokeWidth={1.5} />
        <span>{creating ? "creating…" : "new playlist"}</span>
      </button>
      {playlistsQ.data && playlistsQ.data.length > 0 && (
        <div className="nav-subs for-drop">
          {playlistsQ.data.map((p) => {
            const to = `/playlists/${p.id}`;
            const isDropTarget = dropTargetId === p.id;
            return (
              <Link
                key={p.id}
                to={to}
                className={`nav-item is-sub ${path === to ? "is-active" : ""} ${
                  isDropTarget ? "is-drop-target" : ""
                }`}
                // Drop target for desktop track drags. dragover must
                // preventDefault to permit the drop; we only do so for our
                // own track payload so file/text drags pass through inert.
                onDragOver={(e) => {
                  if (!isTrackDrag(e.dataTransfer)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  if (dropTargetId !== p.id) setDropTargetId(p.id);
                }}
                onDragLeave={() => {
                  if (dropTargetId === p.id) setDropTargetId(null);
                }}
                onDrop={(e) => void handleDropOnPlaylist(e, p.id, p.name)}
              >
                <span className="truncate" title={p.name}>{p.name}</span>
              </Link>
            );
          })}
        </div>
      )}

      <div className="nav-group" style={{ marginTop: "auto", paddingTop: "var(--space-5)" }}>
        system
      </div>
      {SYSTEM.map((item) => (
        <div key={item.to}>
          <Link
            to={item.to}
            className={`nav-item ${isParentActive(item) ? "is-active" : ""}`}
          >
            {item.icon}
            <span>{item.label}</span>
          </Link>
          {item.subs && (
            <div className="nav-subs">
              {item.subs.map((sub) => (
                <Link
                  key={sub.to}
                  to={sub.to}
                  className={`nav-item is-sub ${isSubActive(item, sub) ? "is-active" : ""}`}
                >
                  <span>{sub.label}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      ))}
      <button
        type="button"
        className="nav-item nav-item-button"
        onClick={() => void logout()}
      >
        <LogOut size={18} strokeWidth={1.5} />
        <span>sign out</span>
      </button>
    </aside>
  );
}
