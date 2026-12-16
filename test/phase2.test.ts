import { SELF, env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { filterIncomingText } from "../src/client/ui";
import type { ClientMsg, ServerMsg } from "../src/shared/protocol";
import worker from "../src/worker/index";
import {
  FIRST_BAN_DURATION_MS,
  MS_PER_DAY,
  REPEAT_BAN_DURATION_MS,
  cleanupOldReports,
  getActiveBan,
  hashIp,
  recordReportAndMaybeBan,
  verifyTurnstile,
} from "../src/worker/moderation";

interface TestClient {
  ws: WebSocket;
  send: (msg: ClientMsg) => void;
  nextMsg: (timeoutMs?: number) => Promise<ServerMsg>;
  expectNoMsg: (waitMs?: number) => Promise<void>;
  close: () => void;
}

async function ensureSchema(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reporter_hash TEXT NOT NULL,
        target_hash TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence TEXT,
        created_at INTEGER NOT NULL
      )
    `),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(target_hash, created_at)",
    ),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS bans (
        ip_hash TEXT PRIMARY KEY,
        reason TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        strike_count INTEGER NOT NULL DEFAULT 1
      )
    `),
  ]);
}

async function resetTables(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM reports"),
    env.DB.prepare("DELETE FROM bans"),
  ]);
}

async function connectRaw(ip: string, query = ""): Promise<Response> {
  return SELF.fetch(`https://chat-acak.test/ws${query}`, {
    headers: {
      Upgrade: "websocket",
      Origin: "https://chat-acak.test",
      "CF-Connecting-IP": ip,
    },
  });
}

async function connectClient(ip: string): Promise<TestClient> {
  const res = await connectRaw(ip);
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) {
    throw new Error("Expected WebSocket");
  }
  ws.accept();

  const queue: ServerMsg[] = [];
  const waiters: Array<(msg: ServerMsg) => void> = [];

  ws.addEventListener("message", (event) => {
    if (typeof event.data !== "string") {
      return;
    }
    const parsed = JSON.parse(event.data) as ServerMsg;
    if (parsed.type === "online") {
      return;
    }
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  return {
    ws,
    send(msg: ClientMsg) {
      ws.send(JSON.stringify(msg));
    },
    nextMsg(timeoutMs = 2000): Promise<ServerMsg> {
      const buffered = queue.shift();
      if (buffered) {
        return Promise.resolve(buffered);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(onMsg);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          reject(new Error(`Timed out waiting for message (${timeoutMs}ms)`));
        }, timeoutMs);
        const onMsg = (msg: ServerMsg) => {
          clearTimeout(timer);
          resolve(msg);
        };
        waiters.push(onMsg);
      });
    },
    expectNoMsg(waitMs = 150): Promise<void> {
      if (queue.length > 0) {
        return Promise.reject(new Error(`Unexpected queued msg: ${JSON.stringify(queue[0])}`));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(onMsg);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          resolve();
        }, waitMs);
        const onMsg = (msg: ServerMsg) => {
          clearTimeout(timer);
          reject(new Error(`Unexpected message: ${JSON.stringify(msg)}`));
        };
        waiters.push(onMsg);
      });
    },
    close() {
      try {
        ws.close(1000, "test done");
      } catch {
        // Already closed
      }
    },
  };
}

describe("Fase 2: rate limit, block, report, auto-ban, Turnstile, admin API, and receiver filter", () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  beforeEach(async () => {
    await resetTables();
  });

  it("enforces server-side rate limits (5 msgs / 5s and 1 skip / 2s) against a modified client", async () => {
    const a = await connectClient("198.51.100.1");
    const b = await connectClient("198.51.100.2");
    const c = await connectClient("198.51.100.3");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      // Send 5 messages rapidly -> all 5 succeed
      for (let i = 0; i < 5; i++) {
        a.send({ type: "msg", iv: "AAAAAAAAAAAAAAAA", ciphertext: "BBBB" });
        expect(await b.nextMsg()).toEqual({
          type: "msg",
          iv: "AAAAAAAAAAAAAAAA",
          ciphertext: "BBBB",
        });
      }

      // 6th message within 5 seconds -> rejected with rate_limit and NOT relayed
      a.send({ type: "msg", iv: "AAAAAAAAAAAAAAAA", ciphertext: "CCCC" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "rate_limit" });
      await b.expectNoMsg(120);

      // C enters queue so A immediately re-matches on first skip
      c.send({ type: "find" });
      expect(await c.nextMsg()).toEqual({ type: "waiting" });

      // First skip succeeds
      a.send({ type: "skip" });
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await c.nextMsg()).type).toBe("matched");

      // Immediate 2nd skip (< 2s) -> rejected with rate_limit, C stays matched
      a.send({ type: "skip" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "rate_limit" });
      await c.expectNoMsg(120);
    } finally {
      a.close();
      b.close();
      c.close();
    }
  });

  it("block disconnects chat and prevents re-matching for the entire session", async () => {
    const a = await connectClient("198.51.100.11");
    const b = await connectClient("198.51.100.12");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      // A blocks B -> B receives partner_left
      a.send({ type: "block" });
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });

      // Both try to find again -> must NEVER be matched together during this session
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      b.send({ type: "find" });
      expect(await b.nextMsg()).toEqual({ type: "waiting" });
      await a.expectNoMsg(120);
    } finally {
      a.close();
      b.close();
    }
  });

  it("report disconnects chat, stores evidence only when opted in, and 3 unique reporters auto-ban target", async () => {
    const targetIp = "198.51.100.99";
    const target = await connectClient(targetIp);
    const r1 = await connectClient("198.51.100.21");
    const r2 = await connectClient("198.51.100.22");
    const r3 = await connectClient("198.51.100.23");

    try {
      // Reporter 1 matches target and reports WITHOUT evidence
      target.send({ type: "find" });
      expect(await target.nextMsg()).toEqual({ type: "waiting" });
      r1.send({ type: "find" });
      expect((await target.nextMsg()).type).toBe("matched");
      expect((await r1.nextMsg()).type).toBe("matched");

      r1.send({ type: "report", reason: "spam" });
      expect(await target.nextMsg()).toEqual({ type: "partner_left" });

      // Reporter 2 matches target and reports WITH evidence
      target.send({ type: "find" });
      expect(await target.nextMsg()).toEqual({ type: "waiting" });
      r2.send({ type: "find" });
      expect((await target.nextMsg()).type).toBe("matched");
      expect((await r2.nextMsg()).type).toBe("matched");

      r2.send({
        type: "report",
        reason: "harassment",
        evidence: [{ from: "partner", text: "abusive message" }],
      });
      expect(await target.nextMsg()).toEqual({ type: "partner_left" });

      // After 2 reporters, target is NOT yet banned
      const targetHash = await hashIp(targetIp, "dev-local-ip-hash-secret");
      expect(await getActiveBan(env.DB, targetHash)).toBeNull();

      // Reporter 3 matches target and reports -> 3rd unique reporter triggers 24h ban & kicks target!
      target.send({ type: "find" });
      expect(await target.nextMsg()).toEqual({ type: "waiting" });
      r3.send({ type: "find" });
      expect((await target.nextMsg()).type).toBe("matched");
      expect((await r3.nextMsg()).type).toBe("matched");

      r3.send({ type: "report", reason: "underage" });
      expect(await target.nextMsg()).toEqual({ type: "partner_left" });
      expect(await target.nextMsg()).toEqual({ type: "error", code: "banned" });

      // Verify D1 report rows: first has NULL evidence, second has JSON evidence
      const rows = await env.DB.prepare(
        "SELECT reason, evidence FROM reports ORDER BY id ASC",
      ).all<{ reason: string; evidence: string | null }>();
      expect(rows.results).toHaveLength(3);
      expect(rows.results[0]?.evidence).toBeNull();
      expect(rows.results[1]?.evidence).toContain("abusive message");

      // Modified/reconnecting client from banned IP is blocked at /ws handshake with 403
      const blockedRes = await connectRaw(targetIp);
      expect(blockedRes.status).toBe(403);
      const blockedBody = (await blockedRes.json()) as { error: string };
      expect(blockedBody.error).toBe("banned");
    } finally {
      target.close();
      r1.close();
      r2.close();
      r3.close();
    }
  });

  it("escalates repeat offenses from 24 hours to 7 days and cleans up reports older than 30 days", async () => {
    const baseNow = 1_800_000_000_000;
    const targetHash = await hashIp("198.51.100.77", "test-secret");

    // 3 reports from the SAME reporter must NOT trigger a ban
    for (let i = 0; i < 3; i++) {
      const res = await recordReportAndMaybeBan(env.DB, {
        reporterHash: "same-reporter-hash",
        targetHash,
        reason: "spam",
        nowMs: baseNow + i * 1000,
      });
      expect(res.banned).toBe(false);
    }

    // 2 more DISTINCT reporters -> total 3 unique reporters -> 24-hour ban (strike 1)
    const r2 = await recordReportAndMaybeBan(env.DB, {
      reporterHash: "reporter-2",
      targetHash,
      reason: "harassment",
      nowMs: baseNow + 5000,
    });
    expect(r2.banned).toBe(false);

    const r3 = await recordReportAndMaybeBan(env.DB, {
      reporterHash: "reporter-3",
      targetHash,
      reason: "harassment",
      nowMs: baseNow + 10_000,
    });
    expect(r3.banned).toBe(true);
    expect(r3.strikeCount).toBe(1);
    expect(r3.expiresAt).toBe(baseNow + 10_000 + FIRST_BAN_DURATION_MS);

    // After 24h ban expires, 3 unique reporters again -> 7-day repeat ban (strike 2)
    const afterExpiry = baseNow + FIRST_BAN_DURATION_MS + 60_000;
    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "reporter-4",
      targetHash,
      reason: "sexual",
      nowMs: afterExpiry,
    });
    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "reporter-5",
      targetHash,
      reason: "sexual",
      nowMs: afterExpiry + 1000,
    });
    const repeat = await recordReportAndMaybeBan(env.DB, {
      reporterHash: "reporter-6",
      targetHash,
      reason: "sexual",
      nowMs: afterExpiry + 2000,
    });
    expect(repeat.banned).toBe(true);
    expect(repeat.strikeCount).toBe(2);
    expect(repeat.expiresAt).toBe(afterExpiry + 2000 + REPEAT_BAN_DURATION_MS);

    // Cron cleanup removes reports older than 30 days and keeps newer ones
    const nowPlus32Days = baseNow + 32 * MS_PER_DAY;
    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "recent-reporter",
      targetHash: "other-target",
      reason: "other",
      nowMs: nowPlus32Days - 2 * MS_PER_DAY,
    });

    const deletedCount = await cleanupOldReports(env.DB, nowPlus32Days);
    expect(deletedCount).toBe(8);

    const remaining = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM reports").first<{
      cnt: number;
    }>();
    expect(Number(remaining?.cnt)).toBe(1);
  });

  it("verifies Turnstile server-side and blocks invalid/missing tokens when TURNSTILE_SECRET is set", async () => {
    const okFetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    expect(
      await verifyTurnstile("valid-token", "203.0.113.5", "secret-key", okFetch as unknown as typeof fetch),
    ).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);

    const failFetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }), {
        status: 200,
      }),
    );
    expect(
      await verifyTurnstile("bad-token", "203.0.113.5", "secret-key", failFetch as unknown as typeof fetch),
    ).toBe(false);
    expect(
      await verifyTurnstile(null, "203.0.113.5", "secret-key", okFetch as unknown as typeof fetch),
    ).toBe(false);

    // Worker /ws rejects missing token when TURNSTILE_SECRET is configured
    const envWithTurnstile = { ...env, TURNSTILE_SECRET: "1x0000000000000000000000000000000AA" };
    const missingTokenReq = new Request("https://chat-acak.test/ws", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://chat-acak.test",
        "CF-Connecting-IP": "203.0.113.50",
      },
    });
    const res = await worker.fetch(missingTokenReq, envWithTurnstile, {} as ExecutionContext);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "turnstile_failed" });
  });

  it("protects GET /api/admin/reports and DELETE /api/admin/bans/:ipHash with Bearer ADMIN_TOKEN", async () => {
    const adminEnv = { ...env, ADMIN_TOKEN: "super-secret-admin-token" };
    const targetHash = await hashIp("198.51.100.88", "dev-local-ip-hash-secret");

    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "rep-1",
      targetHash,
      reason: "spam",
      nowMs: Date.now() - 2000,
    });
    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "rep-2",
      targetHash,
      reason: "underage",
      evidence: [{ from: "partner", text: "age check" }],
      nowMs: Date.now() - 1000,
    });
    await recordReportAndMaybeBan(env.DB, {
      reporterHash: "rep-3",
      targetHash,
      reason: "harassment",
      nowMs: Date.now(),
    });

    // Missing/wrong Bearer token -> 401
    const unauth = await worker.fetch(
      new Request("https://chat-acak.test/api/admin/reports"),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(unauth.status).toBe(401);

    const wrongToken = await worker.fetch(
      new Request("https://chat-acak.test/api/admin/reports", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(wrongToken.status).toBe(401);

    // Valid Bearer token -> returns reports with underage prioritized first
    const reportsRes = await worker.fetch(
      new Request("https://chat-acak.test/api/admin/reports", {
        headers: { Authorization: "Bearer super-secret-admin-token" },
      }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(reportsRes.status).toBe(200);
    const reportsBody = (await reportsRes.json()) as {
      reports: Array<{ reason: string; targetHash: string }>;
    };
    expect(reportsBody.reports).toHaveLength(3);
    expect(reportsBody.reports[0]?.reason).toBe("underage");

    // DELETE ban requires Bearer token & valid 64-hex hash
    const unauthDel = await worker.fetch(
      new Request(`https://chat-acak.test/api/admin/bans/${targetHash}`, { method: "DELETE" }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(unauthDel.status).toBe(401);

    const badHashDel = await worker.fetch(
      new Request("https://chat-acak.test/api/admin/bans/not-a-hash", {
        method: "DELETE",
        headers: { Authorization: "Bearer super-secret-admin-token" },
      }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(badHashDel.status).toBe(400);

    // Valid DELETE unbans the target
    const delRes = await worker.fetch(
      new Request(`https://chat-acak.test/api/admin/bans/${targetHash}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer super-secret-admin-token" },
      }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true, ipHash: targetHash });
    expect(await getActiveBan(env.DB, targetHash)).toBeNull();

    // Deleting again returns 404
    const delAgain = await worker.fetch(
      new Request(`https://chat-acak.test/api/admin/bans/${targetHash}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer super-secret-admin-token" },
      }),
      adminEnv,
      {} as ExecutionContext,
    );
    expect(delAgain.status).toBe(404);
  });

  it("filters links and profanity in the receiver browser without mangling normal words", () => {
    expect(filterIncomingText("Cek https://evil.example/phish sekarang!", "id")).toBe(
      "Cek [link disembunyikan] sekarang!",
    );
    expect(filterIncomingText("Visit www.spam.com or bit.ly/abc123", "en")).toBe(
      "Visit [link removed] or [link removed]",
    );
    expect(filterIncomingText("Dasar goblok dan fuck kamu", "id")).toBe(
      "Dasar ****** dan **** kamu",
    );
    // Avoid false positives on substrings (Scunthorpe check)
    expect(filterIncomingText("Classic class discussion about assignment", "en")).toBe(
      "Classic class discussion about assignment",
    );
  });
});
