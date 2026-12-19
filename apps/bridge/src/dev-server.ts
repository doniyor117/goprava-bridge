// Loopback-only local launcher; Telegram polling/reminders require explicit opt-in.
import "dotenv/config";
import { createServer } from "./server.js";

const port = Number(process.env.PORT ?? 8787);
createServer().listen(port, "127.0.0.1", () => {
  console.log(`Development auth server: http://localhost:${port}`);
});

if (process.env.GOPRAVA_DEV_BOT === "true") {
  const { createBot } = await import("./bot.js");
  const bot = createBot();
  bot.start().catch((error) => {
    console.error(
      "Development bot failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    process.exit(1);
  });
  // Reminders use the foundation's explicitly invoked durable worker; the
  // local HTTP/polling launcher must never schedule unsolicited deliveries.
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => bot.stop());
}
