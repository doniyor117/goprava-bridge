import { readEnv, warnEnvConflicts } from "@goprava/config";
import crypto from "node:crypto";
import type { Request, Response } from "express";
import { adminClient } from "./supabaseAdmin.js";
import {
  LOGIN_CALLBACK_PREFIX,
  handleLoginCallback,
  handleLoginStart,
  type BotApi,
} from "./botLogin.js";
function equalSecret(actual: unknown, expected: string | undefined) {
  if (typeof actual !== "string" || !expected) return false;
  const a = Buffer.from(actual),
    b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function rpc<T>(
  name: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await adminClient.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}
async function telegram(method: string, body: Record<string, unknown>) {
  warnEnvConflicts(process.env);
  const telegramBotToken = readEnv(process.env, "TELEGRAM_BOT_TOKEN");
  if (!telegramBotToken) throw new Error("Bot is not configured");
  const response = await fetch(
    `https://api.telegram.org/bot${telegramBotToken}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    },
  );
  const result = (await response.json()) as { ok: boolean };
  if (!response.ok || !result.ok) throw new Error("Telegram delivery failed");
}
async function send(chat: number, text: string, reply_markup?: unknown) {
  await telegram("sendMessage", { chat_id: chat, text, reply_markup });
}
const webhookApi: BotApi = {
  sendMessage: (chat, text, markup) => send(chat, text, markup),
  answerCallbackQuery: (id) =>
    telegram("answerCallbackQuery", { callback_query_id: id }),
  clearKeyboard: (chat, messageId) =>
    telegram("editMessageReplyMarkup", {
      chat_id: chat,
      message_id: messageId,
    }),
};
export async function telegramWebhook(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.sendStatus(405);
  if (
    !equalSecret(
      req.headers["x-telegram-bot-api-secret-token"],
      process.env.TELEGRAM_WEBHOOK_SECRET,
    )
  )
    return res.sendStatus(401);
  const update = req.body as {
    update_id?: number;
    message?: { text?: string; chat?: { id?: number; type?: string } };
    callback_query?: {
      id?: string;
      data?: string;
      from?: { id?: number; is_bot?: boolean; first_name?: string };
      message?: { message_id?: number; chat?: { id?: number } };
    };
  };
  if (!Number.isSafeInteger(update?.update_id)) return res.sendStatus(400);
  const requestId = crypto.randomUUID();
  res.setHeader("X-Request-ID", requestId);
  try {
    const claimed = await rpc<"claimed" | "done" | "busy">("claim_bot_update", {
      p_update_id: update.update_id,
    });
    if (claimed === "done") return res.sendStatus(200);
    if (claimed === "busy") return res.sendStatus(503);
    const message = update.message;
    const query = update.callback_query;
    if (
      typeof query?.id === "string" &&
      query.data?.startsWith(LOGIN_CALLBACK_PREFIX) &&
      Number.isSafeInteger(query.from?.id)
    ) {
      await handleLoginCallback(adminClient, webhookApi, {
        id: query.id,
        data: query.data,
        from: query.from as { id: number },
        chatId: query.message?.chat?.id,
        messageId: query.message?.message_id,
      });
    } else if (
      message?.chat?.type === "private" &&
      Number.isSafeInteger(message.chat.id) &&
      (await handleLoginStart(
        adminClient,
        webhookApi,
        message.chat.id!,
        /^\/start(?:@\w+)?\s+(\S+)/.exec(message.text ?? "")?.[1] ?? "",
      ))
    ) {
      // Handled: sign-in confirmation prompt sent.
    } else if (
      message?.chat?.type === "private" &&
      Number.isSafeInteger(message.chat.id) &&
      /^\/start(?:@\w+)?(?:\s|$)/.test(message.text ?? "")
    ) {
      const learnerAppUrl = readEnv(process.env, "LEARNER_APP_URL");
      if (!learnerAppUrl || !learnerAppUrl.startsWith("https://"))
        throw new Error("Learner app URL missing");
      await send(message.chat.id!, "GoPrava — testlarga tayyorgarlik", {
        inline_keyboard: [
          [{ text: "Testni boshlash", web_app: { url: learnerAppUrl } }],
        ],
      });
    }
    await rpc("complete_bot_update", { p_update_id: update.update_id });
    return res.sendStatus(200);
  } catch {
    console.error(
      JSON.stringify({
        requestId,
        operation: "telegram-webhook",
        error: "processing failed",
      }),
    );
    return res.sendStatus(503);
  }
}
export async function reminderJob(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  if (!["POST", "GET"].includes(req.method)) return res.sendStatus(405);
  if (
    !equalSecret(
      req.headers.authorization,
      process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined,
    )
  )
    return res.sendStatus(401);
  const requestId = crypto.randomUUID();
  res.setHeader("X-Request-ID", requestId);
  try {
    const jobs =
      await rpc<{ id: string; telegram_id: number }[]>("claim_reminders");
    for (let index = 0; index < jobs.length; index += 5)
      await Promise.all(
        jobs.slice(index, index + 5).map(async (job) => {
          let sent = false;
          try {
            await send(
              job.telegram_id,
              "Bugun hali mashq qilmadingiz. GoPrava’da davom eting.",
            );
            sent = true;
          } catch {
            /* The delivery ledger applies bounded retry/backoff. */
          }
          await rpc("complete_reminder", { p_id: job.id, p_sent: sent });
        }),
      );
    return res.json({ processed: jobs.length, requestId });
  } catch {
    console.error(
      JSON.stringify({
        requestId,
        operation: "reminders",
        error: "processing failed",
      }),
    );
    return res.sendStatus(503);
  }
}
