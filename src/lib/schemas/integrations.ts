import { z } from "zod";

/** Payloads of `/api/v1/integrations/*`, checked at the boundary. */

const run = z.object({
  kind: z.string(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  counts: z.unknown(),
  error: z.string().nullable(),
});

export const tallyStatusSchema = z.object({
  connection: z
    .object({
      machine_name: z.string().nullable(),
      connector_version: z.string().nullable(),
      online: z.boolean(),
      tally_reachable: z.boolean().nullable(),
      tally_company_name: z.string().nullable(),
      last_synced_at: z.string().nullable(),
      last_error: z.string().nullable(),
    })
    .nullable(),
  recent_runs: z.array(run),
});

const oauthConnection = z.object({
  deposit_account_id: z.string().nullable(),
  base_currency: z.string().nullable(),
  last_synced_at: z.string().nullable(),
  last_error: z.string().nullable(),
  api_calls_today: z.number(),
});

export const zohoStatusSchema = z.object({
  connection: oauthConnection
    .extend({ zoho_org_name: z.string().nullable(), needs_organization: z.boolean() })
    .nullable(),
  pending_approvals: z.number(),
  recent_runs: z.array(run),
});

export const quickBooksStatusSchema = z.object({
  connection: oauthConnection
    .extend({ company_name: z.string().nullable(), environment: z.string() })
    .nullable(),
  pending_approvals: z.number(),
  recent_runs: z.array(run),
});

export const pairingCodeSchema = z.object({ code: z.string(), expires_at: z.string() });

export const authorizeSchema = z.object({ authorize_url: z.string().url() });

export const zohoOrganizationsSchema = z.object({
  organizations: z.array(
    z.object({ organization_id: z.string(), name: z.string(), currency_code: z.string() }),
  ),
});

export const depositAccountsSchema = z.object({
  accounts: z.array(z.record(z.string(), z.unknown())),
});

export const pendingWritesSchema = z.object({
  writes: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["awaiting_approval", "failed"]),
      invoice_number: z.string(),
      account_name: z.string(),
      amount: z.string(),
      currency: z.string(),
      paid_on: z.string().nullable(),
      last_error: z.string().nullable(),
    }),
  ),
});

export const syncOutcomeSchema = z.object({
  error: z.string().nullable(),
  paused: z.string().nullable().optional(),
  /** Records the pass left out, and why. */
  skipped: z
    .array(z.object({ kind: z.string(), ref: z.string().nullable(), reason: z.string() }))
    .optional(),
});

export const paymentWritesSchema = z.object({
  writes: z.array(
    z.object({
      payment_id: z.string(),
      status: z.string(),
      last_error: z.string().nullable(),
    }),
  ),
});

export type SkippedRecord = NonNullable<z.infer<typeof syncOutcomeSchema>["skipped"]>[number];
export type PaymentWriteView = z.infer<typeof paymentWritesSchema>["writes"][number];

export type TallyStatusView = z.infer<typeof tallyStatusSchema>;
export type ZohoStatusView = z.infer<typeof zohoStatusSchema>;
export type QuickBooksStatusView = z.infer<typeof quickBooksStatusSchema>;
export type SyncRunView = z.infer<typeof run>;
export type PendingWriteView = z.infer<typeof pendingWritesSchema>["writes"][number];
