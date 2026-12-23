/**
 * Encryption for matter chats: message bodies and attachment bytes.
 *
 * AES-256-GCM through WebCrypto (available on Cloudflare Workers and in Bun).
 * The key is a server secret, `MATTER_ENCRYPTION_KEY`, so Postgres, storage,
 * backups and the audit log hold only ciphertext. This is server-side
 * encryption, not end-to-end: the API decrypts to show the thread.
 *
 * Every ciphertext is bound to its matter id as additional authenticated
 * data, so a blob copied into another matter fails to decrypt rather than
 * showing up there.
 *
 * Text format: `v1:<base64(iv ‖ ciphertext+tag)>`. Bytes format: iv ‖
 * ciphertext+tag. The version prefix leaves room to rotate keys.
 */

import { getMatterEncryptionKey } from "@/lib/env.server";

const VERSION = "v1:";
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let cachedKey: Promise<CryptoKey> | null = null;

/** Imports a base64-encoded 32-byte key. Throws if it isn't 32 bytes. */
export async function importMatterKey(base64Key: string): Promise<CryptoKey> {
  const raw = Uint8Array.from(atob(base64Key), (c) => c.charCodeAt(0));
  if (raw.length !== 32) {
    throw new Error("MATTER_ENCRYPTION_KEY must be 32 bytes, base64-encoded.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** The deployment's key, imported once per isolate. */
export function matterKey(): Promise<CryptoKey> {
  cachedKey ??= importMatterKey(getMatterEncryptionKey()).catch((error: unknown) => {
    cachedKey = null;
    throw error;
  });
  return cachedKey;
}

/** Encrypts bytes for one matter: iv ‖ ciphertext+tag. */
export async function encryptBytes(
  key: CryptoKey,
  matterId: string,
  plain: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(matterId) },
      key,
      plain,
    ),
  );
  const out = new Uint8Array(IV_BYTES + sealed.length);
  out.set(iv);
  out.set(sealed, IV_BYTES);
  return out;
}

/** Reverses `encryptBytes`. Throws if the data was altered or belongs to another matter. */
export async function decryptBytes(
  key: CryptoKey,
  matterId: string,
  sealed: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.subarray(0, IV_BYTES),
      additionalData: encoder.encode(matterId),
    },
    key,
    sealed.subarray(IV_BYTES),
  );
  return new Uint8Array(plain);
}

/** Encrypts a message body. An empty body stays empty: there is nothing to hide. */
export async function encryptText(
  key: CryptoKey,
  matterId: string,
  plain: string,
): Promise<string> {
  if (plain === "") return "";
  const sealed = await encryptBytes(key, matterId, encoder.encode(plain));
  let binary = "";
  for (const byte of sealed) binary += String.fromCharCode(byte);
  return VERSION + btoa(binary);
}

/** Reverses `encryptText`. Throws on anything that isn't a v1 ciphertext for this matter. */
export async function decryptText(
  key: CryptoKey,
  matterId: string,
  stored: string,
): Promise<string> {
  if (stored === "") return "";
  if (!stored.startsWith(VERSION)) throw new Error("Unrecognised message encryption format");
  const sealed = Uint8Array.from(atob(stored.slice(VERSION.length)), (c) => c.charCodeAt(0));
  return decoder.decode(await decryptBytes(key, matterId, sealed));
}
