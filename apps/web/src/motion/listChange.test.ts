import { describe, expect, it } from "vitest";

import { listChange } from "./listChange";

const of = (a: string, b: string) => listChange([...a], [...b]);

describe("listChange", () => {
  it("sees when nothing moved", () => {
    expect(of("abc", "abc")).toEqual({ kind: "same" });
  });

  it.each([
    ["abcd", "cd"], // songs played
    ["abcd", "acd"], // one removed
    ["ab", "abcd"], // topped up
    ["abcd", "axbd"], // both at once
    ["", "ab"],
  ])("closes or opens gaps from %s to %s", (a, b) => {
    expect(of(a, b)).toEqual({ kind: "slide", carried: null });
  });

  it.each([
    ["abcd", "dabc", "d"],
    ["abcd", "bcda", "a"],
    ["abcd", "acbd", "c"],
    ["abcde", "bcade", "a"],
  ])("finds the row carried from %s to %s", (a, b, carried) => {
    expect(of(a, b)).toEqual({ kind: "slide", carried });
  });

  it.each([
    ["abcd", "dcba"],
    ["abcd", "wxyz"],
    ["abcd", ""],
  ])("treats %s to %s as another list", (a, b) => {
    expect(of(a, b)).toEqual({ kind: "swap" });
  });
});
