import { useCallback } from "react";

import { usePlayback } from "../sync/usePlayback";
import { useToast } from "../toast/ToastContext";

/** Plays an album by id and says so when it can't. */
export function usePlayRecord(): (albumId: string) => void {
  const { playAlbum } = usePlayback();
  const toast = useToast();
  return useCallback(
    (id: string) => {
      playAlbum(id).catch(() =>
        toast("couldn’t play that record", { variant: "error" }),
      );
    },
    [playAlbum, toast],
  );
}
