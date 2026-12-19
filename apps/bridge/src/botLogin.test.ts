import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  handleLoginCallback,
  handleLoginStart,
  MESSAGES,
  type BotApi,
  type InlineButton,
} from "./botLogin.js";

const hash = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const token = "T".repeat(43);

interface Row {
  code: string;
  decoys: string[];
  status: "pending" | "approved" | "rejected";
  expires: number;
  telegram_id?: number;
  first_name?: string;
}
// In-memory mirror of public.bot_login_prompt / bot_login_answer.
function fixture(overrides: Partial<Row> = {}) {
  const rows = new Map<string, Row>([
    [
      hash(token),
      {
        code: "42",
        decoys: ["17", "88"],
        status: "pending",
        expires: Date.now() + 60_000,
        ...overrides,
      },
    ],
  ]);
  const db = {
    fail: false,
    async rpc(name: string, args: Record<string, unknown>) {
      if (db.fail) return { data: null, error: { message: "down" } };
      const row = rows.get(String(args.p_token_hash));
      const live = row && row.status === "pending" && row.expires > Date.now();
      if (name === "bot_login_prompt")
        return {
          data: live ? [row.code, ...row.decoys] : null,
          error: null,
        };
      if (!live) return { data: null, error: null };
      const ok = args.p_code === row.code;
      row.status = ok ? "approved" : "rejected";
      if (ok) {
        row.telegram_id = args.p_telegram_id as number;
        row.first_name = args.p_first_name as string;
      }
      return { data: row.status, error: null };
    },
  };
  const sent: { chat: number; text: string; keyboard?: InlineButton[][] }[] =
    [];
  const calls = { answered: [] as string[], cleared: 0 };
  const api: BotApi = {
    async sendMessage(chat, text, markup) {
      sent.push({ chat, text, keyboard: markup?.inline_keyboard });
    },
    async answerCallbackQuery(id) {
      calls.answered.push(id);
    },
    async clearKeyboard() {
      calls.cleared++;
    },
  };
  return { rows, db, api, sent, calls, row: rows.get(hash(token))! };
}
const from = { id: 777, first_name: "Learner" };

test("start shows warning, three shuffled codes and cancel; no secrets in buttons beyond the token", async () => {
  const f = fixture();
  assert.equal(await handleLoginStart(f.db, f.api, 5, `login_${token}`), true);
  const [message] = f.sent;
  assert.match(message.text, /Faqat hozir saytda «Kirish» tugmasini bosgan/);
  const [codes, cancel] = message.keyboard!;
  assert.deepEqual(codes.map((b) => b.text).sort(), ["17", "42", "88"]);
  assert.equal(cancel[0].text, "Bekor qilish");
  for (const b of [...codes, ...cancel])
    assert.ok(Buffer.byteLength(b.callback_data) <= 64);
});

test("start ignores non-login payloads and answers expired, unknown or failing lookups", async () => {
  const f = fixture();
  assert.equal(await handleLoginStart(f.db, f.api, 5, ""), false);
  assert.equal(await handleLoginStart(f.db, f.api, 5, "login_short"), false);
  assert.equal(f.sent.length, 0);
  f.row.expires = Date.now() - 1;
  await handleLoginStart(f.db, f.api, 5, `login_${token}`);
  await handleLoginStart(f.db, f.api, 5, `login_${"U".repeat(43)}`);
  assert.deepEqual(
    f.sent.map((m) => m.text),
    [MESSAGES.invalid, MESSAGES.invalid],
  );
  f.db.fail = true;
  await handleLoginStart(f.db, f.api, 5, `login_${token}`);
  assert.equal(f.sent[2].text, MESSAGES.failed);
});

test("correct code approves with the Telegram identity and replies once", async () => {
  const f = fixture();
  await handleLoginCallback(f.db, f.api, {
    id: "cb1",
    data: `lg:${token}:42`,
    from,
    chatId: 5,
    messageId: 9,
  });
  assert.equal(f.row.status, "approved");
  assert.equal(f.row.telegram_id, 777);
  assert.equal(f.row.first_name, "Learner");
  assert.equal(f.sent[0].text, MESSAGES.approved);
  assert.deepEqual(f.calls.answered, ["cb1"]);
  assert.equal(f.calls.cleared, 1);
});

test("wrong code and cancel reject; replays and stale transactions change nothing", async () => {
  const wrong = fixture();
  await handleLoginCallback(wrong.db, wrong.api, {
    id: "cb",
    data: `lg:${token}:17`,
    from,
  });
  assert.equal(wrong.row.status, "rejected");
  assert.equal(wrong.row.telegram_id, undefined);
  assert.equal(wrong.sent[0].text, MESSAGES.rejected);
  // Replaying the correct code afterwards cannot revive it.
  await handleLoginCallback(wrong.db, wrong.api, {
    id: "cb2",
    data: `lg:${token}:42`,
    from,
  });
  assert.equal(wrong.row.status, "rejected");
  assert.equal(wrong.sent[1].text, MESSAGES.invalid);

  const cancel = fixture();
  await handleLoginCallback(cancel.db, cancel.api, {
    id: "cb",
    data: `lg:${token}:x`,
    from,
  });
  assert.equal(cancel.row.status, "rejected");

  const expired = fixture({ expires: Date.now() - 1 });
  await handleLoginCallback(expired.db, expired.api, {
    id: "cb",
    data: `lg:${token}:42`,
    from,
  });
  assert.equal(expired.row.status, "pending");
  assert.equal(expired.sent[0].text, MESSAGES.invalid);

  const replay = fixture();
  const query = { id: "cb", data: `lg:${token}:42`, from };
  await handleLoginCallback(replay.db, replay.api, query);
  await handleLoginCallback(replay.db, replay.api, {
    ...query,
    from: { id: 999, first_name: "Other" },
  });
  assert.equal(replay.row.telegram_id, 777);
});

test("foreign callbacks are acknowledged or ignored without database access", async () => {
  const f = fixture();
  assert.equal(
    await handleLoginCallback(f.db, f.api, {
      id: "x",
      data: "other:thing",
      from,
    }),
    false,
  );
  assert.equal(f.calls.answered.length, 0);
  for (const data of [`lg:${token}:7`, "lg:bad:42", `lg:${token}:420`])
    assert.equal(
      await handleLoginCallback(f.db, f.api, { id: "y", data, from }),
      true,
    );
  await handleLoginCallback(f.db, f.api, {
    id: "z",
    data: `lg:${token}:42`,
    from: { id: 5, is_bot: true },
  });
  assert.equal(f.row.status, "pending");
  assert.equal(f.sent.length, 0);
  assert.equal(f.calls.answered.length, 4);
  // Unknown transaction: told it is stale, nothing created.
  await handleLoginCallback(f.db, f.api, {
    id: "w",
    data: `lg:${"V".repeat(43)}:42`,
    from,
  });
  assert.equal(f.sent[0].text, MESSAGES.invalid);
});
