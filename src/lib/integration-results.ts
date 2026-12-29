/** Words for the `?integration=…&result=…` an OAuth callback sends back to Settings. */
export function connectResultMessage(
  integration: string | undefined,
  result: string | undefined,
): { ok: boolean; message: string } | null {
  if (!integration || !result) return null;
  const name = integration === "quickbooks" ? "QuickBooks" : "Zoho Books";
  const messages: Record<string, string> = {
    connected: `${name} is connected.`,
    choose_organization: `${name} is connected. Choose which organisation to sync.`,
    denied: `You didn't allow access, so ${name} wasn't connected.`,
    expired: `That connection attempt expired. Press Connect again.`,
    forbidden: `Only owners and admins can connect ${name}.`,
    no_books_organization: "That Zoho login has no Books organisation.",
    unsupported_region: "That Zoho region isn't supported yet.",
    company_mismatch: "That's a different QuickBooks company. Disconnect first to switch.",
  };
  return {
    ok: result === "connected" || result === "choose_organization",
    message: messages[result] ?? `Couldn't connect ${name}. Please try again.`,
  };
}
