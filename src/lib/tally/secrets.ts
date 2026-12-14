/**
 * Pairing codes and device tokens. Both are shown once and stored only as
 * SHA-256, so a database leak can't be replayed against the gateway.
 * WebCrypto only, so this runs in the Worker and under bun test alike.
 */

/** No 0/O or 1/I/L, so a code read off a screen can't be mistyped. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** SHA-256 as lowercase hex: what the database stores for codes and tokens. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * An 8-character pairing code, shown in Settings as `ABCD-EFGH`. Bytes of 248
 * and above are discarded so every letter is equally likely (248 is the
 * largest multiple of the 31-letter alphabet below 256).
 */
export function generatePairingCode(): string {
  let code = "";
  while (code.length < 8) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < 248 && code.length < 8) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

/** A pairing code as typed: case, spaces and the hyphen don't matter. */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** A 256-bit device token, base64url. */
export function generateDeviceToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
