// The three daily Crons (UTC), and which attempt of the day each one is (docs/DESIGN.md section 7).
// One list, used by the Cron handler and by the production configuration check, so the schedule
// in wrangler.jsonc cannot drift from what the code expects.
export const CRON_SLOTS = {
  "0 0 * * *": "first", // JST 9:00
  "30 0 * * *": "second", // JST 9:30
  "30 1 * * *": "last", // JST 10:30
} as const;
