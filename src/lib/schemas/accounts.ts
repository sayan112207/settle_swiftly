import { z } from "zod";

import { agingBucketSchema, apiErrorSchema } from "@/lib/schemas/dashboard";

/**
 * Accounts response bodies from `docs/accounts-contract.md`.
 *
 * Keys are snake_case — the wire format. Every type is `z.infer` only; do not
 * add a parallel interface that can drift from the parser.
 */

const moneyString = z
  .string()
  .regex(/^-?\d+(\.\d{1,2})?$/, 'Money must be a plain decimal string, e.g. "482000.00"');

const percentage = z.number().min(0).max(100);

const isoDatetime = z.string().datetime({ offset: true });

/**
 * Plain calendar date — org timezone, no time component.
 *
 * The shape check alone is not enough: `2026-02-30` matches the pattern, and
 * `new Date("2026-02-30")` rolls it forward to 2 March rather than rejecting
 * it. A date that silently becomes a different date is worse than one that
 * fails, so the round-trip below is what actually decides validity.
 */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Date must be a real calendar date");

export const contactPipSchema = z.enum(["present", "missing", "bounced", "dnc"]);

export const chaseStatusSchema = z.enum(["no_p0", "bounced_p0", "paused", "active"]);

export const chaseStatusLabelSchema = z.enum(["Can't chase", "Paused", "Active"]);

export const contactTierSchema = z.enum(["P0", "P1", "P2"]);

export const deliveryStateSchema = z.enum(["verified", "unverified", "bounced"]);

export const invoiceStatusSchema = z.enum([
  "Not yet due",
  "Open",
  "Partially paid",
  "Promised",
  "Disputed",
  "Paid",
  "Written off",
]);

export const paymentSourceSchema = z.enum(["Bank alert", "Manual", "Statement"]);

export const activityKindSchema = z.enum([
  "invoice_created",
  "invoice_edited",
  "import",
  "payment_received",
  "promise_made",
  "promise_broken",
  "dispute_raised",
  "contact_added",
  "contact_edited",
  "contact_removed",
  "escalation_changed",
  "settings_changed",
  "bounce",
  "pause",
  "resume",
  "message_sent",
]);

export const tdsSectionSchema = z.enum(["194C", "194J", "194H", "194I", "None"]);

export const contactLanguageSchema = z.enum(["en", "hi", "ta", "te", "mr", "gu", "bn", "kn"]);

/** Fixed vocabulary — wire enum; backend migrates `accounts.pause_reason` from text. */
export const pauseReasonSchema = z.enum([
  "Dispute",
  "Payment plan agreed",
  "Client request",
  "Other",
]);

export const accountRecommendationSchema = z.object({
  sentence: z.string(),
  action_label: z.string(),
  action_href: z.string(),
});

export const paymentToneSchema = z.enum(["muted", "warn", "danger"]);

export const paymentActionKindSchema = z.enum(["adjust", "view_split", "allocate"]);

export const activityToneSchema = z.enum(["neutral", "warn", "danger"]);

export const chaseModeSchema = z.enum(["default", "custom", "stopped"]);

export const cadenceToneSchema = z.enum(["Gentle", "Standard", "Firm"]);

export const cadenceChannelSchema = z.enum(["email", "whatsapp", "both", "voice"]);

export const cadenceRecipientsSchema = z.enum(["p0", "p0p1", "p0p1p2"]);

/**
 * Chasing is opt-in: every account starts stopped with this reason, until
 * someone picks a cadence in its Settings. The system sets it; the Settings
 * reason picker does not offer it.
 */
export const CHASING_NOT_SET_UP = "Not set up yet";

/** Shared vocabulary for header pause and settings stop — one list on the wire. */
export const chaseStopReasonSchema = z.enum([
  "Dispute",
  "Payment plan agreed",
  "Client request",
  "Relationship hold",
  "Other",
  CHASING_NOT_SET_UP,
]);

/** The pause reason a settings stop shows as: a reason pause has no word for reads as "Other". */
export function pauseReasonFor(reason: ChaseStopReason): PauseReason {
  const parsed = pauseReasonSchema.safeParse(reason);
  return parsed.success ? parsed.data : "Other";
}

export const weekdaySchema = z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

export const paymentTermsPresetSchema = z.enum(["net_30", "net_45", "custom"]);

export const cadenceStepSchema = z.object({
  key: z.string(),
  label: z.string(),
  tone: cadenceToneSchema,
  channel: cadenceChannelSchema,
  recipients: cadenceRecipientsSchema,
  needs_approval: z.boolean(),
  allowed_channels: z.array(cadenceChannelSchema),
});

export const sendWindowSchema = z.object({
  opens_at: z.string(),
  closes_at: z.string(),
  days: z.array(weekdaySchema),
});

export const escalationContactSchema = z.object({
  tier: contactTierSchema,
  name: z.string().nullable(),
  detail: z.string(),
});

export const accountsListFilterSchema = z.enum(["has_overdue", "missing_contacts", "paused"]);

export const accountsSortColumnSchema = z.enum([
  "name",
  "outstanding",
  "overdue",
  "open_count",
  "oldest_overdue_days",
  "avg_days_late",
  "contacts",
  "chase_status",
]);

export const accountsSortDirSchema = z.enum(["asc", "desc"]);

/**
 * Which accounts the list shows. Archived accounts are out of totals and
 * chasing, but stay readable and restorable under their own tab.
 */
export const accountsViewSchema = z.enum(["active", "archived"]);

/**
 * URL search for `/app/accounts`.
 *
 * `.default` fills missing keys; `.catch` recovers from malformed values so a
 * bad link falls back instead of crashing the route.
 */
export const accountsSearchSchema = z.object({
  view: accountsViewSchema.default("active").catch("active"),
  filter: z
    .union([accountsListFilterSchema, z.array(accountsListFilterSchema)])
    .optional()
    .catch(undefined),
  sort: accountsSortColumnSchema.default("outstanding").catch("outstanding"),
  dir: accountsSortDirSchema.default("desc").catch("desc"),
});

export const accountDetailTabSchema = z.enum([
  "invoices",
  "contacts",
  "payments",
  "activity",
  "settings",
]);

/** URL search for `/app/accounts/$accountId`. */
export const accountDetailSearchSchema = z.object({
  tab: accountDetailTabSchema.default("invoices").catch("invoices"),
  /**
   * Opens the Contacts tab with the add-contact form already showing, for that
   * tier. The recommendation strip links here: its whole message is "this
   * account can't be chased, add a P0", so landing on the tab and leaving the
   * user to find the button — or doing nothing at all, when they are already
   * on the tab — is the strip failing at the one thing it is for.
   */
  add: contactTierSchema.optional().catch(undefined),
});

function agingSlot<B extends z.infer<typeof agingBucketSchema>>(bucket: B) {
  return z.object({
    bucket: z.literal(bucket),
    amount: moneyString,
    share_pct: percentage,
  });
}

const accountAgingSchema = z.tuple([
  agingSlot("Not yet due"),
  agingSlot("1–30"),
  agingSlot("31–60"),
  agingSlot("61–90"),
  agingSlot("90+"),
]);

export const accountContactsPipsSchema = z.object({
  p0: contactPipSchema,
  p1: contactPipSchema,
  p2: contactPipSchema,
});

export const accountListItemSchema = z.object({
  account_id: z.string().uuid(),
  name: z.string().min(1),
  outstanding: moneyString,
  overdue: moneyString,
  open_count: z.number().int().nonnegative(),
  /** `null` when nothing is overdue — UI renders em dash. */
  oldest_overdue_days: z.number().int().nonnegative().nullable(),
  /** `null` under three paid samples — UI renders em dash, never zero. */
  avg_days_late: z.number().int().nullable(),
  contacts: accountContactsPipsSchema,
  chase_status: chaseStatusSchema,
  status_label: chaseStatusLabelSchema,
});

/** `GET /api/v1/accounts` */
export const accountsListSchema = z.object({
  total_count: z.number().int().nonnegative(),
  filtered_count: z.number().int().nonnegative(),
  filtered_outstanding: moneyString,
  filtered_overdue: moneyString,
  org_totals: z.object({
    account_count: z.number().int().nonnegative(),
    outstanding: moneyString,
    overdue: moneyString,
  }),
  items: z.array(accountListItemSchema),
});

export const accountChasingSettingsSchema = z.object({
  chase_mode: chaseModeSchema,
  steps: z.array(cadenceStepSchema),
  default_steps: z.array(cadenceStepSchema),
  default_summary: z.string(),
  stop_reason: chaseStopReasonSchema.nullable(),
  stop_note: z.string().nullable(),
  send_window_mode: z.enum(["default", "custom"]),
  send_window: sendWindowSchema,
  default_send_window: sendWindowSchema,
  terms_preset: paymentTermsPresetSchema,
  term_days: z.number().int().positive(),
  is_msme: z.boolean(),
  tds_section: tdsSectionSchema,
  tds_rate: z.number().min(0).max(30).nullable(),
  owner_user_id: z.string().nullable(),
  owner_name: z.string().nullable(),
  assignable_owners: z.array(z.object({ id: z.string(), name: z.string() })),
  notes: z.string().nullable(),
  escalation_contacts: z.array(escalationContactSchema),
  can_edit: z.boolean(),
  archived_at: z.string().nullable(),
  /** Header pause controls read these — stay on settings, not the detail root. */
  paused_at: isoDatetime.nullable(),
  pause_reason: pauseReasonSchema.nullable(),
  paused_until: isoDate.nullable(),
});

/**
 * `GET /api/v1/accounts/{id}` — header, aging, chase status, settings.
 *
 * `header_status` is backend-composed copy (e.g. "Chasing paused — email bouncing")
 * and is rendered verbatim beside the sync line.
 */
export const accountDetailSchema = z.object({
  account_id: z.string().uuid(),
  name: z.string().min(1),
  outstanding: moneyString,
  overdue: moneyString,
  open_count: z.number().int().nonnegative(),
  oldest_overdue_days: z.number().int().nonnegative().nullable(),
  avg_days_late: z.number().int().nullable(),
  chase_status: chaseStatusSchema,
  status_label: chaseStatusLabelSchema,
  header_status: z.string().min(1),
  last_synced_at: isoDatetime,
  updated_at: isoDatetime,
  aging: accountAgingSchema,
  settings: accountChasingSettingsSchema,
  /** Backend-composed action strip. `null` when nothing to show. */
  recommendation: accountRecommendationSchema.nullable(),
});

export const accountInvoiceSchema = z.object({
  invoice_id: z.string().uuid(),
  number: z.string().min(1),
  invoice_date: isoDate,
  due_date: isoDate,
  days_overdue: z.number().int(),
  amount_outstanding: moneyString,
  status: invoiceStatusSchema,
  /** When set, Chase is disabled and this string is the tooltip. */
  chase_disabled_reason: z.string().min(1).nullable(),
});

export const accountInvoiceGroupSchema = z.object({
  bucket: agingBucketSchema,
  subtotal: moneyString,
  invoices: z.array(accountInvoiceSchema),
});

/** `GET /api/v1/accounts/{id}/invoices` */
export const accountInvoicesSchema = z.object({
  account_id: z.string().uuid(),
  groups: z.array(accountInvoiceGroupSchema),
});

export const accountContactSchema = z.object({
  contact_id: z.string().uuid(),
  tier: contactTierSchema,
  name: z.string().min(1),
  designation: z.string().nullable(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  channel_email: z.boolean(),
  channel_whatsapp: z.boolean(),
  channel_sms: z.boolean(),
  always_cc: z.boolean(),
  do_not_contact: z.boolean(),
  dnc_reason: z.string().nullable(),
  language: contactLanguageSchema,
  delivery_state: deliveryStateSchema,
  last_bounced_at: isoDatetime.nullable(),
  last_contacted_at: isoDatetime.nullable(),
  sort_order: z.number().int().nonnegative(),
  updated_at: isoDatetime,
});

/** `GET /api/v1/accounts/{id}/contacts` — ladder + escalation timing. */
export const accountContactsSchema = z.object({
  account_id: z.string().uuid(),
  updated_at: isoDatetime,
  p1_after_days: z.number().int().positive(),
  p2_after_days: z.number().int().positive(),
  contacts: z.array(accountContactSchema),
});

export const paymentAllocationSchema = z.object({
  invoice_id: z.string().uuid(),
  invoice_number: z.string().min(1),
  /** Cash put on this invoice. */
  amount: moneyString,
  /** TDS the client withheld on this invoice. Cash + TDS is what the invoice is credited. */
  tds: moneyString,
});

export const accountPaymentSchema = z.object({
  payment_id: z.string(),
  /**
   * The received payment this card stands for, when it can be allocated,
   * reversed or dismissed here. Null for a payment that came from the books.
   */
  event_id: z.string().uuid().nullable(),
  /** Cash not yet put on any invoice. */
  unapplied: moneyString,
  /** Part of it has reached (or may have reached) Tally, Zoho or QuickBooks. */
  in_books: z.boolean(),
  date: isoDate,
  source: paymentSourceSchema,
  reference: z.string(),
  amount: moneyString,
  /** e.g. `"INV-1038, INV-1040"` or `"Not applied"`. */
  applied_to: z.string(),
  is_applied: z.boolean(),
  /** Backend-composed copy — render verbatim. */
  status_label: z.string(),
  status_tone: paymentToneSchema,
  action_label: z.string(),
  action_kind: paymentActionKindSchema,
  allocations: z.array(paymentAllocationSchema),
});

export const accountPaymentStatsSchema = z.object({
  received_90d: moneyString,
  unapplied_total: moneyString,
  average_delay_days: z.number().int().nullable(),
});

/** `GET /api/v1/accounts/{id}/payments` */
export const accountPaymentsSchema = z.object({
  stats: accountPaymentStatsSchema,
  items: z.array(accountPaymentSchema),
});

export const accountActivityItemSchema = z.object({
  activity_id: z.string(),
  kind: activityKindSchema,
  when_label: z.string(),
  occurred_at: isoDatetime,
  title: z.string(),
  title_tone: activityToneSchema,
  detail: z.string(),
  link_label: z.string().nullable(),
  /** App-relative path — render as `<a href>`, not TanStack `<Link>`. */
  link_href: z.string().nullable(),
});

/** `GET /api/v1/accounts/{id}/activity` */
export const accountActivitySchema = z.object({
  account_id: z.string().uuid(),
  items: z.array(accountActivityItemSchema),
});

/** Mutation request bodies */

const contactBodyShape = z.object({
  tier: contactTierSchema,
  name: z.string().min(1),
  designation: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  phone: z.string().nullable().optional(),
  channel_email: z.boolean().optional(),
  channel_whatsapp: z.boolean().optional(),
  channel_sms: z.boolean().optional(),
  always_cc: z.boolean().optional(),
  do_not_contact: z.boolean().optional(),
  dnc_reason: z.string().nullable().optional(),
  language: contactLanguageSchema.optional(),
});

/**
 * Spec §Contacts: the `Do not contact` toggle carries a required reason.
 *
 * Applied to the create body only. A PATCH may send `do_not_contact` without
 * `dnc_reason` because the reason may already be stored, so the merged state is
 * what has to be checked — `mockUpdateContact` does that after the merge.
 */
export function dncReasonIsPresent(value: {
  do_not_contact?: boolean | undefined;
  dnc_reason?: string | null | undefined;
}): boolean {
  return !value.do_not_contact || (value.dnc_reason ?? "").trim().length > 0;
}

/**
 * The three channels a reminder can go out on, and the contact detail each one
 * sends to. WhatsApp and SMS both dial the phone number.
 *
 * THE list — the add form, the contact card's switches and the mock all read
 * it, so a channel is never enabled against a detail that isn't there.
 */
export const CONTACT_CHANNELS = [
  { key: "channel_email", label: "Email", detail: "email" },
  { key: "channel_whatsapp", label: "WhatsApp", detail: "phone" },
  { key: "channel_sms", label: "SMS", detail: "phone" },
] as const satisfies readonly {
  key: keyof ContactChannels;
  label: string;
  detail: "email" | "phone";
}[];

/** The channel flags every contact carries. */
export type ContactChannels = {
  channel_email: boolean;
  channel_whatsapp: boolean;
  channel_sms: boolean;
};

export type ContactChannelKey = (typeof CONTACT_CHANNELS)[number]["key"];

/**
 * What the channel rule reads, on a stored contact, a create body or a merged
 * patch alike. Every field is optional: a PATCH carries only what changed, and
 * the caller merges before asking.
 */
export type ContactChannelFacts = {
  email?: string | null | undefined;
  phone?: string | null | undefined;
  channel_email?: boolean | undefined;
  channel_whatsapp?: boolean | undefined;
  channel_sms?: boolean | undefined;
};

/**
 * Why `channel` cannot be on for this contact, or null when it can.
 *
 * A channel switched on with nothing to send to queues reminders against
 * nothing: the account looks chased and never is. Mirrored by the
 * `contacts_channel_reachable` check constraint, because the form is not the
 * only writer.
 */
export function channelBlockedReason(
  contact: ContactChannelFacts,
  channel: ContactChannelKey,
): string | null {
  const spec = CONTACT_CHANNELS.find((c) => c.key === channel);
  if (!spec) return null;
  const detail = spec.detail === "email" ? contact.email : contact.phone;
  if ((detail ?? "").trim() !== "") return null;
  return spec.detail === "email"
    ? `${spec.label} needs an address to send to.`
    : `${spec.label} needs a phone number.`;
}

/** Every channel that is on but has nothing to send to, in `CONTACT_CHANNELS` order. */
export function blockedChannels(
  contact: ContactChannelFacts,
): { key: ContactChannelKey; reason: string }[] {
  const blocked: { key: ContactChannelKey; reason: string }[] = [];
  for (const spec of CONTACT_CHANNELS) {
    if (!contact[spec.key]) continue;
    const reason = channelBlockedReason(contact, spec.key);
    if (reason) blocked.push({ key: spec.key, reason });
  }
  return blocked;
}

export const createContactBodySchema = contactBodyShape.refine(dncReasonIsPresent, {
  message: "Add a reason before marking a contact do-not-contact.",
  path: ["dnc_reason"],
});

export const updateContactBodySchema = contactBodyShape.partial();

/**
 * Contract §1: `p2_after_days > p1_after_days` is a database check constraint,
 * and §Errors maps a violation to `escalation_order` (422). Refusing it here
 * too means the form never has to round-trip to learn the answer; the database
 * stays the authority because the form is not the only writer.
 */
export const updateEscalationBodySchema = z
  .object({
    p1_after_days: z.number().int().positive(),
    p2_after_days: z.number().int().positive(),
  })
  .refine((value) => value.p2_after_days > value.p1_after_days, {
    message: "P2 must come after P1.",
    path: ["p2_after_days"],
  });

export const updateChasingSettingsBodySchema = z
  .object({
    chase_mode: chaseModeSchema,
    steps: z
      .array(
        cadenceStepSchema.pick({
          key: true,
          tone: true,
          channel: true,
          recipients: true,
        }),
      )
      .optional(),
    stop_reason: chaseStopReasonSchema.nullable().optional(),
    stop_note: z.string().nullable().optional(),
    send_window_mode: z.enum(["default", "custom"]),
    send_window: sendWindowSchema.optional(),
    terms_preset: paymentTermsPresetSchema,
    term_days: z.number().int().positive(),
    is_msme: z.boolean(),
    tds_section: tdsSectionSchema,
    tds_rate: z.number().min(0).max(30).nullable(),
    owner_user_id: z.string().nullable(),
    notes: z.string().nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.tds_section !== "None" && value.tds_rate === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tds_rate"],
        message: "Add the rate you expect for this section.",
      });
    }
    if (value.chase_mode === "stopped" && !value.stop_reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stop_reason"],
        message: "Pick a reason before saving.",
      });
    }
    if (value.send_window_mode === "custom" && value.send_window) {
      if (value.send_window.days.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["send_window", "days"],
          message: "Pick at least one day.",
        });
      }
      if (value.send_window.closes_at <= value.send_window.opens_at) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["send_window", "closes_at"],
          message: "The window must close after it opens.",
        });
      }
    }
  });

/** `POST /api/v1/accounts/{id}/archive` — server re-checks the typed name. */
export const archiveAccountBodySchema = z.object({
  confirm_name: z.string(),
});

/**
 * One account name, as typed in the manual form or read out of an import's
 * account column. 200 matches the `name` column and the invoice number's own
 * cap; the trim is what the database stores, so validating the untrimmed
 * string would let " " through.
 */
export const accountNameSchema = z
  .string()
  .trim()
  .min(1, "Enter the customer's name.")
  .max(200, "That name is longer than 200 characters.");

/**
 * `POST /api/v1/accounts` — resolve names to accounts, creating the new ones.
 *
 * A batch because the import path is the reason this exists: a 500-row CSV can
 * name hundreds of customers, and one request per name is not a design. The
 * manual form sends a single name in the same shape.
 */
export const ensureAccountsBodySchema = z.object({
  names: z.array(accountNameSchema).min(1).max(500),
});

/**
 * What each requested name resolved to. `created` distinguishes a new account
 * from a match on an existing one — the two need different copy, since a
 * silent match on a name the user thought was new is a surprise worth naming.
 */
export const ensuredAccountSchema = z.object({
  /**
   * The name as the caller sent it. Present because `name` is the account's
   * own name, which for a match is whatever the org already called this
   * customer — "Sharma Traders" coming back for a requested "Sharma Traders
   * Pvt Ltd". Without the echo a caller cannot tell which of its names this
   * row answers.
   */
  requested_name: z.string().min(1),
  account_id: z.string().uuid(),
  name: z.string().min(1),
  created: z.boolean(),
});

export const ensureAccountsResultSchema = z.object({
  accounts: z.array(ensuredAccountSchema),
});

export const accountSettingsFormSchema = z
  .object({
    default_credit_days: z
      .number({ invalid_type_error: "Enter the number of days." })
      .int()
      .positive(),
    currency: z.literal("INR"),
    tds_rate: z.number({ invalid_type_error: "Enter a rate, or 0 for none." }).min(0).max(100),
    tds_section: tdsSectionSchema,
    paused: z.boolean(),
    pause_reason: pauseReasonSchema,
    paused_until: z.string(),
    owner_user_id: z.string().uuid().nullable(),
    notes: z.string(),
  })
  .superRefine((value, ctx) => {
    if (value.paused && !pauseReasonSchema.safeParse(value.pause_reason).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Add a reason before pausing.",
        path: ["pause_reason"],
      });
    }
    if (value.paused_until.length > 0 && !isoDate.safeParse(value.paused_until).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Use a valid date.",
        path: ["paused_until"],
      });
    }
  });

export const pauseAccountBodySchema = z.object({
  reason: pauseReasonSchema,
  until: isoDate.optional(),
});

export type ContactPip = z.infer<typeof contactPipSchema>;
export type ChaseStatus = z.infer<typeof chaseStatusSchema>;
export type ChaseStatusLabel = z.infer<typeof chaseStatusLabelSchema>;
export type ContactTier = z.infer<typeof contactTierSchema>;
export type DeliveryState = z.infer<typeof deliveryStateSchema>;
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;
export type PaymentSource = z.infer<typeof paymentSourceSchema>;
export type ActivityKind = z.infer<typeof activityKindSchema>;
export type TdsSection = z.infer<typeof tdsSectionSchema>;
export type ContactLanguage = z.infer<typeof contactLanguageSchema>;
export type PauseReason = z.infer<typeof pauseReasonSchema>;
export type ChaseMode = z.infer<typeof chaseModeSchema>;
export type CadenceTone = z.infer<typeof cadenceToneSchema>;
export type CadenceChannel = z.infer<typeof cadenceChannelSchema>;
export type CadenceRecipients = z.infer<typeof cadenceRecipientsSchema>;
export type ChaseStopReason = z.infer<typeof chaseStopReasonSchema>;
export type Weekday = z.infer<typeof weekdaySchema>;
export type PaymentTermsPreset = z.infer<typeof paymentTermsPresetSchema>;
export type CadenceStep = z.infer<typeof cadenceStepSchema>;
export type SendWindow = z.infer<typeof sendWindowSchema>;
export type EscalationContact = z.infer<typeof escalationContactSchema>;
export type AccountRecommendation = z.infer<typeof accountRecommendationSchema>;
export type PaymentTone = z.infer<typeof paymentToneSchema>;
export type PaymentActionKind = z.infer<typeof paymentActionKindSchema>;
export type ActivityTone = z.infer<typeof activityToneSchema>;
export type AccountsListFilter = z.infer<typeof accountsListFilterSchema>;
export type AccountsSortColumn = z.infer<typeof accountsSortColumnSchema>;
export type AccountsSortDir = z.infer<typeof accountsSortDirSchema>;
export type AccountsView = z.infer<typeof accountsViewSchema>;
export type AccountsSearch = z.infer<typeof accountsSearchSchema>;
export type AccountDetailTab = z.infer<typeof accountDetailTabSchema>;
export type AccountDetailSearch = z.infer<typeof accountDetailSearchSchema>;
export type AccountListItem = z.infer<typeof accountListItemSchema>;
export type AccountsList = z.infer<typeof accountsListSchema>;
export type AccountChasingSettings = z.infer<typeof accountChasingSettingsSchema>;
export type AccountDetail = z.infer<typeof accountDetailSchema>;
export type AccountInvoice = z.infer<typeof accountInvoiceSchema>;
export type AccountInvoiceGroup = z.infer<typeof accountInvoiceGroupSchema>;
export type AccountInvoices = z.infer<typeof accountInvoicesSchema>;
export type AccountContact = z.infer<typeof accountContactSchema>;
export type AccountContacts = z.infer<typeof accountContactsSchema>;
export type AccountPayment = z.infer<typeof accountPaymentSchema>;
export type AccountPaymentStats = z.infer<typeof accountPaymentStatsSchema>;
export type AccountPayments = z.infer<typeof accountPaymentsSchema>;
export type AccountActivityItem = z.infer<typeof accountActivityItemSchema>;
export type AccountActivity = z.infer<typeof accountActivitySchema>;
export type CreateContactBody = z.infer<typeof createContactBodySchema>;
export type UpdateContactBody = z.infer<typeof updateContactBodySchema>;
export type UpdateEscalationBody = z.infer<typeof updateEscalationBodySchema>;
export type UpdateChasingSettingsBody = z.infer<typeof updateChasingSettingsBodySchema>;
export type ArchiveAccountBody = z.infer<typeof archiveAccountBodySchema>;
export type EnsureAccountsBody = z.infer<typeof ensureAccountsBodySchema>;
export type EnsuredAccount = z.infer<typeof ensuredAccountSchema>;
export type EnsureAccountsResult = z.infer<typeof ensureAccountsResultSchema>;
export type AccountSettingsFormValues = z.infer<typeof accountSettingsFormSchema>;
export type PauseAccountBody = z.infer<typeof pauseAccountBodySchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
