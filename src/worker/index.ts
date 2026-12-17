import { ChatHub, INTERNAL_COUNTRY_HEADER, INTERNAL_IP_HASH_HEADER } from "./chat-hub";
import {
  applySecurityHeaders,
  cleanupOldReports,
  deleteBan,
  extractClientIp,
  extractCountry,
  getActiveBan,
  hashIp,
  isLikelyBotRequest,
  isOriginAllowed,
  isValidIpHash,
  listReports,
  verifyAdminBearer,
  verifyTurnstile,
} from "./moderation";

export { ChatHub };

export interface Env {
  ASSETS: Fetcher;
  HUB: DurableObjectNamespace<ChatHub>;
  DB: D1Database;
  IP_HASH_SECRET?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  ADMIN_TOKEN?: string;
  CONTACT_EMAIL?: string;
}

const HUB_SINGLETON_NAME = "global";
const DEV_IP_HASH_FALLBACK = "dev-local-ip-hash-secret";
const DEFAULT_CONTACT_EMAIL = "hananfijananto@gmail.com";

const VALID_REPORT_REASONS: ReadonlySet<string> = new Set(["harassment", "sexual", "underage", "spam", "other"]);

function jsonResponse(data: unknown, status = 200): Response {
  return applySecurityHeaders(
    new Response(JSON.stringify(data), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }),
  );
}

async function handleAdminReports(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }
  if (!(await verifyAdminBearer(request, env.ADMIN_TOKEN))) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const limitParam = url.searchParams.get("limit");
  const offsetParam = url.searchParams.get("offset");
  const reasonParam = url.searchParams.get("reason");

  const limit = limitParam !== null ? Number.parseInt(limitParam, 10) : 50;
  const offset = offsetParam !== null ? Number.parseInt(offsetParam, 10) : 0;

  if (!Number.isFinite(limit) || !Number.isFinite(offset) || offset < 0) {
    return jsonResponse({ error: "bad_request" }, 400);
  }

  if (reasonParam !== null && !VALID_REPORT_REASONS.has(reasonParam)) {
    return jsonResponse({ error: "bad_request" }, 400);
  }

  const reports = await listReports(env.DB, {
    limit,
    offset,
    reason: reasonParam,
  });

  return jsonResponse({ reports });
}

async function handleAdminDeleteBan(request: Request, env: Env, ipHash: string): Promise<Response> {
  if (request.method !== "DELETE") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }
  if (!(await verifyAdminBearer(request, env.ADMIN_TOKEN))) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  if (!isValidIpHash(ipHash)) {
    return jsonResponse({ error: "invalid_ip_hash" }, 400);
  }

  const deleted = await deleteBan(env.DB, ipHash);
  if (!deleted) {
    return jsonResponse({ error: "not_found" }, 404);
  }

  return jsonResponse({ deleted: true, ipHash });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/config") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405);
      }
      return jsonResponse({
        turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
        contactEmail: env.CONTACT_EMAIL || DEFAULT_CONTACT_EMAIL,
      });
    }

    if (url.pathname === "/api/admin/reports") {
      return handleAdminReports(request, env, url);
    }

    if (url.pathname.startsWith("/api/admin/bans/")) {
      const ipHash = decodeURIComponent(url.pathname.slice("/api/admin/bans/".length));
      return handleAdminDeleteBan(request, env, ipHash);
    }

    if (url.pathname === "/ws") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405 });
      }

      const upgrade = request.headers.get("Upgrade");
      if (!upgrade || upgrade.toLowerCase() !== "websocket") {
        return new Response("Expected Upgrade: websocket", { status: 426 });
      }

      if (!isOriginAllowed(request)) {
        return new Response("Forbidden origin", { status: 403 });
      }

      if (isLikelyBotRequest(request)) {
        return jsonResponse({ error: "bot_blocked" }, 403);
      }

      const clientIp = extractClientIp(request);

      if (env.TURNSTILE_SECRET && env.TURNSTILE_SECRET.trim().length > 0) {
        const token = url.searchParams.get("token");
        const ok = await verifyTurnstile(
          token,
          clientIp,
          env.TURNSTILE_SECRET,
          fetch,
          url.hostname,
        );
        if (!ok) {
          return jsonResponse({ error: "turnstile_failed" }, 403);
        }
      }

      const secret = env.IP_HASH_SECRET ?? DEV_IP_HASH_FALLBACK;
      const ipHash = await hashIp(clientIp, secret);

      const activeBan = await getActiveBan(env.DB, ipHash);
      if (activeBan) {
        return jsonResponse({ error: "banned", expiresAt: activeBan.expires_at }, 403);
      }

      const country = extractCountry(request);

      const headers = new Headers(request.headers);
      headers.delete(INTERNAL_IP_HASH_HEADER);
      headers.delete(INTERNAL_COUNTRY_HEADER);
      headers.set(INTERNAL_IP_HASH_HEADER, ipHash);
      if (country) {
        headers.set(INTERNAL_COUNTRY_HEADER, country);
      }

      const hubId = env.HUB.idFromName(HUB_SINGLETON_NAME);
      const stub = env.HUB.get(hubId);

      const forwarded = new Request(request.url, {
        method: request.method,
        headers,
      });

      return stub.fetch(forwarded);
    }

    const assetRes = await env.ASSETS.fetch(request);
    return applySecurityHeaders(assetRes);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(cleanupOldReports(env.DB));
  },
} satisfies ExportedHandler<Env>;
