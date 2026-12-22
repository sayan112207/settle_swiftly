# Legal Escalation and Matters — Contract Additions

Extends `api-contract.md`. It uses the same conventions and the same error envelope. The parser is the source of truth: `src/lib/schemas/legal.ts`.

There are two audiences on one record:

- **The business**, under `/api/v1/legal/...`, signed in to its org.
- **The advocate**, under `/api/v1/advocate/...`. The advocate is signed in but is **not** a member of the client's org.

A matter has one thread and one set of documents. Each side gets its own view of them.

---

## 1. Frontend status

The screens are complete against mocks (`VITE_USE_MOCKS=true`). With mocks off, a 404 **without** the contract error envelope, a non-JSON body, or a plain-string `error` means **not built yet**. The UI then shows "coming soon": "Legal escalation is coming soon." or "The advocate portal is coming soon." A 404 **with** the envelope is a real miss — for example an advocate asking for a matter that is not assigned to them — and the UI shows that message.

**Backend status:** every endpoint in §2 and §3 is built. The routes are under `src/routes/api/v1/legal/` and `src/routes/api/v1/advocate/`, and the service is `src/lib/services/legal-api.server.ts`. The response sentences are composed in `src/lib/services/legal-shape.ts`. The schema and the RPCs are in the `20261221120000_legal_matters*.sql` migrations. Two pieces are deliberately left out:

- `client_contact` is always `null`, because no phone number is stored for the business yet.
- Unattached uploads are not garbage-collected yet.

Some actions are rendered but disabled with a "Coming soon" tooltip until they have endpoints:

- Draft a Section 43B(h) notice
- Prepare an MSEFC filing
- Raise a fee note

---

## 2. Business endpoints

| Method | Path                                                      | Body                                                                  | Returns                                                   |
| ------ | --------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------- |
| GET    | `/api/v1/legal/eligible`                                  | —                                                                     | `{ seller, open_matter_count, items: EligibleInvoice[] }` |
| GET    | `/api/v1/legal/advocates`                                 | —                                                                     | `{ jurisdiction, items: Advocate[] }`                     |
| GET    | `/api/v1/legal/matters`                                   | —                                                                     | `{ items: MatterSummary[] }`                              |
| POST   | `/api/v1/legal/matters`                                   | `{ invoice_ids, advocate_id, route: "advocate_notice", demand_text }` | `{ items: MatterSummary[] }` (one per customer)           |
| GET    | `/api/v1/legal/matters/{id}`                              | —                                                                     | `MatterDetail` (`viewer: "business"`, `brief: null`)      |
| POST   | `/api/v1/legal/matters/{id}/attachments`                  | multipart `file`                                                      | `Attachment`                                              |
| GET    | `/api/v1/legal/matters/{id}/attachments/{document_id}`    | —                                                                     | the decrypted file, as a download                         |
| POST   | `/api/v1/legal/matters/{id}/messages`                     | `{ body, attachment_ids }`                                            | `ThreadMessage`                                           |
| POST   | `/api/v1/legal/matters/{id}/messages/{entry_id}/withdraw` | —                                                                     | `204`                                                     |

## 3. Advocate endpoints

| Method | Path                                                         | Body                          | Returns                                                                                              |
| ------ | ------------------------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/advocate/matters`                                   | —                             | `{ items: MatterSummary[] }` (with `unread`)                                                         |
| GET    | `/api/v1/advocate/matters/{id}`                              | —                             | `MatterDetail` (`viewer: "advocate"`, with `brief` and `client_contact`). **Marks the matter read.** |
| PATCH  | `/api/v1/advocate/matters/{id}`                              | `{ stage, next_deadline_on }` | `204`                                                                                                |
| POST   | `/api/v1/advocate/matters/{id}/attachments`                  | multipart `file`              | `Attachment`                                                                                         |
| GET    | `/api/v1/advocate/matters/{id}/attachments/{document_id}`    | —                             | the decrypted file, as a download                                                                    |
| POST   | `/api/v1/advocate/matters/{id}/messages`                     | `{ body, attachment_ids }`    | `ThreadMessage`                                                                                      |
| POST   | `/api/v1/advocate/matters/{id}/messages/{entry_id}/withdraw` | —                             | `204`                                                                                                |

Access to `/advocate/*` depends on an `advocate_users` row linking the signed-in user to an `advocates` row. A signed-in user without one gets `403`. An advocate sees only matters assigned to them; return `404` for any other matter, not `403`, so ids can't be probed.

---

## 4. Shapes

```
Seller          { udyam_registered, enterprise_size: micro|small|medium|null, is_trader }
EligibleInvoice { invoice_id, invoice_number, account_id, account_name, amount_outstanding,
                  days_overdue (≥90), follow_ups, last_contact_on, lock: { reason, matter_id|null } | null }
Advocate        { advocate_id, name, enrolment_number, practice, location, notice_fee,
                  responds_in_days, languages[], facts[], note }
MatterSummary   { matter_id, account_id, account_name, client_name, invoice_numbers[], amount,
                  route: section_43bh_notice|msefc_reference|advocate_notice|summary_suit,
                  advocate: { advocate_id, name, enrolment_number } | null,
                  stage, last_update_on, next_step, unread }
MatterDetail    MatterSummary + { viewer, opened_on, demand_period_days, next_deadline: { on, label } | null,
                  advocate_accepted, closed_on, linked_invoices[], costs[], documents[], thread[],
                  brief | null, client_contact | null }
ThreadEntry     { type: "message", entry_id, author: { role, name }, sent_at, body, attachments[], withdrawn_at }
              | { type: "event",   entry_id, at, label, attachments[] }
Attachment      { document_id, name, size_bytes, added_by: business|advocate, added_on }
```

**Stages:** `awaiting_acceptance → notice_drafting → notice_issued → awaiting_response → client_responded → recovered | closed`. `recovered` and `closed` make the record read-only.

**Backend-composed strings:** `lock.reason`, `next_step`, event `label`, `next_deadline.label`. They must follow the voice rules in `CLAUDE.md`.

---

## 5. Rules the backend owns

1. **Eligibility.** An invoice is eligible when it is unpaid, at least 90 days past due, and has had at least 4 follow-ups. It is locked (shown but not selectable) when it is disputed or already has an open matter. The total must equal the 90+ aged-debt figure in Reports; a test checks the fixtures.
2. **Statutory routes** (43B(h) notice, MSEFC) are open only to Udyam-registered **micro or small** enterprises that are **not traders**.
3. **Creating matters.** Create one matter per customer account in the selection. Nothing reaches the customer at this point: the advocate reviews and issues the notice. Re-check eligibility and locks inside the transaction.
4. **Fees.** The advocate bills the business directly. The platform takes no share of the advocate's fee. The ₹999.00 matter fee is a separate line item.
5. **No ratings.** Advocates are listed with facts only: enrolment number, practice, courts, stated fee, languages, response time. Don't add ratings, rankings or success rates. Bar Council rules restrict advocate advertising.
6. **The record is append-only, except for chat retention (§9).**
   - Withdrawing a message sets `withdrawn_at`, empties `body` in responses, and keeps the entry. Only the author can withdraw.
   - Nobody can delete a document. The only removal is the chat retention purge (§9).
   - A `PATCH` adds an event entry ("Stage changed to … by …", or "Matter accepted by …" on the first move off `awaiting_acceptance`) and sets `advocate_accepted`.
7. **Attachments.** Accept PDF, JPG, PNG, DOCX and XLSX, up to 25 MB each and up to 10 per message. Re-check the type and size on the server. Store them privately and encrypted (§9). Serve them only through the download endpoint, which decrypts them; a signed URL would hand out ciphertext. A file can be downloaded once it is sent, and by its uploader before that; anything else is `404 document_not_found`. An upload that isn't attached to a message within 24 hours can be garbage-collected.
8. **Unread.** `unread` is true when a message from the business has arrived since the advocate last opened the matter. `GET /advocate/matters/{id}` clears it.

---

## 6. Data model sketch

```
advocates          id, name, enrolment_number, practice, location, notice_fee, responds_in_days,
                   languages text[], facts text[], note, active
advocate_users     user_id PK → users, advocate_id → advocates
matters            id, org_id, account_id, advocate_id, route, stage, demand_text, demand_period_days,
                   next_deadline_on, next_deadline_label, advocate_accepted, opened_on, closed_on
matter_invoices    matter_id, invoice_id                              PK (matter_id, invoice_id)
matter_entries     id, matter_id, type, author_role, author_user_id, body, sent_at, withdrawn_at, label
matter_documents   id, matter_id, entry_id NULL, name, size_bytes, storage_key, added_by, added_on
matter_costs       matter_id, label, amount, paid_on
matter_reads       matter_id, user_id, last_read_at
```

RLS:

- Business-side rows are scoped by `org_id`, like the rest of the schema.
- Advocate access goes through `matters.advocate_id = (select advocate_id from advocate_users where user_id = auth.uid())`.
- Never give advocates org membership.

---

## 7. Mock behaviour

- Fixtures are in `legal.mocks.ts`. The clock is 17 Aug 2026 IST and the business is "Meridian Traders Co".
- **Eligible:** six invoices. Two are selectable (Kaveri, Raghav). One is locked because it is disputed (Vertex). Three are locked because a matter is open (Sharma ×2, Bhavani).
- **Advocates:** four.
- **Business matters:** Sharma (awaiting response), Bhavani (43B(h), client responded) and Pinnacle (recovered).
- **Advocate (Meera) list:** Sharma, Lakshmi (new and unread), Orbit and Delta.
- Writes go to an in-memory store. That covers new matters, messages, withdrawals, uploads (with simulated progress) and stage changes. They survive navigation but not a reload.

---

## 8. Managing advocates

Advocates are rows in `public.advocates`. `GET /api/v1/legal/advocates` reads the active rows on every request, so a new or edited advocate shows on the next page load, with no deploy. The list is alphabetical, because any other order would read as a ranking (§5.5). Users can't write to this table. Add advocates in the Supabase dashboard or the SQL editor, which run as the service role.

### Inviting an advocate (the usual way)

Send the lawyer a one-use invite link. It works for 7 days.

```sh
bun run invite:advocate --email lawyer@example.com --note "Who it is for" --app-url https://settleswiftly.com
```

The script uses the service-role key in `.env`, which points at dev. For production, set `VITE_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to production's values for that one command. `--email` locks the link to that login's email; leave it out only if you don't know which email they will use. `POST /api/v1/internal/advocate-invites` `{ email?, note? }`, with the internal bearer secret, does the same.

What the lawyer does:

1. Opens `/invite/{token}`. If they are signed out, they create a login or sign in (email and password, or Google), and come back to the same page.
2. Fills in their details: name, enrolment number, practice, city and courts, jurisdiction, notice fee, response time, languages, qualifications and a short note.
3. Submits. That creates their `advocates` row with `active = false`, links their login in `advocate_users`, and spends the invite.

They can then open the advocate portal, but businesses don't see them yet. Find the pending profile, check the enrolment with the Bar Council, then approve it by id:

```sql
select id, name, enrolment_number, created_at from public.advocates where not active;
update public.advocates set active = true where id = '<advocate id>';
```

An enrolment number is unique among active advocates only, so a pending applicant can't block the number's real holder. If another active advocate already has the number, the approval fails; resolve that before approving.

To reject an applicant, remove the pending profile and its login link (the spent invite keeps its record, with `advocate_id` cleared). This is only for a pending applicant with no matters. The block locks the profile first and changes nothing if it was approved meanwhile or has matters:

```sql
do $$
declare
  v_id uuid := '<advocate id>';
begin
  perform 1 from public.advocates a
  where a.id = v_id and not a.active
    and not exists (select 1 from public.matters m where m.advocate_id = a.id)
  for update;
  if not found then
    raise exception 'Not a pending applicant without matters; nothing removed';
  end if;
  delete from public.advocate_users where advocate_id = v_id;
  delete from public.advocates where id = v_id;
end $$;
```

Never delete an advocate who has matters. Deactivate them instead (see below).

The invite is refused when it is unknown, used or expired; when the login's email doesn't match a locked invite; when the login belongs to an org; when the login already has an advocate profile; or when an active advocate already has the enrolment number. A failed attempt doesn't spend the invite. Only a SHA-256 hash of the token is stored (`advocate_invites.token_hash`).

| Method | Path                                      | Auth                   | Returns                                        |
| ------ | ----------------------------------------- | ---------------------- | ---------------------------------------------- |
| GET    | `/api/v1/advocate-invites/{token}`        | none                   | `{ state, email, expires_at, used_by_caller }` |
| POST   | `/api/v1/advocate-invites/{token}/accept` | signed in              | `{ advocate_id }`                              |
| POST   | `/api/v1/internal/advocate-invites`       | internal bearer secret | `201 { url, expires_at, email }`               |

### Adding an advocate by hand

Add an advocate, and note the id it returns:

```sql
insert into public.advocates
  (name, enrolment_number, practice, location, jurisdiction, notice_fee,
   responds_in_days, languages, facts, note)
values
  ('Full Name', 'KAR/1234/2015', 'Commercial recovery · 10 years',
   'Bengaluru · City Civil Court', 'Bengaluru · Karnataka', 4500.00,
   2, '{English,Kannada}', '{"Also files MSEFC references"}',
   'In the advocate''s own words.')
returning id;
```

Give the advocate a portal login. They sign up like any other user. Then link the account to that id, not to the enrolment number, which a later profile can reuse:

```sql
insert into public.advocate_users (user_id, advocate_id)
select u.id, '<advocate id>' from auth.users u where u.email = 'advocate@example.com';
```

Never add an advocate to an org. Their access comes only from `advocate_users` and the matters assigned to them.

Stop offering an advocate for new matters with `update public.advocates set active = false where ...`. Their open matters and their portal access carry on.

The statutory routes read `orgs.udyam_registered`, `orgs.enterprise_size` and `orgs.is_trader`. All three default to "not eligible" until an admin sets them.

---

## 9. Encryption and chat retention

### Encryption

- Message bodies and attachment bytes are encrypted by the API before they reach Postgres or Storage. The cipher is AES-256-GCM, in `src/lib/services/legal-crypto.server.ts`.
- The database, Storage, backups and the audit log hold only ciphertext.
- Each ciphertext is bound to its matter id, so a blob copied into another matter won't decrypt.
- This is **server-side** encryption, not end-to-end. The API holds the key and decrypts, because it shows the thread to both sides.
- The key is `MATTER_ENCRYPTION_KEY`: 32 bytes, base64-encoded, generated with `openssl rand -base64 32`. It's a Cloudflare runtime secret, and dev and production each have their own.
- **If the key is lost or changed, every stored chat becomes unreadable.** Keep a copy outside Cloudflare. Rotating it needs a re-encryption pass, which isn't built yet. The `v1:` prefix on stored text leaves room for one.

### Retention

- A matter's chat (its messages and attached files) is deleted 60 days after the matter opens. The deletion time is `matters.chat_expires_at`, set when the matter is created.
- The advocate can keep the chat 30 days longer with `POST /api/v1/advocate/matters/{id}/extend-chat`. Each call adds 30 days to the current deletion date, with no limit on how many times. Each extension is logged as an event: "Chat kept until 26 Oct by …". The business can't extend.
- Once a chat is 7 days from deletion:
  - the advocate gets a popup with an Extend button, once per session, plus a banner that also has the button;
  - the business sees a banner without a button.
- The `legal-chat-purge` cron job runs daily at 02:15 IST and calls `/api/v1/internal/legal/purge`. It first claims each expired chat by setting `chat_deleted_at`. From then on, extending, posting and uploading are refused with `chat_deleted`. An extension that committed before the claim keeps its chat. For each claimed chat, it then deletes:
  - the files, through the Storage API;
  - the message and document rows;
  - their copies in `audit_log`.

  It then adds the event "Messages and files deleted after the retention period". A chat whose files fail to delete stays claimed, and the next run retries it.

- Message bodies must be the API's ciphertext. The database refuses anything else with `message_not_encrypted`.

- After the purge, the matter itself stays: its stage, invoices, costs and events. Nothing more can be posted or attached, and the API answers `409 chat_deleted`.
- A closed matter keeps its chat until the same deletion date. The advocate can still extend it.
- `MatterDetail` carries `chat_expires_at`, which is null once the chat is deleted, and `chat_deleted_on`.
