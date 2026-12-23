import { describe, expect, it } from "vitest";

import { albumPath } from "../recordPages";
import { coverMark, markOfPath, mostlyInside } from "./coverMark";

describe("coverMark", () => {
  it("names a record the same way its page does", () => {
    const id = "a b/ü";
    expect(coverMark("albums", { id, name: "x" })["data-cover"]).toBe(
      markOfPath(albumPath(id)),
    );
  });

  it("leaves the art out when there is none", () => {
    expect(coverMark("artists", { id: "1", name: "x" })).not.toHaveProperty(
      "data-cover-art",
    );
  });
});

describe("markOfPath", () => {
  it("is null for pages about no single cover", () => {
    for (const path of ["/", "/queue", "/albums", "/playlists/3", "/albums/%E0"]) {
      expect(markOfPath(path)).toBeNull();
    }
  });

  it("ignores the query", () => {
    expect(markOfPath("/artists/7?from=search")).toBe("artists/7");
  });
});

describe("mostlyInside", () => {
  const frame = { left: 0, top: 0, right: 100, bottom: 100 };
  const at = (left: number, top: number) => ({
    left,
    top,
    right: left + 50,
    bottom: top + 50,
  });
  it("accepts a cover that is on screen", () => {
    expect(mostlyInside(at(10, 10), frame)).toBe(true);
    expect(mostlyInside(at(70, 0), frame)).toBe(true);
  });
  it("rejects one that is off screen or barely showing", () => {
    expect(mostlyInside(at(0, 90), frame)).toBe(false);
    expect(mostlyInside(at(200, 200), frame)).toBe(false);
    expect(mostlyInside({ left: 5, top: 5, right: 5, bottom: 5 }, frame)).toBe(false);
  });
});
