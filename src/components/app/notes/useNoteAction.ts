import { useMutation, useQueryClient } from "@tanstack/react-query";

import { invoicesQueryKeys } from "@/lib/services/invoices";
import { notesKey, sendNoteAction, type NoteAction } from "@/lib/services/notes";

/** Everything a note can change: the notes, and the balances behind them. */
export function useRefreshNotes() {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: notesKey }),
      client.invalidateQueries({ queryKey: invoicesQueryKeys.list("").slice(0, 2) }),
      client.invalidateQueries({ queryKey: ["discounts"] }),
    ]);
}

/** One decision about one note. */
export function useNoteAction(noteId: string, onDone?: () => void) {
  const refresh = useRefreshNotes();
  return useMutation({
    mutationFn: (command: NoteAction) => sendNoteAction(noteId, command),
    onSuccess: async () => {
      await refresh();
      onDone?.();
    },
  });
}
