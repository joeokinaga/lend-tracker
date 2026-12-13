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
