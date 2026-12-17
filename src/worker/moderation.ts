import type { EvidenceItem, ReportReason } from "../shared/protocol";

const textEncoder = new TextEncoder();

const ISO_COUNTRY_PATTERN = /^[A-Z]{2}$/;
const UNKNOWN_COUNTRY_CODES: ReadonlySet<string> = new Set(["XX", "T1"]);
const HEX_64_PATTERN = /^[a-f0-9]{64}$/;
const BOT_UA_PATTERN =
  /(?:curl\/|wget\/|python-requests|python-urllib|aiohttp|httpx|scrapy|go-http-client|java\/|okhttp|axios|node-fetch|undici|postmanruntime|insomnia|headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|\bbot\b|crawler|spider|slurp)/i;
const CLOUDFLARE_DUMMY_SECRET_PREFIX = /^[123]x0000000000000000000000000000000/;

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export function applySecurityHeaders(response: Response): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isLikelyBotRequest(request: Request): boolean {
  const ua = request.headers.get("User-Agent");
  if (ua && BOT_UA_PATTERN.test(ua)) {
    return true;
  }

  const secFetchSite = request.headers.get("Sec-Fetch-Site");
  if (secFetchSite && secFetchSite !== "same-origin") {
    return true;
  }

  const cf = (
    request as Request & {
      cf?: {
        verifiedBotCategory?: unknown;
        botManagement?: { score?: unknown };
      };
    }
  ).cf;

  if (typeof cf?.verifiedBotCategory === "string" && cf.verifiedBotCategory.length > 0) {
    return true;
  }

  if (typeof cf?.botManagement?.score === "number" && cf.botManagement.score > 0 && cf.botManagement.score < 10) {
    return true;
  }

  return false;
}

export const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const FIRST_BAN_DURATION_MS = 1 * MS_PER_DAY;
export const REPEAT_BAN_DURATION_MS = 7 * MS_PER_DAY;
export const REPORT_RETENTION_MS = 30 * MS_PER_DAY;
export const REPORT_THRESHOLD_FOR_BAN = 3;

export interface TurnstileSiteverifyResponse {
  success: boolean;
  "error-codes"?: string[];
  challenge_ts?: string;
  hostname?: string;
}

export interface BanRecord {
  ip_hash: string;
  reason: string;
  expires_at: number;
  strike_count: number;
}

export interface ReportRow {
  id: number;
  reporter_hash: string;
  target_hash: string;
  reason: string;
  evidence: string | null;
  created_at: number;
}

export interface AdminReportItem {
  id: number;
  reporterHash: string;
  targetHash: string;
  reason: string;
  evidence: EvidenceItem[] | null;
  createdAt: number;
}

export interface RecordReportInput {
  reporterHash: string;
  targetHash: string;
  reason: ReportReason;
  evidence?: EvidenceItem[] | undefined;
  nowMs?: number;
}

export interface RecordReportResult {
  banned: boolean;
  strikeCount: number;
  expiresAt: number | null;
}

export async function hashIp(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(ip));
  const bytes = new Uint8Array(signature);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function timingSafeTokenEqual(a: string, b: string): Promise<boolean> {
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", textEncoder.encode(a)),
    crypto.subtle.digest("SHA-256", textEncoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0 && a.length === b.length;
}

export async function verifyAdminBearer(
  request: Request,
  adminToken: string | undefined,
): Promise<boolean> {
  if (!adminToken || adminToken.trim().length === 0) {
    return false;
  }
  const auth = request.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) {
    return false;
  }
  const provided = auth.slice("Bearer ".length).trim();
  return timingSafeTokenEqual(provided, adminToken);
}

export function isValidIpHash(value: string): boolean {
  return HEX_64_PATTERN.test(value);
}

export function isOriginAllowed(request: Request): boolean {
  const originHeader = request.headers.get("Origin");
  if (!originHeader) {
    return false;
  }
  try {
    const requestOrigin = new URL(request.url).origin;
    const headerOrigin = new URL(originHeader).origin;
    return requestOrigin === headerOrigin;
  } catch {
    return false;
  }
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  const forwarded = request.headers.get("X-Forwarded-For");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  return "127.0.0.1";
}

export function extractCountry(request: Request): string | null {
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  const raw = cf?.country;
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  if (!ISO_COUNTRY_PATTERN.test(normalized) || UNKNOWN_COUNTRY_CODES.has(normalized)) {
    return null;
  }
  return normalized;
}

export async function verifyTurnstile(
  token: string | null,
  clientIp: string,
  secret: string,
  fetchFn: typeof fetch = fetch,
  expectedHostname?: string,
): Promise<boolean> {
  if (!token || token.trim().length === 0 || token.length > 2048) {
    return false;
  }

  const body = new URLSearchParams();
  body.append("secret", secret);
  body.append("response", token);
  if (clientIp && clientIp !== "127.0.0.1") {
    body.append("remoteip", clientIp);
  }

  try {
    const response = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (!response.ok) {
      return false;
    }
    const outcome = (await response.json()) as Partial<TurnstileSiteverifyResponse>;
    if (outcome.success !== true) {
      return false;
    }
    if (
      expectedHostname &&
      typeof outcome.hostname === "string" &&
      outcome.hostname.length > 0 &&
      !CLOUDFLARE_DUMMY_SECRET_PREFIX.test(secret) &&
      outcome.hostname.toLowerCase() !== expectedHostname.toLowerCase()
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function ensureModerationSchema(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reporter_hash TEXT NOT NULL,
        target_hash TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence TEXT,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(target_hash, created_at)",
    ),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS bans (
        ip_hash TEXT PRIMARY KEY,
        reason TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        strike_count INTEGER NOT NULL DEFAULT 1
      )
    `),
  ]);
}

function isMissingTableError(err: unknown): boolean {
  return err instanceof Error && err.message.toLowerCase().includes("no such table");
}

async function withModerationSchema<T>(db: D1Database, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isMissingTableError(err)) {
      throw err;
    }
    await ensureModerationSchema(db);
    return run();
  }
}

export async function getActiveBan(
  db: D1Database,
  ipHash: string,
  nowMs = Date.now(),
): Promise<BanRecord | null> {
  return withModerationSchema(db, async () => {
    const row = await db
      .prepare(
        "SELECT ip_hash, reason, expires_at, strike_count FROM bans WHERE ip_hash = ? AND expires_at > ?",
      )
      .bind(ipHash, nowMs)
      .first<BanRecord>();

    return row ?? null;
  });
}

export async function recordReportAndMaybeBan(
  db: D1Database,
  input: RecordReportInput,
): Promise<RecordReportResult> {
  return withModerationSchema(db, async () => {
    const nowMs = input.nowMs ?? Date.now();
    const serializedEvidence =
      input.evidence && input.evidence.length > 0
        ? JSON.stringify(input.evidence.slice(0, 20))
        : null;

    await db
      .prepare(
        "INSERT INTO reports (reporter_hash, target_hash, reason, evidence, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(
        input.reporterHash,
        input.targetHash,
        input.reason,
        serializedEvidence,
        nowMs,
      )
      .run();

    const existingBan = await db
      .prepare("SELECT ip_hash, reason, expires_at, strike_count FROM bans WHERE ip_hash = ?")
      .bind(input.targetHash)
      .first<BanRecord>();

    if (existingBan && existingBan.expires_at > nowMs) {
      return {
        banned: true,
        strikeCount: existingBan.strike_count,
        expiresAt: existingBan.expires_at,
      };
    }

    const windowStart = Math.max(nowMs - MS_PER_DAY, existingBan?.expires_at ?? 0);

    const countRow = await db
      .prepare(
        "SELECT COUNT(DISTINCT reporter_hash) AS cnt FROM reports WHERE target_hash = ? AND created_at >= ?",
      )
      .bind(input.targetHash, windowStart)
      .first<{ cnt: number }>();

    const uniqueReporters = Number(countRow?.cnt ?? 0);
    if (uniqueReporters < REPORT_THRESHOLD_FOR_BAN) {
      return {
        banned: false,
        strikeCount: existingBan?.strike_count ?? 0,
        expiresAt: null,
      };
    }

    const nextStrike = existingBan ? existingBan.strike_count + 1 : 1;
    const durationMs = nextStrike === 1 ? FIRST_BAN_DURATION_MS : REPEAT_BAN_DURATION_MS;
    const expiresAt = nowMs + durationMs;

    if (existingBan) {
      await db
        .prepare(
          "UPDATE bans SET reason = ?, expires_at = ?, strike_count = ? WHERE ip_hash = ?",
        )
        .bind(input.reason, expiresAt, nextStrike, input.targetHash)
        .run();
    } else {
      await db
        .prepare(
          "INSERT INTO bans (ip_hash, reason, expires_at, strike_count) VALUES (?, ?, ?, ?)",
        )
        .bind(input.targetHash, input.reason, expiresAt, nextStrike)
        .run();
    }

    return {
      banned: true,
      strikeCount: nextStrike,
      expiresAt,
    };
  });
}

export async function listReports(
  db: D1Database,
  options: { limit?: number; offset?: number; reason?: string | null } = {},
): Promise<AdminReportItem[]> {
  return withModerationSchema(db, async () => {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 100);
    const offset = Math.max(Math.trunc(options.offset ?? 0), 0);

    const query = options.reason
      ? db
          .prepare(
            `SELECT id, reporter_hash, target_hash, reason, evidence, created_at
             FROM reports
             WHERE reason = ?
             ORDER BY created_at DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(options.reason, limit, offset)
      : db
          .prepare(
            `SELECT id, reporter_hash, target_hash, reason, evidence, created_at
             FROM reports
             ORDER BY CASE WHEN reason = 'underage' THEN 0 ELSE 1 END, created_at DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(limit, offset);

    const result = await query.all<ReportRow>();
    const rows = result.results ?? [];

    return rows.map((row) => {
      let parsedEvidence: EvidenceItem[] | null = null;
      if (row.evidence) {
        try {
          parsedEvidence = JSON.parse(row.evidence) as EvidenceItem[];
        } catch {
          parsedEvidence = null;
        }
      }
      return {
        id: row.id,
        reporterHash: row.reporter_hash,
        targetHash: row.target_hash,
        reason: row.reason,
        evidence: parsedEvidence,
        createdAt: row.created_at,
      };
    });
  });
}

export async function deleteBan(db: D1Database, ipHash: string): Promise<boolean> {
  return withModerationSchema(db, async () => {
    const result = await db
      .prepare("DELETE FROM bans WHERE ip_hash = ?")
      .bind(ipHash)
      .run();
    return (result.meta.changes ?? 0) > 0;
  });
}

export async function cleanupOldReports(
  db: D1Database,
  nowMs = Date.now(),
): Promise<number> {
  return withModerationSchema(db, async () => {
    const cutoff = nowMs - REPORT_RETENTION_MS;
    const result = await db
      .prepare("DELETE FROM reports WHERE created_at < ?")
      .bind(cutoff)
      .run();
    return result.meta.changes ?? 0;
  });
}
