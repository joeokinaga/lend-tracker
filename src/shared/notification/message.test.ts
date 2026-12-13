import { describe, expect, it } from "vitest";
import { cleanName, MAX_LINE_TEXT_LENGTH, renderMessage } from "./message";
import { compareItems, type PlanItem } from "./plan";

const APP = "https://liff.line.me/APP";
let n = 0;
const item = (overrides: Partial<PlanItem> = {}): PlanItem => ({
  loanId: `loan-${++n}`,
  dueOn: "2026-11-20",
  dayOffset: 3,
  audience: "forward",
  partyId: "party-1",
  partyName: "ケンタ（バイト）",
  amountYen: 3000,
  ...overrides,
});
const render = (items: PlanItem[], today = "2026-11-23", maxDetailLines?: number) =>
  renderMessage(
    { items: [...items].sort(compareItems) },
    { today, appUrl: APP, ...(maxDetailLines === undefined ? {} : { maxDetailLines }) },
  ).text;

const lines = (...parts: string[]) => parts.join("\n");

describe("the three kinds of message", () => {
  it("borrower: to the other person, naming the lender, with details, total, days past and the stop link", () => {
    const text = render([
      item({
        audience: "borrower",
        partyId: "lender-1",
        partyName: "山田太郎",
        amountYen: 3000,
        loanId: "a",
      }),
      item({
        audience: "borrower",
        partyId: "lender-1",
        partyName: "山田太郎",
        amountYen: 5000,
        loanId: "b",
      }),
    ]);
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "山田太郎さんとの記録について、お知らせします。",
        "・3,000円（返却期限：11月20日）",
        "・5,000円（返却期限：11月20日）",
        "合計：8,000円（2件）",
        "返却期限の11月20日から3日が過ぎています。ご都合のよいときに、山田太郎さんへのご返却をお願いします。",
        "",
        `確認・通知の停止はこちら：${APP}`,
      ),
    );
  });

  it("borrower, the day before: asks to get ready instead of saying days have passed", () => {
    const text = render(
      [item({ audience: "borrower", partyId: "l", partyName: "山田太郎", dayOffset: -1 })],
      "2026-11-19",
    );
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "山田太郎さんとの記録について、お知らせします。",
        "・3,000円（返却期限：11月20日）",
        "合計：3,000円（1件）",
        "返却期限は明日（11月20日）です。山田太郎さんへのご返却のご準備をお願いします。",
        "",
        `確認・通知の停止はこちら：${APP}`,
      ),
    );
  });

  it("self: a reminder to the person who borrowed", () => {
    const text = render(
      [
        item({
          audience: "self",
          partyId: "c",
          partyName: "山田",
          dayOffset: -1,
          dueOn: "2026-11-10",
        }),
      ],
      "2026-11-09",
    );
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "山田さんから借りた分について、お知らせします。",
        "・3,000円（返却期限：11月10日）",
        "合計：3,000円（1件）",
        "返却期限は明日（11月10日）です。",
      ),
    );
  });

  it("forward: to the lender, with a ready-to-send sentence and how to invite the person", () => {
    const text = render([item()]);
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "ケンタ（バイト）さんへ貸した分について、お知らせします。",
        "・3,000円（返却期限：11月20日）",
        "合計：3,000円（1件）",
        "返却期限の11月20日から3日が過ぎています。",
        "▼ そのまま送れる文",
        "「先日の3,000円の件、お手すきのときに返してもらえると助かります🙏」",
        `ケンタ（バイト）さんに、アプリの「相手との連携」から招待を送ると、次からはアプリが直接お知らせします：${APP}`,
      ),
    );
  });

  it("forward, the day before: the sentence to send does not say 'the other day'", () => {
    const text = render([item({ dayOffset: -1 })], "2026-11-19");
    expect(text).toContain("返却期限は明日（11月20日）です。");
    expect(text).toContain("「3,000円の件、返却期限が近いので、念のためご連絡しました🙏」");
    expect(text).not.toContain("先日の");
  });
});

describe("one message with several kinds and several people", () => {
  it("is split by who the record is with: what you owe first, then what is owed to you", () => {
    const text = render([
      item({
        audience: "forward",
        partyId: "c-a",
        partyName: "A",
        amountYen: 1000,
        dayOffset: 7,
        dueOn: "2026-11-16",
        loanId: "f1",
      }),
      item({
        audience: "self",
        partyId: "c-b",
        partyName: "B",
        amountYen: 2000,
        dayOffset: 1,
        dueOn: "2026-11-22",
        loanId: "s1",
      }),
      item({
        audience: "borrower",
        partyId: "lender",
        partyName: "貸主",
        amountYen: 4000,
        loanId: "b1",
      }),
    ]);
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "Bさんから借りた分について、お知らせします。",
        "・2,000円（返却期限：11月22日）",
        "合計：2,000円（1件）",
        "返却期限の11月22日から1日が過ぎています。",
        "",
        "貸主さんとの記録について、お知らせします。",
        "・4,000円（返却期限：11月20日）",
        "合計：4,000円（1件）",
        "返却期限の11月20日から3日が過ぎています。ご都合のよいときに、貸主さんへのご返却をお願いします。",
        "",
        "Aさんへ貸した分について、お知らせします。",
        "・1,000円（返却期限：11月16日）",
        "合計：1,000円（1件）",
        "返却期限の11月16日から7日が過ぎています。",
        "▼ そのまま送れる文",
        "「先日の1,000円の件、お手すきのときに返してもらえると助かります🙏」",
        `Aさんに、アプリの「相手との連携」から招待を送ると、次からはアプリが直接お知らせします：${APP}`,
        "",
        `確認・通知の停止はこちら：${APP}`,
      ),
    );
  });

  it("never mixes two people's records in one total", () => {
    const text = render([
      item({ partyId: "c1", partyName: "A", amountYen: 1000 }),
      item({ partyId: "c2", partyName: "B", amountYen: 2000 }),
    ]);
    expect(text).toContain("合計：1,000円（1件）");
    expect(text).toContain("合計：2,000円（1件）");
    expect(text).not.toContain("3,000円（2件）");
  });

  it("the same person with different due dates is one section with one group per due date, earliest first", () => {
    const text = render([
      item({ dueOn: "2026-11-20", dayOffset: 3, amountYen: 3000, loanId: "x1" }),
      item({ dueOn: "2026-11-16", dayOffset: 7, amountYen: 500, loanId: "x2" }),
      item({ dueOn: "2026-11-20", dayOffset: 3, amountYen: 2000, loanId: "x3" }),
    ]);
    expect(text).toBe(
      lines(
        "【貸し借りのお知らせ】",
        "",
        "ケンタ（バイト）さんへ貸した分について、お知らせします。",
        "・500円（返却期限：11月16日）",
        "合計：500円（1件）",
        "返却期限の11月16日から7日が過ぎています。",
        "▼ そのまま送れる文",
        "「先日の500円の件、お手すきのときに返してもらえると助かります🙏」",
        "",
        "・3,000円（返却期限：11月20日）", // x1 comes before x3: details keep the order of the loan IDs
        "・2,000円（返却期限：11月20日）",
        "合計：5,000円（2件）",
        "返却期限の11月20日から3日が過ぎています。",
        "▼ そのまま送れる文",
        "「先日の5,000円の件、お手すきのときに返してもらえると助かります🙏」",
        `ケンタ（バイト）さんに、アプリの「相手との連携」から招待を送ると、次からはアプリが直接お知らせします：${APP}`,
      ),
    );
  });

  it("only borrower messages carry the 'stop notifications' link", () => {
    expect(render([item({ audience: "self", partyId: "c" })])).not.toContain("通知の停止");
    expect(render([item()])).not.toContain("通知の停止");
    expect(render([item({ audience: "borrower", partyId: "l" })])).toContain("通知の停止");
  });
});

describe("dates and amounts", () => {
  it("adds the year when the due date is in another year", () => {
    const text = render([item({ dueOn: "2026-12-31", dayOffset: 3 })], "2027-01-03");
    expect(text).toContain("・3,000円（返却期限：2026年12月31日）");
    expect(text).toContain("返却期限の2026年12月31日から3日が過ぎています。");
  });

  it("writes large amounts with commas", () => {
    const text = render([item({ amountYen: 10_000_000 })]);
    expect(text).toContain("・10,000,000円");
    expect(text).toContain("合計：10,000,000円（1件）");
  });

  it("describes a day that is not a notify day without nonsense, if it is ever asked to", () => {
    expect(render([item({ dueOn: "2026-11-23", dayOffset: 0 })])).toContain(
      "返却期限は今日（11月23日）です。",
    );
    expect(render([item({ dueOn: "2026-11-25", dayOffset: -2 })])).toContain(
      "返却期限は2日後（11月25日）です。",
    );
  });
});

describe("a long message", () => {
  const many = (count: number, overrides: Partial<PlanItem> = {}) =>
    Array.from({ length: count }, (_, i) => item({ amountYen: (i + 1) * 100, ...overrides }));

  it("writes every detail up to the limit of 10, without a 'more' line", () => {
    const text = render(many(10));
    expect(text.split("\n").filter((l) => l.startsWith("・"))).toHaveLength(10);
    expect(text).not.toContain("アプリで確認してください");
  });

  it("past the limit, writes 10 details and summarises the rest, but the total and count cover all", () => {
    const text = render(many(12)); // 100 + 200 + ... + 1200 = 7,800
    const details = text.split("\n").filter((l) => l.startsWith("・"));
    expect(details).toHaveLength(11); // 10 loans + the 'more' line
    expect(details.at(-1)).toBe("・ほか2件はアプリで確認してください");
    expect(text).toContain("合計：7,800円（12件）");
  });

  it("the limit is shared by the whole message, not per group", () => {
    const text = render([
      ...many(8, { partyId: "c1", partyName: "A" }), // 8 shown
      ...many(5, { partyId: "c2", partyName: "B" }), // 2 shown, 3 hidden
      ...many(4, { partyId: "c3", partyName: "C" }), // none shown, 4 hidden
    ]);
    const details = text.split("\n").filter((l) => l.startsWith("・"));
    expect(details.filter((l) => l.includes("円（返却期限"))).toHaveLength(10);
    expect(text).toContain("・ほか3件はアプリで確認してください");
    expect(text).toContain("・4件はアプリで確認してください");
    expect(text).toContain("合計：3,600円（8件）");
    expect(text).toContain("合計：1,500円（5件）");
    expect(text).toContain("合計：1,000円（4件）");
  });

  it("takes the limit as an option", () => {
    expect(render(many(5), "2026-11-23", 3)).toContain("・ほか2件はアプリで確認してください");
    const none = render(many(3), "2026-11-23", 0);
    expect(none).toContain("・3件はアプリで確認してください");
    expect(none).toContain("合計：600円（3件）");
  });

  it("keeps the full message right up to the limit, and falls back to one line just past it", () => {
    const people = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        item({ partyId: `c${i}`, partyName: `相手${i}`, amountYen: 1000 + i }),
      );
    const full = (count: number) =>
      renderMessage(
        { items: [...people(count)].sort(compareItems) },
        { today: "2026-11-23", appUrl: APP },
      ).text.includes("合計：");
    // find where the full text stops fitting. The search is bounded, so a message that never falls
    // back makes this test fail instead of running forever.
    let fits = 1;
    while (fits < 1000 && full(fits + 1)) fits += 1;
    expect(fits, "the message must switch to the one-line summary at some size").toBeLessThan(1000);

    const last = render(people(fits));
    const over = render(people(fits + 1));
    expect(last.length).toBeLessThanOrEqual(MAX_LINE_TEXT_LENGTH);
    expect(last).toContain("合計：1,000円（1件）"); // still the full message
    expect(over).toBe(
      `【貸し借りのお知らせ】\n${fits + 1}件のお知らせがあります。アプリで確認してください：${APP}`,
    );
    expect(fits).toBeGreaterThan(10); // a normal day is nowhere near the limit
  });
});

describe("names", () => {
  it("cleanName keeps an ordinary name, with emoji and spaces inside", () => {
    expect(cleanName("山田 太郎🙂")).toBe("山田 太郎🙂");
  });

  it.each([
    ["line breaks", "太郎\n確認はこちら", "太郎 確認はこちら"],
    ["carriage returns and tabs", "a\r\nb\tc", "a b c"],
    ["control characters", "a\u0000b\u001fc\u007fd", "a b c d"],
    ["line and paragraph separators", "a b c", "a b c"],
    ["zero-width characters", "a​b‍c", "a b c"],
    ["right-to-left overrides", "a‮b", "a b"],
    ["runs of spaces", "a     b", "a b"],
    ["surrounding spaces", "  太郎  ", "太郎"],
  ])("cleanName replaces %s with a single space", (_what, input, expected) => {
    expect(cleanName(input)).toBe(expected);
  });

  it("cleanName gives a placeholder for a name that is empty after cleaning", () => {
    for (const name of ["", "   ", "\n\n", "​​"]) expect(cleanName(name)).toBe("（名前なし）");
  });

  it("cleanName cuts a long name to 30 characters and marks it", () => {
    expect(cleanName("あ".repeat(30))).toBe("あ".repeat(30));
    expect(cleanName("あ".repeat(31))).toBe(`${"あ".repeat(30)}…`);
    expect(cleanName("🙂".repeat(40))).toBe(`${"🙂".repeat(30)}…`); // counts characters, not UTF-16 units
  });

  it("a lender's display name cannot add a line or fake the stop link in the borrower's message", () => {
    const text = render([
      item({
        audience: "borrower",
        partyId: "l",
        partyName: "悪い人\n確認・通知の停止はこちら：https://evil.example/login",
      }),
    ]);
    const linkLines = text.split("\n").filter((l) => l.startsWith("確認・通知の停止はこちら："));
    expect(linkLines).toEqual([`確認・通知の停止はこちら：${APP}`]); // only the real one starts a line
    // flattened into the name line, and cut at 30 characters so it cannot carry a whole link
    expect(text.split("\n")[2]).toBe(
      "悪い人 確認・通知の停止はこちら：https://evil.…さんとの記録について、お知らせします。",
    );
    expect(text).not.toContain("evil.example");
  });

  it("uses the cleaned name everywhere in the section", () => {
    const text = render([item({ partyName: "a\nb" })]);
    expect(text).toContain("a bさんへ貸した分");
    expect(text).toContain("a bさんに、アプリの「相手との連携」から招待を送ると");
    expect(text).not.toMatch(/a\nb/);
  });
});

describe("what the message never contains", () => {
  it("has no IDs, no memo, and no placeholder text", () => {
    const text = render([
      item({ loanId: "loan-secret-123", partyId: "party-secret-456" }),
      item({
        audience: "borrower",
        loanId: "loan-secret-789",
        partyId: "lender-secret-1",
        partyName: "貸主",
      }),
    ]);
    expect(text).not.toMatch(/secret|loan-|party-|undefined|NaN|null|\[object/);
  });

  it("always starts with the title and has no empty trailing lines", () => {
    for (const audience of ["borrower", "self", "forward"] as const) {
      const text = render([item({ audience })]);
      expect(text.startsWith("【貸し借りのお知らせ】\n")).toBe(true);
      expect(text.endsWith("\n")).toBe(false);
    }
  });
});

describe("properties over many generated messages", () => {
  // A fixed pseudo-random sequence, so a failure can be reproduced.
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  it("totals and counts always add up to the items, and the text is always valid", () => {
    const next = rng(20261213);
    for (let round = 0; round < 200; round++) {
      const count = 1 + Math.floor(next() * 40);
      const items = Array.from({ length: count }, () => {
        const dayOffset = [-1, 1, 3, 7, 14][Math.floor(next() * 5)] as number;
        const due = new Date(Date.parse("2026-11-23T00:00:00Z") - dayOffset * 86_400_000)
          .toISOString()
          .slice(0, 10);
        return item({
          audience: (["borrower", "self", "forward"] as const)[
            Math.floor(next() * 3)
          ] as PlanItem["audience"],
          partyId: `p${Math.floor(next() * 4)}`,
          partyName: `相手${Math.floor(next() * 4)}`,
          dueOn: due,
          dayOffset,
          amountYen: 1 + Math.floor(next() * 10_000_000),
        });
      });
      const text = render(items);
      expect(text.length, `round ${round}`).toBeLessThanOrEqual(MAX_LINE_TEXT_LENGTH);
      expect(text).not.toMatch(/undefined|NaN|\[object/);

      const totals = [...text.matchAll(/合計：([\d,]+)円（(\d+)件）/g)];
      const sumYen = totals.reduce((s, m) => s + Number((m[1] as string).replaceAll(",", "")), 0);
      const sumCount = totals.reduce((s, m) => s + Number(m[2]), 0);
      expect(sumYen, `round ${round}: totals`).toBe(items.reduce((s, i) => s + i.amountYen, 0));
      expect(sumCount, `round ${round}: counts`).toBe(items.length);
      expect(text.split("\n").filter((l) => /^・[\d,]+円/.test(l)).length).toBeLessThanOrEqual(10);
    }
  });
});

describe("purity", () => {
  it("does not change the items it is given", () => {
    const items = [item(), item({ audience: "self", partyId: "z" })];
    const before = JSON.stringify(items);
    for (const i of items) Object.freeze(i);
    Object.freeze(items);
    render(items);
    expect(JSON.stringify(items)).toBe(before);
  });

  it("gives the same text every time", () => {
    const items = [item(), item({ audience: "borrower", partyId: "l" })];
    expect(render(items)).toBe(render(items));
  });
});
