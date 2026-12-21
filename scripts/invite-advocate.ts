#!/usr/bin/env bun
/**
 * Creates a one-use advocate invite link, valid for 7 days (contract §8).
 *
 * Uses the service-role key, so it acts on whatever project `.env` points at
 * (dev today). For production, run it with production's values:
 *
 *   VITE_SUPABASE_URL=https://<prod-ref>.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=<prod secret key> \
 *   bun run invite:advocate --email lawyer@example.com --app-url https://settleswiftly.com
 *
 * Usage:
 *   bun run invite:advocate [--email <address>] [--note <text>] [--app-url <origin>]
 *
 * --email locks the link to that login's email (recommended).
 * --app-url is the site the link opens; defaults to http://localhost:8080.
 */
import { createClient } from "@supabase/supabase-js";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import {
  generateInviteToken,
  hashInviteToken,
  INVITE_VALID_DAYS,
  inviteUrl,
} from "../src/lib/services/advocate-invite-token";
import { loadEnvFrom } from "./load-env";

loadEnvFrom(join(dirname(fileURLToPath(import.meta.url)), "..", ".env"));

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    note: { type: "string" },
    "app-url": { type: "string", default: "http://localhost:8080" },
  },
});

const url = process.env["VITE_SUPABASE_URL"];
const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
if (!url || !serviceKey) {
  console.error("Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const email = values.email?.trim().toLowerCase() || null;
if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error(`Not an email address: ${email}`);
  process.exit(1);
}

const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
const token = generateInviteToken();
const expiresAt = new Date(Date.now() + INVITE_VALID_DAYS * 86_400_000);
const { error } = await admin.from("advocate_invites").insert({
  token_hash: await hashInviteToken(token),
  email,
  note: values.note?.trim() || null,
  expires_at: expiresAt.toISOString(),
});
if (error) {
  console.error("Couldn't create the invite:", error.message);
  process.exit(1);
}

console.log(`Database: ${new URL(url).host}`);
console.log(`For:      ${email ?? "anyone with the link (not locked to an email)"}`);
console.log(`Expires:  ${expiresAt.toISOString()}`);
console.log(`Link:     ${inviteUrl(values["app-url"]!, token)}`);
