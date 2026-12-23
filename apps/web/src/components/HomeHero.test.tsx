import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The real client pulls in the OAuth module, which reads `location` on load.
vi.mock("../api/client", () => ({ coverArtUrl: () => null }));

import { HomeHero, HomeHeroPlaceholder } from "./HomeHero";

const render = (album: Parameters<typeof HomeHero>[0]["album"]) =>
  renderToStaticMarkup(
    <HomeHero album={album} coverUrl={null} onPlay={() => {}} />,
  );

describe("HomeHero", () => {
  it("links the title to the album and the artist to their page", () => {
    const html = render({
      id: "al1",
      name: "Blue Train",
      artist: "John Coltrane",
      artistId: "ar1",
      year: 1958,
      songCount: 5,
    });
    expect(html).toContain('href="/albums/al1"');
    expect(html).toContain('href="/artists/ar1"');
    expect(html).toContain('aria-label="play Blue Train"');
    expect(html).toContain("1958");
    expect(html).toContain("5 tracks");
  });

  it("leaves out details the server did not send", () => {
    const html = render({ id: "al1", name: "Untitled" });
    expect(html).not.toContain("/artists/");
    expect(html).not.toContain("track");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("·");
  });

  it("does not pluralise a single track", () => {
    const html = render({ id: "al1", name: "One", songCount: 1 });
    expect(html).toContain("1 track<");
  });

  it("hides the loading placeholder from screen readers", () => {
    expect(renderToStaticMarkup(<HomeHeroPlaceholder />)).toContain(
      'aria-hidden="true"',
    );
  });
});
