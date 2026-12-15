import { describe, expect, test } from "bun:test";

import { IMPORT_ERROR_XML, IMPORT_OK_XML, MARKER_SEARCH_XML } from "@/lib/tally/fixtures";
import { pushWrite, type PendingWrite } from "@/lib/tally/writes";

const MARKER = "3f0b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const write = (status: PendingWrite["status"] = "queued"): PendingWrite => ({
  id: "11111111-0000-4000-8000-000000000001",
  marker: MARKER,
  status,
  payload: {
    date: "2026-11-20",
    party_ledger: "Northline Creative",
    deposit_ledger: "HDFC Bank",
    bill_reference: "INV-2117",
    amount: "20000.00",
    narration: "Settle Swiftly UTR 4417",
  },
});

/** A transport that answers each request in turn and records what it was sent. */
function scripted(...replies: Array<string | Error>) {
  const sent: string[] = [];
  const transport = async (xml: string) => {
    sent.push(xml);
    const reply = replies.shift();
    if (reply === undefined) throw new Error("unexpected request");
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { sent, transport };
}

/** Mirrors TallyTransportError without importing server code. */
function transportError(code: string) {
  return Object.assign(new Error(code), { code });
}

describe("pushWrite", () => {
  test("posts a receipt against the bill, with our marker", async () => {
    const { sent, transport } = scripted(IMPORT_OK_XML);
    const outcome = await pushWrite(transport, "Meridian Traders Co", write(), "2026-12-04");
    expect(outcome).toEqual({ status: "sent", voucherGuid: null });
    expect(sent).toHaveLength(1);
    const xml = sent[0] ?? "";
    expect(xml.includes('ACTION="Create"')).toBe(true);
    expect(xml.includes("<BILLTYPE>Agst Ref</BILLTYPE>")).toBe(true);
    expect(xml.includes("<NAME>INV-2117</NAME>")).toBe(true);
    expect(xml.includes(`[SS:${MARKER}]`)).toBe(true);
    expect(xml.includes("<AMOUNT>-20000.00</AMOUNT>")).toBe(true);
  });

  test("a refusal from Tally fails the write with Tally's words", async () => {
    const { transport } = scripted(IMPORT_ERROR_XML);
    const outcome = await pushWrite(transport, "Meridian Traders Co", write(), "2026-12-04");
    expect(outcome.status).toBe("failed");
  });

  test("nothing delivered keeps it queued", async () => {
    const { transport } = scripted(transportError("connector_offline"));
    const outcome = await pushWrite(transport, "Meridian Traders Co", write(), "2026-12-04");
    expect(outcome.status).toBe("queued");
  });

  test("a dropped connection makes the outcome unknown, not queued", async () => {
    const { transport } = scripted(transportError("connection_lost"));
    const outcome = await pushWrite(transport, "Meridian Traders Co", write(), "2026-12-04");
    expect(outcome.status).toBe("unknown");
  });

  test("an unknown write stays unknown when the marker search can't run", async () => {
    const { sent, transport } = scripted(transportError("connector_offline"));
    const outcome = await pushWrite(
      transport,
      "Meridian Traders Co",
      write("unknown"),
      "2026-12-04",
    );
    expect(outcome.status).toBe("unknown");
    expect(sent).toHaveLength(1);
  });

  test("a timeout makes the outcome unknown", async () => {
    const { transport } = scripted(transportError("timeout"));
    const outcome = await pushWrite(transport, "Meridian Traders Co", write(), "2026-12-04");
    expect(outcome.status).toBe("unknown");
  });

  test("an unknown write that landed is not posted again", async () => {
    const { sent, transport } = scripted(MARKER_SEARCH_XML);
    const outcome = await pushWrite(
      transport,
      "Meridian Traders Co",
      write("unknown"),
      "2026-12-04",
    );
    expect(outcome).toEqual({
      status: "sent",
      voucherGuid: "bbbb0001-0000-4000-8000-00000000c501",
    });
    expect(sent).toHaveLength(1);
  });

  test("an unknown write that didn't land is posted", async () => {
    const empty =
      "<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>";
    const { sent, transport } = scripted(empty, IMPORT_OK_XML);
    const outcome = await pushWrite(
      transport,
      "Meridian Traders Co",
      write("unknown"),
      "2026-12-04",
    );
    expect(outcome.status).toBe("sent");
    expect(sent).toHaveLength(2);
  });

  test("a malformed payload fails without calling Tally", async () => {
    const { sent, transport } = scripted();
    const outcome = await pushWrite(
      transport,
      "Meridian Traders Co",
      { ...write(), payload: { amount: "20000" } },
      "2026-12-04",
    );
    expect(outcome.status).toBe("failed");
    expect(sent).toHaveLength(0);
  });
});
