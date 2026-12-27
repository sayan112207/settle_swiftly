/** How a write-back status reads on a payment, and whether it can be sent (again). */
export type BookState = {
  label: string;
  tone: "ok" | "warn" | "danger" | "idle";
  canSend: boolean;
};

const STATES: Record<string, BookState> = {
  awaiting_approval: { label: "waiting for approval", tone: "warn", canSend: false },
  queued: { label: "approved, goes on the next sync", tone: "warn", canSend: false },
  sent: { label: "sent, waiting for confirmation", tone: "warn", canSend: false },
  confirmed: { label: "posted", tone: "ok", canSend: false },
  failed: { label: "posting failed", tone: "danger", canSend: true },
  // The books may or may not have it: sending again could count it twice.
  unknown: { label: "checking whether it posted", tone: "warn", canSend: false },
  cancelled: { label: "cancelled", tone: "idle", canSend: true },
};

/** A status we don't know never offers Send, so a payment can't post twice. */
export function bookState(status: string | undefined): BookState {
  if (status === undefined) return { label: "not sent", tone: "idle", canSend: true };
  return STATES[status] ?? { label: status, tone: "idle", canSend: false };
}
