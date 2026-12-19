import crypto from "node:crypto";

// Bot side of "sign in through the Telegram bot". Transport-agnostic: grammY (polling) and the
// webhook handler both pass a small BotApi and a database client exposing `rpc`.
// All state transitions are atomic SQL functions (see 20261121004000_bot_login.sql).

export const LOGIN_PAYLOAD = /^login_([A-Za-z0-9_-]{43})$/;
const CALLBACK = /^lg:([A-Za-z0-9_-]{43}):(\d{2}|x)$/;
export const LOGIN_CALLBACK_PREFIX = "lg:";

export interface InlineButton {
  text: string;
  callback_data: string;
}
export interface BotApi {
  sendMessage(
    chatId: number,
    text: string,
    markup?: { inline_keyboard: InlineButton[][] },
  ): Promise<unknown>;
  answerCallbackQuery(callbackQueryId: string): Promise<unknown>;
  clearKeyboard?(chatId: number, messageId: number): Promise<unknown>;
}
export interface LoginDb {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

const hash = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex");

export const MESSAGES = {
  warning:
    "Saytga kirish so'rovi.\n\n⚠️ Faqat hozir saytda «Kirish» tugmasini bosgan bo'lsangiz tasdiqlang. Saytda ko'rsatilgan raqamni tanlang.",
  invalid:
    "Bu kirish so'rovi eskirgan yoki allaqachon ishlatilgan. Saytda «Kirish» tugmasini qaytadan bosing.",
  approved: "Kirdingiz ✅ — saytga qayting",
  rejected:
    "Kirish bekor qilindi. Agar siz urinmagan bo'lsangiz, e'tibor bermang.",
  failed: "Xatolik yuz berdi. Saytda qaytadan urinib ko'ring.",
  cancel: "Bekor qilish",
};

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function rpc<T>(
  db: LoginDb,
  name: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(`${name} failed`);
  return data as T;
}

/** `/start login_<token>`. Never reveals more than the three candidate codes. */
export async function handleLoginStart(
  db: LoginDb,
  api: BotApi,
  chatId: number,
  payload: string,
): Promise<boolean> {
  const match = LOGIN_PAYLOAD.exec(payload);
  if (!match) return false;
  const token = match[1];
  let codes: string[] | null = null;
  try {
    codes = await rpc<string[] | null>(db, "bot_login_prompt", {
      p_token_hash: hash(token),
    });
  } catch {
    await api.sendMessage(chatId, MESSAGES.failed);
    return true;
  }
  if (!Array.isArray(codes) || codes.length !== 3) {
    await api.sendMessage(chatId, MESSAGES.invalid);
    return true;
  }
  await api.sendMessage(chatId, MESSAGES.warning, {
    inline_keyboard: [
      shuffled(codes).map((code) => ({
        text: code,
        callback_data: `lg:${token}:${code}`,
      })),
      [{ text: MESSAGES.cancel, callback_data: `lg:${token}:x` }],
    ],
  });
  return true;
}

export interface CallbackInput {
  id: string;
  data?: string;
  from: { id: number; is_bot?: boolean; first_name?: string };
  chatId?: number;
  messageId?: number;
}

/** Callback query from the login keyboard. Returns false when the data is not a login one. */
export async function handleLoginCallback(
  db: LoginDb,
  api: BotApi,
  query: CallbackInput,
): Promise<boolean> {
  if (!query.data?.startsWith(LOGIN_CALLBACK_PREFIX)) return false;
  // Always answer so the client stops showing the loading spinner.
  await api.answerCallbackQuery(query.id).catch(() => undefined);
  const match = CALLBACK.exec(query.data);
  const chatId = query.chatId ?? query.from.id;
  if (!match || query.from.is_bot || !Number.isSafeInteger(query.from.id))
    return true;
  const [, token, answer] = match;
  let result: "approved" | "rejected" | null;
  try {
    result = await rpc<"approved" | "rejected" | null>(db, "bot_login_answer", {
      p_token_hash: hash(token),
      p_code: answer === "x" ? null : answer,
      p_telegram_id: query.from.id,
      p_first_name:
        typeof query.from.first_name === "string" && query.from.first_name
          ? query.from.first_name
          : "Foydalanuvchi",
    });
  } catch {
    await api.sendMessage(chatId, MESSAGES.failed).catch(() => undefined);
    return true;
  }
  if (query.messageId !== undefined)
    await api.clearKeyboard?.(chatId, query.messageId).catch(() => undefined);
  await api.sendMessage(
    chatId,
    result === "approved"
      ? MESSAGES.approved
      : result === "rejected"
        ? MESSAGES.rejected
        : MESSAGES.invalid,
  );
  return true;
}
