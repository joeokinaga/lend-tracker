import { describe, expect, it } from "vitest";
import { FORBIDDEN_IN_CLIENT_BUNDLE, findForbiddenInBundle } from "./client-bundle";

const file = (content: string, path = "assets/index.js") => ({ path, content });

describe("findForbiddenInBundle", () => {
  it("accepts an ordinary bundle", () => {
    const clean = file('fetch("/api/auth/login");fetch("/api/me/friendship");const a="hello";');
    expect(findForbiddenInBundle([clean])).toEqual([]);
  });

  it("accepts no files at all (the script refuses an empty directory separately)", () => {
    expect(findForbiddenInBundle([])).toEqual([]);
  });

  it.each(FORBIDDEN_IN_CLIENT_BUNDLE.map((f) => f.needle))("finds %s", (needle) => {
    const findings = findForbiddenInBundle([file(`x;"${needle}";y`)]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ path: "assets/index.js", needle });
  });

  it("finds the real call that the development login makes", () => {
    const leaked = file('api.request("POST","/api/test/login",{lineUserId:"U-test-"+n})');
    expect(
      findForbiddenInBundle([leaked])
        .map((f) => f.needle)
        .sort(),
    ).toEqual(["/api/test/login", "U-test-"]);
  });

  it("reports every file and every string, with the file's path", () => {
    const findings = findForbiddenInBundle([
      file("clean", "a.js"),
      file("AUTH_TEST_MODE and dev-login", "b.js"),
      file("/api/test/login", "assets/c.html"),
    ]);
    expect(findings.map((f) => `${f.path}:${f.needle}`).sort()).toEqual([
      "assets/c.html:/api/test/login",
      "b.js:AUTH_TEST_MODE",
      "b.js:dev-login",
    ]);
  });

  it("reports each string once per file however often it appears", () => {
    const findings = findForbiddenInBundle([file("AUTH_TEST_MODE AUTH_TEST_MODE AUTH_TEST_MODE")]);
    expect(findings).toHaveLength(1);
  });

  it("never returns the surrounding content", () => {
    const findings = findForbiddenInBundle([file("secret-prefix /api/test/login secret-suffix")]);
    expect(JSON.stringify(findings)).not.toMatch(/secret-prefix|secret-suffix/);
  });

  it("does not match different words (the check is for these exact strings)", () => {
    expect(
      findForbiddenInBundle([
        file("/api/test/logins-are-fine? no. but /api/test /api/login U-tes- dev_login"),
      ]),
    ).toHaveLength(1);
  });
});
