import { DurableObject } from "cloudflare:workers";
import {
  RECENT_PARTNERS_LIMIT,
  parseClientMsg,
  type ClientMsg,
  type ConnAttachment,
  type ServerMsg,
} from "../shared/protocol";
import type { Env } from "./index";
import { recordReportAndMaybeBan } from "./moderation";

export const INTERNAL_IP_HASH_HEADER = "X-Chat-Ip-Hash";
export const INTERNAL_COUNTRY_HEADER = "X-Chat-Country";

export const MSG_RATE_LIMIT_COUNT = 5;
export const MSG_RATE_WINDOW_MS = 5000;
export const TYPING_RATE_LIMIT_COUNT = 10;
export const TYPING_RATE_WINDOW_MS = 5000;
export const SKIP_COOLDOWN_MS = 2000;
export const ONLINE_BROADCAST_INTERVAL_MS = 10_000;
export const MAX_CONNECTIONS_PER_IP = 3;
export const MAX_VIOLATIONS_PER_SESSION = 15;
const MAX_BLOCKED_PER_SESSION = 100;

interface WaitingCandidate {
  ws: WebSocket;
  att: ConnAttachment;
}

interface OnlineMetaState {
  lastBroadcastAt: number;
  lastBroadcastCount: number;
}

function recordRecentPartner(recent: readonly string[], partnerId: string): string[] {
  const filtered = recent.filter((id) => id !== partnerId);
  filtered.push(partnerId);
  return filtered.slice(-RECENT_PARTNERS_LIMIT);
}

function recordBlockedId(blocked: readonly string[], targetId: string): string[] {
  if (blocked.includes(targetId)) {
    return [...blocked];
  }
  const next = [...blocked, targetId];
  return next.slice(-MAX_BLOCKED_PER_SESSION);
}

function safeCloseCode(code: number): number {
  if (code === 1000 || (code >= 3000 && code <= 4999)) {
    return code;
  }
  return 1000;
}

export class ChatHub extends DurableObject<Env> {
  private metaTableReady = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  override async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected Upgrade: websocket", { status: 426 });
    }

    const ipHash = request.headers.get(INTERNAL_IP_HASH_HEADER) ?? "";
    const rawCountry = request.headers.get(INTERNAL_COUNTRY_HEADER);
    const country = rawCountry && rawCountry.length === 2 ? rawCountry : null;

    if (ipHash.length > 0) {
      let sameIpCount = 0;
      for (const existing of this.ctx.getWebSockets()) {
        const existingAtt = this.getAttachment(existing);
        if (existingAtt && existingAtt.ipHash === ipHash) {
          sameIpCount += 1;
        }
      }
      if (sameIpCount >= MAX_CONNECTIONS_PER_IP) {
        return new Response(JSON.stringify({ error: "too_many_connections" }), {
          status: 429,
          headers: { "Content-Type": "application/json; charset=utf-8" },
        });
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const id = crypto.randomUUID();
    const attachment: ConnAttachment = {
      id,
      ipHash,
      country,
      state: "idle",
      partnerId: null,
      blocked: [],
      recentPartners: [],
      rate: {
        msgTimestamps: [],
        lastSkipAt: 0,
        typingTimestamps: [],
        keySentInMatch: false,
        violations: 0,
      },
      waitingSince: null,
    };

    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment(attachment);

    // Send immediate initial count to the joining socket, and broadcast to others at most every 10s.
    const count = this.ctx.getWebSockets().length;
    this.sendJson(server, { type: "online", count });
    await this.maybeBroadcastOnline(Date.now(), server);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = this.getAttachment(ws);
    if (!att) {
      this.sendJson(ws, { type: "error", code: "bad_request" });
      return;
    }

    const parsed = parseClientMsg(message);
    if (!parsed) {
      this.recordViolation(ws, att, "bad_request");
      return;
    }

    await this.handleMessage(ws, att, parsed);
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    this.handleDisconnect(ws);
    try {
      ws.close(safeCloseCode(code), reason);
    } catch {
      // Socket may already be closed
    }
    await this.maybeBroadcastOnline(Date.now(), undefined, ws);
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.handleDisconnect(ws);
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Socket may already be closed
    }
    await this.maybeBroadcastOnline(Date.now(), undefined, ws);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const sockets = this.ctx.getWebSockets();
    const count = sockets.length;

    if (count === 0) {
      this.saveOnlineMeta({ lastBroadcastAt: now, lastBroadcastCount: 0 });
      return;
    }

    const meta = this.loadOnlineMeta();
    if (count === meta.lastBroadcastCount) {
      return;
    }

    this.saveOnlineMeta({ lastBroadcastAt: now, lastBroadcastCount: count });
    for (const socket of sockets) {
      this.sendJson(socket, { type: "online", count });
    }
  }

  private async maybeBroadcastOnline(
    now: number,
    alreadySentTo?: WebSocket,
    closingWs?: WebSocket,
  ): Promise<void> {
    const sockets = this.ctx.getWebSockets().filter((s) => s !== closingWs);
    const count = sockets.length;

    if (count === 0) {
      this.saveOnlineMeta({ lastBroadcastAt: now, lastBroadcastCount: 0 });
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const meta = this.loadOnlineMeta();
    if (count === meta.lastBroadcastCount) {
      return;
    }

    const recipients = alreadySentTo
      ? sockets.filter((socket) => socket !== alreadySentTo)
      : sockets;

    if (recipients.length === 0) {
      this.saveOnlineMeta({ lastBroadcastAt: now, lastBroadcastCount: count });
      await this.ctx.storage.deleteAlarm();
      return;
    }

    const elapsed = now - meta.lastBroadcastAt;
    if (elapsed >= ONLINE_BROADCAST_INTERVAL_MS) {
      this.saveOnlineMeta({ lastBroadcastAt: now, lastBroadcastCount: count });
      for (const socket of recipients) {
        this.sendJson(socket, { type: "online", count });
      }
      return;
    }

    // Coalesce pending count changes into a single one-shot alarm without preventing hibernation.
    const existingAlarm = await this.ctx.storage.getAlarm();
    if (existingAlarm === null) {
      await this.ctx.storage.setAlarm(meta.lastBroadcastAt + ONLINE_BROADCAST_INTERVAL_MS);
    }
  }

  private ensureMetaTable(): void {
    if (this.metaTableReady) {
      return;
    }
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS _hub_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)",
    );
    this.metaTableReady = true;
  }

  private loadOnlineMeta(): OnlineMetaState {
    this.ensureMetaTable();
    const rows = this.ctx.storage.sql
      .exec<{ k: string; v: number }>(
        "SELECT k, v FROM _hub_meta WHERE k IN ('last_online_at', 'last_online_count')",
      )
      .toArray();
    let lastBroadcastAt = 0;
    let lastBroadcastCount = -1;
    for (const row of rows) {
      if (row.k === "last_online_at") {
        lastBroadcastAt = Number(row.v);
      } else if (row.k === "last_online_count") {
        lastBroadcastCount = Number(row.v);
      }
    }
    return { lastBroadcastAt, lastBroadcastCount };
  }

  private saveOnlineMeta(state: OnlineMetaState): void {
    this.ensureMetaTable();
    this.ctx.storage.sql.exec(
      "INSERT INTO _hub_meta (k, v) VALUES ('last_online_at', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      state.lastBroadcastAt,
    );
    this.ctx.storage.sql.exec(
      "INSERT INTO _hub_meta (k, v) VALUES ('last_online_count', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      state.lastBroadcastCount,
    );
  }

  private async handleMessage(ws: WebSocket, att: ConnAttachment, msg: ClientMsg): Promise<void> {
    const now = Date.now();

    switch (msg.type) {
      case "find": {
        if (att.state !== "idle") {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        this.tryMatch(ws, att);
        return;
      }

      case "skip": {
        if (att.state !== "matched") {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        if (att.rate.lastSkipAt > 0 && now - att.rate.lastSkipAt < SKIP_COOLDOWN_MS) {
          this.recordViolation(ws, att, "rate_limit");
          return;
        }
        att.rate.lastSkipAt = now;
        this.detachPartner(att, true);
        att.state = "idle";
        att.partnerId = null;
        att.waitingSince = null;
        att.rate.keySentInMatch = false;
        this.saveAttachment(ws, att);
        this.tryMatch(ws, att);
        return;
      }

      case "key": {
        if (att.state !== "matched" || !att.partnerId) {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        if (att.rate.keySentInMatch) {
          this.recordViolation(ws, att, "rate_limit");
          return;
        }
        att.rate.keySentInMatch = true;
        this.saveAttachment(ws, att);
        this.relayToPartner(ws, att, { type: "key", publicKey: msg.publicKey });
        return;
      }

      case "msg": {
        if (att.state !== "matched" || !att.partnerId) {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        const windowStart = now - MSG_RATE_WINDOW_MS;
        const recent = att.rate.msgTimestamps.filter((ts) => ts > windowStart);
        if (recent.length >= MSG_RATE_LIMIT_COUNT) {
          att.rate.msgTimestamps = recent;
          this.recordViolation(ws, att, "rate_limit");
          return;
        }
        recent.push(now);
        att.rate.msgTimestamps = recent;
        this.saveAttachment(ws, att);

        this.relayToPartner(ws, att, {
          type: "msg",
          iv: msg.iv,
          ciphertext: msg.ciphertext,
        });
        return;
      }

      case "typing": {
        if (att.state !== "matched" || !att.partnerId) {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        const typingWindowStart = now - TYPING_RATE_WINDOW_MS;
        const recentTyping = (att.rate.typingTimestamps ?? []).filter(
          (ts) => ts > typingWindowStart,
        );
        if (recentTyping.length >= TYPING_RATE_LIMIT_COUNT) {
          att.rate.typingTimestamps = recentTyping;
          this.recordViolation(ws, att, "rate_limit");
          return;
        }
        recentTyping.push(now);
        att.rate.typingTimestamps = recentTyping;
        this.saveAttachment(ws, att);
        this.relayToPartner(ws, att, { type: "typing", active: msg.active });
        return;
      }

      case "block": {
        if (att.state !== "matched" || !att.partnerId) {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        const blockedPartnerId = att.partnerId;
        this.detachPartner(att, true);
        att.blocked = recordBlockedId(att.blocked, blockedPartnerId);
        att.state = "idle";
        att.partnerId = null;
        att.waitingSince = null;
        att.rate.keySentInMatch = false;
        this.saveAttachment(ws, att);
        return;
      }

      case "report": {
        if (att.state !== "matched" || !att.partnerId) {
          this.recordViolation(ws, att, "bad_request");
          return;
        }
        const partnerId = att.partnerId;
        const partnerWs = this.findSocketById(partnerId);
        const partnerAtt = partnerWs ? this.getAttachment(partnerWs) : null;
        const targetHash = partnerAtt?.ipHash ?? "";

        this.detachPartner(att, true);
        att.blocked = recordBlockedId(att.blocked, partnerId);
        att.state = "idle";
        att.partnerId = null;
        att.waitingSince = null;
        att.rate.keySentInMatch = false;
        this.saveAttachment(ws, att);

        if (targetHash && att.ipHash && targetHash !== att.ipHash) {
          const result = await recordReportAndMaybeBan(this.env.DB, {
            reporterHash: att.ipHash,
            targetHash,
            reason: msg.reason,
            evidence: msg.evidence,
            nowMs: now,
          });
          if (result.banned) {
            this.kickBannedIpHash(targetHash);
          }
        }
        return;
      }
    }
  }

  private recordViolation(ws: WebSocket, att: ConnAttachment, code: "bad_request" | "rate_limit"): void {
    const nextCount = (att.rate.violations ?? 0) + 1;
    att.rate.violations = nextCount;
    this.saveAttachment(ws, att);
    this.sendJson(ws, { type: "error", code });

    if (nextCount >= MAX_VIOLATIONS_PER_SESSION) {
      if (att.state === "matched" && att.partnerId) {
        this.detachPartner(att, true);
      }
      att.state = "idle";
      att.partnerId = null;
      att.waitingSince = null;
      try {
        this.saveAttachment(ws, att);
      } catch {
        // Ignore
      }
      try {
        ws.close(1008, "policy_violation");
      } catch {
        // Already closed
      }
    }
  }

  private kickBannedIpHash(targetIpHash: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      const sockAtt = this.getAttachment(socket);
      if (!sockAtt || sockAtt.ipHash !== targetIpHash) {
        continue;
      }
      if (sockAtt.state === "matched" && sockAtt.partnerId) {
        this.detachPartner(sockAtt, true);
      }
      sockAtt.state = "idle";
      sockAtt.partnerId = null;
      sockAtt.waitingSince = null;
      try {
        this.saveAttachment(socket, sockAtt);
      } catch {
        // Ignore attachment save errors on closing sockets
      }
      this.sendJson(socket, { type: "error", code: "banned" });
      try {
        socket.close(4003, "banned");
      } catch {
        // Already closed
      }
    }
  }

  private tryMatch(ws: WebSocket, att: ConnAttachment): void {
    const waitingQueue = this.rebuildWaitingQueue(att.id);
    const match = waitingQueue.find((candidate) => this.canPair(att, candidate.att));

    if (!match) {
      att.state = "waiting";
      att.partnerId = null;
      att.waitingSince = Date.now();
      this.saveAttachment(ws, att);
      this.sendJson(ws, { type: "waiting" });
      return;
    }

    const otherWs = match.ws;
    const otherAtt = match.att;

    att.state = "matched";
    att.partnerId = otherAtt.id;
    att.waitingSince = null;
    att.rate.keySentInMatch = false;
    att.recentPartners = recordRecentPartner(att.recentPartners, otherAtt.id);

    otherAtt.state = "matched";
    otherAtt.partnerId = att.id;
    otherAtt.waitingSince = null;
    otherAtt.rate.keySentInMatch = false;
    otherAtt.recentPartners = recordRecentPartner(otherAtt.recentPartners, att.id);

    this.saveAttachment(ws, att);
    this.saveAttachment(otherWs, otherAtt);

    this.sendJson(ws, { type: "matched", country: otherAtt.country });
    this.sendJson(otherWs, { type: "matched", country: att.country });
  }

  private rebuildWaitingQueue(excludeId: string): WaitingCandidate[] {
    const candidates: WaitingCandidate[] = [];
    for (const socket of this.ctx.getWebSockets()) {
      const candidateAtt = this.getAttachment(socket);
      if (!candidateAtt) {
        continue;
      }
      if (candidateAtt.id === excludeId || candidateAtt.state !== "waiting") {
        continue;
      }
      candidates.push({ ws: socket, att: candidateAtt });
    }
    candidates.sort((a, b) => (a.att.waitingSince ?? 0) - (b.att.waitingSince ?? 0));
    return candidates;
  }

  private canPair(a: ConnAttachment, b: ConnAttachment): boolean {
    if (a.id === b.id) {
      return false;
    }
    if (a.blocked.includes(b.id) || b.blocked.includes(a.id)) {
      return false;
    }
    if (a.recentPartners.includes(b.id) || b.recentPartners.includes(a.id)) {
      return false;
    }
    return true;
  }

  private relayToPartner(ws: WebSocket, att: ConnAttachment, payload: ServerMsg): void {
    if (!att.partnerId) {
      return;
    }
    const partnerWs = this.findSocketById(att.partnerId);
    const partnerAtt = partnerWs ? this.getAttachment(partnerWs) : null;

    if (!partnerWs || !partnerAtt || partnerAtt.state !== "matched" || partnerAtt.partnerId !== att.id) {
      att.state = "idle";
      att.partnerId = null;
      att.waitingSince = null;
      this.saveAttachment(ws, att);
      this.sendJson(ws, { type: "partner_left" });
      return;
    }

    this.sendJson(partnerWs, payload);
  }

  private detachPartner(att: ConnAttachment, notifyPartner: boolean): void {
    if (!att.partnerId) {
      return;
    }
    const partnerWs = this.findSocketById(att.partnerId);
    if (!partnerWs) {
      return;
    }
    const partnerAtt = this.getAttachment(partnerWs);
    if (!partnerAtt || partnerAtt.partnerId !== att.id) {
      return;
    }

    partnerAtt.state = "idle";
    partnerAtt.partnerId = null;
    partnerAtt.waitingSince = null;
    this.saveAttachment(partnerWs, partnerAtt);

    if (notifyPartner) {
      this.sendJson(partnerWs, { type: "partner_left" });
    }
  }

  private handleDisconnect(ws: WebSocket): void {
    const att = this.getAttachment(ws);
    if (!att) {
      return;
    }
    if (att.state === "matched" && att.partnerId) {
      this.detachPartner(att, true);
    }
    att.state = "idle";
    att.partnerId = null;
    att.waitingSince = null;
    try {
      this.saveAttachment(ws, att);
    } catch {
      // Socket may already be torn down
    }
  }

  private findSocketById(id: string): WebSocket | null {
    const sockets = this.ctx.getWebSockets(id);
    return sockets[0] ?? null;
  }

  private getAttachment(ws: WebSocket): ConnAttachment | null {
    const raw = ws.deserializeAttachment() as ConnAttachment | null;
    return raw ?? null;
  }

  private saveAttachment(ws: WebSocket, att: ConnAttachment): void {
    ws.serializeAttachment(att);
  }

  private sendJson(ws: WebSocket, msg: ServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Ignore send errors on closed sockets
    }
  }
}
