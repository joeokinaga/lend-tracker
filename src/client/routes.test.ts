import { describe, expect, it } from "vitest";
import { href, parseRoute } from "./routes";

describe("parseRoute", () => {
  it.each(["", "#", "#/", "/"])("%j is the home screen", (hash) => {
    expect(parseRoute(hash)).toEqual({ name: "home" });
  });

  it("knows the new-loan screen", () => {
    expect(parseRoute("#/loans/new")).toEqual({ name: "loan-new" });
  });

  it("knows the edit screen and its loan ID", () => {
    expect(parseRoute("#/loans/abc-123/edit")).toEqual({ name: "loan-edit", loanId: "abc-123" });
  });

  it("decodes the ID in the address", () => {
    expect(parseRoute("#/loans/a%20b%2Fc/edit")).toEqual({ name: "loan-edit", loanId: "a b/c" });
  });

  it.each([
    "#/loans",
    "#/loans/",
    "#/loans//edit",
    "#/loans/new/extra",
    "#/loans/abc",
    "#/loans/abc/edit/",
    "#/loans/abc/edit/more",
    "#/loans/abc/delete",
    "#/other",
    "#loans/new", // no slash after the #
    "#/Loans/new", // case matters
    "#/loans/%E0%A4%A/edit", // a broken %-escape
    "#//loans/new",
  ])("%j is not a screen", (hash) => {
    expect(parseRoute(hash)).toEqual({ name: "not-found" });
  });
});

describe("href", () => {
  it("builds addresses that parseRoute understands", () => {
    expect(parseRoute(href.home)).toEqual({ name: "home" });
    expect(parseRoute(href.loanNew)).toEqual({ name: "loan-new" });
    expect(parseRoute(href.loanEdit("x y/z"))).toEqual({ name: "loan-edit", loanId: "x y/z" });
  });

  it("encodes an ID that would otherwise break the address", () => {
    expect(href.loanEdit("a/b#c")).toBe("#/loans/a%2Fb%23c/edit");
  });
});

describe("an invitation link (the path /invite/<token>)", () => {
  it("is the invitation screen while there is no hash", () => {
    expect(parseRoute("", "/invite/abc_DEF-123")).toEqual({
      name: "invite-accept",
      token: "abc_DEF-123",
    });
    expect(parseRoute("#", "/invite/abc")).toEqual({ name: "invite-accept", token: "abc" });
    expect(parseRoute("", "/invite/abc/")).toEqual({ name: "invite-accept", token: "abc" });
  });

  it("accepts a token as long as the server makes them (43 characters)", () => {
    const token = "A".repeat(43);
    expect(parseRoute("", `/invite/${token}`)).toEqual({ name: "invite-accept", token });
  });

  it("gives way to a hash: once the user goes somewhere, that screen wins", () => {
    expect(parseRoute("#/", "/invite/abc")).toEqual({ name: "home" });
    expect(parseRoute("#/loans/new", "/invite/abc")).toEqual({ name: "loan-new" });
    expect(parseRoute("#/contacts", "/invite/abc")).toEqual({ name: "contacts" });
  });

  it.each([
    "/invite",
    "/invite/",
    "/invite/a b",
    "/invite/a/b",
    "/invite/a%20b",
    "/invite/日本語",
    `/invite/${"a".repeat(201)}`,
  ])("%j is not a valid invitation, and is not mistaken for home", (pathname) => {
    expect(parseRoute("", pathname)).toEqual({ name: "not-found" });
  });

  it.each(["/", "/index.html", "/inviter", "/other/invite/abc"])(
    "%j has nothing to do with invitations",
    (pathname) => {
      expect(parseRoute("", pathname)).toEqual({ name: "home" });
    },
  );

  it("knows the privacy policy screen", () => {
    expect(parseRoute("#/privacy")).toEqual({ name: "privacy" });
    for (const hash of ["#/privacy/", "#/privacy/x", "#/Privacy"]) {
      expect(parseRoute(hash)).toEqual({ name: "not-found" });
    }
    // Opened from an invitation link, the hash wins over the invitation path.
    expect(parseRoute("#/privacy", "/invite/abc")).toEqual({ name: "privacy" });
  });

  it("knows the shared and settings screens", () => {
    expect(parseRoute("#/shared")).toEqual({ name: "shared" });
    expect(parseRoute("#/settings")).toEqual({ name: "settings" });
    for (const hash of ["#/shared/", "#/shared/x", "#/settings/", "#/settings/x", "#/Shared"]) {
      expect(parseRoute(hash)).toEqual({ name: "not-found" });
    }
  });

  it("knows the contacts screen", () => {
    expect(parseRoute("#/contacts")).toEqual({ name: "contacts" });
    expect(parseRoute("#/contacts/")).toEqual({ name: "not-found" });
    expect(parseRoute("#/contacts/x")).toEqual({ name: "not-found" });
  });
});
