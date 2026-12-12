// Verifies a LIFF ID token with LINE's verify API.
// https://developers.line.biz/en/reference/line-login/#verify-id-token
//
// LINE checks the signature, issuer, expiry and `aud` (against the `client_id` we send) and
// answers with the payload, or with an error body. The documentation does not say which HTTP
// status an error has, so any non-2xx answer counts as a failed verification. aud and exp are
// checked again here, so a change on LINE's side cannot silently weaken the login.

const VERIFY_URL = "https://api.line.me/oauth2/v2.1/verify";
const TIMEOUT_MS = 5000;

// Shown when the token has no `name` (the `profile` scope was not granted).
export const FALLBACK_DISPLAY_NAME = "LINEユーザー";

export type VerifiedLineUser = { lineUserId: string; displayName: string };

/**
 * `invalid`: the token is not acceptable (the user must log in again).
 * `unavailable`: LINE could not be reached or answered with garbage (try again later).
 */
export class LineVerifyError extends Error {
  readonly kind: "invalid" | "unavailable";
  constructor(kind: "invalid" | "unavailable") {
    // Fixed text only: nothing from the token or from LINE's answer goes into the message.
    super(`line verify failed: ${kind}`);
    this.name = "LineVerifyError";
    this.kind = kind;
  }
}

type Payload = { sub?: unknown; aud?: unknown; exp?: unknown; name?: unknown };

export async function verifyLineIdToken(
  idToken: string,
  channelId: string,
  now: Date,
  fetchFn: typeof fetch = fetch,
): Promise<VerifiedLineUser> {
  let response: Response;
  try {
    response = await fetchFn(VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new LineVerifyError("unavailable");
  }

  // 5xx: LINE itself is failing, which says nothing about the token.
  if (response.status >= 500) throw new LineVerifyError("unavailable");
  if (!response.ok) throw new LineVerifyError("invalid");

  let payload: Payload;
  try {
    payload = (await response.json()) as Payload;
  } catch {
    throw new LineVerifyError("unavailable");
  }

  const { sub, aud, exp, name } = payload;
  if (typeof sub !== "string" || sub === "") throw new LineVerifyError("invalid");
  if (aud !== channelId) throw new LineVerifyError("invalid");
  // `exp` is in seconds. A missing or non-numeric value is treated as expired.
  if (typeof exp !== "number" || exp * 1000 <= now.getTime()) throw new LineVerifyError("invalid");

  return {
    lineUserId: sub,
    displayName: typeof name === "string" && name.trim() !== "" ? name : FALLBACK_DISPLAY_NAME,
  };
}
