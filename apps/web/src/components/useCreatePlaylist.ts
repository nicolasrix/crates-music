import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { createPlaylist } from "../api/playlists";
import { navigate } from "../router";
import { useToast } from "../toast/ToastContext";

/** Asks for a name, creates the playlist and opens it. */
export function useCreatePlaylist() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [creating, setCreating] = useState(false);

  async function create() {
    if (creating) return;
    const name = window.prompt("playlist name")?.trim();
    if (!name) return;
    setCreating(true);
    try {
      const created = await createPlaylist(name);
      await queryClient.invalidateQueries({ queryKey: ["playlists"] });
      if (created.id) navigate(`/playlists/${created.id}`);
    } catch (e) {
      toast(`couldn't create playlist: ${(e as Error).message}`, {
        variant: "error",
      });
    } finally {
      setCreating(false);
    }
  }

  return { create, creating };
}
