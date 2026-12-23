import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The OAuth module, pulled in through the API client, reads this on load.
vi.hoisted(() => {
  vi.stubGlobal("location", { origin: "http://localhost" });
});

const item = vi.hoisted(() => ({ item_id: "q1", source: { kind: "album" } }));

vi.mock("../sync/SyncContext", () => ({
  useSync: () => ({
    state: {
      playback: { now_playing_index: 0, queue: { items: [item] } },
    },
  }),
}));
vi.mock("./useRecommendationFeedback", () => ({
  useRecommendationFeedback: () => ({
    vote: null,
    pending: false,
    cast: () => {},
  }),
}));

import { RecommendationFeedback } from "./PlayerBar";

const render = () =>
  renderToStaticMarkup(<RecommendationFeedback trackId="t1" />);

describe("RecommendationFeedback", () => {
  it("is absent for a song the user picked", () => {
    item.source.kind = "album";
    expect(render()).toBe("");
  });

  it.each(["autoplay", "smart_shuffle"])("offers both votes for a song from %s", (kind) => {
    item.source.kind = kind;
    const html = render();
    expect(html).toContain('aria-label="good recommendation"');
    expect(html).toContain('aria-label="poor recommendation"');
    expect(html).not.toContain("disabled");
  });
});
