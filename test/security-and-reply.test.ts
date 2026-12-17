import { SELF, env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { E2EESession } from "../src/client/crypto";
import {
  MAX_REPLY_TEXT_CHARS,
  decodeChatEnvelope,
  encodeChatEnvelope,
  type ChatEnvelope,
  type ClientMsg,
  type ServerMsg,
} from "../src/shared/protocol";
import worker from "../src/worker/index";
import {
  isLikelyBotRequest,
  verifyTurnstile,
} from "../src/worker/moderation";

interface TestClient {
  ws: WebSocket;
  send: (msg: ClientMsg) => void;
  nextMsg: (timeoutMs?: number) => Promise<ServerMsg>;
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

async function connectClient(ip: string, extraHeaders: Record<string, string> = {}): Promise<Response> {
  return SELF.fetch("https://chat-acak.test/ws", {
    headers: {
      Upgrade: "websocket",
      Origin: "https://chat-acak.test",
      "CF-Connecting-IP": ip,
      ...extraHeaders,
    },
  });
}

function wrapWs(ws: WebSocket): TestClient {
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
    close() {
      try {
        ws.close(1000, "done");
      } catch {
        // Already closed
      }
    },
  };
}

describe("Reply feature & Security / Anti-Bot hardening", () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  it("encodes, encrypts, and decodes E2EE reply messages cleanly without leaking text on wire", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();
    const aPub = await alice.initSession();
    const bPub = await bob.initSession();
    await alice.derivePeerKey(bPub);
    await bob.derivePeerKey(aPub);

    const replyEnvelope: ChatEnvelope = {
      k: "text",
      id: "msg-002",
      text: "Setuju banget!",
      replyTo: {
        id: "msg-001",
        from: "partner",
        text: "Kopi susu gula aren enak banget",
      },
    };

    const encrypted = await alice.encrypt(encodeChatEnvelope(replyEnvelope));
    expect(encrypted.ciphertext).not.toContain("Kopi");
    expect(encrypted.ciphertext).not.toContain("Setuju");

    const decrypted = decodeChatEnvelope(await bob.decrypt(encrypted.iv, encrypted.ciphertext));
    expect(decrypted).toEqual(replyEnvelope);

    // Truncates oversized reply preview text safely
    const longReply = decodeChatEnvelope(
      JSON.stringify({
        k: "text",
        id: "m3",
        text: "ok",
        replyTo: { id: "m1", from: "me", text: "a".repeat(300) },
      }),
    );
    expect(longReply.k).toBe("text");
    if (longReply.k === "text") {
      expect(longReply.replyTo?.text.length).toBe(MAX_REPLY_TEXT_CHARS);
    }

    // Invalid replyTo falls back safely to plain text
    const bad = JSON.stringify({
      k: "text",
      text: "hi",
      replyTo: { id: "m1", from: "hacker", text: "spoof" },
    });
    expect(decodeChatEnvelope(bad)).toEqual({ k: "text", text: bad });
  });

  it("blocks automated bot User-Agents, cross-site Sec-Fetch-Site, and Cloudflare bot signals", async () => {
    for (const ua of [
      "curl/8.5.0",
      "python-requests/2.31.0",
      "Mozilla/5.0 HeadlessChrome/126.0.0.0",
      "Playwright/1.45",
      "axios/1.7.0",
    ]) {
      const res = await connectClient("198.51.100.150", { "User-Agent": ua });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "bot_blocked" });
    }

    const crossSite = await connectClient("198.51.100.151", {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0",
      "Sec-Fetch-Site": "cross-site",
    });
    expect(crossSite.status).toBe(403);

    // Cloudflare cf botManagement low score / verifiedBotCategory
    const cfBotReq = new Request("https://chat-acak.test/ws", {
      headers: { Upgrade: "websocket", Origin: "https://chat-acak.test" },
    });
    Object.defineProperty(cfBotReq, "cf", { value: { botManagement: { score: 2 } } });
    expect(isLikelyBotRequest(cfBotReq)).toBe(true);

    const humanReq = new Request("https://chat-acak.test/ws", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://chat-acak.test",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
        "Sec-Fetch-Site": "same-origin",
      },
    });
    expect(isLikelyBotRequest(humanReq)).toBe(false);
  });

  it("verifies Turnstile hostname binding to prevent cross-site token replay", async () => {
    const mismatchFetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, hostname: "other-site.evil" }), { status: 200 }),
    );
    expect(
      await verifyTurnstile(
        "replayed-token",
        "203.0.113.5",
        "0x4AAAAAArealProdSecretKey",
        mismatchFetch as unknown as typeof fetch,
        "letsbefriends.fun",
      ),
    ).toBe(false);

    const matchingFetch = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, hostname: "letsbefriends.fun" }), { status: 200 }),
    );
    expect(
      await verifyTurnstile(
        "valid-token",
        "203.0.113.5",
        "0x4AAAAAArealProdSecretKey",
        matchingFetch as unknown as typeof fetch,
        "letsbefriends.fun",
      ),
    ).toBe(true);
  });

  it("caps simultaneous WebSocket connections per IP to prevent connection flooding", async () => {
    const floodIp = "198.51.100.180";
    const opened: WebSocket[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        const res = await connectClient(floodIp);
        expect(res.status).toBe(101);
        res.webSocket!.accept();
        opened.push(res.webSocket!);
      }

      // 4th simultaneous connection from the same IP must be rejected with 429
      const fourth = await connectClient(floodIp);
      expect(fourth.status).toBe(429);
      expect(await fourth.json()).toEqual({ error: "too_many_connections" });
    } finally {
      for (const ws of opened) {
        try {
          ws.close(1000, "cleanup");
        } catch {
          // Ignore
        }
      }
    }
  });

  it("blocks duplicate key spam and typing floods inside ChatHub", async () => {
    const resA = await connectClient("198.51.100.191");
    const resB = await connectClient("198.51.100.192");
    const a = wrapWs(resA.webSocket!);
    const b = wrapWs(resB.webSocket!);

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      // First key succeeds, 2nd key in same match is rate-limited
      a.send({ type: "key", publicKey: "AAAA" });
      expect(await b.nextMsg()).toEqual({ type: "key", publicKey: "AAAA" });

      a.send({ type: "key", publicKey: "BBBB" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "rate_limit" });

      // Typing flood (>10 frames in 5s) triggers rate_limit
      for (let i = 0; i < 10; i++) {
        a.send({ type: "typing", active: i % 2 === 0 });
        expect(await b.nextMsg()).toEqual({ type: "typing", active: i % 2 === 0 });
      }
      a.send({ type: "typing", active: true });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "rate_limit" });
    } finally {
      a.close();
      b.close();
    }
  });

  it("attaches strict CSP and anti-clickjacking security headers on API & HTML responses", async () => {
    const res = await worker.fetch(
      new Request("https://chat-acak.test/api/config"),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("Content-Security-Policy")).toContain("challenges.cloudflare.com");
  });
});
