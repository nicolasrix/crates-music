import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../auth/tokens", () => ({ readTokens: () => ({ accessToken: "a b" }) }));
vi.mock("../../auth/oauth", () => ({ refreshTokens: vi.fn() }));
vi.mock("../../toast/ToastContext", () => ({ useToast: () => () => {} }));

import { coverSideUrl, type CoverReport, type CoverStatus, type FoundCover } from "../../api/covers";
import { nextInReview, withChoice } from "./coverChoices";
import { Report, summary } from "./CoversPanel";

const cover = (id: string, status: CoverStatus): FoundCover => ({
  album_id: id,
  name: `Album ${id}`,
  artist: "Someone",
  status,
  cover_art: `al-${id}`,
  current: [300, 300],
  new: [1500, 1500],
  provider: "Apple",
  title: "Someone – Album",
});

const report = (over: Partial<CoverReport> = {}): CoverReport => ({
  enabled: true,
  counts: {},
  covers: [],
  ...over,
});

const render = (r: CoverReport) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Report report={r} />
    </QueryClientProvider>,
  );

describe("deciding", () => {
  const of = (covers: FoundCover[]) => covers.map((c) => c.album_id).join("");

  it("asks about the ones put off last, in that order", () => {
    const covers = ["1", "2", "3", "4"].map((id) => cover(id, "review"));
    expect(of(nextInReview(covers, ["3", "1"]))).toBe("2431");
  });

  it("shows a choice before it is saved", () => {
    const before = report({ counts: { review: 2, fine: 1 }, covers: [cover("1", "review"), cover("2", "review")] });
    const after = withChoice(before, "1", "new");
    expect(after.covers.map((c) => c.status)).toEqual(["approved", "review"]);
    expect(after.counts).toEqual({ review: 1, approved: 1, fine: 1 });
    expect(withChoice(after, "1", "current").counts.rejected).toBe(1);
    expect(withChoice(before, "9", "new")).toBe(before);
  });
});

describe("covers panel", () => {
  it("explains itself when the lookup is off", () => {
    const html = render(report({ enabled: false }));
    expect(html).toContain("COVERS_ENABLED=true");
    expect(html).toContain("artist and album names");
  });

  it("asks about doubtful covers and lists the rest by outcome", () => {
    const html = render(
      report({
        covers: [cover("1", "review"), cover("2", "auto"), cover("3", "approved"), cover("4", "rejected")],
      }),
    );
    expect(html).toContain("same picture? (1)");
    expect(html).toContain("/v1/admin/covers/1/current?access_token=a%20b");
    expect(html).toContain("/v1/admin/covers/1/new?");
    expect(html).toContain("replaced (2)");
    expect(html).toContain('aria-label="put mine back: Album 2"');
    expect(html).toContain("kept as they were (1)");
    expect(html).toContain('aria-label="use the sharper one: Album 4"');
  });

  it("leaves out empty groups", () => {
    const html = render(report({ counts: { fine: 3 } }));
    expect(html).not.toContain("same picture?");
    expect(html).not.toContain("<details");
  });

  it("sums up the search", () => {
    expect(summary(report())).toContain("No albums checked yet");
    const text = summary(report({ counts: { auto: 1, none: 2, fine: 3, retry: 4 }, covers: [cover("1", "auto")] }));
    expect(text).toContain("10 albums checked, 1 replaced");
    expect(text).toContain("3 sharp already, 2 with no better copy, 4 to try again later");
    expect(summary(report({ counts: { fine: 1 } }))).not.toContain("try again");
  });

  it("escapes album ids in addresses", () => {
    expect(coverSideUrl("a/b", "new")).toContain("/v1/admin/covers/a%2Fb/new");
  });
});
