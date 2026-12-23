import { describe, expect, test } from "bun:test";

import {
  generateInviteToken,
  hashInviteToken,
  inviteUrl,
  isInviteToken,
} from "@/lib/services/advocate-invite-token";

describe("advocate invite tokens", () => {
  test("tokens are 43-character base64url and differ each time", () => {
    const a = generateInviteToken();
    const b = generateInviteToken();
    expect(isInviteToken(a)).toBe(true);
    expect(a === b).toBe(false);
  });

  test("rejects anything that isn't a token", () => {
    expect(isInviteToken("abc")).toBe(false);
    expect(isInviteToken(`${"a".repeat(42)}=`)).toBe(false);
    expect(isInviteToken("../" + "a".repeat(40))).toBe(false);
  });

  test("hash matches Postgres sha256 hex", async () => {
    // select encode(sha256(convert_to('abc','UTF8')),'hex')
    expect(await hashInviteToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("builds the share link without a double slash", () => {
    expect(inviteUrl("https://settleswiftly.com/", "t")).toBe("https://settleswiftly.com/invite/t");
  });
});
