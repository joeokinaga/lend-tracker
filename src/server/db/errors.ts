/**
 * True if `pattern` matches the message of `error` or of anything in its `cause` chain.
 * Drizzle wraps D1 errors, so the SQLite text ("FOREIGN KEY constraint failed", ...) is a level
 * or two down. Only the pattern is tested; the messages themselves are never returned or logged.
 */
export function dbErrorMatches(error: unknown, pattern: RegExp): boolean {
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 10; depth++) {
    if (pattern.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}
