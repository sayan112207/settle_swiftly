import { getPublicEnv } from "@/lib/env.public";
import type { DiscountPolicy } from "@/lib/early-discount/rules";
import {
  discountsSchema,
  invoiceOfferSchema,
  type Discounts,
  type InvoiceOffer,
  type OfferAction,
} from "@/lib/schemas/discounts";
import { sampleDiscounts, sampleInvoiceOffer } from "@/lib/services/discounts.mocks";
import { featureRequest, featureWrite, mockDelay } from "@/lib/services/feature-api";

/** Client access to early payment discounts. */

export type { Discounts, InvoiceOffer, OfferAction, OfferView } from "@/lib/schemas/discounts";

const SOON = "Early payment discounts are coming soon.";

export const discountsKey = ["discounts"] as const;
export const invoiceOfferKey = (invoiceId: string) => ["discounts", "invoice", invoiceId] as const;

let store: Discounts | null = null;
/** The in-memory stand-in the mock build reads and writes. */
const mock = () => (store ??= sampleDiscounts(new Date().toISOString().slice(0, 10)));

/** `GET /discounts` */
export async function getDiscounts(): Promise<Discounts> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(mock());
  }
  return discountsSchema.parse(await featureRequest("/discounts", {}, SOON));
}

/** `GET /invoices/{id}/offer` */
export async function getInvoiceOffer(invoiceId: string): Promise<InvoiceOffer> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    return structuredClone(sampleInvoiceOffer(mock(), invoiceId));
  }
  return invoiceOfferSchema.parse(await featureRequest(`/invoices/${invoiceId}/offer`, {}, SOON));
}

/** `PUT /discounts/policy` */
export async function saveDiscountPolicy(policy: DiscountPolicy): Promise<void> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    mock().policy = structuredClone(policy);
    return;
  }
  await featureWrite("/discounts/policy", "PUT", policy, SOON);
}

/** The sample data's version of one decision. */
function applyToMock(invoiceId: string, command: OfferAction) {
  const data = mock();
  const offer = data.offers.find((o) => o.invoice_id === invoiceId);
  if (!offer) return;
  if (command.action === "withdraw") offer.state = "withdrawn";
  if (command.action === "refuse") offer.state = "lapsed";
  if (command.action === "send") offer.sent_at = new Date().toISOString();
  if (command.action === "apply" || command.action === "allow") {
    offer.state = "taken";
    const value = Math.round((offer.amount * 10000) / (100 + data.policy.gst_rate)) / 100;
    offer.credit_note = {
      note_type: data.policy.note_type,
      value,
      gst: Math.round((offer.amount - value) * 100) / 100,
      total: offer.amount,
      status: "draft",
      number: null,
    };
  }
  if (command.action === "issue" && offer.credit_note) {
    offer.credit_note = { ...offer.credit_note, status: "issued", number: command.number };
  }
}

/** `POST /invoices/{id}/offer` */
export async function sendOfferAction(invoiceId: string, command: OfferAction): Promise<void> {
  if (getPublicEnv().useAccountsMocks) {
    await mockDelay();
    applyToMock(invoiceId, command);
    return;
  }
  await featureWrite(`/invoices/${invoiceId}/offer`, "POST", command, SOON);
}
