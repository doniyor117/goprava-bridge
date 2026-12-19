import { readEnv } from "@goprava/config";

/**
 * Sends admin broadcasts (admin panel → "E'lon va xabarlar") through the bot.
 * `broadcast_claim` hands out the next batch of chats and moves the broadcast's cursor
 * before anything is sent, so a crash skips a batch rather than sending it twice
 * (at most once). Telegram allows about 30 messages a second; batches go out one
 * message at a time, well below that.
 */

export interface Claim {
  id: string;
  text: string;
  chats: number[];
  done: boolean;
}

export type SendResult = "sent" | "failed" | { retryAfter: number };

export interface BroadcastDeps {
  claim(limit: number): Promise<Claim | null>;
  report(id: string, sent: number, failed: number): Promise<void>;
  send(chat: number, text: string): Promise<SendResult>;
  sleep(ms: number): Promise<void>;
}

const BATCH = 25;
const GAP_MS = 50;

/** Claims and sends one batch. Returns false when nothing is waiting. */
export async function runBroadcastBatch(deps: BroadcastDeps): Promise<boolean> {
  const claim = await deps.claim(BATCH);
  if (!claim) return false;
  if (claim.done || claim.chats.length === 0) return true;
  let sent = 0;
  let failed = 0;
  for (const chat of claim.chats) {
    let result = await deps.send(chat, claim.text);
    if (typeof result === "object") {
      // Rate limited: wait as told (at most a minute), then try this chat once more.
      await deps.sleep(Math.min(result.retryAfter, 60) * 1000);
      result = await deps.send(chat, claim.text);
    }
    if (result === "sent") sent += 1;
    else failed += 1;
    await deps.sleep(GAP_MS);
  }
  await deps.report(claim.id, sent, failed);
  return true;
}

async function sendTelegram(chat: number, text: string): Promise<SendResult> {
  const token = readEnv(process.env, "TELEGRAM_BOT_TOKEN");
  if (!token) return "failed";
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Plain text: admin text is never parsed as Markdown or HTML.
        body: JSON.stringify({ chat_id: chat, text }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      parameters?: { retry_after?: number };
    } | null;
    if (response.ok && body?.ok) return "sent";
    const retryAfter = body?.parameters?.retry_after;
    if (response.status === 429 && typeof retryAfter === "number")
      return { retryAfter };
    // 403: the learner blocked the bot or never started it.
    return "failed";
  } catch {
    return "failed";
  }
}

export const liveDeps: BroadcastDeps = {
  async claim(limit) {
    const { adminClient } = await import("./supabaseAdmin.js");
    const { data, error } = await adminClient.rpc("broadcast_claim", {
      p_limit: limit,
    });
    if (error) throw new Error("broadcast_claim failed");
    return (data as Claim | null) ?? null;
  },
  async report(id, sent, failed) {
    const { adminClient } = await import("./supabaseAdmin.js");
    const { error } = await adminClient.rpc("broadcast_report", {
      p_id: id,
      p_sent: sent,
      p_failed: failed,
    });
    if (error) throw new Error("broadcast_report failed");
  },
  send: sendTelegram,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Checks for broadcasts every 20 s and drains a running one batch by batch. */
export function startBroadcastLoop(deps: BroadcastDeps = liveDeps): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    let more = false;
    try {
      more = await runBroadcastBatch(deps);
    } catch {
      console.error("Broadcast batch failed; retrying later");
    }
    if (!stopped) timer = setTimeout(tick, more ? 1_000 : 20_000);
  };
  timer = setTimeout(tick, 5_000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
