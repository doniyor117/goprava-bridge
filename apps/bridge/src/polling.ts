// Bot long polling only (no HTTP server): `npm run dev:bot -w apps/bridge`.
import "dotenv/config";
import { createBot } from "./bot.js";
const bot = createBot();
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => bot.stop());
await bot.start();
