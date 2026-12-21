import { describe, expect, test } from "bun:test";

import {
  decryptBytes,
  decryptText,
  encryptBytes,
  encryptText,
  importMatterKey,
} from "@/lib/services/legal-crypto.server";

const MATTER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

/** A fresh random key, base64, as `openssl rand -base64 32` would give. */
function randomKeyBase64(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
}

/** Whether a promise rejects. */
async function rejects(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch {
    return true;
  }
}

describe("matter chat encryption", () => {
  test("text round-trips, including non-Latin scripts, and hides the plaintext", async () => {
    const key = await importMatterKey(randomKeyBase64());
    const plain = "Payment of ₹30,000.00 is overdue. कृपया भुगतान करें।";
    const sealed = await encryptText(key, MATTER, plain);
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed.includes("Payment")).toBe(false);
    expect(await decryptText(key, MATTER, sealed)).toBe(plain);
  });

  test("the same text encrypts differently each time", async () => {
    const key = await importMatterKey(randomKeyBase64());
    const first = await encryptText(key, MATTER, "same");
    const second = await encryptText(key, MATTER, "same");
    expect(first === second).toBe(false);
  });

  test("an empty body stays empty", async () => {
    const key = await importMatterKey(randomKeyBase64());
    expect(await encryptText(key, MATTER, "")).toBe("");
    expect(await decryptText(key, MATTER, "")).toBe("");
  });

  test("refuses another matter's ciphertext, a tampered one, the wrong key, and plaintext", async () => {
    const key = await importMatterKey(randomKeyBase64());
    const sealed = await encryptText(key, MATTER, "secret");
    const tampered = sealed.slice(0, -2) + (sealed.endsWith("A") ? "BA" : "AA");
    const otherKey = await importMatterKey(randomKeyBase64());
    expect(await rejects(decryptText(key, OTHER, sealed))).toBe(true);
    expect(await rejects(decryptText(key, MATTER, tampered))).toBe(true);
    expect(await rejects(decryptText(otherKey, MATTER, sealed))).toBe(true);
    expect(await rejects(decryptText(key, MATTER, "plain text"))).toBe(true);
  });

  test("bytes round-trip with 28 bytes of overhead", async () => {
    const key = await importMatterKey(randomKeyBase64());
    const plain = crypto.getRandomValues(new Uint8Array(1000));
    const sealed = await encryptBytes(key, MATTER, plain);
    expect(sealed.length).toBe(1028);
    expect(Array.from(await decryptBytes(key, MATTER, sealed))).toEqual(Array.from(plain));
  });

  test("rejects a key that isn't 32 bytes", async () => {
    expect(await rejects(importMatterKey(btoa("short")))).toBe(true);
  });
});
