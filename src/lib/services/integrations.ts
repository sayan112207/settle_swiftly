import { getPublicEnv } from "@/lib/env.public";
import {
  authorizeSchema,
  depositAccountsSchema,
  pairingCodeSchema,
  paymentWritesSchema,
  pendingWritesSchema,
  quickBooksStatusSchema,
  syncOutcomeSchema,
  tallyStatusSchema,
  zohoOrganizationsSchema,
  zohoStatusSchema,
} from "@/lib/schemas/integrations";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";

/**
 * Client access to the accounting integrations. Mock mode shows all three as
 * not connected: a connection needs the real provider, so nothing pretends.
 */

export type Provider = "zoho" | "tally" | "quickbooks";

const SOON = "Accounting integrations are coming soon.";
const base = (provider: Provider) => `/integrations/${provider}`;

/** Rejects in mock mode, where there is no provider to talk to. */
async function live(): Promise<void> {
  if (!getPublicEnv().useMocks) return;
  await mockDelay();
  throw new Error("Connecting needs a live backend; this is sample-data mode.");
}

/** `GET /integrations/tally` */
export async function getTallyStatus() {
  if (getPublicEnv().useMocks) return { connection: null, recent_runs: [] };
  return tallyStatusSchema.parse(await featureRequest(base("tally"), {}, SOON));
}

/** `GET /integrations/zoho` */
export async function getZohoStatus() {
  if (getPublicEnv().useMocks) return { connection: null, pending_approvals: 0, recent_runs: [] };
  return zohoStatusSchema.parse(await featureRequest(base("zoho"), {}, SOON));
}

/** `GET /integrations/quickbooks` */
export async function getQuickBooksStatus() {
  if (getPublicEnv().useMocks) return { connection: null, pending_approvals: 0, recent_runs: [] };
  return quickBooksStatusSchema.parse(await featureRequest(base("quickbooks"), {}, SOON));
}

/** Starts an OAuth connect and returns the provider's consent URL. */
export async function startOAuth(provider: "zoho" | "quickbooks") {
  await live();
  const body = await featureWrite(`${base(provider)}/connect`, "POST", {}, SOON);
  return authorizeSchema.parse(body).authorize_url;
}

/** A single-use, ten-minute code for the Tally connector. */
export async function createPairingCode() {
  await live();
  const body = await featureWrite(`${base("tally")}/pairing-codes`, "POST", {}, SOON);
  return pairingCodeSchema.parse(body);
}

/** Runs one sync pass now. */
export async function syncProvider(provider: Provider) {
  await live();
  const body = await featureWrite(`${base(provider)}/sync`, "POST", {}, SOON);
  return syncOutcomeSchema.parse(body);
}

/** Disconnects the provider. */
export async function disconnectProvider(provider: Provider) {
  await live();
  await featureRequest(base(provider), { method: "DELETE" }, SOON);
}

/** Books organisations this Zoho login can see. */
export async function getZohoOrganizations() {
  await live();
  const body = await featureRequest(`${base("zoho")}/organizations`, {}, SOON);
  return zohoOrganizationsSchema.parse(body).organizations;
}

/** Picks the Zoho Books organisation to sync. */
export async function chooseZohoOrganization(organizationId: string) {
  await live();
  const payload = { organization_id: organizationId };
  await featureWrite(`${base("zoho")}/organizations`, "POST", payload, SOON);
}

/** Bank and cash accounts payments can be deposited to, as `{id, name}`. */
export async function getDepositAccounts(provider: "zoho" | "quickbooks") {
  await live();
  const body = await featureRequest(`${base(provider)}/deposit-accounts`, {}, SOON);
  return depositAccountsSchema.parse(body).accounts.map((account) => ({
    id: String(account["account_id"] ?? account["id"] ?? ""),
    name: String(account["account_name"] ?? account["name"] ?? ""),
  }));
}

/** Sets (or clears) the deposit account. */
export async function setDepositAccount(provider: "zoho" | "quickbooks", id: string | null) {
  await live();
  await featureWrite(`${base(provider)}/deposit-accounts`, "PUT", { account_id: id }, SOON);
}

/** Payments waiting for approval, or failed. */
export async function getPendingWrites(provider: Provider) {
  if (getPublicEnv().useMocks) return [];
  const body = await featureRequest(`${base(provider)}/writes`, {}, SOON);
  return pendingWritesSchema.parse(body).writes;
}

/** Approves posting one payment; it goes out on the next sync pass. */
export async function approveProviderWrite(provider: Provider, writeId: string) {
  await live();
  await featureWrite(`${base(provider)}/writes/${writeId}/approve`, "POST", {}, SOON);
}

/** Where each of these payments stands in one accounting system. */
export async function getPaymentWrites(provider: Provider, paymentIds: string[]) {
  if (getPublicEnv().useMocks) return [];
  const query = new URLSearchParams({ payment_ids: paymentIds.join(",") });
  const body = await featureRequest(`${base(provider)}/writes?${query}`, {}, SOON);
  return paymentWritesSchema.parse(body).writes;
}

/** What each system needs to know to record a payment. */
export type SendDetail =
  | { provider: "zoho"; payment_mode: string }
  | { provider: "tally"; deposit_ledger: string }
  | { provider: "quickbooks" };

/** Queues a payment for posting; an owner or admin still has to approve it. */
export async function sendPaymentToBooks(paymentId: string, detail: SendDetail) {
  await live();
  const { provider, ...fields } = detail;
  const payload = { payment_id: paymentId, ...fields };
  await featureWrite(`${base(provider)}/writes`, "POST", payload, SOON);
}
