import { describe, expect, it } from "vitest";
import {
  E2EESession,
  createRpsCommitment,
  verifyRpsCommitment,
} from "../src/client/crypto";
import {
  decodeChatEnvelope,
  encodeChatEnvelope,
  evaluateRpsRound,
  evaluateTttBoard,
  type ChatEnvelope,
  type TttCell,
} from "../src/shared/protocol";

describe("Fase 4: E2EE GIF reactions and mini-games over encrypted channel", () => {
  it("encodes and decodes text, gif, and game envelopes with plain-text backward compatibility", () => {
    // Plain legacy string falls back cleanly to text envelope
    expect(decodeChatEnvelope("Halo biasa tanpa amplop")).toEqual({
      k: "text",
      text: "Halo biasa tanpa amplop",
    });

    const samples: ChatEnvelope[] = [
      { k: "text", text: "Hello!" },
      { k: "gif", id: "party", alt: "Party!" },
      { k: "game", game: "ttt", action: "start", gameId: "g-1" },
      { k: "game", game: "ttt", action: "move", gameId: "g-1", cell: 4 },
      { k: "game", game: "rps", action: "start", gameId: "g-2" },
      {
        k: "game",
        game: "rps",
        action: "commit",
        gameId: "g-2",
        hash: "a".repeat(64),
      },
      {
        k: "game",
        game: "rps",
        action: "reveal",
        gameId: "g-2",
        choice: "rock",
        nonce: "nonce123",
      },
    ];

    for (const sample of samples) {
      expect(decodeChatEnvelope(encodeChatEnvelope(sample))).toEqual(sample);
    }

    // Invalid reaction ID or out-of-bounds TTT cell safely falls back to plain text
    const badGif = JSON.stringify({ k: "gif", id: "xss", alt: "bad" });
    expect(decodeChatEnvelope(badGif)).toEqual({ k: "text", text: badGif });

    const badCell = JSON.stringify({ k: "game", game: "ttt", action: "move", gameId: "g-1", cell: 9 });
    expect(decodeChatEnvelope(badCell)).toEqual({ k: "text", text: badCell });
  });

  it("transports GIF reactions and game moves through E2EESession with zero readable metadata on wire", async () => {
    const alice = new E2EESession();
    const bob = new E2EESession();

    const aPub = await alice.initSession();
    const bPub = await bob.initSession();
    await alice.derivePeerKey(bPub);
    await bob.derivePeerKey(aPub);

    const gifEnv: ChatEnvelope = { k: "gif", id: "fire", alt: "Keren!" };
    const encGif = await alice.encrypt(encodeChatEnvelope(gifEnv));
    expect(encGif.ciphertext).not.toContain("fire");
    expect(encGif.ciphertext).not.toContain("Keren");
    const decGif = decodeChatEnvelope(await bob.decrypt(encGif.iv, encGif.ciphertext));
    expect(decGif).toEqual(gifEnv);

    const moveEnv: ChatEnvelope = { k: "game", game: "ttt", action: "move", gameId: "match-1", cell: 0 };
    const encMove = await bob.encrypt(encodeChatEnvelope(moveEnv));
    expect(encMove.ciphertext).not.toContain("ttt");
    expect(encMove.ciphertext).not.toContain("match-1");
    const decMove = decodeChatEnvelope(await alice.decrypt(encMove.iv, encMove.ciphertext));
    expect(decMove).toEqual(moveEnv);
  });

  it("evaluates Tic-Tac-Toe wins, draws, and in-progress boards accurately", () => {
    const inProgress: TttCell[] = ["X", "O", null, null, "X", null, null, null, null];
    expect(evaluateTttBoard(inProgress)).toEqual({ winner: null, line: null });

    const diagWin: TttCell[] = ["X", "O", null, "O", "X", null, null, null, "X"];
    expect(evaluateTttBoard(diagWin)).toEqual({ winner: "X", line: [0, 4, 8] });

    const colWin: TttCell[] = ["X", "O", "X", null, "O", "X", null, "O", null];
    expect(evaluateTttBoard(colWin)).toEqual({ winner: "O", line: [1, 4, 7] });

    const drawBoard: TttCell[] = ["X", "O", "X", "X", "O", "O", "O", "X", "X"];
    expect(evaluateTttBoard(drawBoard)).toEqual({ winner: "draw", line: null });
  });

  it("enforces cryptographic commit-reveal fairness for Rock-Paper-Scissors", async () => {
    const aliceCommit = await createRpsCommitment("rock");
    const bobCommit = await createRpsCommitment("scissors");

    expect(aliceCommit.hash).toHaveLength(64);
    expect(bobCommit.hash).toHaveLength(64);

    // Honest reveal passes verification
    expect(await verifyRpsCommitment("rock", aliceCommit.nonce, aliceCommit.hash)).toBe(true);
    expect(await verifyRpsCommitment("scissors", bobCommit.nonce, bobCommit.hash)).toBe(true);

    // Cheating reveal (switching choice after seeing opponent's move) MUST fail verification
    expect(await verifyRpsCommitment("paper", bobCommit.nonce, bobCommit.hash)).toBe(false);
    expect(await verifyRpsCommitment("scissors", "tampered-nonce", bobCommit.hash)).toBe(false);

    // Outcome matrix
    expect(evaluateRpsRound("rock", "scissors")).toBe("me");
    expect(evaluateRpsRound("paper", "rock")).toBe("me");
    expect(evaluateRpsRound("scissors", "paper")).toBe("me");
    expect(evaluateRpsRound("rock", "paper")).toBe("partner");
    expect(evaluateRpsRound("paper", "scissors")).toBe("partner");
    expect(evaluateRpsRound("scissors", "rock")).toBe("partner");
    expect(evaluateRpsRound("rock", "rock")).toBe("draw");
  });
});
