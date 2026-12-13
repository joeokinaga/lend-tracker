import { describe, expect, it } from "vitest";
import { parseRoute } from "../routes";
import { buildInviteUrl, inviteMessage } from "./invite-url";

describe("buildInviteUrl", () => {
  it("goes through LIFF when there is a LIFF ID", () => {
    expect(
      buildInviteUrl("tok-123", { liffId: "1234567890-abcdefgh", origin: "https://app.example" }),
    ).toBe("https://liff.line.me/1234567890-abcdefgh/invite/tok-123");
  });

  it("points at this site when there is none (local development)", () => {
    expect(buildInviteUrl("tok-123", { liffId: undefined, origin: "http://localhost:5173" })).toBe(
      "http://localhost:5173/invite/tok-123",
    );
  });

  it("keeps the token as it is: a real one is made of letters, digits, - and _", () => {
    const token = "Ab0_-xYz".repeat(5);
    expect(buildInviteUrl(token, { liffId: "L", origin: "o" })).toBe(
      `https://liff.line.me/L/invite/${token}`,
    );
  });

  it("encodes a token that would break the address, so it can never add a path or a query", () => {
    const url = buildInviteUrl("a/b?c=d#e", { liffId: "L", origin: "o" });
    expect(url).toBe("https://liff.line.me/L/invite/a%2Fb%3Fc%3Dd%23e");
    expect(new URL(url).search).toBe("");
  });

  it("makes a link the app itself understands: the path part gives the same token back", () => {
    const token = "Zz09_-".repeat(7);
    const url = new URL(buildInviteUrl(token, { liffId: "L", origin: "https://app.example" }));
    // LIFF brings the part after the LIFF ID to the app as the path of the endpoint URL
    const pathInApp = url.pathname.replace(/^\/L/, "");
    expect(parseRoute("", pathInApp)).toEqual({ name: "invite-accept", token });
  });
});

describe("inviteMessage", () => {
  it("says who invites, what the link is for, and ends with the link on its own line", () => {
    const text = inviteMessage("山田太郎", "https://liff.line.me/L/invite/tok");
    expect(text).toBe(
      [
        "山田太郎さんから、貸し借り管理アプリの招待が届いています。",
        "リンクを開いて、お知らせを受け取ることに同意すると、返却期限のお知らせがLINEで届くようになります。",
        "https://liff.line.me/L/invite/tok",
      ].join("\n"),
    );
  });
});
