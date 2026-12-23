import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadVote, saveVote } from "./votes";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  });
});

describe("votes", () => {
  it("remembers a vote for its session only", () => {
    saveVote("s1", "t1", "up");
    expect(loadVote("s1", "t1")).toBe("up");
    expect(loadVote("s2", "t1")).toBeNull();
  });

  it("changes and withdraws a vote", () => {
    saveVote("s1", "t1", "up");
    saveVote("s1", "t1", "down");
    expect(loadVote("s1", "t1")).toBe("down");
    saveVote("s1", "t1", null);
    expect(loadVote("s1", "t1")).toBeNull();
  });

  it("forgets the oldest ones", () => {
    for (let i = 0; i <= 300; i++) saveVote("s", `t${i}`, "up");
    expect(loadVote("s", "t0")).toBeNull();
    expect(loadVote("s", "t300")).toBe("up");
  });

  it("survives broken storage", () => {
    localStorage.setItem("crates-music.feedback", '{"a":1}');
    expect(loadVote("s", "t")).toBeNull();
    localStorage.setItem("crates-music.feedback", "nonsense");
    expect(loadVote("s", "t")).toBeNull();
  });
});
