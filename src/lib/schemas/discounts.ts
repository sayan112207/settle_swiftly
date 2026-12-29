import { z } from "zod";

import { OFFER_GRADES, policyProblem } from "@/lib/early-discount/rules";

export const discountPolicySchema = z.object({
  enabled: z.boolean(),
  percent: z.number(),
  days: z.number(),
  grades: z.array(z.enum(OFFER_GRADES)),
  minimum: z.number(),
  grace_days: z.number(),
  note_type: z.enum(["gst", "commercial"]),
  gst_rate: z.number(),
  remind: z.boolean(),
});

/** `PUT /discounts/policy` */
export const discountPolicyBodySchema = discountPolicySchema.superRefine((policy, ctx) => {
  const problem = policyProblem(policy);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

export const offerViewSchema = z.object({
  id: z.string(),
  invoice_id: z.string(),
  invoice_number: z.string(),
  account_name: z.string(),
  invoice_amount: z.number(),
  percent: z.number(),
  amount: z.number(),
  ends_on: z.string(),
  pay_by: z.string(),
  state: z.enum(["open", "ending", "grace", "claimed", "late", "taken", "lapsed", "withdrawn"]),
  paid: z.number(),
  sent_at: z.string().nullable(),
  credit_note: z
    .object({
      note_type: z.enum(["gst", "commercial"]),
      value: z.number(),
      gst: z.number(),
      total: z.number(),
      status: z.enum(["draft", "issued"]),
      number: z.string().nullable(),
    })
    .nullable(),
});

/** `GET /discounts` */
export const discountsSchema = z.object({
  today: z.string(),
  policy: discountPolicySchema,
  offers: z.array(offerViewSchema),
});

/** `GET /invoices/{id}/offer` */
export const invoiceOfferSchema = z.object({
  today: z.string(),
  policy: discountPolicySchema,
  offer: offerViewSchema.nullable(),
  /** Why a new offer can't be made; null when one can. */
  ineligible: z.string().nullable(),
  /** The email as the client would get it; null when there is nothing to send. */
  email: z.object({ to: z.string(), subject: z.string(), textBody: z.string() }).nullable(),
});

/** `POST /invoices/{id}/offer` */
export const offerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["create", "withdraw", "send", "apply", "allow", "refuse"]) }),
  z.object({ action: z.literal("issue"), number: z.string().trim().min(1).max(40) }),
]);

export type OfferView = z.infer<typeof offerViewSchema>;
export type Discounts = z.infer<typeof discountsSchema>;
export type InvoiceOffer = z.infer<typeof invoiceOfferSchema>;
export type OfferAction = z.infer<typeof offerActionSchema>;
