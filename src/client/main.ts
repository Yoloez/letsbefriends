import {
  MAX_EVIDENCE_ITEMS,
  decodeChatEnvelope,
  encodeChatEnvelope,
  evaluateRpsRound,
  evaluateTttBoard,
  type ChatEnvelope,
  type EvidenceItem,
  type GameEnvelope,
  type GameOutcome,
  type ReactionId,
  type ReplyPreview,
  type ReportReason,
  type RpsChoice,
  type ServerMsg,
  type TttCell,
  type TttMark,
} from "../shared/protocol";
import {
  E2EESession,
  createRpsCommitment,
  verifyRpsCommitment,
  type RpsCommitment,
} from "./crypto";
import { ChatUI, filterIncomingText, type ChatPhase } from "./ui";
import { ChatSocket } from "./ws";

const LOCAL_TYPING_IDLE_MS = 2500;
const LOCAL_TYPING_HEARTBEAT_MS = 2000;
const REMOTE_TYPING_TIMEOUT_MS = 4500;
const CLIENT_SKIP_COOLDOWN_MS = 2000;
const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
}

interface ClientConfig {
  turnstileSiteKey: string | null;
  contactEmail: string;
}

interface ActiveTttGame {
  kind: "ttt";
  gameId: string;
  board: TttCell[];
  myMark: TttMark;
  turn: TttMark;
  winner: TttMark | "draw" | null;
  winLine: readonly [number, number, number] | null;
}

interface ActiveRpsGame {
  kind: "rps";
  gameId: string;
  myCommit: RpsCommitment | null;
  revealedMine: boolean;
  partnerHash: string | null;
  partnerChoice: RpsChoice | null;
  partnerNonce: string | null;
  outcome: GameOutcome | null;
  invalidProof: boolean;
}

type ActiveGame = ActiveTttGame | ActiveRpsGame;

class ChatApp {
  private readonly ui: ChatUI;
  private readonly socket: ChatSocket;
  private readonly e2ee = new E2EESession();

  private phase: ChatPhase = "landing";
  private sessionGen = 0;
  private localKeyReady = false;
  private pendingPeerKey: string | null = null;
  private pendingEncryptedMsgs: Array<{ iv: string; ciphertext: string }> = [];
  private recentMessages: EvidenceItem[] = [];
  private resumeFindOnReconnect = false;

  private turnstileSiteKey: string | null = null;
  private turnstileWidgetId: string | null = null;
  private turnstileToken: string | null = null;
  private tokenWaiter: ((token: string | null) => void) | null = null;

  private isSendingTyping = false;
  private lastTypingSentAt = 0;
  private localTypingTimer: number | null = null;
  private remoteTypingTimer: number | null = null;
  private lastSkipAt = 0;
  private activeGame: ActiveGame | null = null;
  private pendingReply: ReplyPreview | null = null;

  constructor() {
    this.ui = new ChatUI({
      onStart: () => this.handleStart(),
      onAction: () => this.handleAction(),
      onSend: (text) => {
        void this.handleSend(text);
      },
      onInputChange: (val) => this.handleInputChange(val),
      onEscapeKey: () => this.handleSkip(),
      onBlock: () => this.handleBlock(),
      onReportSubmit: (reason, includeEvidence) =>
        this.handleReportSubmit(reason, includeEvidence),
      onSendReaction: (id, alt) => {
        void this.handleSendReaction(id, alt);
      },
      onStartGame: (game) => {
        void this.handleStartGame(game);
      },
      onTttCellClick: (cell) => {
        void this.handleTttCellClick(cell);
      },
      onRpsPick: (choice) => {
        void this.handleRpsPick(choice);
      },
      onReplayGame: () => {
        if (this.activeGame) {
          void this.handleStartGame(this.activeGame.kind);
        }
      },
      onCloseGame: () => {
        this.activeGame = null;
      },
      onReplySelect: (reply) => {
        this.pendingReply = reply;
        this.ui.setReplyTarget(reply);
      },
      onReplyCancel: () => {
        this.pendingReply = null;
      },
    });

    this.socket = new ChatSocket({
      onStatusChange: (status) => this.ui.setConnectionStatus(status),
      onMessage: (msg) => this.handleServerMessage(msg),
      onOpen: (wasReconnect) => this.handleSocketOpen(wasReconnect),
      onUnexpectedClose: () => this.handleUnexpectedClose(),
      onBanned: () => this.handleBanned(),
      getToken: () => this.consumeTurnstileToken(),
    });

    window.addEventListener("pagehide", () => {
      this.resetChatSession();
      this.socket.disconnect();
    });

    void this.loadConfig();
  }

  private async loadConfig(): Promise<void> {
    try {
      const res = await fetch("/api/config", { cache: "no-store" });
      if (!res.ok) {
        return;
      }
      const cfg = (await res.json()) as Partial<ClientConfig>;
      if (typeof cfg.contactEmail === "string" && cfg.contactEmail.length > 0) {
        this.ui.setContactEmail(cfg.contactEmail);
      }
      if (typeof cfg.turnstileSiteKey === "string" && cfg.turnstileSiteKey.length > 0) {
        this.turnstileSiteKey = cfg.turnstileSiteKey;
        this.ui.setTurnstileState(true, false);
        await this.initTurnstileWidget(cfg.turnstileSiteKey);
      }
    } catch {
      // Fall back to default config cleanly
    }
  }

  private async initTurnstileWidget(sitekey: string): Promise<void> {
    const api = await this.loadTurnstileScript();
    if (!api) {
      return;
    }
    this.turnstileWidgetId = api.render(this.ui.getTurnstileContainer(), {
      sitekey,
      callback: (token) => {
        this.turnstileToken = token;
        this.ui.setTurnstileState(true, true);
        if (this.tokenWaiter) {
          const resolve = this.tokenWaiter;
          this.tokenWaiter = null;
          resolve(token);
        }
      },
      "expired-callback": () => {
        this.turnstileToken = null;
        this.ui.setTurnstileState(true, false);
      },
      "error-callback": () => {
        this.turnstileToken = null;
        this.ui.setTurnstileState(true, false);
      },
    });
  }

  private loadTurnstileScript(): Promise<TurnstileApi | null> {
    const win = window as Window & { turnstile?: TurnstileApi };
    if (win.turnstile) {
      return Promise.resolve(win.turnstile);
    }
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(win.turnstile ?? null);
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    });
  }

  private consumeTurnstileToken(): Promise<string | null> {
    if (!this.turnstileSiteKey) {
      return Promise.resolve(null);
    }
    if (this.turnstileToken) {
      const token = this.turnstileToken;
      this.turnstileToken = null;
      this.ui.setTurnstileState(true, false);
      return Promise.resolve(token);
    }
    const win = window as Window & { turnstile?: TurnstileApi };
    if (win.turnstile && this.turnstileWidgetId) {
      win.turnstile.reset(this.turnstileWidgetId);
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => {
          if (this.tokenWaiter) {
            this.tokenWaiter = null;
            resolve(null);
          }
        }, 8000);
        this.tokenWaiter = (token) => {
          window.clearTimeout(timer);
          resolve(token);
        };
      });
    }
    return Promise.resolve(null);
  }

  private handleStart(): void {
    this.setPhase("idle");
    this.ui.clearMessages();
    this.ui.appendSystemMessage("sysSearching");
    this.resumeFindOnReconnect = true;
    this.socket.connect();
  }

  private handleSocketOpen(wasReconnect: boolean): void {
    if (this.phase === "landing") {
      return;
    }
    if (this.resumeFindOnReconnect) {
      this.resumeFindOnReconnect = false;
      this.requestFind();
      return;
    }
    if (wasReconnect) {
      this.setPhase("idle");
      this.ui.appendSystemMessage("sysReconnected");
    }
  }

  private handleUnexpectedClose(): void {
    const wasWaiting = this.phase === "waiting";
    this.resetChatSession();
    this.clearTypingTimers();
    this.ui.setTyping(false);

    if (this.phase === "landing") {
      return;
    }

    this.resumeFindOnReconnect = wasWaiting;
    this.setPhase("idle");
    this.ui.appendSystemMessage("sysDisconnected", true);
  }

  private handleBanned(): void {
    this.resetChatSession();
    this.clearTypingTimers();
    this.ui.setTyping(false);
    this.ui.clearInput();
    this.setPhase("idle");
    this.ui.appendSystemMessage("sysBanned", true);
  }

  private handleAction(): void {
    if (this.phase === "matched") {
      this.handleSkip();
    } else if (this.phase === "idle") {
      this.ui.clearMessages();
      this.ui.appendSystemMessage("sysSearching");
      this.requestFind();
    }
  }

  private handleSkip(): void {
    if (this.phase !== "matched" || !this.socket.isConnected()) {
      return;
    }
    const now = Date.now();
    if (this.lastSkipAt > 0 && now - this.lastSkipAt < CLIENT_SKIP_COOLDOWN_MS) {
      this.ui.appendSystemMessage("sysRateLimit", true);
      return;
    }
    this.lastSkipAt = now;
    this.stopLocalTyping();
    this.resetChatSession();
    this.clearTypingTimers();
    this.ui.clearInput();
    this.ui.clearMessages();
    this.ui.appendSystemMessage("sysSkipped");
    this.setPhase("waiting");
    this.socket.send({ type: "skip" });
  }

  private handleBlock(): void {
    if (this.phase !== "matched" || !this.socket.isConnected()) {
      return;
    }
    this.stopLocalTyping();
    this.socket.send({ type: "block" });
    this.resetChatSession();
    this.clearTypingTimers();
    this.ui.clearInput();
    this.setPhase("idle");
    this.ui.appendSystemMessage("sysBlocked");
  }

  private handleReportSubmit(reason: ReportReason, includeEvidence: boolean): void {
    if (this.phase !== "matched" || !this.socket.isConnected()) {
      return;
    }
    this.stopLocalTyping();
    const evidence =
      includeEvidence && this.recentMessages.length > 0
        ? this.recentMessages.slice(-MAX_EVIDENCE_ITEMS)
        : undefined;

    this.socket.send(
      evidence ? { type: "report", reason, evidence } : { type: "report", reason },
    );
    this.resetChatSession();
    this.clearTypingTimers();
    this.ui.clearInput();
    this.setPhase("idle");
    this.ui.appendSystemMessage("sysReported");
  }

  private requestFind(): void {
    if (!this.socket.isConnected()) {
      this.resumeFindOnReconnect = true;
      return;
    }
    this.setPhase("waiting");
    this.socket.send({ type: "find" });
  }

  private handleServerMessage(msg: ServerMsg): void {
    switch (msg.type) {
      case "waiting": {
        this.resetChatSession();
        this.setPhase("waiting");
        return;
      }

      case "matched": {
        this.clearTypingTimers();
        this.recentMessages = [];
        this.ui.clearMessages();
        this.ui.clearInput();
        this.ui.setPartnerCountry(msg.country);
        this.setPhase("matched");
        this.ui.appendSystemMessage("sysMatched");
        void this.startKeyExchange();
        return;
      }

      case "key": {
        if (this.phase !== "matched") {
          return;
        }
        void this.handlePeerKey(msg.publicKey, this.sessionGen);
        return;
      }

      case "msg": {
        if (this.phase !== "matched") {
          return;
        }
        this.hideRemoteTyping();
        if (!this.e2ee.isReady()) {
          if (this.pendingEncryptedMsgs.length < 10) {
            this.pendingEncryptedMsgs.push({ iv: msg.iv, ciphertext: msg.ciphertext });
          }
          return;
        }
        void this.handleIncomingEncryptedMessage(msg.iv, msg.ciphertext, this.sessionGen);
        return;
      }

      case "typing": {
        if (this.phase !== "matched") {
          return;
        }
        this.handleRemoteTyping(msg.active);
        return;
      }

      case "partner_left": {
        this.resetChatSession();
        this.clearTypingTimers();
        this.ui.setTyping(false);
        this.ui.clearInput();
        this.setPhase("idle");
        this.ui.appendSystemMessage("sysPartnerLeft");
        return;
      }

      case "online": {
        this.ui.setOnlineCount(msg.count);
        return;
      }

      case "error": {
        if (msg.code === "rate_limit") {
          this.ui.appendSystemMessage("sysRateLimit", true);
        } else if (msg.code === "banned") {
          this.socket.disconnect();
          this.handleBanned();
        } else {
          this.ui.appendSystemMessage("sysServerError", true);
        }
        return;
      }
    }
  }

  private async startKeyExchange(): Promise<void> {
    this.sessionGen += 1;
    const gen = this.sessionGen;
    this.localKeyReady = false;
    this.pendingPeerKey = null;
    this.e2ee.reset();
    this.ui.setE2EEStatus("handshaking");

    try {
      const publicKey = await this.e2ee.initSession();
      if (gen !== this.sessionGen || this.phase !== "matched") {
        this.e2ee.reset();
        return;
      }
      this.localKeyReady = true;
      this.socket.send({ type: "key", publicKey });

      if (this.pendingPeerKey) {
        const peerKey = this.pendingPeerKey;
        this.pendingPeerKey = null;
        await this.finishKeyExchange(peerKey, gen);
      }
    } catch {
      if (gen === this.sessionGen) {
        this.resetChatSession();
        this.ui.appendSystemMessage("sysKeyError", true);
      }
    }
  }

  private async handlePeerKey(peerPublicKey: string, gen: number): Promise<void> {
    if (gen !== this.sessionGen || this.phase !== "matched") {
      return;
    }
    if (!this.localKeyReady) {
      this.pendingPeerKey = peerPublicKey;
      return;
    }
    if (this.e2ee.isReady()) {
      return;
    }
    await this.finishKeyExchange(peerPublicKey, gen);
  }

  private async finishKeyExchange(peerPublicKey: string, gen: number): Promise<void> {
    try {
      await this.e2ee.derivePeerKey(peerPublicKey);
      if (gen !== this.sessionGen || this.phase !== "matched") {
        this.e2ee.reset();
        return;
      }
      this.ui.setE2EEStatus("ready");
      this.ui.appendSystemMessage("sysEncrypted");

      if (this.pendingEncryptedMsgs.length > 0) {
        const queued = this.pendingEncryptedMsgs.splice(0);
        for (const item of queued) {
          await this.handleIncomingEncryptedMessage(item.iv, item.ciphertext, gen);
        }
      }
    } catch {
      if (gen === this.sessionGen) {
        this.resetChatSession();
        this.ui.appendSystemMessage("sysKeyError", true);
      }
    }
  }

  private async sendEncryptedEnvelope(envelope: ChatEnvelope): Promise<boolean> {
    if (this.phase !== "matched" || !this.e2ee.isReady()) {
      return false;
    }
    const gen = this.sessionGen;
    try {
      const encrypted = await this.e2ee.encrypt(encodeChatEnvelope(envelope));
      if (gen !== this.sessionGen || this.phase !== "matched") {
        return false;
      }
      return this.socket.send({
        type: "msg",
        iv: encrypted.iv,
        ciphertext: encrypted.ciphertext,
      });
    } catch {
      if (gen === this.sessionGen) {
        this.ui.appendSystemMessage("sysKeyError", true);
      }
      return false;
    }
  }

  private async handleSend(text: string): Promise<void> {
    this.stopLocalTyping();
    const msgId = crypto.randomUUID().slice(0, 12);
    const replyTo = this.pendingReply;
    const envelope: ChatEnvelope = replyTo
      ? { k: "text", id: msgId, text, replyTo }
      : { k: "text", id: msgId, text };
    const sent = await this.sendEncryptedEnvelope(envelope);
    if (sent) {
      this.pendingReply = null;
      this.ui.setReplyTarget(null);
      this.pushRecentMessage("me", text);
      this.ui.appendChatMessage("me", text, replyTo ? { msgId, replyTo } : { msgId });
    }
  }

  private async handleSendReaction(id: ReactionId, alt: string): Promise<void> {
    this.stopLocalTyping();
    const msgId = crypto.randomUUID().slice(0, 12);
    const replyTo = this.pendingReply;
    const envelope: ChatEnvelope = replyTo
      ? { k: "gif", id, alt, msgId, replyTo }
      : { k: "gif", id, alt, msgId };
    const sent = await this.sendEncryptedEnvelope(envelope);
    if (sent) {
      this.pendingReply = null;
      this.ui.setReplyTarget(null);
      this.pushRecentMessage("me", `[GIF: ${alt}]`);
      this.ui.appendReactionMessage("me", id, replyTo ? { msgId, replyTo } : { msgId });
    }
  }

  private async handleStartGame(game: "ttt" | "rps"): Promise<void> {
    if (this.phase !== "matched" || !this.e2ee.isReady()) {
      return;
    }
    const gameId = crypto.randomUUID();
    if (game === "ttt") {
      this.activeGame = {
        kind: "ttt",
        gameId,
        board: Array<TttCell>(9).fill(null),
        myMark: "X",
        turn: "X",
        winner: null,
        winLine: null,
      };
      this.renderActiveGame();
      await this.sendEncryptedEnvelope({ k: "game", game: "ttt", action: "start", gameId });
      return;
    }

    this.activeGame = {
      kind: "rps",
      gameId,
      myCommit: null,
      revealedMine: false,
      partnerHash: null,
      partnerChoice: null,
      partnerNonce: null,
      outcome: null,
      invalidProof: false,
    };
    this.renderActiveGame();
    await this.sendEncryptedEnvelope({ k: "game", game: "rps", action: "start", gameId });
  }

  private async handleTttCellClick(cell: number): Promise<void> {
    const g = this.activeGame;
    if (!g || g.kind !== "ttt" || g.winner !== null || g.turn !== g.myMark) {
      return;
    }
    if (cell < 0 || cell > 8 || g.board[cell] !== null) {
      return;
    }
    g.board[cell] = g.myMark;
    const evaluation = evaluateTttBoard(g.board);
    g.winner = evaluation.winner;
    g.winLine = evaluation.line;
    g.turn = g.myMark === "X" ? "O" : "X";
    this.renderActiveGame();

    await this.sendEncryptedEnvelope({
      k: "game",
      game: "ttt",
      action: "move",
      gameId: g.gameId,
      cell,
    });
  }

  private async handleRpsPick(choice: RpsChoice): Promise<void> {
    const g = this.activeGame;
    if (!g || g.kind !== "rps" || g.myCommit !== null || g.outcome !== null || g.invalidProof) {
      return;
    }
    const gameId = g.gameId;
    const commit = await createRpsCommitment(choice);
    if (this.activeGame !== g || g.gameId !== gameId) {
      return;
    }
    g.myCommit = commit;
    this.renderActiveGame();

    await this.sendEncryptedEnvelope({
      k: "game",
      game: "rps",
      action: "commit",
      gameId,
      hash: commit.hash,
    });

    if (g.partnerHash && !g.revealedMine) {
      g.revealedMine = true;
      await this.sendEncryptedEnvelope({
        k: "game",
        game: "rps",
        action: "reveal",
        gameId,
        choice: commit.choice,
        nonce: commit.nonce,
      });
    }

    await this.tryFinalizeRps(g);
  }

  private async handleIncomingGameAction(msg: GameEnvelope): Promise<void> {
    if (msg.game === "ttt") {
      if (msg.action === "start") {
        this.activeGame = {
          kind: "ttt",
          gameId: msg.gameId,
          board: Array<TttCell>(9).fill(null),
          myMark: "O",
          turn: "X",
          winner: null,
          winLine: null,
        };
        this.renderActiveGame();
        return;
      }

      const g = this.activeGame;
      if (!g || g.kind !== "ttt" || g.gameId !== msg.gameId || g.winner !== null) {
        return;
      }
      const partnerMark: TttMark = g.myMark === "X" ? "O" : "X";
      if (g.turn !== partnerMark || g.board[msg.cell] !== null) {
        return;
      }
      g.board[msg.cell] = partnerMark;
      const evaluation = evaluateTttBoard(g.board);
      g.winner = evaluation.winner;
      g.winLine = evaluation.line;
      g.turn = g.myMark;
      this.renderActiveGame();
      return;
    }

    if (msg.action === "start") {
      this.activeGame = {
        kind: "rps",
        gameId: msg.gameId,
        myCommit: null,
        revealedMine: false,
        partnerHash: null,
        partnerChoice: null,
        partnerNonce: null,
        outcome: null,
        invalidProof: false,
      };
      this.renderActiveGame();
      return;
    }

    const g = this.activeGame;
    if (!g || g.kind !== "rps" || g.gameId !== msg.gameId || g.outcome !== null || g.invalidProof) {
      return;
    }

    if (msg.action === "commit") {
      if (g.partnerHash === null) {
        g.partnerHash = msg.hash;
        this.renderActiveGame();
      }
      if (g.myCommit && !g.revealedMine) {
        g.revealedMine = true;
        await this.sendEncryptedEnvelope({
          k: "game",
          game: "rps",
          action: "reveal",
          gameId: g.gameId,
          choice: g.myCommit.choice,
          nonce: g.myCommit.nonce,
        });
      }
      return;
    }

    if (msg.action === "reveal") {
      g.partnerChoice = msg.choice;
      g.partnerNonce = msg.nonce;
      await this.tryFinalizeRps(g);
    }
  }

  private async tryFinalizeRps(g: ActiveRpsGame): Promise<void> {
    if (!g.myCommit || !g.partnerHash || !g.partnerChoice || !g.partnerNonce) {
      return;
    }
    const valid = await verifyRpsCommitment(g.partnerChoice, g.partnerNonce, g.partnerHash);
    if (this.activeGame !== g) {
      return;
    }
    if (!valid) {
      g.invalidProof = true;
      this.renderActiveGame();
      return;
    }
    g.outcome = evaluateRpsRound(g.myCommit.choice, g.partnerChoice);
    this.renderActiveGame();
  }

  private renderActiveGame(): void {
    const g = this.activeGame;
    if (!g) {
      this.ui.hideGamePanel();
      return;
    }
    if (g.kind === "ttt") {
      this.ui.renderTttGame({
        board: g.board,
        myMark: g.myMark,
        turn: g.turn,
        winner: g.winner,
        winLine: g.winLine,
      });
    } else {
      this.ui.renderRpsGame({
        myChoice: g.myCommit?.choice ?? null,
        partnerCommitted: g.partnerHash !== null,
        partnerChoice: g.outcome !== null ? g.partnerChoice : null,
        outcome: g.outcome,
        invalidProof: g.invalidProof,
      });
    }
  }

  private async handleIncomingEncryptedMessage(
    iv: string,
    ciphertext: string,
    gen: number,
  ): Promise<void> {
    try {
      const plaintext = await this.e2ee.decrypt(iv, ciphertext);
      if (gen !== this.sessionGen || this.phase !== "matched") {
        return;
      }
      const envelope = decodeChatEnvelope(plaintext);
      if (envelope.k === "text") {
        this.pushRecentMessage("partner", envelope.text);
        const locale = this.ui.getLocale();
        const filtered = filterIncomingText(envelope.text, locale);
        const msgId = envelope.id ?? crypto.randomUUID().slice(0, 12);
        const replyTo: ReplyPreview | undefined = envelope.replyTo
          ? {
              id: envelope.replyTo.id,
              from: envelope.replyTo.from === "me" ? "partner" : "me",
              text: filterIncomingText(envelope.replyTo.text, locale),
            }
          : undefined;
        this.ui.appendChatMessage(
          "partner",
          filtered,
          replyTo ? { msgId, replyTo } : { msgId },
        );
      } else if (envelope.k === "gif") {
        this.pushRecentMessage("partner", `[GIF: ${envelope.alt}]`);
        const locale = this.ui.getLocale();
        const msgId = envelope.msgId ?? crypto.randomUUID().slice(0, 12);
        const replyTo: ReplyPreview | undefined = envelope.replyTo
          ? {
              id: envelope.replyTo.id,
              from: envelope.replyTo.from === "me" ? "partner" : "me",
              text: filterIncomingText(envelope.replyTo.text, locale),
            }
          : undefined;
        this.ui.appendReactionMessage(
          "partner",
          envelope.id,
          replyTo ? { msgId, replyTo } : { msgId },
        );
      } else {
        await this.handleIncomingGameAction(envelope);
      }
    } catch {
      if (gen === this.sessionGen) {
        this.ui.appendSystemMessage("sysDecryptError", true);
      }
    }
  }

  private pushRecentMessage(from: "me" | "partner", text: string): void {
    this.recentMessages.push({ from, text });
    if (this.recentMessages.length > MAX_EVIDENCE_ITEMS) {
      this.recentMessages.shift();
    }
  }

  private handleInputChange(value: string): void {
    if (this.phase !== "matched" || !this.e2ee.isReady()) {
      return;
    }
    const hasContent = value.trim().length > 0;
    if (!hasContent) {
      this.stopLocalTyping();
      return;
    }

    const now = Date.now();
    if (!this.isSendingTyping || now - this.lastTypingSentAt >= LOCAL_TYPING_HEARTBEAT_MS) {
      this.isSendingTyping = true;
      this.lastTypingSentAt = now;
      this.socket.send({ type: "typing", active: true });
    }

    if (this.localTypingTimer !== null) {
      window.clearTimeout(this.localTypingTimer);
    }
    this.localTypingTimer = window.setTimeout(() => {
      this.stopLocalTyping();
    }, LOCAL_TYPING_IDLE_MS);
  }

  private stopLocalTyping(): void {
    if (this.localTypingTimer !== null) {
      window.clearTimeout(this.localTypingTimer);
      this.localTypingTimer = null;
    }
    if (this.isSendingTyping) {
      this.isSendingTyping = false;
      this.lastTypingSentAt = 0;
      if (this.phase === "matched") {
        this.socket.send({ type: "typing", active: false });
      }
    }
  }

  private handleRemoteTyping(active: boolean): void {
    if (this.remoteTypingTimer !== null) {
      window.clearTimeout(this.remoteTypingTimer);
      this.remoteTypingTimer = null;
    }
    this.ui.setTyping(active);
    if (active) {
      this.remoteTypingTimer = window.setTimeout(() => {
        this.remoteTypingTimer = null;
        this.ui.setTyping(false);
      }, REMOTE_TYPING_TIMEOUT_MS);
    }
  }

  private hideRemoteTyping(): void {
    if (this.remoteTypingTimer !== null) {
      window.clearTimeout(this.remoteTypingTimer);
      this.remoteTypingTimer = null;
    }
    this.ui.setTyping(false);
  }

  private clearTypingTimers(): void {
    if (this.localTypingTimer !== null) {
      window.clearTimeout(this.localTypingTimer);
      this.localTypingTimer = null;
    }
    if (this.remoteTypingTimer !== null) {
      window.clearTimeout(this.remoteTypingTimer);
      this.remoteTypingTimer = null;
    }
    this.isSendingTyping = false;
    this.lastTypingSentAt = 0;
  }

  private resetChatSession(): void {
    this.sessionGen += 1;
    this.localKeyReady = false;
    this.pendingPeerKey = null;
    this.pendingEncryptedMsgs = [];
    this.recentMessages = [];
    this.activeGame = null;
    this.pendingReply = null;
    this.e2ee.reset();
    this.ui.setReplyTarget(null);
    this.ui.hideGamePanel();
    this.ui.setE2EEStatus("hidden");
  }

  private setPhase(phase: ChatPhase): void {
    this.phase = phase;
    this.ui.setPhase(phase);
  }
}

new ChatApp();
