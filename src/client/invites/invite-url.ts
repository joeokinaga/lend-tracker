// The link a lender sends. Opened inside LINE it goes through LIFF, which brings the person to
// this app at /invite/<token> (the extra path of a LIFF URL is carried over to the app). The LIFF
// endpoint URL must therefore be the root of the site.
//   https://liff.line.me/<LIFF ID>/invite/<token>
// Without a LIFF ID (local development) the link points straight at this site.

export function buildInviteUrl(
  token: string,
  where: { liffId: string | undefined; origin: string },
): string {
  const path = `/invite/${encodeURIComponent(token)}`;
  return where.liffId ? `https://liff.line.me/${where.liffId}${path}` : `${where.origin}${path}`;
}

/** The text sent to the other person together with the link. */
export function inviteMessage(inviterName: string, url: string): string {
  return [
    `${inviterName}さんから、貸し借り管理アプリの招待が届いています。`,
    "リンクを開いて、お知らせを受け取ることに同意すると、返却期限のお知らせがLINEで届くようになります。",
    url,
  ].join("\n");
}
