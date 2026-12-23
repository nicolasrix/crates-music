// The header every page shares. Its words are the shelves themselves, so
// browsing is always one click away. On the shelf the search box filters what
// is standing there; Enter searches everything, songs and artists included.

import { CloudOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useOnline } from "../cache/useOnline";
import { SHELF_VIEWS, shelfPath, type ShelfView } from "../recordPages";
import { Link, navigate, useRoute } from "../router";
import { NavMenuButton } from "./Layout";

export function SiteHead({
  view,
  onFilter,
}: {
  /** The shelf being shown, on the shelf page. */
  view?: ShelfView;
  onFilter?: { value: string; set: (value: string) => void };
}) {
  const { path, search } = useRoute();
  const online = useOnline();
  const searched = path.startsWith("/search")
    ? (new URLSearchParams(search).get("q") ?? "")
    : "";
  const [draft, setDraft] = useState(searched);
  useEffect(() => setDraft(searched), [searched]);
  const value = onFilter?.value ?? draft;

  // The words scroll sideways on a phone; keep the current one in sight.
  const viewsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = viewsRef.current;
    const current = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && current) {
      row.scrollLeft =
        current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
    }
  }, [view]);

  return (
    <header className="site-head">
      <NavMenuButton />
      <Link to="/" className="site-name">
        crates
      </Link>
      <nav className="site-views" aria-label="shelves" ref={viewsRef}>
        {SHELF_VIEWS.map((v) => (
          <Link
            key={v.view}
            to={shelfPath(v.view)}
            {...(v.view === view ? { "aria-current": "page" } : {})}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      {!online && (
        <span
          className="site-offline"
          title="only downloaded and recently played songs will play"
        >
          <CloudOff size={18} aria-hidden /> offline
        </span>
      )}
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const q = value.trim();
          if (q) navigate(`/search?q=${encodeURIComponent(q)}`);
        }}
      >
        <input
          type="search"
          placeholder={onFilter ? "find a record" : "search"}
          aria-label={onFilter ? "find a record" : "search"}
          value={value}
          onChange={(e) => (onFilter?.set ?? setDraft)(e.target.value)}
        />
      </form>
    </header>
  );
}
