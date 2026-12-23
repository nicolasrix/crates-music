import { describe, expect, it } from "vitest";

import { isStepBack, indexAfter, indexAfterEnd, nextRepeat } from "./repeat";

describe("repeat", () => {
  it("steps through off, all, one", () => {
    expect(nextRepeat("off")).toBe("all");
    expect(nextRepeat("all")).toBe("one");
    expect(nextRepeat("one")).toBe("off");
  });

  it("goes on to the next song while there is one", () => {
    expect(indexAfter(0, 3, "off")).toBe(1);
    expect(indexAfterEnd(0, 3, "all")).toBe(1);
  });

  it("ends, or starts again from the top", () => {
    expect(indexAfterEnd(2, 3, "off")).toBeNull();
    expect(indexAfterEnd(2, 3, "all")).toBe(0);
    expect(indexAfterEnd(0, 1, "all")).toBe(0);
    expect(indexAfter(0, 0, "all")).toBeNull();
  });

  it("doesn't take coming round for a step back", () => {
    expect(isStepBack(2, 1, 3, "all")).toBe(true);
    expect(isStepBack(2, 0, 3, "all")).toBe(false);
    expect(isStepBack(2, 0, 3, "off")).toBe(true);
    expect(isStepBack(0, 1, 3, "all")).toBe(false);
  });

  it("stays on one song by itself, but not when asked for the next", () => {
    expect(indexAfterEnd(1, 3, "one")).toBe(1);
    expect(indexAfter(1, 3, "one")).toBe(2);
    expect(indexAfter(2, 3, "one")).toBeNull();
  });
});
