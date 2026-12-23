import {
  inviteStatusSchema,
  type AdvocateProfile,
  type InviteStatus,
} from "@/lib/schemas/advocate-invite";
import { featureRequest, featureWrite } from "@/lib/services/feature-api";

/**
 * Advocate invite data access for the `/invite/{token}` page. No mock path:
 * the invite routes are real in every environment.
 */

const COMING_SOON = "Advocate invites are coming soon.";

/** `GET /api/v1/advocate-invites/{token}` */
export async function getInviteStatus(token: string): Promise<InviteStatus> {
  const body = await featureRequest(
    `/advocate-invites/${encodeURIComponent(token)}`,
    { method: "GET" },
    COMING_SOON,
  );
  return inviteStatusSchema.parse(body);
}

/** `POST /api/v1/advocate-invites/{token}/accept` */
export async function acceptAdvocateInvite(token: string, profile: AdvocateProfile): Promise<void> {
  await featureWrite(
    `/advocate-invites/${encodeURIComponent(token)}/accept`,
    "POST",
    profile,
    COMING_SOON,
  );
}
