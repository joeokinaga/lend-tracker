import { describe, expect, it } from "vitest";
import { verifyLineSignature } from "./signature";

const SECRET = "test-channel-secret";
const bytes = (text: string) => new TextEncoder().encode(text);

// Reference values made with `openssl dgst -sha256 -hmac <secret> -binary | openssl base64`, so
// the expected signatures do not come from the code under test.
const EMPTY_EVENTS = '{"destination":"U0000000000000000000000000000000","events":[]}';
const EMPTY_EVENTS_SIGNATURE = "ZmZv/wegct8TjSMPulE5+D+7U/oF6p7VkETqEJxv8j8=";
const JAPANESE = '{"events":[{"type":"message","text":"こんにちは"}]}';
const JAPANESE_SIGNATURE = "giIQUH0YvrtRMUCO1V6X9z/rNjFSl9dYE1OY36IIBI4=";

/** An independent way to sign in tests: WebCrypto, on the same bytes. */
async function sign(body: Uint8Array, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return btoa(String.fromCharCode(...mac));
}

describe("verifyLineSignature", () => {
  it("accepts the signature openssl produces for the same body and secret", async () => {
    expect(await verifyLineSignature(bytes(EMPTY_EVENTS), EMPTY_EVENTS_SIGNATURE, SECRET)).toBe(
      true,
    );
  });

  it("verifies the UTF-8 bytes of a body with Japanese text", async () => {
    expect(await verifyLineSignature(bytes(JAPANESE), JAPANESE_SIGNATURE, SECRET)).toBe(true);
  });

  it("agrees with an independent WebCrypto signature", async () => {
    const body = bytes('{"events":[]}');
    expect(await verifyLineSignature(body, await sign(body, SECRET), SECRET)).toBe(true);
  });

  it("rejects a different secret", async () => {
    expect(
      await verifyLineSignature(bytes(EMPTY_EVENTS), EMPTY_EVENTS_SIGNATURE, "another-secret"),
    ).toBe(false);
    expect(
      await verifyLineSignature(bytes(EMPTY_EVENTS), EMPTY_EVENTS_SIGNATURE, `${SECRET} `),
    ).toBe(false);
  });

  it("rejects a body changed by a single byte", async () => {
    const changed = bytes(EMPTY_EVENTS.replace("events", "evenTs"));
    expect(await verifyLineSignature(changed, EMPTY_EVENTS_SIGNATURE, SECRET)).toBe(false);
    expect(
      await verifyLineSignature(bytes(`${EMPTY_EVENTS} `), EMPTY_EVENTS_SIGNATURE, SECRET),
    ).toBe(false);
    expect(
      await verifyLineSignature(bytes(EMPTY_EVENTS.slice(0, -1)), EMPTY_EVENTS_SIGNATURE, SECRET),
    ).toBe(false);
  });

  it("rejects the same JSON written differently (the signature is over the exact bytes)", async () => {
    const reformatted = bytes(JSON.stringify(JSON.parse(EMPTY_EVENTS), null, 2));
    expect(await verifyLineSignature(reformatted, EMPTY_EVENTS_SIGNATURE, SECRET)).toBe(false);
    const reordered = bytes('{"events":[],"destination":"U0000000000000000000000000000000"}');
    expect(await verifyLineSignature(reordered, EMPTY_EVENTS_SIGNATURE, SECRET)).toBe(false);
  });

  it("rejects a Japanese body whose bytes differ (a different Unicode form)", async () => {
    // "が" as one code point vs. "か" + a combining mark: same look, different bytes
    const composed = bytes('{"t":"が"}');
    const decomposed = bytes('{"t":"が"}');
    const signature = await sign(composed, SECRET);
    expect(await verifyLineSignature(composed, signature, SECRET)).toBe(true);
    expect(await verifyLineSignature(decomposed, signature, SECRET)).toBe(false);
  });

  describe("a signature that is missing or not what LINE sends", () => {
    it.each([
      [undefined, "missing"],
      [null, "null"],
      ["", "empty"],
      [" ", "blank"],
      ["not base64!", "not base64"],
      [`${EMPTY_EVENTS_SIGNATURE} `, "trailing space"],
      [` ${EMPTY_EVENTS_SIGNATURE}`, "leading space"],
      [EMPTY_EVENTS_SIGNATURE.slice(0, -4), "truncated"],
      [`${EMPTY_EVENTS_SIGNATURE}AAAA`, "extended"],
      [
        EMPTY_EVENTS_SIGNATURE.replaceAll("+", "-").replaceAll("/", "_"),
        "base64url instead of base64",
      ],
      [EMPTY_EVENTS_SIGNATURE.toLowerCase(), "wrong case"],
      ["A".repeat(44), "right length, wrong value"],
      ["=", "only padding"],
      ["====", "all padding"],
    ] as [string | null | undefined, string][])("rejects %j (%s)", async (signature) => {
      expect(await verifyLineSignature(bytes(EMPTY_EVENTS), signature, SECRET)).toBe(false);
    });

    it("rejects the hex form of a correct signature", async () => {
      const raw = Uint8Array.from(atob(EMPTY_EVENTS_SIGNATURE), (c) => c.charCodeAt(0));
      const hex = [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
      expect(await verifyLineSignature(bytes(EMPTY_EVENTS), hex, SECRET)).toBe(false);
    });
  });

  it("rejects everything when there is no secret (never accepts an empty key)", async () => {
    const body = bytes(EMPTY_EVENTS);
    const signatureOfEmptyKey = await sign(body, "x").catch(() => "");
    expect(await verifyLineSignature(body, signatureOfEmptyKey, "")).toBe(false);
    expect(await verifyLineSignature(body, EMPTY_EVENTS_SIGNATURE, "")).toBe(false);
  });

  it("verifies an empty body only with its own signature", async () => {
    const empty = new Uint8Array();
    expect(await verifyLineSignature(empty, await sign(empty, SECRET), SECRET)).toBe(true);
    expect(await verifyLineSignature(empty, EMPTY_EVENTS_SIGNATURE, SECRET)).toBe(false);
  });
});
