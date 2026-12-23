// Sharper covers the gateway found. Certain matches are already in use and
// can be put back; doubtful ones are shown next to the current cover for a
// decision.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "lucide-react";

import {
  chooseCover,
  getCovers,
  type CoverChoice,
  type CoverReport,
  type FoundCover,
} from "../../api/covers";
import { Cover } from "../../components/Cover";
import { useToast } from "../../toast/ToastContext";
import { SettingsSection } from "../controls";
import { withChoice } from "./coverChoices";
import { CoverReview } from "./CoverReview";

const QUERY_KEY = ["covers"] as const;

export function CoversPanel() {
  const covers = useQuery({ queryKey: QUERY_KEY, queryFn: getCovers });
  return (
    <SettingsSection icon={<Image size={18} strokeWidth={1.5} />} title="covers">
      {covers.isLoading && <p className="text-fg-muted text-sm">loading…</p>}
      {covers.isError && <p className="text-sm">{covers.error.message}</p>}
      {covers.data && <Report report={covers.data} />}
    </SettingsSection>
  );
}

export function Report({ report }: { report: CoverReport }) {
  const qc = useQueryClient();
  const toast = useToast();
  const choose = useMutation({
    mutationKey: QUERY_KEY,
    mutationFn: ({ id, use }: { id: string; use: CoverChoice }) => chooseCover(id, use),
    // Shown at once, so a quick series of choices doesn't wait for the network.
    onMutate: async ({ id, use }) => {
      await qc.cancelQueries({ queryKey: QUERY_KEY });
      qc.setQueryData<CoverReport>(QUERY_KEY, (r) => r && withChoice(r, id, use));
    },
    onError: (e) => toast(e.message, { variant: "error" }),
    // Only after the last one: an earlier answer would undo the later ones.
    onSettled: () =>
      qc.isMutating({ mutationKey: QUERY_KEY }) === 1
        ? qc.invalidateQueries({ queryKey: QUERY_KEY })
        : undefined,
  });

  if (!report.enabled) {
    return (
      <p className="text-fg-muted text-sm">
        Looking for sharper covers is switched off. Set <code>COVERS_ENABLED=true</code> on the
        gateway to turn it on. It sends artist and album names to Apple, Deezer and MusicBrainz.
      </p>
    );
  }

  const review = report.covers.filter((c) => c.status === "review");
  const used = report.covers.filter((c) => c.status === "auto" || c.status === "approved");
  const kept = report.covers.filter((c) => c.status === "rejected");
  const pick = (id: string, use: CoverChoice) => choose.mutate({ id, use });
  const busy = choose.isPending ? choose.variables.id : null;

  return (
    <>
      <p className="text-fg-muted text-sm">{summary(report)}</p>

      {review.length > 0 && (
        <CoverReview covers={review} all={report.covers} onPick={pick} />
      )}

      <Group title="replaced" covers={used} action="put mine back" use="current" busy={busy} onPick={pick} />
      <Group title="kept as they were" covers={kept} action="use the sharper one" use="new" busy={busy} onPick={pick} />
    </>
  );
}

/** One sentence on where the search stands. */
export function summary({ counts, covers }: CoverReport): string {
  const checked = Object.values(counts).reduce((a, b) => a + b, 0);
  if (checked === 0) return "No albums checked yet. The first pass takes an hour or two.";
  const replaced = covers.filter((c) => c.status === "auto" || c.status === "approved").length;
  const parts = [
    `${checked} albums checked`,
    `${replaced} replaced with a sharper copy`,
  ];
  if (counts.fine) parts.push(`${counts.fine} sharp already`);
  if (counts.none) parts.push(`${counts.none} with no better copy`);
  if (counts.retry) parts.push(`${counts.retry} to try again later`);
  return `${parts.join(", ")}. Your music files are not changed.`;
}

interface PickProps {
  onPick: (albumId: string, use: CoverChoice) => void;
}

function Names({ cover }: { cover: FoundCover }) {
  return (
    <p className="cover-names">
      <b>{cover.name}</b> {cover.artist}
    </p>
  );
}

function Group({
  title,
  covers,
  action,
  use,
  busy,
  onPick,
}: {
  title: string;
  covers: FoundCover[];
  action: string;
  use: CoverChoice;
  busy: string | null;
} & PickProps) {
  if (covers.length === 0) return null;
  return (
    <details className="cover-group">
      <summary>
        {title} ({covers.length})
      </summary>
      <ul>
        {covers.map((c) => (
          <li key={c.album_id}>
            <div className="cover-tile">
              <Cover coverArt={c.cover_art} seed={c.name} size={300} alt="" />
            </div>
            <Names cover={c} />
            <button
              type="button"
              aria-label={`${action}: ${c.name}`}
              onClick={() => onPick(c.album_id, use)}
              disabled={busy === c.album_id}
            >
              {action}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
