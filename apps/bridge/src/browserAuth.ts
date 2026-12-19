import { readEnv, warnEnvConflicts } from "@goprava/config";
import crypto from "node:crypto";
import {
  Router,
  type CookieOptions,
  type Request,
  type Response,
} from "express";
import { googleClientId, verifyGoogleCredential } from "./googleAuth.js";
import { adminClient } from "./supabaseAdmin.js";
import {
  linkSignIn,
  mintGoogleSession,
  mintSession,
  mintProfileSession,
  BlockedLearnerError,
} from "./telegramAuth.js";

/** A blocked learner gets 403 "blocked" so the app can say so instead of "try again". */
function refuseBlocked(res: Response, err: unknown): boolean {
  if (!(err instanceof BlockedLearnerError)) return false;
  res.status(403).json({ error: "blocked" });
  return true;
}

const random = () => crypto.randomBytes(32).toString("base64url");
const hash = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// A login started on the site must be approved in the bot within this window.
export const LOGIN_MS = 5 * 60 * 1000;
type Env = Record<string, string | undefined>;

function cookie(req: Request, name: string) {
  // Reject duplicates and malformed values rather than ambiguously selecting one.
  const matches = (req.headers.cookie ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(`${name}=`));
  if (matches.length !== 1) return undefined;
  const value = matches[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}

function config(env: Env) {
  const learnerAppUrl = new URL(readEnv(env, "LEARNER_APP_URL") ?? "");
  const local = ["localhost", "127.0.0.1"].includes(learnerAppUrl.hostname);
  if (
    learnerAppUrl.protocol !== "https:" &&
    !(local && env.NODE_ENV === "development" && env.ALLOW_DEV_AUTH === "true")
  )
    throw new Error("invalid origin");
  return {
    origin: learnerAppUrl.origin,
    secure: learnerAppUrl.protocol === "https:",
  };
}
function names(secure: boolean) {
  return {
    session: secure ? "__Host-goprava_session" : "goprava_session_local",
    transaction: secure ? "__Host-goprava_login" : "goprava_login_local",
  };
}
function options(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: "lax", path: "/" };
}
/** The profile of this browser's live session cookie, if any. */
async function sessionProfile(
  db: typeof adminClient,
  req: Request,
  name: string,
): Promise<string | null> {
  const credential = cookie(req, name);
  if (!credential) return null;
  const session = await db
    .from("browser_sessions")
    .select("profile_id")
    .eq("token_hash", hash(credential))
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (session.error) throw session.error;
  return session.data?.profile_id ?? null;
}

/** Starts a browser session for a profile and replaces this browser's old one. */
async function startSession(
  db: typeof adminClient,
  req: Request,
  res: Response,
  secure: boolean,
  profileId: string,
) {
  const name = names(secure).session;
  const credential = random();
  const created = await db.from("browser_sessions").insert({
    token_hash: hash(credential),
    profile_id: profileId,
    expires_at: new Date(Date.now() + SESSION_MS).toISOString(),
  });
  if (created.error) throw created.error;
  const old = cookie(req, name);
  if (old) {
    const revoked = await db
      .from("browser_sessions")
      .delete()
      .eq("token_hash", hash(old));
    if (revoked.error) throw revoked.error;
  }
  res.cookie(name, credential, { ...options(secure), maxAge: SESSION_MS });
}

function noStore(router: Router) {
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
}

/** Routes under /auth/browser: session resume, Google sign-in and linking, logout. */
export function createBrowserAuthRouter({
  db = adminClient,
  resume = mintProfileSession,
  verifyGoogle = verifyGoogleCredential,
  googleSession = mintGoogleSession,
  link = linkSignIn,
  env = process.env,
}: {
  db?: typeof adminClient;
  resume?: typeof mintProfileSession;
  verifyGoogle?: typeof verifyGoogleCredential;
  googleSession?: typeof mintGoogleSession;
  link?: typeof linkSignIn;
  env?: Env;
} = {}) {
  warnEnvConflicts(env);
  const router = Router();
  // Expiry is enforced on every read; also remove old rows periodically so
  // expired credentials do not accumulate.
  const cleanup = setInterval(
    () => {
      const before = new Date().toISOString();
      void Promise.all([
        db.from("bot_login_transactions").delete().lt("expires_at", before),
        db.from("browser_sessions").delete().lt("expires_at", before),
      ]).catch(() => {
        /* A later pass retries; no credentials enter logs. */
      });
    },
    15 * 60 * 1000,
  );
  cleanup.unref();
  noStore(router);
  router.get("/session", async (req, res) => {
    try {
      const cfg = config(env),
        name = names(cfg.secure).session;
      const credential = cookie(req, name);
      if (!credential) {
        res.status(401).json({ error: "login required" });
        return;
      }
      const session = await db
        .from("browser_sessions")
        .select("profile_id")
        .eq("token_hash", hash(credential))
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (session.error) throw session.error;
      if (!session.data) {
        res.clearCookie(name, options(cfg.secure));
        res.status(401).json({ error: "login required" });
        return;
      }
      res.json(await resume(session.data.profile_id));
    } catch (err) {
      if (refuseBlocked(res, err)) return;
      res.status(503).json({ error: "session unavailable" });
    }
  });
  // Google Identity Services gives the page an ID token; the bridge verifies it and signs
  // the browser in (the profile is created on the first sign-in).
  router.post("/google", async (req, res) => {
    let cfg: ReturnType<typeof config>;
    const clientId = googleClientId(env);
    try {
      cfg = config(env);
      if (!clientId) throw new Error("not configured");
    } catch {
      res.status(503).json({ error: "login unavailable" });
      return;
    }
    if (req.headers.origin !== cfg.origin) {
      res.status(403).json({ error: "invalid origin" });
      return;
    }
    let user: Awaited<ReturnType<typeof verifyGoogle>>;
    try {
      user = await verifyGoogle(req.body?.credential, clientId);
    } catch {
      res.status(401).json({ error: "invalid credential" });
      return;
    }
    try {
      const session = await googleSession(user);
      await startSession(db, req, res, cfg.secure, session.profile.id);
      res.json({ status: "approved" });
    } catch (err) {
      if (refuseBlocked(res, err)) return;
      res.status(503).json({ error: "login unavailable" });
    }
  });
  // A signed-in learner adds Google as a second way to sign in to the same profile.
  router.post("/google/link", async (req, res) => {
    let cfg: ReturnType<typeof config>;
    const clientId = googleClientId(env);
    try {
      cfg = config(env);
      if (!clientId) throw new Error("not configured");
    } catch {
      res.status(503).json({ error: "link unavailable" });
      return;
    }
    if (req.headers.origin !== cfg.origin) {
      res.status(403).json({ error: "invalid origin" });
      return;
    }
    let user: Awaited<ReturnType<typeof verifyGoogle>>;
    try {
      user = await verifyGoogle(req.body?.credential, clientId);
    } catch {
      res.status(401).json({ error: "invalid credential" });
      return;
    }
    try {
      const profileId = await sessionProfile(
        db,
        req,
        names(cfg.secure).session,
      );
      if (!profileId) {
        res.status(401).json({ error: "login required" });
        return;
      }
      if ((await link(profileId, { google_sub: user.sub })) === "taken") {
        res.status(409).json({ error: "already linked to another account" });
        return;
      }
      res.json({ status: "linked" });
    } catch {
      res.status(503).json({ error: "link unavailable" });
    }
  });
  router.post("/logout", async (req, res) => {
    try {
      const cfg = config(env),
        name = names(cfg.secure).session;
      if (req.headers.origin !== cfg.origin) {
        res.status(403).json({ error: "invalid origin" });
        return;
      }
      const credential = cookie(req, name);
      if (credential) {
        const { error } = await db
          .from("browser_sessions")
          .delete()
          .eq("token_hash", hash(credential));
        if (error) throw error;
      }
      res.clearCookie(name, options(cfg.secure));
      res.sendStatus(204);
    } catch {
      res.status(503).json({ error: "logout unavailable" });
    }
  });
  return router;
}

/** Routes under /auth/bot: sign in by confirming a code in the Telegram bot. */
export function createBotLoginRouter({
  db = adminClient,
  authenticate = mintSession,
  link = linkSignIn,
  fetcher = fetch,
  env = process.env,
}: {
  db?: typeof adminClient;
  authenticate?: typeof mintSession;
  link?: typeof linkSignIn;
  fetcher?: typeof fetch;
  env?: Env;
} = {}) {
  warnEnvConflicts(env);
  const router = Router();
  noStore(router);
  let cachedUsername: string | undefined;
  async function botUsername() {
    const configured = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
    const valid = (v: unknown): v is string =>
      typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(v);
    if (valid(configured)) return configured;
    if (cachedUsername) return cachedUsername;
    const token = readEnv(env, "TELEGRAM_BOT_TOKEN");
    if (!token) throw new Error("bot not configured");
    const response = await fetcher(
      `https://api.telegram.org/bot${token}/getMe`,
      { signal: AbortSignal.timeout(10_000) },
    );
    const result = (await response.json()) as {
      ok?: boolean;
      result?: { username?: unknown };
    };
    if (!response.ok || !result.ok || !valid(result.result?.username))
      throw new Error("bot unavailable");
    return (cachedUsername = result.result.username);
  }
  const unavailable = (res: import("express").Response) =>
    res.status(503).json({ error: "login unavailable" });

  router.post("/start", async (req, res) => {
    let cfg: ReturnType<typeof config>;
    try {
      cfg = config(env);
    } catch {
      unavailable(res);
      return;
    }
    if (req.headers.origin !== cfg.origin) {
      res.status(403).json({ error: "invalid origin" });
      return;
    }
    try {
      const username = await botUsername();
      const cookies = names(cfg.secure);
      const token = random(),
        browser = random();
      // 3 distinct two-digit codes: one correct, two decoys (shown only in the bot).
      const codes = new Set<string>();
      while (codes.size < 3)
        codes.add(String(crypto.randomInt(100)).padStart(2, "0"));
      const [code, ...decoys] = [...codes];
      const expiresAt = new Date(Date.now() + LOGIN_MS).toISOString();
      // A fresh attempt replaces this browser's previous one.
      const previous = cookie(req, cookies.transaction);
      if (previous) {
        const removed = await db
          .from("bot_login_transactions")
          .delete()
          .eq("browser_hash", hash(previous));
        if (removed.error) throw removed.error;
      }
      const { error } = await db.from("bot_login_transactions").insert({
        token_hash: hash(token),
        browser_hash: hash(browser),
        code,
        decoys,
        expires_at: expiresAt,
      });
      if (error) throw error;
      res.cookie(cookies.transaction, browser, {
        ...options(cfg.secure),
        maxAge: LOGIN_MS,
      });
      res.json({
        deepLink: `https://t.me/${username}?start=login_${token}`,
        code,
        expiresAt,
      });
    } catch {
      unavailable(res);
    }
  });
  router.get("/status", async (req, res) => {
    let cfg: ReturnType<typeof config>;
    try {
      cfg = config(env);
    } catch {
      unavailable(res);
      return;
    }
    const cookies = names(cfg.secure);
    const browser = cookie(req, cookies.transaction);
    if (!browser) {
      res.status(401).json({ error: "login required" });
      return;
    }
    // Set once the approved row is consumed: from then on a failure is final,
    // not a transient "try again", and the transaction cookie must survive it.
    let claimed = false;
    try {
      // The claim is atomic: only one poll ever receives the approved identity.
      const claim = await db.rpc("bot_login_claim", {
        p_browser_hash: hash(browser),
      });
      if (claim.error) throw claim.error;
      const row = (
        claim.data as
          | {
              status: string;
              telegram_id: number | null;
              first_name: string | null;
            }[]
          | null
      )?.[0];
      const status = row?.status ?? "expired";
      if (status === "pending") {
        res.json({ status });
        return;
      }
      if (status !== "approved" || !row?.telegram_id) {
        res.clearCookie(cookies.transaction, options(cfg.secure));
        res.json({ status: status === "rejected" ? "rejected" : "expired" });
        return;
      }
      claimed = true;
      // Already signed in here (with Google, from Settings): add this Telegram account to
      // that profile when no other profile has it. Otherwise this signs in to the
      // Telegram account's own profile.
      const current = await sessionProfile(db, req, cookies.session);
      if (current) await link(current, { telegram_id: row.telegram_id });
      const session = await authenticate({
        id: row.telegram_id,
        first_name: row.first_name ?? "Foydalanuvchi",
      });
      await startSession(db, req, res, cfg.secure, session.profile.id);
      res.clearCookie(cookies.transaction, options(cfg.secure));
      res.json({ status: "approved" });
    } catch (err) {
      if (refuseBlocked(res, err)) return;
      if (claimed) res.status(503).json({ error: "login failed" });
      else unavailable(res);
    }
  });
  router.post("/cancel", async (req, res) => {
    try {
      const cfg = config(env),
        name = names(cfg.secure).transaction;
      if (req.headers.origin !== cfg.origin) {
        res.status(403).json({ error: "invalid origin" });
        return;
      }
      const browser = cookie(req, name);
      if (browser) {
        const { error } = await db
          .from("bot_login_transactions")
          .delete()
          .eq("browser_hash", hash(browser));
        if (error) throw error;
      }
      res.clearCookie(name, options(cfg.secure));
      res.sendStatus(204);
    } catch {
      unavailable(res);
    }
  });
  return router;
}
