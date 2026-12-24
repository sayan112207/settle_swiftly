import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { AppButton } from "@/components/app/AppButton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PRODUCT_NAME } from "@/lib/brand";
import { formatINR } from "@/lib/format";
import { chasingQueueKey, useChasingQueue } from "@/hooks/use-chasing-queue";
import { DashboardApiError, dashboardQueryKeys, postChases } from "@/lib/services/dashboard";
import type { ChaseQueueItem, ChaseResponse } from "@/lib/schemas/dashboard";
import { ChasingContext } from "@/lib/contexts/chasing-context";

export const Route = createFileRoute("/app/chasing")({
  head: () => ({ meta: [{ title: `Chasing — ${PRODUCT_NAME}` }] }),
  component: ChasingLayout,
});

/** `POST /api/v1/chases` accepts at most 200 invoice ids per request. */
const CHASE_BATCH = 200;

/** A later batch failed after earlier ones were queued; `unsent` still needs sending. */
class PartialChaseError extends Error {
  constructor(
    readonly queued: number,
    readonly skipped: ChaseResponse["skipped"],
    readonly unsent: readonly string[],
    readonly reason: unknown,
  ) {
    super("Some chases were not queued.");
  }
}

/** Extracts user-facing error message from API error or returns fallback. */
function userFacingMessage(error: unknown, fallback: string): string {
  return error instanceof DashboardApiError ? error.message : fallback;
}

/** Formats skipped chases for display in approval toast, pairing invoice numbers with reasons. */
export function skippedLabelForHeader(
  skipped: readonly { invoice_id: string; reason: string }[],
  items: readonly ChaseQueueItem[],
): string {
  return skipped
    .map((entry) => {
      const row = items.find((item) => item.invoice_id === entry.invoice_id);
      return `${row?.invoice_number ?? entry.invoice_id} (${entry.reason})`;
    })
    .join(", ");
}

/** Chasing layout: renders header with approval button, tabs, and child route outlet. */
function ChasingLayout() {
  const location = useLocation();
  const isApprovalQueue = location.pathname === "/app/chasing";
  const isCadence = location.pathname === "/app/chasing/cadence";
  const isOutbox = location.pathname === "/app/chasing/outbox";
  // The overrides page carries its own title, so the section header and tabs stay out of its way.
  const isOverrides = location.pathname === "/app/chasing/overrides";
  const queryClient = useQueryClient();

  const [approveAllOpen, setApproveAllOpen] = useState(false);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const [skippedIds, setSkippedIds] = useState<ReadonlySet<string>>(new Set());
  const [bulkError, setBulkError] = useState<string | null>(null);
  // Ids a partly failed "Approve all" never sent; Retry sends only these.
  const [unsentIds, setUnsentIds] = useState<readonly string[]>([]);

  const { query: queueQuery, items: allItems } = useChasingQueue();
  const items = allItems;

  async function invalidateQueues() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: chasingQueueKey }),
      queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.chaseQueue }),
    ]);
  }

  const approveMutation = useMutation({
    mutationFn: async (invoiceIds: readonly string[]) => {
      // POST /chases takes at most 200 ids, and "Load more" can show more than that.
      const result = { queued: 0, skipped: [] as ChaseResponse["skipped"] };
      for (let i = 0; i < invoiceIds.length; i += CHASE_BATCH) {
        let part: ChaseResponse;
        try {
          part = await postChases(invoiceIds.slice(i, i + CHASE_BATCH));
        } catch (error) {
          if (i === 0) throw error;
          throw new PartialChaseError(result.queued, result.skipped, invoiceIds.slice(i), error);
        }
        result.queued += part.queued;
        result.skipped.push(...part.skipped);
      }
      return result;
    },
    mutationKey: ["chasing", "approve-all"],
    onSuccess: async (result) => {
      setPendingIds(new Set());
      setBulkError(null);
      setUnsentIds([]);
      await invalidateQueues();
      if (result.skipped.length === 0) {
        const word = result.queued === 1 ? "invoice" : "invoices";
        toast(`${result.queued} ${word} queued for chasing`);
        return;
      }
      toast(`${result.queued} queued. Skipped ${skippedLabelForHeader(result.skipped, allItems)}.`);
    },
    onError: (error, invoiceIds) => {
      setPendingIds(new Set());
      const fallback = "Couldn't queue those chases.";
      if (error instanceof PartialChaseError) {
        // The earlier batches went through: refresh, and keep only the rest for Retry.
        void invalidateQueues();
        setUnsentIds(error.unsent);
        // The server's skip decisions for the queued batches, as the success toast shows them.
        const skipped = error.skipped.length
          ? ` Skipped ${skippedLabelForHeader(error.skipped, allItems)}.`
          : "";
        setBulkError(
          `${error.queued} queued.${skipped} Couldn't queue the other ${error.unsent.length}: ` +
            userFacingMessage(error.reason, fallback),
        );
        return;
      }
      // Nothing was queued, so every id is safe to send again.
      setUnsentIds(invoiceIds);
      setBulkError(userFacingMessage(error, fallback));
    },
  });

  function onApproved(approved: readonly string[]) {
    const done = new Set(approved);
    setUnsentIds((current) => current.filter((id) => !done.has(id)));
  }

  // Honours skips made since the failure, as a fresh Approve all would.
  const retryIds = unsentIds.filter((id) => !skippedIds.has(id));

  function retryUnsent() {
    setBulkError(null);
    setPendingIds(new Set(retryIds));
    approveMutation.mutate(retryIds);
  }

  function approveAll() {
    setApproveAllOpen(false);
    const validItems = items.filter((item) => !skippedIds.has(item.invoice_id));
    const invoiceIds = validItems.map((item) => item.invoice_id);
    setBulkError(null);
    setUnsentIds([]);
    setPendingIds(new Set([...invoiceIds]));
    approveMutation.mutate(invoiceIds);
  }

  const validItems = items.filter((item) => !skippedIds.has(item.invoice_id));
  const totalOutstanding = validItems.reduce(
    (sum, item) => sum + Number(item.amount_outstanding),
    0,
  );

  return (
    <ChasingContext.Provider value={{ skippedIds, setSkippedIds, onApproved }}>
      <div className="space-y-6">
        {isOverrides ? null : (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="text-title font-bold tracking-tight text-fg">Chasing</h1>
                {isApprovalQueue ? (
                  <p className="mt-1 text-prose text-fg-soft">
                    Switch to automatic sending once you trust the queue.
                  </p>
                ) : null}
              </div>
              {isApprovalQueue &&
                !queueQuery.isPending &&
                !queueQuery.isError &&
                validItems.length > 0 && (
                  <AppButton
                    variant="primary"
                    onClick={() => setApproveAllOpen(true)}
                    disabled={pendingIds.size > 0}
                  >
                    Approve all {validItems.length}
                  </AppButton>
                )}
            </div>

            <div
              role="tablist"
              aria-label="Chasing sections"
              className="mb-5 flex gap-7 border-b border-hairline"
            >
              <Link
                to="/app/chasing"
                role="tab"
                aria-selected={isApprovalQueue}
                className={`border-b-2 pb-3 text-body font-semibold ${
                  isApprovalQueue
                    ? "border-accent-line text-fg"
                    : "border-transparent text-fg-soft hover:text-fg"
                }`}
              >
                Approval queue
              </Link>
              <Link
                to="/app/chasing/cadence"
                role="tab"
                aria-selected={isCadence}
                className={`border-b-2 pb-3 text-body font-semibold ${
                  isCadence
                    ? "border-accent-line text-fg"
                    : "border-transparent text-fg-soft hover:text-fg"
                }`}
              >
                Cadence
              </Link>
              <Link
                to="/app/chasing/outbox"
                role="tab"
                aria-selected={isOutbox}
                className={`border-b-2 pb-3 text-body font-semibold ${
                  isOutbox
                    ? "border-accent-line text-fg"
                    : "border-transparent text-fg-soft hover:text-fg"
                }`}
              >
                Outbox
              </Link>
            </div>
          </>
        )}

        {bulkError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-card border border-danger-edge bg-danger-tint px-4 py-3"
          >
            <p className="text-body font-semibold text-danger">{bulkError}</p>
            {retryIds.length > 0 ? (
              <AppButton
                variant="secondary"
                disabled={approveMutation.isPending}
                onClick={retryUnsent}
              >
                Retry {retryIds.length}
              </AppButton>
            ) : null}
          </div>
        ) : null}

        <Outlet />

        <Dialog open={approveAllOpen} onOpenChange={setApproveAllOpen}>
          <DialogContent className="rounded-card border-hairline bg-card p-5 sm:max-w-[440px]">
            <DialogTitle className="text-section font-bold tracking-tight text-fg">
              Queue {validItems.length} chases?
            </DialogTitle>
            <DialogDescription className="mt-2 text-prose font-normal text-fg-soft">
              {validItems.length} {validItems.length === 1 ? "invoice" : "invoices"} ·{" "}
              <span className="tnum">{formatINR(String(totalOutstanding))}</span> total value.
            </DialogDescription>
            <div className="mt-5 flex justify-end gap-2">
              <AppButton variant="text" onClick={() => setApproveAllOpen(false)}>
                Cancel
              </AppButton>
              <AppButton variant="primary" onClick={approveAll} loading={approveMutation.isPending}>
                Queue {validItems.length} chases
              </AppButton>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </ChasingContext.Provider>
  );
}
