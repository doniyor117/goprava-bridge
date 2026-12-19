import { readEnv, warnEnvConflicts } from "@goprava/config";
import express from "express";
import { telegramWebhook, reminderJob } from "./background.js";
import {
  createBotLoginRouter,
  createBrowserAuthRouter,
} from "./browserAuth.js";
import crypto from "node:crypto";
import { devAuthEnabled } from "./verifyTelegram.js";
import {
  BlockedLearnerError,
  exchangeDevAuth,
  exchangeTelegramAuth,
} from "./telegramAuth.js";

export function createServer({
  telegramWebhookEnabled = false,
  reminderJobEnabled = false,
} = {}) {
  warnEnvConflicts(process.env);
  const app = express();
  app.disable("x-powered-by");
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
  if (!Number.isInteger(hops) || hops < 0 || hops > 3)
    throw new Error("Invalid TRUST_PROXY_HOPS");
  app.set("trust proxy", hops);
  app.use((_req, res, next) => {
    res.setHeader("X-Request-ID", crypto.randomUUID());
    next();
  });
  app.use("/auth", express.json({ limit: "16kb" }));
  app.use("/auth", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Only the learner app's own origin (plus local dev) may call the bridge.
  // Values are normalized with new URL(v).origin so "https://x.app/" and a path
  // or default port still match the browser's Origin header; invalid ones are ignored.
  const allowedOrigins = new Set<string>();
  for (const value of [
    readEnv(process.env, "LEARNER_APP_URL"),
    ...(process.env.CORS_ORIGINS ?? "").split(","),
  ]) {
    if (!value?.trim()) continue;
    try {
      allowedOrigins.add(new URL(value.trim()).origin);
    } catch {
      console.warn(
        "Ignoring an invalid origin in LEARNER_APP_URL/CORS_ORIGINS",
      );
    }
  }
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const isLocal =
      !!origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (
      origin &&
      (allowedOrigins.has(origin) || (isLocal && devAuthEnabled(process.env)))
    ) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  // Small in-memory rate limit on the auth endpoints, per client IP. With a proxy in
  // front (Vercel rewrite, Railway), set TRUST_PROXY_HOPS to the number of
  // proxies so req.ip is the real client and not the proxy.
  // Session resume (GET /auth/browser/session) happens on every page load and
  // token refresh, and the sign-in page polls GET /auth/bot/status every ~2 s, so
  // both use a separate, higher bucket and never starve login.
  const buckets = {
    strict: new Map<string, { n: number; reset: number }>(),
    session: new Map<string, { n: number; reset: number }>(),
  };
  const limits = { strict: 120, session: 600 };
  app.use("/auth", (req, res, next) => {
    const now = Date.now();
    const kind =
      req.method === "GET" &&
      (req.path === "/browser/session" || req.path === "/bot/status")
        ? "session"
        : "strict";
    const hits = buckets[kind];
    const key = req.ip ?? "unknown";
    const rec = hits.get(key);
    if (!rec || rec.reset < now) {
      hits.set(key, { n: 1, reset: now + 60_000 });
      return next();
    }
    if (++rec.n > limits[kind])
      return res.status(429).json({ error: "too many requests" });
    next();
  });
  setInterval(() => {
    const now = Date.now();
    for (const hits of Object.values(buckets))
      for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, 60_000).unref();

  app.post("/auth/telegram", async (req, res) => {
    try {
      const { initData } = req.body ?? {};
      if (!initData) {
        return res.status(400).json({ error: "initData is required" });
      }
      const result = await exchangeTelegramAuth(initData);
      res.json(result);
    } catch (err) {
      if (err instanceof BlockedLearnerError) {
        res.status(403).json({ error: "blocked" });
        return;
      }
      console.error("auth/telegram failed:", (err as Error).message);
      res.status(401).json({ error: "authentication failed" });
    }
  });

  app.use("/auth/browser", createBrowserAuthRouter());
  app.use("/auth/bot", createBotLoginRouter());

  // Dev-only: lets the learner app log in as a fixed test user from a plain
  // browser tab, with no Telegram initData at all. Refuses outside dev.
  app.post("/auth/dev", async (_req, res) => {
    try {
      const result = await exchangeDevAuth();
      res.json(result);
    } catch {
      res.status(403).json({ error: "dev auth is disabled" });
    }
  });

  if (telegramWebhookEnabled) {
    app.all("/api/telegram", express.json({ limit: "256kb" }), telegramWebhook);
  }
  if (reminderJobEnabled) {
    app.all("/api/reminders", reminderJob);
  }
  app.get("/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  });

  return app;
}
