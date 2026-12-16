import { parseServerMsg, type ClientMsg, type ServerMsg } from "../shared/protocol";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "reconnecting";

export interface ChatSocketHandlers {
  onStatusChange: (status: ConnectionStatus) => void;
  onMessage: (msg: ServerMsg) => void;
  onOpen: (wasReconnect: boolean) => void;
  onUnexpectedClose: () => void;
  onBanned: () => void;
  getToken?: () => Promise<string | null>;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15000;
const BANNED_CLOSE_CODE = 4003;

export class ChatSocket {
  private ws: WebSocket | null = null;
  private status: ConnectionStatus = "disconnected";
  private intentionalClose = false;
  private hasConnectedOnce = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private opening = false;
  private readonly handlers: ChatSocketHandlers;
  private readonly onBrowserOnline = (): void => {
    if (!this.intentionalClose && this.status === "reconnecting") {
      this.clearReconnectTimer();
      void this.openSocket();
    }
  };

  constructor(handlers: ChatSocketHandlers) {
    this.handlers = handlers;
    window.addEventListener("online", this.onBrowserOnline);
  }

  connect(): void {
    if (
      this.opening ||
      (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING))
    ) {
      return;
    }
    this.intentionalClose = false;
    this.clearReconnectTimer();
    void this.openSocket();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.opening = false;
    this.clearReconnectTimer();
    if (this.ws) {
      try {
        this.ws.close(1000, "Client closing");
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.setStatus("disconnected");
  }

  send(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private buildUrl(token: string | null): string {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const base = `${protocol}//${window.location.host}/ws`;
    if (token && token.length > 0) {
      return `${base}?token=${encodeURIComponent(token)}`;
    }
    return base;
  }

  private async openSocket(): Promise<void> {
    if (this.opening || this.intentionalClose) {
      return;
    }
    this.opening = true;
    this.setStatus(this.hasConnectedOnce ? "reconnecting" : "connecting");

    let token: string | null = null;
    if (this.handlers.getToken) {
      try {
        token = await this.handlers.getToken();
      } catch {
        token = null;
      }
    }

    this.opening = false;
    if (this.intentionalClose) {
      return;
    }

    const ws = new WebSocket(this.buildUrl(token));
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) {
        return;
      }
      const wasReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempt = 0;
      this.setStatus("connected");
      this.handlers.onOpen(wasReconnect);
    });

    ws.addEventListener("message", (event) => {
      if (this.ws !== ws || typeof event.data !== "string") {
        return;
      }
      const msg = parseServerMsg(event.data);
      if (msg) {
        this.handlers.onMessage(msg);
      }
    });

    ws.addEventListener("close", (event) => {
      if (this.ws !== ws) {
        return;
      }
      this.ws = null;
      if (event.code === BANNED_CLOSE_CODE) {
        this.intentionalClose = true;
        this.setStatus("disconnected");
        this.handlers.onBanned();
        return;
      }
      if (this.intentionalClose) {
        this.setStatus("disconnected");
        return;
      }
      this.handlers.onUnexpectedClose();
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // Browser fires close right after error; reconnect is handled in close listener.
    });
  }

  private scheduleReconnect(): void {
    this.setStatus("reconnecting");
    const baseDelay = Math.min(INITIAL_BACKOFF_MS * 2 ** this.reconnectAttempt, MAX_BACKOFF_MS);
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempt += 1;
    this.clearReconnectTimer();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.intentionalClose) {
        void this.openSocket();
      }
    }, baseDelay + jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) {
      return;
    }
    this.status = next;
    this.handlers.onStatusChange(next);
  }
}
