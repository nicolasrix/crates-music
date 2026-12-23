import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ path: "/" }));

vi.mock("../router", () => ({
  useRoute: () => ({ path: route.path, search: "" }),
  navigate: () => {},
  Link: ({ to, className, children }: Record<string, never>) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("../api/playlists", () => ({ listPlaylists: () => {} }));
vi.mock("../toast/ToastContext", () => ({ useToast: () => () => {} }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [] }),
  useQueryClient: () => ({}),
}));

import { Sidebar } from "./Sidebar";

/** The sections whose sub-links are open, by their first sub-link. */
function openSections(): string[] {
  const html = renderToStaticMarkup(<Sidebar />);
  return [
    ...html.matchAll(/class="nav-subs( is-collapsed)?"><a href="\/(\w+)\//g),
  ]
    .filter((m) => !m[1])
    .map((m) => m[2]!);
}

describe("Sidebar sub-links", () => {
  beforeEach(() => {
    route.path = "/";
  });

  it("are all collapsed outside the browse sections", () => {
    expect(openSections()).toEqual([]);
  });

  it("open for the current section only", () => {
    route.path = "/albums";
    expect(openSections()).toEqual(["albums"]);
    route.path = "/tracks/most-played";
    expect(openSections()).toEqual(["tracks"]);
  });

  it("stay open on a detail page inside the section", () => {
    route.path = "/artists/ar1";
    expect(openSections()).toEqual(["artists"]);
  });
});
