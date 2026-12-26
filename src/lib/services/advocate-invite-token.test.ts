import { describe, expect, test } from "bun:test";

import {
  generateInviteToken,
  hashInviteToken,
  inviteUrl,
  isInviteToken,
  storeResetInvite,
  takeResetInvite,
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

describe("reset invite storage", () => {
  const token = "A".repeat(43);

  test("round-trips a valid invite once, then clears it", () => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as Storage;
    storeResetInvite(token);
    expect(takeResetInvite()).toBe(token);
    expect(takeResetInvite()).toBe(null);
    storeResetInvite("not-a-token");
    expect(takeResetInvite()).toBe(null);
  });

  test("never throws when storage is blocked", () => {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    } as unknown as Storage;
    storeResetInvite(token); // throwing here fails the test
    expect(takeResetInvite()).toBe(null);
  });
});
