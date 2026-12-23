/** What happened to a list, as far as movement is concerned. */
export type ListChange =
  | { kind: "same" }
  /** Rows went, came, or made room; at most one was carried past others. */
  | { kind: "slide"; carried: string | null }
  /** Another list. Moving each row to its new place would send them through
   *  one another, so the new list has to push the old one out. */
  | { kind: "swap" };

export function listChange(
  before: readonly string[],
  after: readonly string[],
): ListChange {
  if (sameOrder(before, after)) return { kind: "same" };
  const now = new Set(after);
  const then = new Set(before);
  const a = before.filter((k) => now.has(k));
  const b = after.filter((k) => then.has(k));
  if (before.length > 0 && a.length === 0) return { kind: "swap" };
  if (sameOrder(a, b)) return { kind: "slide", carried: null };
  // One row moved: up, it is the first to differ in the new order; down, in the
  // old one.
  const i = a.findIndex((k, n) => k !== b[n]);
  for (const key of [b[i]!, a[i]!]) {
    if (sameOrder(a.filter((k) => k !== key), b.filter((k) => k !== key))) {
      return { kind: "slide", carried: key };
    }
  }
  return { kind: "swap" };
}

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);
