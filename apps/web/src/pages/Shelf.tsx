// The whole library as record spines. Each album is printed in an ink taken
// from its cover (color/inks); clicking a spine turns it around, clicking the
// cover opens its sleeve.

import { useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { listAllAlbums } from "../api/client";
import type { Album } from "../api/types";
import { familySwatch } from "../color/inks";
import { useCoverInks } from "../color/inkStore";
import { Layout, NavMenuButton } from "../components/Layout";
import { usePlayer } from "../player/PlayerContext";
import {
  defaultFace,
  packRows,
  sectionStarts,
  SHELF_SORTS,
  sortShelf,
  type ShelfSort,
} from "../shelf/shelfLayout";
import { ShelfRow } from "../shelf/ShelfRow";
import { usePlayback } from "../sync/usePlayback";
import { useToast } from "../toast/ToastContext";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";

const NO_ALBUMS: Album[] = [];
const PHONE_FACE_EVERY = 3;

// Coming back from a sleeve should land on the same spot of the same shelf.
let remembered: { sort: ShelfSort; query: string; scroll: number } = {
  sort: "colour",
  query: "",
  scroll: 0,
};

const isColourSort = (sort: ShelfSort) => sort === "colour" || sort === "singles";

export function Shelf() {
  const albumsQ = useQuery({
    queryKey: ["albums", "newest", "all"],
    queryFn: () => listAllAlbums("newest"),
    staleTime: 60_000,
  });
  const albums = albumsQ.data ?? NO_ALBUMS;
  const covers = useCoverInks(albums);
  const colouring = covers.read < covers.total;

  const [sort, setSort] = useState(remembered.sort);
  const [query, setQuery] = useState(remembered.query);
  const [faces, setFaces] = useState<ReadonlyMap<number, string>>(new Map());
  const { nowPlaying } = usePlayer();
  const { playAlbum } = usePlayback();
  const toast = useToast();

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
      packRows(sortShelf(albums, sort, inkOrder, query), {
        width,
        faceSize: height,
        faceEvery: phone ? PHONE_FACE_EVERY : 1,
        dividers: sort === "year" || sort === "artist",
      }),
    [albums, sort, inkOrder, query, width, height, phone],
  );
  const sections = useMemo(
    () => (colouring && isColourSort(sort) ? [] : sectionStarts(rows)),
    [rows, colouring, sort],
  );
  // Row numbers mean something else once the shelf is laid out again.
  useEffect(() => setFaces(new Map()), [sort, query, width, inkOrder]);

  useRememberedScroll(rootRef, rows.length > 0);
  useEffect(() => {
    remembered = { ...remembered, sort, query };
  }, [sort, query]);

  const show = (next: { sort?: ShelfSort; query?: string }) => {
    if (next.sort) setSort(next.sort);
    if (next.query !== undefined) setQuery(next.query);
    scroller(rootRef)?.scrollTo(0, 0);
  };
  const play = useCallback(
    (id: string) => {
      playAlbum(id).catch(() => toast("couldn’t play that album", { variant: "error" }));
    },
    [playAlbum, toast],
  );
  const jumpTo = (row: number) =>
    rootRef.current?.querySelectorAll(".shelf-row")[row]?.scrollIntoView();

  const ground = nowPlaying
    ? covers.inkOf({ coverArt: nowPlaying.coverArt, name: "" }).ground
    : undefined;

  return (
    <Layout bare>
      <div
        className="shelf"
        ref={rootRef}
        style={(ground ? { "--ground": ground } : {}) as CSSProperties}
      >
        <header className="shelf-head">
          <NavMenuButton />
          <h1>crates</h1>
          <div className="shelf-sorts" role="group" aria-label="sort the shelf">
            {SHELF_SORTS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={s === sort}
                onClick={() => show({ sort: s })}
              >
                {s}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="shelf-find"
            placeholder="find a record"
            aria-label="find a record"
            value={query}
            onChange={(e) => show({ query: e.target.value })}
          />
        </header>

        {sections.length > 1 && (
          <nav className="shelf-jump" aria-label="jump to">
            {sections.map(({ section, row }) =>
              isColourSort(sort) ? (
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

        {albumsQ.isPending && <p className="shelf-note">loading your records…</p>}
        {albumsQ.isError && (
          <p className="shelf-note">
            couldn’t load your records.{" "}
            <button type="button" onClick={() => void albumsQ.refetch()}>
              try again
            </button>
          </p>
        )}
        {albumsQ.isSuccess && rows.length === 0 && width > 0 && (
          <p className="shelf-note">
            {query ? `no record matches “${query}”.` : "nothing on this shelf yet."}
          </p>
        )}
        {colouring && (
          <p className="shelf-note" role="status">
            reading the colours of your covers, {covers.read} of {covers.total}
          </p>
        )}

        {rows.map((row, i) => (
          <ShelfRow
            key={i}
            row={row}
            height={height}
            width={width}
            facing={faces.get(i) ?? defaultFace(row, i, nowPlaying?.albumId)}
            inkOf={covers.inkOf}
            onFace={(id) => setFaces((prev) => new Map(prev).set(i, id))}
            onPlay={play}
          />
        ))}
      </div>
    </Layout>
  );
}

const scroller = (ref: { current: HTMLElement | null }) =>
  ref.current?.closest("main") ?? null;

/** Page width, and a row height that suits the window. */
function useShelfSize(ref: { current: HTMLElement | null }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const [low, share, high] = width <= 768 ? [170, 0.25, 230] : [190, 0.295, 330];
      const height = Math.round(
        Math.min(high, Math.max(low, window.innerHeight * share)),
      );
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function useRememberedScroll(ref: { current: HTMLElement | null }, ready: boolean) {
  useLayoutEffect(() => {
    const main = scroller(ref);
    if (!main || !ready) return;
    main.scrollTop = remembered.scroll;
    const save = () => {
      remembered = { ...remembered, scroll: main.scrollTop };
    };
    main.addEventListener("scroll", save, { passive: true });
    return () => main.removeEventListener("scroll", save);
  }, [ref, ready]);
}
