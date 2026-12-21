import { z } from "zod";

/**
 * Advocate invites: `/api/v1/advocate-invites/{token}` (status, accept) and
 * `/api/v1/internal/advocate-invites` (create). Contract: docs/legal-contract.md §8.
 */

const text = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .min(min, `Enter your ${label}.`)
    .max(max, `Keep your ${label} under ${max} characters.`);

/** What the lawyer fills in. Mirrors the checks on `public.advocates`. */
export const advocateProfileSchema = z.object({
  name: text(2, 120, "full name"),
  enrolment_number: text(3, 60, "enrolment number"),
  practice: text(3, 120, "practice"),
  location: text(3, 120, "city and courts"),
  jurisdiction: text(3, 120, "jurisdiction"),
  notice_fee: z
    .number({ invalid_type_error: "Enter your fee for a legal notice." })
    .min(0, "The fee can't be negative.")
    .max(10_000_000, "Enter a fee under ₹1,00,00,000."),
  responds_in_days: z
    .number({ invalid_type_error: "Enter how many days you take to respond." })
    .int("Use whole days.")
    .min(1, "Respond within at least 1 day.")
    .max(30, "Choose 30 days or fewer."),
  languages: z
    .array(z.string().trim().min(1).max(40))
    .min(1, "Add at least one language.")
    .max(8, "Add up to 8 languages."),
  facts: z
    .array(z.string().trim().min(1).max(200, "Keep each line under 200 characters."))
    .max(5, "Add up to 5 lines."),
  note: text(10, 500, "note to businesses"),
});

export type AdvocateProfile = z.infer<typeof advocateProfileSchema>;

export const inviteStatusSchema = z.object({
  state: z.enum(["valid", "expired", "used", "not_found"]),
  /** Set when the invite is locked to one email address. */
  email: z.string().nullable(),
  expires_at: z.string().datetime({ offset: true }).nullable(),
  /** The signed-in caller is the one who used it. */
  used_by_caller: z.boolean(),
});

export type InviteStatus = z.infer<typeof inviteStatusSchema>;

export const createInviteBodySchema = z.object({
  email: z.string().trim().toLowerCase().email().optional(),
  note: z.string().trim().max(500).optional(),
});

export const createInviteResponseSchema = z.object({
  url: z.string().url(),
  expires_at: z.string().datetime({ offset: true }),
  email: z.string().nullable(),
});
