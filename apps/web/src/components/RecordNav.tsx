import { shelfPath } from "../recordPages";
import { Link, useRoute } from "../router";
import { NavMenuButton } from "./Layout";

const LINKS = [
  ["/", "shelf"],
  [shelfPath("playlists"), "playlists"],
  ["/sleeve", "playing"],
  ["/liked", "liked"],
  ["/search", "search"],
] as const;

/** Navigation on the pages printed in a cover's inks. */
export function RecordNav() {
  const { path } = useRoute();
  return (
    <nav className="record-nav" aria-label="pages">
      <NavMenuButton />
      {LINKS.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          {...(path === to ? { "aria-current": "page" } : {})}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
