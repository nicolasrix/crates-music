import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The OAuth module, pulled in through the API client, reads this on load.
vi.hoisted(() => {
  vi.stubGlobal("location", { origin: "http://localhost" });
});

const recommended = vi.hoisted(() => new Set<string>());

vi.mock("./AutoplayContext", () => ({
  useAutoplay: () => ({
    isRecommendation: (id: string | undefined) => !!id && recommended.has(id),
  }),
}));
vi.mock("../sync/SyncContext", () => ({
  useSync: () => ({
    state: {
      playback: { now_playing_index: 0, queue: { items: [{ item_id: "q1" }] } },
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
    recommended.clear();
    expect(render()).toBe("");
  });

  it("offers both votes for a recommended song", () => {
    recommended.add("q1");
    const html = render();
    expect(html).toContain('aria-label="good recommendation"');
    expect(html).toContain('aria-label="poor recommendation"');
    expect(html).not.toContain("disabled");
  });
});
