import { describe, expect, it } from "vitest";

import { genreFamily } from "./genres";

describe("genreFamily", () => {
  it.each([
    ["hip-hop", ["Hip-Hop", "Hip Hop", "Rap & Hip-Hop", "Rap - Hip Hop", "Instrumental Hip-Hop", "Alternative Hip-Hop"]],
    ["punk", ["Punk Rock", "Pop-Punk", "Alternative & Punk"]],
    ["metal", ["Hardrock", "Hard Rock & Metal", "Nu-Metal", "Post-hardcore", "Alternative Metal"]],
    ["alternative", ["Alternative-Rock", "Alt. Rock", "AlternRock", "Alternatif et Indé", "Alternativa e indie", "Grunge"]],
    ["electronic", ["Dance & DJ", "Trip-Hop", "Electronic | Downtempo", "Synthpop", "Drum & Bass"]],
    ["funk and soul", ["R&B", "Contemporary R&B", "Funk", "Soul"]],
    ["reggae", ["Dance Hall", "Dancehall", "Dub"]],
    ["soundtracks", ["Bandes originales de films", "Game", "Soundtracks"]],
    ["rock", ["Rock", "Funk Rock", "Progressive Rock"]],
    ["pop", ["Pop", "City-Pop"]],
    ["other", ["", "Other", "Gibberish"]],
  ])("files under %s", (family, tags) => {
    for (const tag of tags) expect([tag, genreFamily(tag)]).toEqual([tag, family]);
  });

  it("copes with a missing tag", () => {
    expect(genreFamily(undefined)).toBe("other");
  });
});
