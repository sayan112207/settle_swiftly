import { describe, expect, test } from "bun:test";

import { eligibleResponseSchema, matterDetailSchema } from "@/lib/schemas/legal";
import {
  composeNextStep,
  eventLabel,
  contentMatchesExtension,
  LOCK_DISPUTED,
  LOCK_OPEN_MATTER,
  rawDetailSchema,
  shapeDetail,
  shapeEligible,
  type RawDetail,
} from "@/lib/services/legal-shape";

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const MATTER = "22222222-2222-4222-8222-222222222222";
const ADVOCATE = "33333333-3333-4333-8333-333333333333";

function eligibleRow(overrides: Record<string, unknown>) {
  return {
    invoice_id: crypto.randomUUID(),
    invoice_number: "INV-1",
    account_id: ACCOUNT,
    account_name: "Kaveri Foods",
    amount_outstanding: "48000.00",
    days_overdue: 120,
    follow_ups: 5,
    last_contact_on: "2026-08-01",
    disputed: false,
    open_matter_id: null,
    ...overrides,
  };
}

describe("shapeEligible", () => {
  const raw = {
    seller: { udyam_registered: true, enterprise_size: "micro", is_trader: false },
    open_matter_count: 1,
    items: [
      eligibleRow({}),
      eligibleRow({ disputed: true }),
      eligibleRow({ open_matter_id: MATTER, disputed: true }),
      eligibleRow({ amount_outstanding: 1500 }),
    ],
  };
  const shaped = shapeEligible(raw, new Date("2026-08-17T04:30:00Z"));

  test("matches the contract", () => {
    expect(eligibleResponseSchema.safeParse(shaped).success).toBe(true);
  });

  test("locks disputed invoices and accounts with an open matter, open matter first", () => {
    expect(shaped.items.map((item) => item.lock)).toEqual([
      null,
      { reason: LOCK_DISPUTED, matter_id: null },
      { reason: LOCK_OPEN_MATTER, matter_id: MATTER },
      null,
    ]);
  });

  test("keeps paise on a numeric amount", () => {
    expect(shaped.items[3]?.amount_outstanding).toBe("1500.00");
  });
});

describe("composeNextStep", () => {
  test("names the advocate before acceptance", () => {
    expect(composeNextStep("awaiting_acceptance", null, "Meera Raghavan")).toBe(
      "Waiting for Meera Raghavan to accept",
    );
  });

  test("gives the response date once the notice is out", () => {
    expect(composeNextStep("awaiting_response", "2026-08-21", "Meera Raghavan")).toBe(
      "Response due 21 Aug",
    );
  });
});

function rawDetail(overrides: Partial<RawDetail> = {}): RawDetail {
  return rawDetailSchema.parse({
    matter_id: MATTER,
    account_id: ACCOUNT,
    account_name: "Sharma Traders Pvt Ltd",
    client_name: "Meridian Traders Co",
    invoice_numbers: ["INV-2015"],
    amount: "30000.00",
    route: "advocate_notice",
    advocate: { advocate_id: ADVOCATE, name: "Meera Raghavan", enrolment_number: "KAR/1842/2011" },
    stage: "awaiting_response",
    last_update_at: "2026-08-12T05:00:00.123456+00:00",
    next_deadline_on: "2026-08-21",
    unread: true,
    viewer: "business",
    opened_on: "2026-07-28",
    demand_period_days: 15,
    advocate_accepted: true,
    closed_on: null,
    linked_invoices: [
      {
        invoice_id: crypto.randomUUID(),
        invoice_number: "INV-2015",
        amount_outstanding: "30000.00",
        days_overdue: 104,
      },
    ],
    costs: [
      { label: "Advocate fee", amount: "4500.00", paid_on: null },
      { label: "Settle Swiftly matter fee", amount: "999.00", paid_on: null },
    ],
    documents: [],
    thread: [
      {
        entry_id: crypto.randomUUID(),
        type: "event",
        author_role: "business",
        author_name: "Asha",
        at: "2026-07-28T04:30:00+00:00",
        body: null,
        withdrawn_at: null,
        event_kind: "opened",
        event_stage: null,
        event_date: null,
        attachments: [],
      },
      {
        entry_id: crypto.randomUUID(),
        type: "event",
        author_role: "advocate",
        author_name: "Meera Raghavan",
        at: "2026-07-29T04:30:00+00:00",
        body: null,
        withdrawn_at: null,
        event_kind: "stage_changed",
        event_stage: "notice_issued",
        event_date: null,
        attachments: [],
      },
      {
        entry_id: crypto.randomUUID(),
        type: "message",
        author_role: "business",
        author_name: "Asha",
        at: "2026-07-30T04:30:00+00:00",
        body: "",
        withdrawn_at: "2026-07-30T04:35:00+00:00",
        event_kind: null,
        event_stage: null,
        event_date: null,
        attachments: [],
      },
    ],
    chat_expires_at: "2026-09-26T04:30:00+00:00",
    chat_deleted_at: null,
    brief_facts: null,
    ...overrides,
  });
}

describe("shapeDetail", () => {
  test("business view matches the contract, without brief or unread", () => {
    const detail = matterDetailSchema.parse(shapeDetail(rawDetail()));
    expect(detail.brief).toBeNull();
    expect(detail.unread).toBe(false);
    expect(detail.last_update_on).toBe("2026-08-12");
    expect(detail.next_deadline).toEqual({ on: "2026-08-21", label: "Response due" });
  });

  test("composes event labels and keeps withdrawn messages empty", () => {
    const detail = shapeDetail(rawDetail());
    const [opened, staged, withdrawn] = detail.thread;
    expect(opened?.type === "event" && opened.label).toBe("Matter sent to Meera Raghavan");
    expect(staged?.type === "event" && staged.label).toBe(
      "Stage changed to Notice issued by Meera Raghavan",
    );
    expect(withdrawn?.type === "message" && withdrawn.body).toBe("");
  });

  test("advocate view carries the brief and unread", () => {
    const detail = matterDetailSchema.parse(
      shapeDetail(
        rawDetail({
          viewer: "advocate",
          brief_facts: {
            follow_ups: 5,
            last_contact_on: "2026-07-20",
            udyam_registered: true,
            enterprise_size: "small",
            is_trader: false,
          },
        }),
      ),
    );
    expect(detail.unread).toBe(true);
    expect(detail.brief?.statutory.includes("Section 43B(h) and MSEFC are open")).toBe(true);
    expect(detail.brief?.prior_demand).toBe("5 reminders sent, the last on 20 Jul 2026");
  });
});

describe("contentMatchesExtension", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);

  test("accepts real signatures", () => {
    expect(contentMatchesExtension("pdf", bytes(0x25, 0x50, 0x44, 0x46, 0x2d))).toBe(true);
    expect(contentMatchesExtension("jpeg", bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
    expect(contentMatchesExtension("xlsx", bytes(0x50, 0x4b, 0x03, 0x04))).toBe(true);
  });

  test("rejects a renamed file and unknown types", () => {
    expect(contentMatchesExtension("pdf", bytes(0x50, 0x4b, 0x03, 0x04))).toBe(false);
    expect(contentMatchesExtension("exe", bytes(0x4d, 0x5a))).toBe(false);
  });
});

describe("chat retention in the detail", () => {
  test("a kept chat carries its expiry", () => {
    const detail = shapeDetail(rawDetail());
    expect(detail.chat_expires_at).toBe("2026-09-26T04:30:00+00:00");
    expect(detail.chat_deleted_on).toBeNull();
  });

  test("a deleted chat has no expiry and says when it went, in IST", () => {
    const detail = shapeDetail(rawDetail({ chat_deleted_at: "2026-09-26T20:00:00+00:00" }));
    expect(detail.chat_expires_at).toBeNull();
    expect(detail.chat_deleted_on).toBe("2026-09-27");
  });

  test("labels the retention events", () => {
    const base = rawDetail().thread[0]!;
    expect(
      eventLabel(
        {
          ...base,
          event_kind: "chat_extended",
          event_date: "2026-10-26",
          author_name: "Rajat Patel",
        },
        null,
      ),
    ).toBe("Chat kept until 26 Oct by Rajat Patel");
    expect(eventLabel({ ...base, event_kind: "chat_deleted" }, null)).toBe(
      "Messages and files deleted after the retention period",
    );
  });
});
