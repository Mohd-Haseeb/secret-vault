import { useCallback, useEffect, useRef, useState } from 'react';

export type PendingUndo = {
  id: string;
  label: string;
};

/** The delete-undo buffer: stores only the id and label (secret stays encrypted in SecureStore). */
export function useUndoBuffer() {
  /** Label of the entry Undo would restore. */
  const [undoLabel, setUndoLabel] = useState<string | null>(null);
  /** Id/label of the last soft-deleted entry (Undo). Cleared on lock and after the window. */
  const pendingUndoRef = useRef<PendingUndo | null>(null);
  const undoTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Drops the undo pointer. */
  const clearPendingUndo = useCallback(() => {
    if (undoTimeoutRef.current) {
      clearTimeout(undoTimeoutRef.current);
      undoTimeoutRef.current = null;
    }
    pendingUndoRef.current = null;
    setUndoLabel(null);
  }, []);

  useEffect(() => {
    return () => {
      if (undoTimeoutRef.current) {
        clearTimeout(undoTimeoutRef.current);
      }
    };
  }, []);

  return { undoLabel, setUndoLabel, pendingUndoRef, undoTimeoutRef, clearPendingUndo };
}
