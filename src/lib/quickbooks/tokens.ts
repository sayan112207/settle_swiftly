/**
 * Encryption for QuickBooks tokens at rest: AES-256-GCM with a key the database
 * never sees (`QUICKBOOKS_TOKEN_KEY`, 32 bytes, base64). The org id is bound in as
 * additional data, so a ciphertext copied onto another org's row won't decrypt.
 *
 * Format: `v1.<iv>.<ciphertext+tag>`, both base64url. Web Crypto only, so this
 * runs the same on Workers, Bun and Node.
 */

const VERSION = "v1";

/** Base64url without padding. */
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes base64 or base64url. */
function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const normal = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normal + "=".repeat((4 - (normal.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Imports the base64 key; refuses anything but 32 bytes. */
async function importKey(keyBase64: string): Promise<CryptoKey> {
  const raw = fromBase64(keyBase64.trim());
  if (raw.length !== 32) throw new Error("QUICKBOOKS_TOKEN_KEY must be 32 bytes, base64-encoded.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Encrypts a token for one org. */
export async function encryptToken(
  plaintext: string,
  orgId: string,
  keyBase64: string,
): Promise<string> {
  const key = await importKey(keyBase64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`quickbooks:${orgId}`) },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
}

/** Decrypts a token sealed for this org. Throws on tampering or the wrong org. */
export async function decryptToken(
  sealed: string,
  orgId: string,
  keyBase64: string,
): Promise<string> {
  const [version, iv, body] = sealed.split(".");
  if (version !== VERSION || !iv || !body) throw new Error("Unrecognised token format.");
  const key = await importKey(keyBase64);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64(iv),
      additionalData: new TextEncoder().encode(`quickbooks:${orgId}`),
    },
    key,
    fromBase64(body),
  );
  return new TextDecoder().decode(plain);
}
