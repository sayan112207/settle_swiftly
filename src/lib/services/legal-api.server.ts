/**
 * Server side of `/api/v1/legal/*` (the business) and `/api/v1/advocate/*`
 * (the advocate portal). Contract: docs/legal-contract.md.
 *
 * Every call goes through the caller-bound Supabase client. The legal RPCs are
 * security definer and do their own access checks — an advocate is never an
 * org member, so plain RLS reads can't join the org's accounts for them — and
 * hand back raw facts that `legal-shape.ts` turns into the contract's shapes.
 */

import {
  createMatterBodySchema,
  matterDetailSchema,
  matterListSchema,
  postMessageBodySchema,
  threadMessageSchema,
  updateMatterBodySchema,
  advocatesResponseSchema,
  attachmentSchema,
  eligibleResponseSchema,
  extendChatResponseSchema,
  type ExtendChatResponse,
  type AdvocatesResponse,
  type Attachment,
  type EligibleResponse,
  type MatterDetail,
  type MatterSummary,
  type ThreadMessage,
} from "@/lib/schemas/legal";
import { ApiError, resolveCaller, validationError } from "@/lib/services/api.server";
import {
  decryptBytes,
  decryptText,
  encryptBytes,
  encryptText,
  matterKey,
} from "@/lib/services/legal-crypto.server";
import { attachmentError, MAX_ATTACHMENT_BYTES } from "@/lib/services/legal-rules";
import {
  rawDetailSchema,
  rawEntrySchema,
  rawSummarySchema,
  contentMatchesExtension,
  rawUploadSchema,
  shapeAttachment,
  shapeDetail,
  shapeEligible,
  shapeMessage,
  shapeSummary,
} from "@/lib/services/legal-shape";
import { getAdminSupabase } from "@/lib/supabase/admin-client.server";
import { getUserSupabase } from "@/lib/supabase/user-client.server";

export type Viewer = "business" | "advocate";

const BUCKET = "matter-documents";

/**
 * The caller's client and, for the business, the org being shown. Advocates
 * have no org: the RPCs find their matters through advocate_users.
 */
async function resolveViewer(viewer: Viewer) {
  if (viewer === "business") {
    const caller = await resolveCaller();
    return { supabase: caller.supabase, orgId: caller.orgId };
  }
  const supabase = getUserSupabase();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    throw new ApiError(401, "unauthenticated", "Your session expired. Please sign in again.");
  }
  // The RPCs ignore p_org for advocates; null keeps the signature uniform.
  return { supabase, orgId: null as string | null };
}

/** `GET /api/v1/legal/eligible` */
export async function buildEligible(now: Date = new Date()): Promise<EligibleResponse> {
  const caller = await resolveCaller();
  const { data, error } = await caller.supabase.rpc("legal_eligible", { p_org: caller.orgId });
  if (error) throw error;
  return eligibleResponseSchema.parse(shapeEligible(data, now));
}

/**
 * `GET /api/v1/legal/advocates`. Read live from `advocates`, so a lawyer added
 * in Supabase shows on the next load. Alphabetical: any other order would read
 * as a ranking, which Bar Council rules don't allow.
 */
export async function buildAdvocates(): Promise<AdvocatesResponse> {
  const caller = await resolveCaller();
  const { data, error } = await caller.supabase
    .from("advocates")
    .select(
      "id, name, enrolment_number, practice, location, jurisdiction, notice_fee, responds_in_days, languages, facts, note",
    )
    .eq("active", true)
    .order("name");
  if (error) throw error;
  const rows = data ?? [];
  const jurisdictions = [...new Set(rows.map((row) => row.jurisdiction))];
  return advocatesResponseSchema.parse({
    jurisdiction: jurisdictions.length > 0 ? jurisdictions.join(" / ") : "India",
    items: rows.map((row) => ({
      advocate_id: row.id,
      name: row.name,
      enrolment_number: row.enrolment_number,
      practice: row.practice,
      location: row.location,
      notice_fee: Number(row.notice_fee).toFixed(2),
      responds_in_days: row.responds_in_days,
      languages: row.languages,
      facts: row.facts,
      note: row.note,
    })),
  });
}

/** `GET /api/v1/legal/matters` or `GET /api/v1/advocate/matters` */
export async function buildMatterList(viewer: Viewer): Promise<{ items: MatterSummary[] }> {
  const { supabase, orgId } = await resolveViewer(viewer);
  const { data, error } = await supabase.rpc("legal_matters", {
    p_viewer: viewer,
    p_org: orgId as string,
  });
  if (error) throw error;
  const items = rawSummarySchema
    .array()
    .parse(data)
    .map((raw) => shapeSummary(raw, viewer));
  return matterListSchema.parse({ items });
}

/** `GET .../matters/{id}`. The advocate read marks the matter read. */
export async function buildMatterDetail(viewer: Viewer, matterId: string): Promise<MatterDetail> {
  const id = requireUuid(matterId);
  const { supabase, orgId } = await resolveViewer(viewer);
  // The key loads before the RPC: an advocate read moves the read marker, so
  // a missing key must fail before that, not after.
  const key = await matterKey();
  const { data, error } = await supabase.rpc("legal_matter", {
    p_viewer: viewer,
    p_matter: id,
    p_org: orgId as string,
  });
  if (error) throw error;
  const raw = rawDetailSchema.parse(data);
  const thread = await Promise.all(
    raw.thread.map(async (entry) =>
      entry.body ? { ...entry, body: await readableBody(key, raw.matter_id, entry.body) } : entry,
    ),
  );
  return matterDetailSchema.parse(shapeDetail({ ...raw, thread }));
}

/**
 * A stored body, decrypted. One body that can't be decrypted (written around
 * the API, or damaged) shows as a placeholder instead of failing the thread.
 */
async function readableBody(key: CryptoKey, matterId: string, stored: string): Promise<string> {
  try {
    return await decryptText(key, matterId, stored);
  } catch (error) {
    console.error("[legal] undecryptable message body", matterId, error);
    return "This message can't be shown.";
  }
}

/** `POST /api/v1/legal/matters`: one matter per customer account. */
export async function createMatters(body: unknown): Promise<{ items: MatterSummary[] }> {
  const parsed = createMatterBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const caller = await resolveCaller();

  const { data: ids, error } = await caller.supabase.rpc("legal_create_matters", {
    p_org: caller.orgId,
    p_invoice_ids: parsed.data.invoice_ids,
    p_advocate: parsed.data.advocate_id,
    p_route: parsed.data.route,
    p_demand_text: parsed.data.demand_text,
  });
  if (error) throw error;

  const created = new Set(ids ?? []);
  const all = await buildMatterList("business");
  return { items: all.items.filter((item) => created.has(item.matter_id)) };
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** The 25 MB file plus room for the multipart headers. */
const MAX_UPLOAD_BODY_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;

/**
 * `POST .../matters/{id}/attachments` (multipart `file`). The type and size
 * are re-checked here (contract §5.7): the extension against the allow-list
 * and the first bytes against the extension. The document is registered
 * first, then the API stores the encrypted bytes with the service role.
 */
export async function uploadAttachment(
  viewer: Viewer,
  matterId: string,
  request: Request,
): Promise<Attachment> {
  const id = requireUuid(matterId);
  // Checked before formData() buffers the body. Browsers always send a length
  // for a FormData upload.
  // shortcut: trusts Content-Length; Cloudflare's own body cap covers a lying
  // client. Count the stream if uploads ever come from elsewhere.
  const length = Number(request.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0 || length > MAX_UPLOAD_BODY_BYTES) {
    throw new ApiError(413, "invalid_file", "Files can be up to 25 MB.");
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    throw new ApiError(422, "validation_error", "Choose a file to attach.");
  }
  const problem = attachmentError(file);
  if (problem) throw new ApiError(422, "invalid_file", problem);

  const extension = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!contentMatchesExtension(extension, bytes.subarray(0, 8))) {
    throw new ApiError(
      422,
      "invalid_file",
      `${file.name} isn't a valid ${extension.toUpperCase()} file. Check the file and try again.`,
    );
  }

  // Encrypted before anything is registered, so a missing key can't leave a row behind.
  const sealed = await encryptBytes(await matterKey(), id, bytes);

  const { supabase, orgId } = await resolveViewer(viewer);
  const { data, error } = await supabase.rpc("legal_add_document", {
    p_viewer: viewer,
    p_matter: id,
    p_org: orgId as string,
    p_name: file.name,
    p_size: file.size,
  });
  if (error) throw error;
  const doc = rawUploadSchema.parse(data);

  // Only the service role writes to the bucket, so every stored file went
  // through encryptBytes above. legal_add_document already checked access.
  const admin = getAdminSupabase();
  const { error: uploadError } = await admin.storage.from(BUCKET).upload(doc.storage_key, sealed, {
    contentType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
    upsert: false,
  });
  if (uploadError) {
    // The registered row stays unattached and is garbage-collectable (§5.7).
    console.error("[legal] upload failed", uploadError);
    throw new ApiError(502, "upload_failed", `Couldn't upload ${file.name}. Please try again.`);
  }

  // A purge may have claimed the chat while the bytes were in flight. If so,
  // its key list may have missed this file, so remove it here. A claim after
  // this check lists the file, because it is already stored.
  const { data: matter, error: matterError } = await admin
    .from("matters")
    .select("chat_deleted_at")
    .eq("id", id)
    .single();
  // A failed lookup keeps the file: it may already be attached to a sent message.
  if (matterError) throw matterError;
  if (matter.chat_deleted_at !== null) {
    // shortcut: a failed removal here isn't retried, and the purge can't find
    // the file once its row is gone. Durable retry: issue #70.
    await admin.storage.from(BUCKET).remove([doc.storage_key]);
    throw new ApiError(409, "chat_deleted", "This chat was deleted. Nothing more can be added.");
  }

  return attachmentSchema.parse(shapeAttachment(doc));
}

/**
 * `GET .../matters/{id}/attachments/{document}`: the decrypted file. Files are
 * served only here, never by signed URL, because storage holds ciphertext.
 * Both reads go through the caller's client, so RLS decides: the document row
 * needs access to the matter, and the storage read policy also needs the file
 * to be sent or the caller's own upload. A purged chat has no rows, so 404.
 */
export async function downloadAttachment(
  viewer: Viewer,
  matterId: string,
  documentId: string,
): Promise<Response> {
  const id = requireUuid(matterId);
  const docId = requireUuid(documentId, "document_not_found", "We couldn't find that file.");
  const { supabase, orgId } = await resolveViewer(viewer);

  let query = supabase
    .from("matter_documents")
    .select("name, storage_key")
    .eq("id", docId)
    .eq("matter_id", id);
  if (orgId) query = query.eq("org_id", orgId);
  const { data: doc, error } = await query.maybeSingle();
  if (error) throw error;
  if (!doc) throw new ApiError(404, "document_not_found", "We couldn't find that file.");

  const { data: blob, error: downloadError } = await supabase.storage
    .from(BUCKET)
    .download(doc.storage_key);
  if (downloadError && !isStorageNotFound(downloadError)) throw downloadError;
  if (downloadError || !blob) {
    // The storage policy hides someone else's unsent upload; same 404 as a miss.
    throw new ApiError(404, "document_not_found", "We couldn't find that file.");
  }

  const sealed = new Uint8Array(await blob.arrayBuffer());
  const bytes = await decryptBytes(await matterKey(), id, sealed);
  const extension = doc.name.slice(doc.name.lastIndexOf(".") + 1).toLowerCase();
  return new Response(bytes, {
    headers: {
      "Content-Type": MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Storage's "no such object", which is also what an object hidden by policy looks like. */
function isStorageNotFound(error: unknown): boolean {
  const e = error as { status?: number; statusCode?: string | number };
  return e.status === 404 || String(e.statusCode) === "404";
}

/** `POST .../matters/{id}/messages` */
export async function postMessage(
  viewer: Viewer,
  matterId: string,
  body: unknown,
): Promise<ThreadMessage> {
  const parsed = postMessageBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const id = requireUuid(matterId);
  const key = await matterKey();
  const { supabase, orgId } = await resolveViewer(viewer);
  const { data, error } = await supabase.rpc("legal_post_message", {
    p_viewer: viewer,
    p_matter: id,
    p_org: orgId as string,
    p_body: await encryptText(key, id, parsed.data.body),
    p_attachment_ids: parsed.data.attachment_ids,
  });
  if (error) throw error;
  const entry = rawEntrySchema.parse(data);
  const plain = entry.body ? await decryptText(key, id, entry.body) : entry.body;
  return threadMessageSchema.parse(shapeMessage({ ...entry, body: plain }));
}

/** `POST .../matters/{id}/messages/{entry}/withdraw`. Only the author can. */
export async function withdrawMessage(
  viewer: Viewer,
  matterId: string,
  entryId: string,
): Promise<void> {
  const { supabase, orgId } = await resolveViewer(viewer);
  const { error } = await supabase.rpc("legal_withdraw_message", {
    p_viewer: viewer,
    p_matter: requireUuid(matterId),
    p_org: orgId as string,
    p_entry: requireUuid(entryId, "entry_not_found", "We couldn't find that message."),
  });
  if (error) throw error;
}

/** `PATCH /api/v1/advocate/matters/{id}` */
export async function updateMatter(matterId: string, body: unknown): Promise<void> {
  const parsed = updateMatterBodySchema.safeParse(body);
  if (!parsed.success) throw validationError(parsed.error);
  const { supabase } = await resolveViewer("advocate");
  const { error } = await supabase.rpc("legal_update_matter", {
    p_matter: requireUuid(matterId),
    p_stage: parsed.data.stage,
    p_deadline: parsed.data.next_deadline_on as string,
  });
  if (error) throw error;
}

/** `POST /api/v1/advocate/matters/{id}/extend-chat`: 30 more days, advocate only. */
export async function extendChat(matterId: string): Promise<ExtendChatResponse> {
  const { supabase } = await resolveViewer("advocate");
  const { data, error } = await supabase.rpc("legal_extend_chat", {
    p_matter: requireUuid(matterId),
  });
  if (error) throw error;
  return extendChatResponseSchema.parse({ chat_expires_at: new Date(data).toISOString() });
}

/** How many expired chats one run deletes; the next day's run takes the rest. */
const PURGE_BATCH = 100;

/**
 * `POST /api/v1/internal/legal/purge` (cron): deletes the chats whose
 * retention has run out. `legal_chat_purge_due` first claims them (no more
 * extensions, messages or uploads), so the files can't be deleted from under
 * an extension. Files go next, through the Storage API, so the bytes are
 * really removed; then `legal_purge_chat` deletes the rows and their audit
 * copies and records the event. A matter whose files fail to delete stays
 * claimed and is retried on the next run.
 */
export async function purgeExpiredChats(): Promise<{ purged: number; failed: number }> {
  const admin = getAdminSupabase();
  const { data, error } = await admin.rpc("legal_chat_purge_due", { p_limit: PURGE_BATCH });
  if (error) throw error;

  let purged = 0;
  let failed = 0;
  for (const row of data ?? []) {
    if (row.storage_keys.length > 0) {
      const { error: removeError } = await admin.storage.from(BUCKET).remove(row.storage_keys);
      if (removeError) {
        console.error("[legal] purge: file removal failed", row.matter_id, removeError);
        failed += 1;
        continue;
      }
    }
    const { error: purgeError } = await admin.rpc("legal_purge_chat", { p_matter: row.matter_id });
    if (purgeError) {
      console.error("[legal] purge failed", row.matter_id, purgeError);
      failed += 1;
      continue;
    }
    purged += 1;
  }
  return { purged, failed };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A path id, lowercased, or the same 404 an unknown matter gets. */
function requireUuid(
  value: string,
  code = "matter_not_found",
  message = "We couldn't find that matter.",
): string {
  if (!UUID.test(value)) throw new ApiError(404, code, message);
  // Lowercase, as Postgres returns it: the id is the encryption context, so
  // an uppercase path must seal and open with the same bytes as a read.
  return value.toLowerCase();
}
