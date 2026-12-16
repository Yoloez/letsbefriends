import type { RpsChoice } from "../shared/protocol";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const HKDF_INFO = textEncoder.encode("chat-acak-e2ee-v1");
const IV_LENGTH_BYTES = 12;
const P256_RAW_PUBLIC_KEY_BYTES = 65;

export interface EncryptedPayload {
  iv: string;
  ciphertext: string;
}

export interface RpsCommitment {
  choice: RpsChoice;
  nonce: string;
  hash: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function createRpsCommitment(choice: RpsChoice): Promise<RpsCommitment> {
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToHex(nonceBytes);
  const hash = await sha256Hex(`${choice}:${nonce}`);
  return { choice, nonce, hash };
}

export async function verifyRpsCommitment(
  choice: RpsChoice,
  nonce: string,
  expectedHash: string,
): Promise<boolean> {
  const actual = await sha256Hex(`${choice}:${nonce}`);
  return actual === expectedHash;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) {
      return diff;
    }
  }
  return a.length - b.length;
}

async function computeTranscriptSalt(
  keyA: Uint8Array,
  keyB: Uint8Array,
): Promise<ArrayBuffer> {
  const first = compareBytes(keyA, keyB) <= 0 ? keyA : keyB;
  const second = first === keyA ? keyB : keyA;
  const combined = new Uint8Array(first.length + second.length);
  combined.set(first, 0);
  combined.set(second, first.length);
  return crypto.subtle.digest("SHA-256", combined);
}

export class E2EESession {
  private privateKey: CryptoKey | null = null;
  private localPublicKeyRaw: Uint8Array<ArrayBuffer> | null = null;
  private aesKey: CryptoKey | null = null;

  async initSession(): Promise<string> {
    this.reset();

    // Private key is non-extractable per PRD Section 6; publicKey remains exportable per Web Crypto spec.
    const keyPair = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );

    const exported = await crypto.subtle.exportKey("raw", keyPair.publicKey);
    const rawBytes = new Uint8Array(exported);

    this.privateKey = keyPair.privateKey;
    this.localPublicKeyRaw = rawBytes;

    return bytesToBase64(rawBytes);
  }

  async derivePeerKey(peerPublicKeyB64: string): Promise<void> {
    if (!this.privateKey || !this.localPublicKeyRaw) {
      throw new Error("E2EE session not initialized");
    }

    const peerRaw = base64ToBytes(peerPublicKeyB64);
    if (peerRaw.byteLength !== P256_RAW_PUBLIC_KEY_BYTES || peerRaw[0] !== 0x04) {
      throw new Error("Invalid peer public key");
    }

    const peerKey = await crypto.subtle.importKey(
      "raw",
      peerRaw,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );

    const sharedBits = await crypto.subtle.deriveBits(
      { name: "ECDH", public: peerKey },
      this.privateKey,
      256,
    );

    const hkdfBaseKey = await crypto.subtle.importKey(
      "raw",
      sharedBits,
      "HKDF",
      false,
      ["deriveKey"],
    );

    const salt = await computeTranscriptSalt(this.localPublicKeyRaw, peerRaw);

    const derivedAesKey = await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: HKDF_INFO,
      },
      hkdfBaseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );

    this.aesKey = derivedAesKey;
    this.privateKey = null;
    this.localPublicKeyRaw = null;
  }

  isReady(): boolean {
    return this.aesKey !== null;
  }

  async encrypt(plaintext: string): Promise<EncryptedPayload> {
    if (!this.aesKey) {
      throw new Error("Encryption key not ready");
    }

    const iv = new Uint8Array(new ArrayBuffer(IV_LENGTH_BYTES));
    crypto.getRandomValues(iv);

    const encoded = textEncoder.encode(plaintext);
    const cipherBuffer = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      this.aesKey,
      encoded,
    );

    return {
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
    };
  }

  async decrypt(ivB64: string, ciphertextB64: string): Promise<string> {
    if (!this.aesKey) {
      throw new Error("Decryption key not ready");
    }

    const iv = base64ToBytes(ivB64);
    if (iv.byteLength !== IV_LENGTH_BYTES) {
      throw new Error("Invalid IV length");
    }

    const ciphertext = base64ToBytes(ciphertextB64);
    const plainBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      this.aesKey,
      ciphertext,
    );

    return textDecoder.decode(plainBuffer);
  }

  reset(): void {
    this.privateKey = null;
    this.localPublicKeyRaw = null;
    this.aesKey = null;
  }
}
