import type { CoverReport, CoverChoice, FoundCover } from "../../api/covers";

/** Undecided covers in the order they are asked about: put off ones last. */
export function nextInReview(
  covers: readonly FoundCover[],
  later: readonly string[],
): FoundCover[] {
  const put = covers.filter((c) => later.includes(c.album_id));
  return [
    ...covers.filter((c) => !later.includes(c.album_id)),
    ...put.sort((a, b) => later.indexOf(a.album_id) - later.indexOf(b.album_id)),
  ];
}

/** The report as it will be once the choice is saved. */
export function withChoice(report: CoverReport, id: string, use: CoverChoice): CoverReport {
  const status = use === "new" ? "approved" : "rejected";
  const before = report.covers.find((c) => c.album_id === id)?.status;
  if (!before || before === status) return report;
  const count = (s: typeof before) => report.counts[s] ?? 0;
  return {
    ...report,
    counts: {
      ...report.counts,
      [before]: Math.max(0, count(before) - 1),
      [status]: count(status) + 1,
    },
    covers: report.covers.map((c) => (c.album_id === id ? { ...c, status } : c)),
  };
}
