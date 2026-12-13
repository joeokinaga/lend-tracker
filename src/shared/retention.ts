// How long things are kept. One place, used by the server (which enforces it) and by the privacy
// policy screen (which tells people), so the text and the behaviour cannot drift apart.

/** A login stays valid this long (the cookie and the session row). */
export const SESSION_DAYS = 30;
/** An invitation link works this long, and once. */
export const INVITE_DAYS = 14;
/**
 * The database can be restored to any point in this many days back (Cloudflare D1 Time Travel,
 * free plan, docs/DESIGN.md section 1). Data that was deleted can still be in such a restore point.
 */
export const RESTORE_POINT_DAYS = 7;
