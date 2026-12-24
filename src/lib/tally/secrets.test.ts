import { describe, expect, test } from "bun:test";

import {
  generateDeviceToken,
  generatePairingCode,
  normalizePairingCode,
  sha256Hex,
} from "@/lib/tally/secrets";

describe("pairing secrets", () => {
  test("codes are 8 characters with no look-alike letters or digits", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generatePairingCode();
      expect(/^[A-HJKMNP-Z2-9]{8}$/.test(code)).toBe(true);
    }
  });

  test("a code typed with a hyphen, spaces or lower case still matches", () => {
    expect(normalizePairingCode(" abcd-efgh ")).toBe("ABCDEFGH");
  });

  test("device tokens are 256-bit base64url", () => {
    const token = generateDeviceToken();
    expect(/^[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
    expect(generateDeviceToken() === token).toBe(false);
  });

  test("sha256Hex matches the known digest", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
