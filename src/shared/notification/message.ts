import { formatMonthDay, formatYen } from "../format";
import { groupLoans, type LoanGroup } from "../loans/group";
import type { PlanItem } from "./plan";
import { dayOffset } from "./schedule";

// The text of one day's message for one person (docs/DESIGN.md sections 7 and 11). A message can
// hold records of three kinds at once; it is split by "who the record is with", and inside that by
// direction and due date, with the details, the total and the count of each group.
//
// The wording is fixed (no free text from users), apart from names. Names are cleaned first:
// a LINE display name is chosen by its owner, and must not be able to add lines or fake a link.

export type LineTextMessage = { type: "text"; text: string };

/** LINE accepts at most 5000 characters in a text message. */
export const MAX_LINE_TEXT_LENGTH = 5000;
export const DEFAULT_MAX_DETAIL_LINES = 10;
const NAME_MAX_LENGTH = 30;

const TITLE = "【貸し借りのお知らせ】";

/** A name that is safe to put in a message: one line, no control characters, not too long. */
export function cleanName(name: string): string {
  // \p{Cc} control characters (including line breaks), \p{Cf} invisible format characters
  // (zero-width, right-to-left overrides), \p{Zl}/\p{Zp} line and paragraph separators.
  const oneLine = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (oneLine === "") return "（名前なし）";
  const characters = [...oneLine];
  return characters.length > NAME_MAX_LENGTH
    ? `${characters.slice(0, NAME_MAX_LENGTH).join("")}…`
    : oneLine;
}

/** When, in words: "tomorrow", "N days have passed", ... for the offset `d` from the due date. */
function whenText(d: number, date: string): string {
  if (d < -1) return `返却期限は${-d}日後（${date}）です。`;
  if (d === -1) return `返却期限は明日（${date}）です。`;
  if (d === 0) return `返却期限は今日（${date}）です。`;
  return `返却期限の${date}から${d}日が過ぎています。`;
}

type Entry = {
  id: string;
  contactId: string;
  direction: "lent" | "borrowed";
  dueOn: string;
  amountYen: number;
};
type Section = {
  audience: PlanItem["audience"];
  partyName: string;
  groups: LoanGroup<Entry>[];
};

function sectionsOf(items: readonly PlanItem[]): Section[] {
  const byParty = new Map<
    string,
    { audience: PlanItem["audience"]; partyName: string; entries: Entry[] }
  >();
  for (const item of items) {
    const key = JSON.stringify([item.audience, item.partyId]);
    const entry: Entry = {
      id: item.loanId,
      contactId: item.partyId,
      // `self` is money the reader borrowed; the others are money lent (by the reader, or by the
      // lender the borrower message is about)
      direction: item.audience === "self" ? "borrowed" : "lent",
      dueOn: item.dueOn,
      amountYen: item.amountYen,
    };
    const section = byParty.get(key);
    if (section) section.entries.push(entry);
    else byParty.set(key, { audience: item.audience, partyName: item.partyName, entries: [entry] });
  }
  // Items arrive already in display order (compareItems), and a Map keeps insertion order.
  return [...byParty.values()].map(({ audience, partyName, entries }) => ({
    audience,
    partyName: cleanName(partyName),
    groups: groupLoans(entries),
  }));
}

function render(
  sections: Section[],
  today: string,
  appUrl: string,
  maxDetailLines: number,
): string {
  let budget = maxDetailLines;
  const out: string[] = [TITLE];

  for (const section of sections) {
    const { audience, partyName: name } = section;
    out.push("");
    out.push(
      audience === "borrower"
        ? `${name}さんとの記録について、お知らせします。`
        : audience === "self"
          ? `${name}さんから借りた分について、お知らせします。`
          : `${name}さんへ貸した分について、お知らせします。`,
    );

    section.groups.forEach((group, index) => {
      const due = group.dueOn as string; // items are always dated
      const date = formatMonthDay(due, today);
      const d = dayOffset(due, today);
      const total = formatYen(group.totalYen);
      if (index > 0) out.push("");

      // Details, up to the budget for the whole message. The total and the count below always
      // cover every loan of the group, shown or not.
      const shown = Math.min(group.count, budget);
      budget -= shown;
      for (const loan of group.loans.slice(0, shown)) {
        out.push(`・${formatYen(loan.amountYen)}円（返却期限：${date}）`);
      }
      const hidden = group.count - shown;
      if (hidden > 0) {
        out.push(
          shown > 0
            ? `・ほか${hidden}件はアプリで確認してください`
            : `・${hidden}件はアプリで確認してください`,
        );
      }
      out.push(`合計：${total}円（${group.count}件）`);

      if (audience === "borrower") {
        out.push(
          d > 0
            ? `${whenText(d, date)}ご都合のよいときに、${name}さんへのご返却をお願いします。`
            : `${whenText(d, date)}${name}さんへのご返却のご準備をお願いします。`,
        );
      } else {
        out.push(whenText(d, date));
      }
      if (audience === "forward") {
        out.push("▼ そのまま送れる文");
        out.push(
          d > 0
            ? `「先日の${total}円の件、お手すきのときに返してもらえると助かります🙏」`
            : `「${total}円の件、返却期限が近いので、念のためご連絡しました🙏」`,
        );
      }
    });

    if (audience === "forward") {
      out.push(
        `${name}さんに、アプリの「相手との連携」から招待を送ると、次からはアプリが直接お知らせします：${appUrl}`,
      );
    }
  }

  if (sections.some((section) => section.audience === "borrower")) {
    out.push("", `確認・通知の停止はこちら：${appUrl}`);
  }
  return out.join("\n");
}

/**
 * The message for one recipient, from their plan items (already in the order `planDeliveries`
 * gives). At most `maxDetailLines` detail lines are written for the whole message; the rest are
 * summarised as "ほかN件はアプリで確認してください" while totals and counts stay complete. If the
 * text is still longer than LINE allows (only possible with a very large number of people), a
 * one-line summary is sent instead of cutting the text in the middle.
 *
 * @param today the JST date, from toJstDate(now)
 * @param appUrl the link to the app (a LIFF URL)
 */
export function renderMessage(
  plan: { items: readonly PlanItem[] },
  options: { today: string; appUrl: string; maxDetailLines?: number },
): LineTextMessage {
  const { today, appUrl } = options;
  const text = render(
    sectionsOf(plan.items),
    today,
    appUrl,
    options.maxDetailLines ?? DEFAULT_MAX_DETAIL_LINES,
  );
  if (text.length <= MAX_LINE_TEXT_LENGTH) return { type: "text", text };
  return {
    type: "text",
    text: `${TITLE}\n${plan.items.length}件のお知らせがあります。アプリで確認してください：${appUrl}`,
  };
}
