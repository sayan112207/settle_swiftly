/**
 * Server side of advocate invites (contract §8). A lawyer opens a one-use
 * link, signs in the usual way and fills in their details; that creates their
 * advocate profile, inactive until we have verified their enrolment.
 *
 * Status and accept go through the caller's client: the RPCs are security
 * definer and do every check under a lock. Creating an invite is internal
 * and uses the service role.
 */

import {
  advocateProfileSchema,
  createInviteBodySchema,
  createInviteResponseSchema,
  inviteStatusSchema,
  type InviteStatus,
} from "@/lib/schemas/advocate-invite";
import { ApiError, validationError } from "@/lib/services/api.server";
import {
  generateInviteToken,
  hashInviteToken,
  INVITE_VALID_DAYS,
  inviteUrl,
  isInviteToken,
} from "@/lib/services/advocate-invite-token";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import { getUserSupabase } from "@/lib/supabase/user-client.server";

const NOT_FOUND: InviteStatus = {
  state: "not_found",
  email: null,
  expires_at: null,
  used_by_caller: false,
};

/** `GET /api/v1/advocate-invites/{token}`: works signed in or out. */
export async function getInviteStatus(token: string): Promise<InviteStatus> {
  if (!isInviteToken(token)) return NOT_FOUND;
  const { data, error } = await getUserSupabase().rpc("advocate_invite_status", {
    p_token: token,
  });
  if (error) throw error;
  return inviteStatusSchema.parse(data);
}

/** `POST /api/v1/advocate-invites/{token}/accept`: creates the inactive profile. */
export async function acceptInvite(token: string, body: unknown): Promise<{ advocate_id: string }> {
  if (!isInviteToken(token)) {
    throw new ApiError(
      404,
      "invite_not_found",
      "This invite link isn't valid. Ask Settle Swiftly for a new one.",
    );
  }
  const parsed = advocateProfileSchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);

  const supabase = getUserSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) {
    throw new ApiError(401, "unauthenticated", "Your session expired. Please sign in again.");
  }
  const { data, error } = await supabase.rpc("advocate_accept_invite", {
    p_token: token,
    p_profile: parsed.data,
  });
  if (error) throw error;
  return { advocate_id: data };
}

/**
 * `POST /api/v1/internal/advocate-invites`: a new link, valid for 7 days.
 * The token is returned once and never stored, only its hash.
 */
export async function createInvite(body: unknown, origin: string) {
  const parsed = createInviteBodySchema.safeParse(body ?? {});
  if (!parsed.success) throw validationError(parsed.error);
  const token = generateInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_VALID_DAYS * 86_400_000);
  const { error } = await getAdminSupabase()
    .from("advocate_invites")
    .insert({
      token_hash: await hashInviteToken(token),
      email: parsed.data.email ?? null,
      note: parsed.data.note ?? null,
      expires_at: expiresAt.toISOString(),
    });
  if (error) throw error;
  return createInviteResponseSchema.parse({
    url: inviteUrl(origin, token),
    expires_at: expiresAt.toISOString(),
    email: parsed.data.email ?? null,
  });
}
