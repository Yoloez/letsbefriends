import { SELF, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { countryCodeToFlag, formatPartnerCountry } from "../src/client/ui";
import type { ClientMsg, ServerMsg } from "../src/shared/protocol";
import worker from "../src/worker/index";
import type { ChatHub } from "../src/worker/chat-hub";

interface RawTestClient {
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

function wrapSocket(ws: WebSocket): RawTestClient {
  ws.accept();
  const queue: ServerMsg[] = [];
  const waiters: Array<(msg: ServerMsg) => void> = [];

  ws.addEventListener("message", (event) => {
    if (typeof event.data !== "string") {
      return;
    }
    const parsed = JSON.parse(event.data) as ServerMsg;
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

async function connectViaSelf(ip: string): Promise<RawTestClient> {
  const res = await SELF.fetch("https://chat-acak.test/ws", {
    headers: {
      Upgrade: "websocket",
      Origin: "https://chat-acak.test",
      "CF-Connecting-IP": ip,
    },
  });
  expect(res.status).toBe(101);
  return wrapSocket(res.webSocket!);
}

async function connectWithCfCountry(
  ip: string,
  cfCountry?: string,
  spoofedHeader?: string,
): Promise<RawTestClient> {
  const headers: Record<string, string> = {
    Upgrade: "websocket",
    Origin: "https://chat-acak.test",
    "CF-Connecting-IP": ip,
  };
  if (spoofedHeader) {
    headers["X-Chat-Country"] = spoofedHeader;
  }
  const req = new Request("https://chat-acak.test/ws", { headers });
  if (cfCountry !== undefined) {
    Object.defineProperty(req, "cf", { value: { country: cfCountry } });
  }
  const res = await worker.fetch(req, env, {} as ExecutionContext);
  expect(res.status).toBe(101);
  return wrapSocket(res.webSocket!);
}

describe("Fase 3: partner country and hibernation-safe online count", () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  it("formats partner country flag and localized name (ID/EN) with globe fallback when unknown", () => {
    expect(countryCodeToFlag("ID")).toBe("🇮🇩");
    expect(countryCodeToFlag("JP")).toBe("🇯🇵");
    expect(countryCodeToFlag("US")).toBe("🇺🇸");
    expect(countryCodeToFlag("XX")).toBeNull();
    expect(countryCodeToFlag("T1")).toBeNull();
    expect(countryCodeToFlag(null)).toBeNull();

    const idInfo = formatPartnerCountry("ID", "id");
    expect(idInfo.known).toBe(true);
    expect(idInfo.code).toBe("ID");
    expect(idInfo.flag).toBe("🇮🇩");
    expect(idInfo.name).toBe("Indonesia");

    const jpId = formatPartnerCountry("JP", "id");
    expect(jpId.known).toBe(true);
    expect(jpId.code).toBe("JP");
    expect(jpId.flag).toBe("🇯🇵");
    expect(jpId.name).toBe("Jepang");

    const jpEn = formatPartnerCountry("JP", "en");
    expect(jpEn.known).toBe(true);
    expect(jpEn.code).toBe("JP");
    expect(jpEn.flag).toBe("🇯🇵");
    expect(jpEn.name).toBe("Japan");

    const unknownId = formatPartnerCountry(null, "id");
    expect(unknownId).toEqual({
      known: false,
      code: null,
      flag: null,
      name: "Lokasi tidak diketahui",
    });

    const unknownEn = formatPartnerCountry("XX", "en");
    expect(unknownEn).toEqual({
      known: false,
      code: null,
      flag: null,
      name: "Unknown location",
    });
  });

  it("delivers partner country from request.cf.country and ignores spoofed client headers", async () => {
    const a = await connectWithCfCountry("198.51.100.201", "ID", "US");
    const b = await connectWithCfCountry("198.51.100.202", "JP", "GB");
    const c = await connectWithCfCountry("198.51.100.203", "XX", "DE");

    try {
      // Drain initial online messages
      expect((await a.nextMsg()).type).toBe("online");
      expect((await b.nextMsg()).type).toBe("online");
      expect((await c.nextMsg()).type).toBe("online");

      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });

      b.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "matched", country: "JP" });
      expect(await b.nextMsg()).toEqual({ type: "matched", country: "ID" });

      // Disconnect B so A can match C (unknown country "XX" -> null)
      b.close();
      expect(await a.nextMsg()).toEqual({ type: "partner_left" });

      a.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "waiting" });
      c.send({ type: "find" });
      expect(await a.nextMsg()).toEqual({ type: "matched", country: null });
      expect(await c.nextMsg()).toEqual({ type: "matched", country: "ID" });
    } finally {
      a.close();
      b.close();
      c.close();
    }
  });

  it("throttles online count broadcasts to at most once per 10 seconds without blocking hibernation", async () => {
    const hubId = env.HUB.idFromName("global");
    const stub = env.HUB.get(hubId);

    const a = await connectViaSelf("198.51.100.211");
    expect(await a.nextMsg()).toEqual({ type: "online", count: 1 });

    // After first join (count=1 broadcasted cleanly), NO alarm should be scheduled
    await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });

    // Second client joins within < 10s:
    // - B immediately gets initial count=2
    // - A is NOT immediately spammed (10s throttle!)
    // - A single one-shot coalescing alarm is scheduled
    const b = await connectViaSelf("198.51.100.212");
    expect(await b.nextMsg()).toEqual({ type: "online", count: 2 });
    await a.expectNoMsg(150);

    await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
      const alarmTime = await state.storage.getAlarm();
      expect(alarmTime).not.toBeNull();
    });

    // Triggering the one-shot alarm delivers count=2 to A and does NOT reschedule another alarm
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(await a.nextMsg()).toEqual({ type: "online", count: 2 });
    expect(await b.nextMsg()).toEqual({ type: "online", count: 2 });

    await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });

    // Clean up both clients; empty hub leaves zero alarms so DO hibernates cleanly
    a.close();
    b.close();
    await new Promise((r) => setTimeout(r, 50));

    await runInDurableObject(stub, async (_instance: ChatHub, state: DurableObjectState) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });
});
