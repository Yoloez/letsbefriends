import { describe, expect, it } from "vitest";
import { E2EESession, base64ToBytes } from "../src/client/crypto";

describe("E2EE Web Crypto session", () => {
  it("establishes shared AES-GCM-256 key via ECDH P-256 + HKDF-SHA-256 and encrypts/decrypts", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();

    expect(alice.isReady()).toBe(false);
    expect(bob.isReady()).toBe(false);

    const alicePub = await alice.initSession();
    const bobPub = await bob.initSession();

    // Public keys are 65-byte uncompressed P-256 points
    expect(base64ToBytes(alicePub).byteLength).toBe(65);
    expect(base64ToBytes(bobPub).byteLength).toBe(65);

    await alice.derivePeerKey(bobPub);
    await bob.derivePeerKey(alicePub);

    expect(alice.isReady()).toBe(true);
    expect(bob.isReady()).toBe(true);

    const secretText = "Halo dari Jakarta! Rahasia 12345 🔐";
    const encrypted = await alice.encrypt(secretText);

    // IV must be 12 random bytes
    expect(base64ToBytes(encrypted.iv).byteLength).toBe(12);
    // Wire payload must not contain readable plaintext
    expect(encrypted.ciphertext).not.toContain("Halo");
    expect(encrypted.ciphertext).not.toContain("Jakarta");
    expect(encrypted.ciphertext).not.toContain("12345");

    const decrypted = await bob.decrypt(encrypted.iv, encrypted.ciphertext);
    expect(decrypted).toBe(secretText);

    // Bidirectional check
    const reply = "Hello back from Tokyo!";
    const encReply = await bob.encrypt(reply);
    expect(await alice.decrypt(encReply.iv, encReply.ciphertext)).toBe(reply);
  });

  it("uses a fresh random 12-byte IV for every message", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();

    const aPub = await alice.initSession();
    const bPub = await bob.initSession();
    await alice.derivePeerKey(bPub);
    await bob.derivePeerKey(aPub);

    const first = await alice.encrypt("same message");
    const second = await alice.encrypt("same message");

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(await bob.decrypt(first.iv, first.ciphertext)).toBe("same message");
    expect(await bob.decrypt(second.iv, second.ciphertext)).toBe("same message");
  });

  it("fails decryption if ciphertext is tampered with", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();

    const aPub = await alice.initSession();
    const bPub = await bob.initSession();
    await alice.derivePeerKey(bPub);
    await bob.derivePeerKey(aPub);

    const encrypted = await alice.encrypt("integrity check");
    const tamperedBytes = base64ToBytes(encrypted.ciphertext);
    tamperedBytes[0] = (tamperedBytes[0]! ^ 0xff) & 0xff;
    let tamperedBinary = "";
    for (let i = 0; i < tamperedBytes.length; i++) {
      tamperedBinary += String.fromCharCode(tamperedBytes[i]!);
    }
    const tamperedB64 = btoa(tamperedBinary);

    await expect(bob.decrypt(encrypted.iv, tamperedB64)).rejects.toThrow();
  });

  it("wipes keys on reset and generates fresh ephemeral keys on next match", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();

    const aPub1 = await alice.initSession();
    const bPub1 = await bob.initSession();
    await alice.derivePeerKey(bPub1);
    await bob.derivePeerKey(aPub1);

    const enc1 = await alice.encrypt("old session secret");
    alice.reset();
    expect(alice.isReady()).toBe(false);
    await expect(alice.encrypt("should fail")).rejects.toThrow();

    // New session with fresh keys cannot decrypt old session ciphertext
    const aPub2 = await alice.initSession();
    const bPub2 = await bob.initSession();
    expect(aPub2).not.toBe(aPub1);
    await alice.derivePeerKey(bPub2);
    await bob.derivePeerKey(aPub2);

    await expect(bob.decrypt(enc1.iv, enc1.ciphertext)).rejects.toThrow();
  });
});
