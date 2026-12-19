import { readEnv, warnEnvConflicts } from "@goprava/config";
import { Bot, InlineKeyboard } from "grammy";
import { adminClient } from "./supabaseAdmin.js";
import {
  LOGIN_CALLBACK_PREFIX,
  handleLoginCallback,
  handleLoginStart,
  type BotApi,
} from "./botLogin.js";

function grammyApi(api: Bot["api"]): BotApi {
  return {
    sendMessage: (chatId, text, markup) =>
      api.sendMessage(chatId, text, { reply_markup: markup }),
    answerCallbackQuery: (id) => api.answerCallbackQuery(id),
    clearKeyboard: (chatId, messageId) =>
      api.editMessageReplyMarkup(chatId, messageId),
  };
}

export function createBot(): Bot {
  warnEnvConflicts(process.env);
  const telegramBotToken = readEnv(process.env, "TELEGRAM_BOT_TOKEN");
  const learnerAppUrl = readEnv(process.env, "LEARNER_APP_URL");
  if (!telegramBotToken)
    throw new Error("Missing required env var: TELEGRAM_BOT_TOKEN");
  if (!learnerAppUrl)
    throw new Error("Missing required env var: LEARNER_APP_URL");

  const bot = new Bot(telegramBotToken);

  bot.command("start", async (ctx) => {
    // Deep link from the website's "Kirish" button: /start login_<token>.
    if (
      ctx.chat.type === "private" &&
      (await handleLoginStart(
        adminClient,
        grammyApi(ctx.api),
        ctx.chat.id,
        ctx.match,
      ))
    )
      return;
    const keyboard = new InlineKeyboard().webApp(
      "📝 Testni boshlash",
      learnerAppUrl,
    );
    await ctx.reply(
      "Assalomu alaykum! GoPrava — haydovchilik guvohnomasi testlariga tayyorgarlik botiga xush kelibsiz.",
      { reply_markup: keyboard },
    );
  });

  bot.on("callback_query:data", async (ctx) => {
    const query = ctx.callbackQuery;
    if (!query.data.startsWith(LOGIN_CALLBACK_PREFIX)) return;
    await handleLoginCallback(adminClient, grammyApi(ctx.api), {
      id: query.id,
      data: query.data,
      from: query.from,
      chatId: query.message?.chat.id,
      messageId: query.message?.message_id,
    });
  });

  // Log only the message: the full error object includes the request context,
  // and grammY HTTP errors can carry the bot token in the request URL.
  bot.catch((err) => {
    const message =
      err.error instanceof Error ? err.error.message : String(err.error);
    console.error("Bot error:", message.replaceAll(telegramBotToken, "<token>"));
  });

  return bot;
}
