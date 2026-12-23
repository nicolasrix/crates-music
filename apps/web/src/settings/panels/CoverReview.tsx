// The covers the gateway wasn't sure about, one pair at a time: yours on the
// left, the sharper one on the right. The next pair pushes the last one out.

import { useEffect, useRef, useState } from "react";

import { coverSideUrl, type CoverChoice, type FoundCover } from "../../api/covers";
import { preload } from "../../motion/preload";
import { Reel } from "../../motion/Reel";
import { nextInReview } from "./coverChoices";

const KEYS: Partial<Record<string, CoverChoice>> = {
  ArrowLeft: "current",
  ArrowRight: "new",
};

export function CoverReview({
  covers,
  all,
  onPick,
}: {
  /** Still undecided. */
  covers: readonly FoundCover[];
  /** Every cover, so a decision can be looked at again. */
  all: readonly FoundCover[];
  onPick: (albumId: string, use: CoverChoice) => void;
}) {
  const [later, setLater] = useState<readonly string[]>([]);
  const [last, setLast] = useState<string | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const queue = nextInReview(covers, later);
  const shown = all.find((c) => c.album_id === again) ?? queue[0];
  const following = queue.find((c) => c !== shown);

  const go = (id: string) => {
    setLast(id);
    setAgain(null);
  };
  const pick = (use: CoverChoice) => {
    if (!shown) return;
    go(shown.album_id);
    onPick(shown.album_id, use);
  };
  const skip = () => {
    if (!shown) return;
    go(shown.album_id);
    setLater((ids) => [...ids.filter((id) => id !== shown.album_id), shown.album_id]);
  };

  const latest = useRef(pick);
  useEffect(() => {
    latest.current = pick;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const use = KEYS[e.key];
      const typing = (e.target as HTMLElement).closest("input, textarea, select, [role=slider]");
      if (!use || typing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      latest.current(use);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const nextId = following?.album_id;
  useEffect(() => {
    if (!nextId) return;
    void preload(coverSideUrl(nextId, "current"));
    void preload(coverSideUrl(nextId, "new"));
  }, [nextId]);

  if (!shown) return null;
  return (
    <section className="cover-review" aria-labelledby="covers-review">
      <h3 id="covers-review" className="cover-heading">same picture? ({covers.length})</h3>
      <Reel id={shown.album_id} back={shown.album_id === again}>
        <Pair cover={shown} />
      </Reel>
      <div className="cover-actions">
        <button type="button" onClick={() => pick("current")} title="left arrow key">
          keep mine
        </button>
        <button type="button" onClick={() => pick("new")} title="right arrow key">
          use the sharper one
        </button>
        <button type="button" onClick={skip} disabled={!following}>
          decide later
        </button>
        <button
          type="button"
          onClick={() => setAgain(last)}
          disabled={!last || last === shown.album_id}
        >
          back to the last one
        </button>
      </div>
    </section>
  );
}

const px = ([w, h]: [number, number]) => `${w} × ${h}`;

function Pair({ cover: c }: { cover: FoundCover }) {
  return (
    <div>
      <div className="cover-pair">
        <figure>
          <img src={coverSideUrl(c.album_id, "current")} alt={`your cover of ${c.name}`} />
          <figcaption>yours, {px(c.current)}</figcaption>
        </figure>
        <figure>
          <img src={coverSideUrl(c.album_id, "new")} alt={`cover found for ${c.name}`} />
          <figcaption>
            {c.provider}, {px(c.new)}
          </figcaption>
        </figure>
      </div>
      <p className="cover-names">
        <b>{c.name}</b> {c.artist}
        <small>found as {c.title}</small>
      </p>
    </div>
  );
}
