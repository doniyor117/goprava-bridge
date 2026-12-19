import test from "node:test";
import assert from "node:assert/strict";
import { runBroadcastBatch, type BroadcastDeps, type Claim, type SendResult } from "./broadcast.js";

function fake(claims: (Claim | null)[], results: Record<number, SendResult[]> = {}) {
  const reports: [string, number, number][] = [];
  const sends: number[] = [];
  const sleeps: number[] = [];
  const deps: BroadcastDeps = {
    claim: async () => claims.shift() ?? null,
    report: async (id, sent, failed) => {
      reports.push([id, sent, failed]);
    },
    send: async (chat) => {
      sends.push(chat);
      return results[chat]?.shift() ?? "sent";
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return { deps, reports, sends, sleeps };
}

test("nothing waiting: no sends, no report", async () => {
  const f = fake([null]);
  assert.equal(await runBroadcastBatch(f.deps), false);
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.reports, []);
});

test("a batch is sent once per chat and the counts are reported", async () => {
  const f = fake([{ id: "b1", text: "Salom", chats: [1, 2, 3], done: false }], { 2: ["failed"] });
  assert.equal(await runBroadcastBatch(f.deps), true);
  assert.deepEqual(f.sends, [1, 2, 3]);
  assert.deepEqual(f.reports, [["b1", 2, 1]]);
});

test("rate limit: waits as told, retries that chat once", async () => {
  const f = fake([{ id: "b1", text: "x", chats: [7], done: false }], {
    7: [{ retryAfter: 3 }, "sent"],
  });
  await runBroadcastBatch(f.deps);
  assert.deepEqual(f.sends, [7, 7]);
  assert.equal(f.sleeps[0], 3000);
  assert.deepEqual(f.reports, [["b1", 1, 0]]);
});

test("a second rate limit counts as failed; waits are capped at a minute", async () => {
  const f = fake([{ id: "b1", text: "x", chats: [7], done: false }], {
    7: [{ retryAfter: 500 }, { retryAfter: 500 }],
  });
  await runBroadcastBatch(f.deps);
  assert.equal(f.sleeps[0], 60_000);
  assert.deepEqual(f.reports, [["b1", 0, 1]]);
});

test("a finished broadcast reports nothing", async () => {
  const f = fake([{ id: "b1", text: "x", chats: [], done: true }]);
  assert.equal(await runBroadcastBatch(f.deps), true);
  assert.deepEqual(f.reports, []);
});
