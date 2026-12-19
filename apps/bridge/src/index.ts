import "dotenv/config";
import { readEnv, warnEnvConflicts } from "@goprava/config";
import { createServer } from "./server.js";
warnEnvConflicts(process.env);
const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid PORT");
const telegramDeliveryMode =
  readEnv(process.env, "TELEGRAM_BOT_DELIVERY_MODE") ?? "polling";
if (telegramDeliveryMode !== "webhook" && telegramDeliveryMode !== "polling")
  throw new Error("TELEGRAM_BOT_DELIVERY_MODE must be polling or webhook");
const reminderJobEnabled = process.env.BRIDGE_REMINDERS_ENABLED === "true";
if (reminderJobEnabled && !readEnv(process.env, "CRON_SECRET"))
  throw new Error(
    "CRON_SECRET is required when BRIDGE_REMINDERS_ENABLED is true",
  );
// Auth HTTP process has no dependency on bot polling or reminder scheduling.
const server = createServer({
  telegramWebhookEnabled: telegramDeliveryMode === "webhook",
  reminderJobEnabled,
}).listen(port, "0.0.0.0", () => console.log(`Bridge listening on :${port}`));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => server.close(() => process.exit(0)));

// Keep the existing deployment operational until webhook registration is verified.
if (
  telegramDeliveryMode === "polling" &&
  readEnv(process.env, "TELEGRAM_BOT_TOKEN") &&
  readEnv(process.env, "LEARNER_APP_URL")
) {
  Promise.all([import("./bot.js"), import("./broadcast.js")])
    .then(([{ createBot }, { startBroadcastLoop }]) => {
      const bot = createBot();
      let stopping = false;
      // During a deploy the old instance still polls, so Telegram answers 409 for a
      // while: retry with backoff instead of leaving the bot silent.
      const poll = async (delay = 2_000): Promise<void> => {
        try {
          await bot.start();
        } catch {
          if (stopping) return;
          console.error(`Bot polling failed; retrying in ${delay / 1000}s`);
          await new Promise((r) => setTimeout(r, delay));
          return poll(Math.min(delay * 2, 60_000));
        }
      };
      void poll();
      // Admin broadcasts go out from the instance that polls, so only one sends.
      const stopBroadcasts = startBroadcastLoop();
      for (const signal of ["SIGINT", "SIGTERM"])
        process.on(signal, () => {
          stopping = true;
          stopBroadcasts();
          void bot.stop();
        });
    })
    .catch(() => console.error("Optional bot could not start"));
}
