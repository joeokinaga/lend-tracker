// Verifies the X-Line-Signature header of a LINE webhook.
// https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/
//
// The signature is the Base64 of HMAC-SHA256(channel secret, request body). It is computed over
// the body exactly as it was sent, so the check must run on the raw bytes BEFORE the body is
// parsed: re-serialising the JSON, even with the same content, changes the bytes and the check
// would fail (or, worse, a changed body could be accepted).

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64.test(value)) return null;
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * True only if `signature` is the correct signature of exactly these `body` bytes under `secret`.
 * The comparison is done by WebCrypto's `verify`, which takes the same time wherever the first
 * difference is, so the signature cannot be guessed byte by byte from response times.
 */
export async function verifyLineSignature(
  body: Uint8Array,
  signature: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!signature || !secret) return false;
  const expected = decodeBase64(signature);
  if (!expected) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, expected, body);
}
