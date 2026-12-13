import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

// The product requirement is WCAG 2.2 AA: text contrast 4.5:1, non-text (the focus ring) 3:1,
// and tap targets of 44px (WCAG itself asks for 24px).

function colours(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    found[match[1] ?? ""] = match[2] ?? "";
  }
  return found;
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const c = colours();
const pairs: [string, string, number][] = [
  ["text", "bg", 4.5],
  ["text", "surface", 4.5],
  ["muted", "bg", 4.5],
  ["muted", "surface", 4.5],
  ["on-primary", "primary", 4.5], // text on a primary button
  ["primary", "bg", 4.5], // text of a secondary button
  ["error", "bg", 4.5],
  ["on-primary", "error", 4.5], // text on the delete button
  ["error", "surface", 4.5],
  ["focus", "bg", 3], // focus ring (non-text)
  ["focus", "surface", 3],
  ["border", "bg", 3], // border of inputs (non-text)
  ["primary", "bg", 3], // button border (non-text)
];

describe("colours (WCAG 2.2 AA)", () => {
  it("defines every colour the checks below use", () => {
    for (const name of new Set(pairs.flatMap((pair) => [pair[0], pair[1]]))) {
      expect(c[name], `--color-${name}`).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  it.each(pairs)("--color-%s on --color-%s is at least %s:1", (foreground, background, minimum) => {
    const ratio = contrast(c[foreground] ?? "", c[background] ?? "");
    expect(ratio, `${foreground} on ${background} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(
      minimum,
    );
  });

  it("the contrast helper agrees with known values (black on white is 21:1)", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5);
  });
});

describe("tap targets and text size", () => {
  const rule = (selector: string) => {
    const match = css.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`));
    return match?.[1] ?? "";
  };

  it("buttons and button-like links are at least 44px high and wide", () => {
    expect(rule(".button")).toMatch(/min-height:\s*44px/);
    expect(rule(".button")).toMatch(/min-width:\s*44px/);
  });

  it("the body text is not smaller than 16px", () => {
    expect(css).toMatch(/body\s*\{[^}]*font-size:\s*1rem/);
  });

  it("a checkbox with its text stays in one row (the plain-label rule would stack them)", () => {
    expect(css).toMatch(/\.field\s*>\s*label\.choice\s*\{[^}]*display:\s*flex/);
  });

  it("keeps a visible focus ring for keyboard users", () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--color-focus\)/);
  });

  it("does not remove focus outlines anywhere", () => {
    expect(css).not.toMatch(/outline:\s*(none|0)\b/);
  });
});

describe("every colour comes from the checked palette", () => {
  // Outside :root, a colour written directly (#abc, rgb(...)) would escape the contrast checks above.
  const withoutPalette = css
    .replace(/:root\s*\{[^}]*\}/, "")
    .replace(/\.dialog-backdrop\s*\{[^}]*\}/, ""); // the dim layer behind a dialog is not text

  it("uses no hard-coded colour apart from the palette and the dim layer behind a dialog", () => {
    expect(withoutPalette).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(withoutPalette).not.toMatch(/\brgba?\(|\bhsla?\(/);
  });

  it("draws the delete button with the error colour that was checked against its text", () => {
    expect(css).toMatch(/\.button-danger\s*\{[^}]*background:\s*var\(--color-error\)/);
  });
});
