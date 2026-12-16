import { SELF, env, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { E2EESession } from "../src/client/crypto";
import type { ClientMsg, ConnAttachment, ServerMsg } from "../src/shared/protocol";
import { ChatHub } from "../src/worker/chat-hub";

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

async function clearSkipCooldowns(): Promise<void> {
  const hubId = env.HUB.idFromName("global");
  const stub = env.HUB.get(hubId);
  await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
    for (const socket of state.getWebSockets()) {
      const att = socket.deserializeAttachment() as ConnAttachment | null;
      if (att) {
        att.rate.lastSkipAt = 0;
        socket.serializeAttachment(att);
      }
    }
  });
}

interface TestClient {
  ws: WebSocket;
  send: (msg: ClientMsg) => void;
  sendRaw: (raw: string) => void;
  nextMsg: (timeoutMs?: number) => Promise<ServerMsg>;
  expectNoMsg: (waitMs?: number) => Promise<void>;
  close: () => void;
}

async function connectClient(ip = "203.0.113.10"): Promise<TestClient> {
  const res = await SELF.fetch("https://chat-acak.test/ws", {
    headers: {
      Upgrade: "websocket",
      Origin: "https://chat-acak.test",
      "CF-Connecting-IP": ip,
    },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) {
    throw new Error("Expected WebSocket in 101 response");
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
    sendRaw(raw: string) {
      ws.send(raw);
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
          reject(new Error(`Timed out waiting for WebSocket message (${timeoutMs}ms)`));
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
        return Promise.reject(new Error(`Unexpected message already queued: ${JSON.stringify(queue[0])}`));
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
          reject(new Error(`Unexpected message received: ${JSON.stringify(msg)}`));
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

describe("Worker HTTP /ws validation & ChatHub Fase 1", () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  it("rejects non-WebSocket and cross-origin /ws requests", async () => {
    const noUpgrade = await SELF.fetch("https://chat-acak.test/ws", {
      headers: { Origin: "https://chat-acak.test" },
    });
    expect(noUpgrade.status).toBe(426);

    const badOrigin = await SELF.fetch("https://chat-acak.test/ws", {
      headers: {
        Upgrade: "websocket",
        Origin: "https://evil.example",
      },
    });
    expect(badOrigin.status).toBe(403);

    const noOrigin = await SELF.fetch("https://chat-acak.test/ws", {
      headers: {
        Upgrade: "websocket",
      },
    });
    expect(noOrigin.status).toBe(403);
  });

  it("pairs two waiting users immediately and relays E2EE key, encrypted msg, and typing", async () => {
    const a = await connectClient("203.0.113.1");
    const b = await connectClient("203.0.113.2");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      b.send({ type: "find" });
      const [matchA, matchB] = await Promise.all([a.nextMsg(), b.nextMsg()]);
      expect(matchA.type).toBe("matched");
      expect(matchB.type).toBe("matched");

      // Perform real E2EE handshake over the ChatHub WebSocket
      const cryptoA = new E2EESession();
      const cryptoB = new E2EESession();
      const pubA = await cryptoA.initSession();
      const pubB = await cryptoB.initSession();

      a.send({ type: "key", publicKey: pubA });
      b.send({ type: "key", publicKey: pubB });

      const keyForB = await b.nextMsg();
      const keyForA = await a.nextMsg();
      expect(keyForB).toEqual({ type: "key", publicKey: pubA });
      expect(keyForA).toEqual({ type: "key", publicKey: pubB });

      await cryptoA.derivePeerKey(pubB);
      await cryptoB.derivePeerKey(pubA);

      // Typing indicator relay
      a.send({ type: "typing", active: true });
      expect(await b.nextMsg()).toEqual({ type: "typing", active: true });
      a.send({ type: "typing", active: false });
      expect(await b.nextMsg()).toEqual({ type: "typing", active: false });

      // Encrypted message relay — verify wire payload has no plaintext
      const plaintext = "Rahasia penting tidak boleh terbaca di server!";
      const enc = await cryptoA.encrypt(plaintext);
      const wireFrame = JSON.stringify({ type: "msg", iv: enc.iv, ciphertext: enc.ciphertext });
      expect(wireFrame).not.toContain("Rahasia");
      expect(wireFrame).not.toContain("server");

      a.send({ type: "msg", iv: enc.iv, ciphertext: enc.ciphertext });
      const received = await b.nextMsg();
      expect(received).toEqual({ type: "msg", iv: enc.iv, ciphertext: enc.ciphertext });
      if (received.type === "msg") {
        expect(await cryptoB.decrypt(received.iv, received.ciphertext)).toBe(plaintext);
      }
    } finally {
      a.close();
      b.close();
    }
  });

  it("handles skip: skipper re-enters queue and partner receives partner_left and can find again", async () => {
    const a = await connectClient("203.0.113.11");
    const b = await connectClient("203.0.113.12");
    const c = await connectClient("203.0.113.13");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      // A skips B -> A re-enters queue (waiting), B gets partner_left
      a.send({ type: "skip" });
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      // Now C clicks find -> matches with waiting A immediately!
      c.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await c.nextMsg()).type).toBe("matched");

      // B can now click "Cari lagi" (find) and enter waiting state
      b.send({ type: "find" });
      expect(await b.nextMsg()).toEqual({ type: "waiting" });
    } finally {
      a.close();
      b.close();
      c.close();
    }
  });

  it("avoids re-matching with the last 3 partners, then allows matching after 3 other partners", async () => {
    const a = await connectClient("203.0.113.20");
    const b = await connectClient("203.0.113.21");
    const c = await connectClient("203.0.113.22");
    const d = await connectClient("203.0.113.23");
    const e = await connectClient("203.0.113.24");

    try {
      // 1. A pairs with B
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      // A skips B -> A is waiting; B tries find -> must NOT re-match A!
      a.send({ type: "skip" });
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      b.send({ type: "find" });
      expect(await b.nextMsg()).toEqual({ type: "waiting" });

      // 2. C enters -> matches A (FIFO: A waited before B, and C hasn't met A)
      c.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await c.nextMsg()).type).toBe("matched");
      // Reset skip cooldown for fast deterministic matchmaking-history verification
      await clearSkipCooldowns();
      // A skips C -> A waits again (recent for A: [B, C]; B is still waiting so B still cannot match A)
      a.send({ type: "skip" });
      expect(await c.nextMsg()).toEqual({ type: "partner_left" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      // 3. D enters -> B has been waiting longer than A, so D matches B first!
      d.send({ type: "find" });
      expect((await b.nextMsg()).type).toBe("matched");
      expect((await d.nextMsg()).type).toBe("matched");

      // D skips B -> B is idle; D enters queue and matches waiting A! (A recent: [B, C, D])
      d.send({ type: "skip" });
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await d.nextMsg()).type).toBe("matched");

      // A skips D -> A is waiting (A recent: [B, C, D])
      await clearSkipCooldowns();
      a.send({ type: "skip" });
      expect(await d.nextMsg()).toEqual({ type: "partner_left" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      // B is STILL in A's last 3 ([B, C, D]) — B tries find -> must NOT match A!
      b.send({ type: "find" });
      expect(await b.nextMsg()).toEqual({ type: "waiting" });

      // 4. E enters -> A waited before B, so E matches A! (A recent becomes [C, D, E] — B dropped out!)
      e.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await e.nextMsg()).type).toBe("matched");

      await clearSkipCooldowns();
      a.send({ type: "skip" });
      expect(await e.nextMsg()).toEqual({ type: "partner_left" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      // Now C and E match with B so B's recentPartners becomes [D, C, E] (A dropped out of B's last 3 too!)
      c.send({ type: "find" }); // B waited before A, so C matches B (B recent: [A, D, C])
      expect((await b.nextMsg()).type).toBe("matched");
      expect((await c.nextMsg()).type).toBe("matched");

      await clearSkipCooldowns();
      b.send({ type: "skip" }); // B waits (cannot match A yet; A is still in [A, D, C])
      expect(await c.nextMsg()).toEqual({ type: "partner_left" });
      expect(await b.nextMsg()).toEqual({ type: "waiting" });

      e.send({ type: "find" }); // A waited before B, but E already in A's recent [C,D,E]! So E matches B! (B recent: [D, C, E])
      expect((await b.nextMsg()).type).toBe("matched");
      expect((await e.nextMsg()).type).toBe("matched");

      // Finally B skips E -> neither A nor B has the other in their last 3 -> they immediately pair again!
      await clearSkipCooldowns();
      b.send({ type: "skip" });
      expect(await e.nextMsg()).toEqual({ type: "partner_left" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");
    } finally {
      a.close();
      b.close();
      c.close();
      d.close();
      e.close();
    }
  });

  it("notifies partner when a user closes their tab/socket", async () => {
    const a = await connectClient("203.0.113.31");
    const b = await connectClient("203.0.113.32");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      b.send({ type: "find" });
      expect((await a.nextMsg()).type).toBe("matched");
      expect((await b.nextMsg()).type).toBe("matched");

      a.close();
      expect(await b.nextMsg()).toEqual({ type: "partner_left" });
    } finally {
      a.close();
      b.close();
    }
  });

  it("validates state and schema for every incoming packet", async () => {
    const a = await connectClient("203.0.113.41");
    try {
      // Invalid JSON
      a.sendRaw("{broken");
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });

      // Cannot send msg, key, typing, or skip while idle
      a.send({ type: "skip" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });

      a.send({ type: "typing", active: true });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });

      a.send({ type: "msg", iv: "AAAAAAAAAAAAAAAA", ciphertext: "BBBB" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });

      a.send({ type: "key", publicKey: "AAAA" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });

      // Transition to waiting -> sending find again must fail
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "error", code: "bad_request" });
    } finally {
      a.close();
    }
  });

  it("reconstructs queue and matched state purely from WebSocket attachments across hibernation", async () => {
    const a = await connectClient("203.0.113.51");
    const b = await connectClient("203.0.113.52");

    try {
      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      // Simulate hibernation wake-up: instantiate a brand-new ChatHub over the same DurableObjectState
      // (zero in-memory state!) and verify attachments hold the full waiting state and pairing works.
      const hubId = env.HUB.idFromName("global");
      const stub = env.HUB.get(hubId);

      await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
        const sockets = state.getWebSockets();
        expect(sockets.length).toBe(2);

        const attachments = sockets.map((s) => s.deserializeAttachment() as ConnAttachment);
        const waitingAtt = attachments.find((att) => att.state === "waiting");
        const idleAtt = attachments.find((att) => att.state === "idle");
        expect(waitingAtt).toBeDefined();
        expect(idleAtt).toBeDefined();

        // Construct a fresh ChatHub instance simulating cold wake-up after hibernation
        const rehydratedHub = new ChatHub(state, env);
        const idleSocket = sockets.find(
          (s) => (s.deserializeAttachment() as ConnAttachment).id === idleAtt!.id,
        )!;

        // Deliver `find` from B directly into the fresh rehydrated instance
        await rehydratedHub.webSocketMessage(idleSocket, JSON.stringify({ type: "find" }));
      });

      const [matchA, matchB] = await Promise.all([a.nextMsg(), b.nextMsg()]);
      expect(matchA.type).toBe("matched");
      expect(matchB.type).toBe("matched");

      // Now verify relay also works on another fresh rehydrated instance
      await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
        const rehydratedHub = new ChatHub(state, env);
        const sockets = state.getWebSockets();
        const senderSocket = sockets[0]!;
        await rehydratedHub.webSocketMessage(
          senderSocket,
          JSON.stringify({ type: "typing", active: true }),
        );
      });

      // One of a or b receives the typing indicator
      const receivedTyping = await Promise.race([a.nextMsg(), b.nextMsg()]);
      expect(receivedTyping).toEqual({ type: "typing", active: true });
    } finally {
      a.close();
      b.close();
    }
  });
});
