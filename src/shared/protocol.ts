export type ReportReason = "harassment" | "sexual" | "underage" | "spam" | "other";

export interface EvidenceItem {
  from: "me" | "partner";
  text: string;
}

export type ClientMsg =
  | { type: "find" }
  | { type: "skip" }
  | { type: "block" }
  | { type: "key"; publicKey: string }
  | { type: "msg"; iv: string; ciphertext: string }
  | { type: "typing"; active: boolean }
  | {
      type: "report";
      reason: ReportReason;
      evidence?: EvidenceItem[];
    };

export type ErrorCode = "rate_limit" | "banned" | "bad_request";

export type ServerMsg =
  | { type: "waiting" }
  | { type: "partner_left" }
  | { type: "matched"; country: string | null }
  | { type: "key"; publicKey: string }
  | { type: "msg"; iv: string; ciphertext: string }
  | { type: "typing"; active: boolean }
  | { type: "online"; count: number }
  | { type: "error"; code: ErrorCode };

export type ConnState = "idle" | "waiting" | "matched";

export interface RateState {
  msgTimestamps: number[];
  lastSkipAt: number;
  typingTimestamps?: number[];
  keySentInMatch?: boolean;
  violations?: number;
}

export interface ConnAttachment {
  id: string;
  ipHash: string;
  country: string | null;
  state: ConnState;
  partnerId: string | null;
  blocked: string[];
  recentPartners: string[];
  rate: RateState;
  waitingSince: number | null;
}

export const MAX_PACKET_BYTES = 8 * 1024;
export const MAX_REPORT_PACKET_BYTES = 32 * 1024;
export const MAX_MESSAGE_CHARS = 1000;
export const MAX_EVIDENCE_ITEMS = 20;
export const RECENT_PARTNERS_LIMIT = 3;

export type ReactionId =
  | "wave"
  | "laugh"
  | "love"
  | "wow"
  | "fire"
  | "clap"
  | "sad"
  | "party";

export const REACTION_IDS: readonly ReactionId[] = [
  "wave",
  "laugh",
  "love",
  "wow",
  "fire",
  "clap",
  "sad",
  "party",
];

export type RpsChoice = "rock" | "paper" | "scissors";
export type TttMark = "X" | "O";
export type TttCell = TttMark | null;
export type GameOutcome = "me" | "partner" | "draw";

export type GameEnvelope =
  | { k: "game"; game: "ttt"; action: "start"; gameId: string }
  | { k: "game"; game: "ttt"; action: "move"; gameId: string; cell: number }
  | { k: "game"; game: "rps"; action: "start"; gameId: string }
  | { k: "game"; game: "rps"; action: "commit"; gameId: string; hash: string }
  | { k: "game"; game: "rps"; action: "reveal"; gameId: string; choice: RpsChoice; nonce: string };

export interface ReplyPreview {
  id: string;
  from: "me" | "partner";
  text: string;
}

export const MAX_REPLY_TEXT_CHARS = 120;

export type ChatEnvelope =
  | { k: "text"; text: string; id?: string; replyTo?: ReplyPreview }
  | { k: "gif"; id: ReactionId; alt: string; msgId?: string; replyTo?: ReplyPreview }
  | GameEnvelope;

const REACTION_SET: ReadonlySet<string> = new Set(REACTION_IDS);
const RPS_CHOICES: ReadonlySet<string> = new Set<RpsChoice>(["rock", "paper", "scissors"]);
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;

export const TTT_WIN_LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function evaluateTttBoard(board: readonly TttCell[]): {
  winner: TttMark | "draw" | null;
  line: readonly [number, number, number] | null;
} {
  for (const line of TTT_WIN_LINES) {
    const [a, b, c] = line;
    const mark = board[a];
    if (mark && mark === board[b] && mark === board[c]) {
      return { winner: mark, line };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { winner: "draw", line: null };
  }
  return { winner: null, line: null };
}

export function evaluateRpsRound(myChoice: RpsChoice, partnerChoice: RpsChoice): GameOutcome {
  if (myChoice === partnerChoice) {
    return "draw";
  }
  if (
    (myChoice === "rock" && partnerChoice === "scissors") ||
    (myChoice === "paper" && partnerChoice === "rock") ||
    (myChoice === "scissors" && partnerChoice === "paper")
  ) {
    return "me";
  }
  return "partner";
}

function isValidGameId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64;
}

function isValidMsgId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 36;
}

function parseReplyPreview(value: unknown): ReplyPreview | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ["id", "from", "text"])) {
    return null;
  }
  if (!isValidMsgId(value.id)) {
    return null;
  }
  if (value.from !== "me" && value.from !== "partner") {
    return null;
  }
  if (typeof value.text !== "string" || value.text.length === 0) {
    return null;
  }
  return {
    id: value.id,
    from: value.from,
    text: value.text.slice(0, MAX_REPLY_TEXT_CHARS),
  };
}

export function encodeChatEnvelope(envelope: ChatEnvelope): string {
  return JSON.stringify(envelope);
}

export function decodeChatEnvelope(plaintext: string): ChatEnvelope {
  if (!plaintext.startsWith("{")) {
    return { k: "text", text: plaintext };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return { k: "text", text: plaintext };
  }

  if (!isRecord(parsed) || typeof parsed.k !== "string") {
    return { k: "text", text: plaintext };
  }

  if (
    parsed.k === "text" &&
    hasOnlyKeys(parsed, ["k", "text", "id", "replyTo"]) &&
    typeof parsed.text === "string"
  ) {
    const out: { k: "text"; text: string; id?: string; replyTo?: ReplyPreview } = {
      k: "text",
      text: parsed.text.slice(0, MAX_MESSAGE_CHARS),
    };
    if (parsed.id !== undefined) {
      if (!isValidMsgId(parsed.id)) {
        return { k: "text", text: plaintext };
      }
      out.id = parsed.id;
    }
    if (parsed.replyTo !== undefined) {
      const reply = parseReplyPreview(parsed.replyTo);
      if (!reply) {
        return { k: "text", text: plaintext };
      }
      out.replyTo = reply;
    }
    return out;
  }

  if (
    parsed.k === "gif" &&
    hasOnlyKeys(parsed, ["k", "id", "alt", "msgId", "replyTo"]) &&
    typeof parsed.id === "string" &&
    REACTION_SET.has(parsed.id) &&
    typeof parsed.alt === "string" &&
    parsed.alt.length <= 64
  ) {
    const out: { k: "gif"; id: ReactionId; alt: string; msgId?: string; replyTo?: ReplyPreview } = {
      k: "gif",
      id: parsed.id as ReactionId,
      alt: parsed.alt,
    };
    if (parsed.msgId !== undefined) {
      if (!isValidMsgId(parsed.msgId)) {
        return { k: "text", text: plaintext };
      }
      out.msgId = parsed.msgId;
    }
    if (parsed.replyTo !== undefined) {
      const reply = parseReplyPreview(parsed.replyTo);
      if (!reply) {
        return { k: "text", text: plaintext };
      }
      out.replyTo = reply;
    }
    return out;
  }

  if (parsed.k === "game" && isValidGameId(parsed.gameId)) {
    if (parsed.game === "ttt") {
      if (parsed.action === "start" && hasOnlyKeys(parsed, ["k", "game", "action", "gameId"])) {
        return { k: "game", game: "ttt", action: "start", gameId: parsed.gameId };
      }
      if (
        parsed.action === "move" &&
        hasOnlyKeys(parsed, ["k", "game", "action", "gameId", "cell"]) &&
        typeof parsed.cell === "number" &&
        Number.isInteger(parsed.cell) &&
        parsed.cell >= 0 &&
        parsed.cell <= 8
      ) {
        return { k: "game", game: "ttt", action: "move", gameId: parsed.gameId, cell: parsed.cell };
      }
    }

    if (parsed.game === "rps") {
      if (parsed.action === "start" && hasOnlyKeys(parsed, ["k", "game", "action", "gameId"])) {
        return { k: "game", game: "rps", action: "start", gameId: parsed.gameId };
      }
      if (
        parsed.action === "commit" &&
        hasOnlyKeys(parsed, ["k", "game", "action", "gameId", "hash"]) &&
        typeof parsed.hash === "string" &&
        HEX_64_PATTERN.test(parsed.hash)
      ) {
        return { k: "game", game: "rps", action: "commit", gameId: parsed.gameId, hash: parsed.hash };
      }
      if (
        parsed.action === "reveal" &&
        hasOnlyKeys(parsed, ["k", "game", "action", "gameId", "choice", "nonce"]) &&
        typeof parsed.choice === "string" &&
        RPS_CHOICES.has(parsed.choice) &&
        typeof parsed.nonce === "string" &&
        parsed.nonce.length > 0 &&
        parsed.nonce.length <= 64
      ) {
        return {
          k: "game",
          game: "rps",
          action: "reveal",
          gameId: parsed.gameId,
          choice: parsed.choice as RpsChoice,
          nonce: parsed.nonce,
        };
      }
    }
  }

  return { k: "text", text: plaintext };
}

const REPORT_REASONS: ReadonlySet<string> = new Set<ReportReason>([
  "harassment",
  "sexual",
  "underage",
  "spam",
  "other",
]);

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "rate_limit",
  "banned",
  "bad_request",
]);

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const textEncoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyBase64(value: unknown, maxLen: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLen &&
    value.length % 4 === 0 &&
    BASE64_PATTERN.test(value)
  );
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      return false;
    }
  }
  return true;
}

export function parseClientMsg(raw: string | ArrayBuffer): ClientMsg | null {
  if (typeof raw !== "string") {
    return null;
  }

  const byteLength = textEncoder.encode(raw).byteLength;
  if (byteLength === 0 || byteLength > MAX_REPORT_PACKET_BYTES) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  if (parsed.type !== "report" && byteLength > MAX_PACKET_BYTES) {
    return null;
  }

  switch (parsed.type) {
    case "find":
    case "skip":
    case "block": {
      if (!hasOnlyKeys(parsed, ["type"])) {
        return null;
      }
      return { type: parsed.type };
    }
    case "key": {
      if (!hasOnlyKeys(parsed, ["type", "publicKey"])) {
        return null;
      }
      if (!isNonEmptyBase64(parsed.publicKey, 512)) {
        return null;
      }
      return { type: "key", publicKey: parsed.publicKey };
    }
    case "msg": {
      if (!hasOnlyKeys(parsed, ["type", "iv", "ciphertext"])) {
        return null;
      }
      if (!isNonEmptyBase64(parsed.iv, 64) || !isNonEmptyBase64(parsed.ciphertext, 7500)) {
        return null;
      }
      return { type: "msg", iv: parsed.iv, ciphertext: parsed.ciphertext };
    }
    case "typing": {
      if (!hasOnlyKeys(parsed, ["type", "active"]) || typeof parsed.active !== "boolean") {
        return null;
      }
      return { type: "typing", active: parsed.active };
    }
    case "report": {
      if (!hasOnlyKeys(parsed, ["type", "reason", "evidence"])) {
        return null;
      }
      if (typeof parsed.reason !== "string" || !REPORT_REASONS.has(parsed.reason)) {
        return null;
      }
      const reason = parsed.reason as ReportReason;
      if (parsed.evidence === undefined) {
        return { type: "report", reason };
      }
      if (!Array.isArray(parsed.evidence) || parsed.evidence.length > MAX_EVIDENCE_ITEMS) {
        return null;
      }
      const evidence: EvidenceItem[] = [];
      for (const item of parsed.evidence) {
        if (!isRecord(item) || !hasOnlyKeys(item, ["from", "text"])) {
          return null;
        }
        if ((item.from !== "me" && item.from !== "partner") || typeof item.text !== "string") {
          return null;
        }
        if (item.text.length > MAX_MESSAGE_CHARS) {
          return null;
        }
        evidence.push({ from: item.from, text: item.text });
      }
      return { type: "report", reason, evidence };
    }
    default:
      return null;
  }
}

export function parseServerMsg(raw: string): ServerMsg | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  switch (parsed.type) {
    case "waiting":
    case "partner_left":
      return { type: parsed.type };
    case "matched":
      if (parsed.country !== null && typeof parsed.country !== "string") {
        return null;
      }
      return { type: "matched", country: parsed.country };
    case "key":
      if (typeof parsed.publicKey !== "string" || parsed.publicKey.length === 0) {
        return null;
      }
      return { type: "key", publicKey: parsed.publicKey };
    case "msg":
      if (typeof parsed.iv !== "string" || typeof parsed.ciphertext !== "string") {
        return null;
      }
      return { type: "msg", iv: parsed.iv, ciphertext: parsed.ciphertext };
    case "typing":
      if (typeof parsed.active !== "boolean") {
        return null;
      }
      return { type: "typing", active: parsed.active };
    case "online":
      if (typeof parsed.count !== "number" || !Number.isFinite(parsed.count)) {
        return null;
      }
      return { type: "online", count: parsed.count };
    case "error":
      if (typeof parsed.code !== "string" || !ERROR_CODES.has(parsed.code)) {
        return null;
      }
      return { type: "error", code: parsed.code as ErrorCode };
    default:
      return null;
  }
}
