import { describe, expect, it } from "vitest";
import {
  MAX_PACKET_BYTES,
  MAX_REPORT_PACKET_BYTES,
  parseClientMsg,
  parseServerMsg,
} from "../src/shared/protocol";

describe("protocol validation", () => {
  it("accepts valid ClientMsg variants", () => {
    expect(parseClientMsg(JSON.stringify({ type: "find" }))).toEqual({ type: "find" });
    expect(parseClientMsg(JSON.stringify({ type: "skip" }))).toEqual({ type: "skip" });
    expect(parseClientMsg(JSON.stringify({ type: "block" }))).toEqual({ type: "block" });
    expect(parseClientMsg(JSON.stringify({ type: "typing", active: true }))).toEqual({
      type: "typing",
      active: true,
    });
    expect(parseClientMsg(JSON.stringify({ type: "key", publicKey: "AAAA" }))).toEqual({
      type: "key",
      publicKey: "AAAA",
    });
    expect(
      parseClientMsg(JSON.stringify({ type: "msg", iv: "AAAAAAAAAAAAAAAA", ciphertext: "BBBB" })),
    ).toEqual({
      type: "msg",
      iv: "AAAAAAAAAAAAAAAA",
      ciphertext: "BBBB",
    });
    expect(
      parseClientMsg(
        JSON.stringify({
          type: "report",
          reason: "spam",
          evidence: [{ from: "partner", text: "hello" }],
        }),
      ),
    ).toEqual({
      type: "report",
      reason: "spam",
      evidence: [{ from: "partner", text: "hello" }],
    });
  });

  it("rejects invalid schema, unknown fields, and binary frames", () => {
    expect(parseClientMsg(new ArrayBuffer(8))).toBeNull();
    expect(parseClientMsg("not-json")).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "unknown" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "find", extra: 1 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "typing", active: "yes" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "key", publicKey: "not base64!" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "msg", iv: "", ciphertext: "AAAA" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: "report", reason: "invalid" }))).toBeNull();
  });

  it("enforces 8 KB packet limit for normal messages and 32 KB limit for reports", () => {
    const oversizedCipher = "A".repeat(MAX_PACKET_BYTES);
    expect(
      parseClientMsg(JSON.stringify({ type: "msg", iv: "AAAAAAAAAAAAAAAA", ciphertext: oversizedCipher })),
    ).toBeNull();

    // Report over 8 KB but under 32 KB should succeed
    const evidence = Array.from({ length: 15 }, () => ({
      from: "partner" as const,
      text: "x".repeat(800),
    }));
    const validBigReport = JSON.stringify({ type: "report", reason: "harassment", evidence });
    expect(new TextEncoder().encode(validBigReport).byteLength).toBeGreaterThan(MAX_PACKET_BYTES);
    expect(new TextEncoder().encode(validBigReport).byteLength).toBeLessThan(MAX_REPORT_PACKET_BYTES);
    expect(parseClientMsg(validBigReport)).not.toBeNull();

    // Report over 32 KB must be rejected
    const tooBig = JSON.stringify({
      type: "report",
      reason: "spam",
      evidence: Array.from({ length: 40 }, () => ({ from: "me", text: "y".repeat(1000) })),
    });
    expect(new TextEncoder().encode(tooBig).byteLength).toBeGreaterThan(MAX_REPORT_PACKET_BYTES);
    expect(parseClientMsg(tooBig)).toBeNull();
  });

  it("parses valid ServerMsg payloads", () => {
    expect(parseServerMsg(JSON.stringify({ type: "waiting" }))).toEqual({ type: "waiting" });
    expect(parseServerMsg(JSON.stringify({ type: "matched", country: "ID" }))).toEqual({
      type: "matched",
      country: "ID",
    });
    expect(parseServerMsg(JSON.stringify({ type: "matched", country: null }))).toEqual({
      type: "matched",
      country: null,
    });
    expect(parseServerMsg(JSON.stringify({ type: "error", code: "bad_request" }))).toEqual({
      type: "error",
      code: "bad_request",
    });
    expect(parseServerMsg(JSON.stringify({ type: "error", code: "bogus" }))).toBeNull();
  });
});
