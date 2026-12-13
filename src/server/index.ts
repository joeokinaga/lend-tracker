import { app } from "./app";
import { runScheduled } from "./notification/scheduled";

export default {
  fetch: app.fetch,
  // Cron Triggers (wrangler.jsonc, env.production). `waitUntil` keeps the Worker alive until the
  // run has finished; a thrown error shows up as a failed run in the logs.
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(controller.cron, env, new Date(controller.scheduledTime)));
  },
} satisfies ExportedHandler<Env>;
