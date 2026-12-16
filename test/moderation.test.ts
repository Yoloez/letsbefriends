import { describe, expect, it } from "vitest";
import {
  extractClientIp,
  extractCountry,
  hashIp,
  isOriginAllowed,
} from "../src/worker/moderation";

describe("moderation helpers", () => {
  it("hashes IP with HMAC-SHA-256 without leaking raw IP", async () => {
    const ip = "203.0.113.42";
    const h1 = await hashIp(ip, "secret-a");
    const h2 = await hashIp(ip, "secret-a");
    const h3 = await hashIp(ip, "secret-b");

    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toContain("203");
    expect(h1).not.toContain("113");
  });

  it("validates same-origin WebSocket upgrades strictly", () => {
    expect(
      isOriginAllowed(
        new Request("https://chat.example.com/ws", {
          headers: { Origin: "https://chat.example.com" },
        }),
      ),
    ).toBe(true);

    expect(
      isOriginAllowed(
        new Request("https://chat.example.com/ws", {
          headers: { Origin: "https://other.example.com" },
        }),
      ),
    ).toBe(false);

    expect(isOriginAllowed(new Request("https://chat.example.com/ws"))).toBe(false);
    expect(
      isOriginAllowed(
        new Request("https://chat.example.com/ws", {
          headers: { Origin: "not-a-url" },
        }),
      ),
    ).toBe(false);
  });

  it("extracts client IP safely from headers", () => {
    expect(
      extractClientIp(
        new Request("https://chat.example.com/ws", {
          headers: { "CF-Connecting-IP": "198.51.100.7" },
        }),
      ),
    ).toBe("198.51.100.7");

    expect(
      extractClientIp(
        new Request("https://chat.example.com/ws", {
          headers: { "X-Forwarded-For": "198.51.100.8, 10.0.0.1" },
        }),
      ),
    ).toBe("198.51.100.8");

    expect(extractClientIp(new Request("https://chat.example.com/ws"))).toBe("127.0.0.1");
  });

  it("extracts country only from request.cf.country and ignores unknown codes", () => {
    const reqWithId = new Request("https://chat.example.com/ws");
    Object.defineProperty(reqWithId, "cf", { value: { country: "id" } });
    expect(extractCountry(reqWithId)).toBe("ID");

    const reqUnknown = new Request("https://chat.example.com/ws");
    Object.defineProperty(reqUnknown, "cf", { value: { country: "XX" } });
    expect(extractCountry(reqUnknown)).toBeNull();

    const reqTor = new Request("https://chat.example.com/ws");
    Object.defineProperty(reqTor, "cf", { value: { country: "T1" } });
    expect(extractCountry(reqTor)).toBeNull();

    expect(extractCountry(new Request("https://chat.example.com/ws"))).toBeNull();
  });
});
