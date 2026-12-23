// Home: the whole library as record spines. Each album is printed in an ink
// taken from its cover (color/inks); clicking a spine turns it around, clicking
// the cover opens its sleeve. `?by=` picks the shelf.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { Album } from "../api/types";
import { familySwatch } from "../color/inks";
import { useCoverInks } from "../color/inkStore";
import { Layout } from "../components/Layout";
import { SiteHead } from "../components/SiteHead";
import { shelfViewFrom, type ShelfView } from "../recordPages";
import { Link, useRoute } from "../router";
import { PackedShelf } from "../shelf/PackedShelf";
import { PlaylistShelves } from "../shelf/PlaylistShelves";
import { packRows, sectionStarts, sortShelf } from "../shelf/shelfLayout";
import { useLibrary } from "../shelf/useLibrary";
import { useShelfSize } from "../shelf/useShelfSize";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";

const PHONE_FACE_EVERY = 3;

// Coming back from a sleeve should land on the same spot of the same shelf.
let remembered: { view: ShelfView; query: string; scroll: number } = {
  view: "colour",
  query: "",
  scroll: 0,
};

const isColourView = (v: ShelfView) => v === "colour" || v === "singles";
const hasDividers = (v: ShelfView) =>
  v === "year" || v === "artist" || v === "genre";
const newSeed = () => Math.floor(Math.random() * 2 ** 31);

const EMPTY: Partial<Record<ShelfView, string>> = {
  played: "nothing has been played yet.",
  singles: "no singles in your library.",
};

export function Shelf() {
  const { search } = useRoute();
  const view = shelfViewFrom(search) ?? remembered.view;
  const { query: albumsQ, albums, byId } = useLibrary();
  const covers = useCoverInks(albums);
  const colouring = covers.read < covers.total;

  const [query, setQuery] = useState(remembered.query);
  const [seed, setSeed] = useState(newSeed);

  const rootRef = useRef<HTMLDivElement>(null);
  const { width, height } = useShelfSize(rootRef);
  const phone = useMediaQuery(PHONE);

  // While covers are still being read, colour order would reshuffle the shelf
  // on every batch. Keep the order still and let the spines colour in.
  const inkOrder = useMemo(
    () => (colouring ? () => 0 : (a: Album) => covers.inkOf(a).order),
    [colouring, covers.inkOf],
  );
  const rows = useMemo(
    () =>
      view === "playlists"
        ? []
        : packRows(sortShelf(albums, view, { inkOrder, seed }, query), {
            width,
            faceSize: height,
            faceEvery: phone ? PHONE_FACE_EVERY : 1,
            dividers: hasDividers(view),
          }),
    [albums, view, inkOrder, seed, query, width, height, phone],
  );
  const sections = useMemo(
    () => (colouring && isColourView(view) ? [] : sectionStarts(rows)),
    [rows, colouring, view],
  );

  useShelfScroll(rootRef, view, rows.length > 0 || view === "playlists");
  useEffect(() => {
    remembered = { ...remembered, view, query };
  }, [view, query]);

  const filter = (value: string) => {
    setQuery(value);
    scroller(rootRef)?.scrollTo(0, 0);
  };
  const jumpTo = (row: number) =>
    rootRef.current?.querySelectorAll(".shelf-row")[row]?.scrollIntoView();

  return (
    <Layout
      head={<SiteHead view={view} onFilter={{ value: query, set: filter }} />}
    >
      <div className="shelf" ref={rootRef}>
        {sections.length > 1 && (
          <nav className="shelf-jump" aria-label="jump to">
            {sections.map(({ section, row }) =>
              isColourView(view) ? (
                <button
                  key={section}
                  type="button"
                  className="shelf-swatch"
                  style={{ background: familySwatch(section) }}
                  aria-label={section}
                  title={section}
                  onClick={() => jumpTo(row)}
                />
              ) : (
                <button key={section} type="button" onClick={() => jumpTo(row)}>
                  {section}
                </button>
              ),
            )}
          </nav>
        )}

        {query.trim() && (
          <p className="shelf-note">
            <Link to={`/search?q=${encodeURIComponent(query.trim())}`}>
              search songs and artists for “{query.trim()}”
            </Link>
          </p>
        )}
        {view === "random" && rows.length > 0 && (
          <p className="shelf-note">
            <button type="button" onClick={() => setSeed(newSeed())}>
              shuffle again
            </button>
          </p>
        )}
        {albumsQ.isPending && <p className="shelf-note">loading your records…</p>}
        {albumsQ.isError && (
          <p className="shelf-note">
            couldn’t load your records.{" "}
            <button type="button" onClick={() => void albumsQ.refetch()}>
              try again
            </button>
          </p>
        )}
        {albumsQ.isSuccess &&
          view !== "playlists" &&
          rows.length === 0 &&
          width > 0 && (
            <p className="shelf-note">
              {query.trim()
                ? `no record matches “${query.trim()}”.`
                : (EMPTY[view] ?? "nothing on this shelf yet.")}
            </p>
          )}
        {colouring && (
          <p className="shelf-note" role="status">
            reading the colours of your covers, {covers.read} of {covers.total}
          </p>
        )}

        {view === "playlists" ? (
          <PlaylistShelves library={byId} query={query} />
        ) : (
          <PackedShelf
            rows={rows}
            width={width}
            height={height}
            inkOf={covers.inkOf}
          />
        )}
      </div>
    </Layout>
  );
}

const scroller = (ref: { current: HTMLElement | null }) =>
  ref.current?.closest("main") ?? null;

/** Returns to the remembered spot when the page opens on the same shelf, and
 *  starts every other shelf at the top. */
function useShelfScroll(
  ref: { current: HTMLElement | null },
  view: ShelfView,
  ready: boolean,
) {
  const target = useRef(remembered.view === view ? remembered.scroll : 0);
  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    target.current = 0;
    scroller(ref)?.scrollTo(0, 0);
  }, [ref, view]);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const main = scroller(ref);
    if (!main || !ready) return;
    if (!placed.current) main.scrollTop = target.current;
    placed.current = true;
    const save = () => {
      remembered = { ...remembered, scroll: main.scrollTop };
    };
    main.addEventListener("scroll", save, { passive: true });
    return () => main.removeEventListener("scroll", save);
  }, [ref, ready]);
}
