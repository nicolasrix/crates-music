// The frame around every page: the shared header, the page, and a navigation
// drawer. The player bar is a sibling, rendered in App.tsx.
//
// The drawer's open state lives here, not app-wide, on purpose: a route change
// that remounts Layout closes it, and same-page navigations close it through
// Sidebar's onClose.

import { Menu } from "lucide-react";
import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { isTrackDrag } from "../dnd/trackDrag";
import { useArtworkOnMain, type Palette } from "./ArtworkPalette";
import { Sidebar } from "./Sidebar";
import { SiteHead } from "./SiteHead";

const OpenNav = createContext<() => void>(() => {});

/** Opens the navigation drawer. */
export function NavMenuButton() {
  return (
    <button
      type="button"
      className="nav-menu-button"
      onClick={useContext(OpenNav)}
      aria-label="open navigation"
    >
      <Menu size={24} strokeWidth={2} />
    </button>
  );
}

interface LayoutProps {
  children: ReactNode;
  /** Replaces the shared header; null for pages that bring their own. */
  head?: ReactNode;
  /** Artwork accents (`--art-*`) for the page. */
  palette?: Palette | null;
}

export function Layout({ children, head, palette }: LayoutProps) {
  useArtworkOnMain(palette ?? null);
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const dragging = useTrackDragging();

  return (
    <>
      <Sidebar
        open={navOpen}
        dropping={dragging}
        onClose={() => setNavOpen(false)}
      />
      {navOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setNavOpen(false)}
          aria-hidden="true"
        />
      )}
      <main>
        <OpenNav.Provider value={() => setNavOpen(true)}>
          {head === undefined ? <SiteHead /> : head}
          {children}
        </OpenNav.Provider>
      </main>
    </>
  );
}

/** True while a song is being dragged. The playlists it can be dropped on are
 *  in the drawer, so the drawer has to come out by itself. */
function useTrackDragging(): boolean {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const start = (e: DragEvent) => {
      if (!e.dataTransfer || !isTrackDrag(e.dataTransfer)) return;
      // Chrome cancels a drag whose page changes during dragstart.
      setTimeout(() => setDragging(true), 0);
    };
    const end = () => setTimeout(() => setDragging(false), 0);
    window.addEventListener("dragstart", start);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragend", end);
    };
  }, []);
  return dragging;
}
