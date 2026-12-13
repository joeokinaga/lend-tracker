import { describe, expect, it } from "vitest";
import { CONTACT_NAME_MESSAGE, MAX_CONTACT_NAME_LENGTH, validateContactName } from "./rules";

describe("validateContactName", () => {
  it.each(["a", "田中", "ケンタ（バイト）", "  x  ", "あ".repeat(MAX_CONTACT_NAME_LENGTH)])(
    "accepts %j",
    (name) => {
      expect(validateContactName(name)).toBeNull();
    },
  );

  it.each([
    "",
    " ",
    "　",
    "\n\t",
    "あ".repeat(MAX_CONTACT_NAME_LENGTH + 1),
    `  ${"あ".repeat(MAX_CONTACT_NAME_LENGTH + 1)}  `,
  ])("rejects %j with the shared message", (name) => {
    expect(validateContactName(name)).toBe(CONTACT_NAME_MESSAGE);
  });

  it("counts the length after trimming, at the boundary", () => {
    expect(validateContactName(`  ${"あ".repeat(MAX_CONTACT_NAME_LENGTH)}  `)).toBeNull();
  });
});
