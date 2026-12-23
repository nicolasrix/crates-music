import { describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({ coverArtUrl: () => null }));

import { parseInks, serializeInks } from "./inkStore";

describe("stored inks", () => {
  it("survive a round trip", () => {
    const map = new Map([["al-1", { ground: "#db2c2b", text: "#ffffff", order: 7 }]]);
    expect(parseInks(serializeInks(map))).toEqual(map);
  });

  it("drops damaged entries and keeps the rest", () => {
    const raw = JSON.stringify({
      ok: ["#000000", "#ffffff", 1],
      colour: ["red;}", "#ffffff", 1],
      short: ["#000000"],
      wrong: "nope",
    });
    expect([...parseInks(raw).keys()]).toEqual(["ok"]);
  });

  it.each([null, "", "{", "null", "[]", "3"])("treats %j as empty", (raw) => {
    expect(parseInks(raw).size).toBe(0);
  });
});
