import { Emitter } from '../util/emitter';
import { createLogger } from '../util/log';
import { backoffDelay } from '../util/misc';
import { relayLabel, type RelaySpec } from './relayConfig';
import { MAX_FRAME_BYTES, type RelayTransport, type TransportEvents, type TransportState } from './transport';

const PING_INTERVAL_MS = 20_000;
const PONG_TIMEOUT_MS = 8_000;
const CONNECT_TIMEOUT_MS = 10_000;

interface Room {
  channel: string;
  ws: WebSocket | null;
  open: boolean;
  attempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  connectTimer: ReturnType<typeof setTimeout> | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  pongTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Client for the CAMLINK room relay (server/relay-node, server/relay-cloudflare).
 *
 * Protocol: one WebSocket per channel at `<base>/v1/room/<channel>`. Every
 * binary frame is forwarded verbatim to the other sockets in the same room.
 * The text frame "ping" is answered with "pong" and never forwarded.
 */
export class RoomTransport implements RelayTransport {
  readonly events = new Emitter<TransportEvents>();
  readonly label: string;
  private readonly log;
  private readonly rooms = new Map<string, Room>();
  private state: TransportState = 'idle';
  private lastError: string | null = null;
  private running = false;

  constructor(readonly spec: RelaySpec) {
    this.label = relayLabel(spec);
    this.log = createLogger(`relay ${this.label}`);
  }

  getState(): TransportState {
    return this.state;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const room of this.rooms.values()) this.connect(room);
    this.refreshState();
  }

  stop(): void {
    this.running = false;
    for (const room of this.rooms.values()) this.teardown(room);
    this.setState('stopped');
  }

  kick(): void {
    if (!this.running) return;
    for (const room of this.rooms.values()) {
      if (room.open) this.ping(room);
      else if (!room.ws) {
        room.attempt = 0;
        this.connect(room);
      }
    }
  }

  subscribe(channel: string): void {
    if (this.rooms.has(channel)) return;
    const room: Room = {
      channel,
      ws: null,
      open: false,
      attempt: 0,
      retryTimer: null,
      connectTimer: null,
      pingTimer: null,
      pongTimer: null,
    };
    this.rooms.set(channel, room);
    if (this.running) this.connect(room);
    this.refreshState();
  }

  unsubscribe(channel: string): void {
    const room = this.rooms.get(channel);
    if (!room) return;
    this.rooms.delete(channel);
    this.teardown(room);
    this.refreshState();
  }

  isReady(channel: string): boolean {
    return this.rooms.get(channel)?.open === true;
  }

  publish(channel: string, data: Uint8Array<ArrayBuffer>): boolean {
    const room = this.rooms.get(channel);
    if (!room?.open || !room.ws || room.ws.readyState !== WebSocket.OPEN || data.length > MAX_FRAME_BYTES) {
      return false;
    }
    try {
      room.ws.send(data);
      return true;
    } catch {
      return false;
    }
  }

  private connect(room: Room): void {
    if (!this.running || this.rooms.get(room.channel) !== room) return;
    this.clearTimers(room);
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${this.spec.url}/v1/room/${room.channel}`);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Could not open WebSocket';
      this.scheduleRetry(room);
      return;
    }
    ws.binaryType = 'arraybuffer';
    room.ws = ws;
    room.open = false;
    room.connectTimer = setTimeout(() => this.drop(room, ws, 'Connection timed out'), CONNECT_TIMEOUT_MS);
    this.refreshState();

    ws.onopen = () => {
      if (ws !== room.ws) return;
      if (room.connectTimer) clearTimeout(room.connectTimer);
      room.connectTimer = null;
      room.open = true;
      room.attempt = 0;
      this.lastError = null;
      room.pingTimer = setInterval(() => this.ping(room), PING_INTERVAL_MS);
      this.refreshState();
      this.events.emit('ready', room.channel);
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (ws !== room.ws) return;
      if (typeof ev.data === 'string') {
        if (ev.data === 'pong' && room.pongTimer) {
          clearTimeout(room.pongTimer);
          room.pongTimer = null;
        }
        return;
      }
      if (ev.data instanceof ArrayBuffer) {
        this.events.emit('message', { channel: room.channel, data: new Uint8Array(ev.data) });
      }
    };
    ws.onerror = () => {
      if (ws === room.ws && !this.lastError) this.lastError = 'Could not reach relay';
    };
    ws.onclose = (ev: CloseEvent) => {
      if (ws !== room.ws) return;
      room.ws = null;
      if (room.open) this.lastError = `Connection closed (${ev.code}${ev.reason ? ` ${ev.reason}` : ''})`;
      else if (!this.lastError) this.lastError = `Could not reach relay (${ev.code})`;
      this.scheduleRetry(room);
    };
  }

  private ping(room: Room): void {
    const ws = room.ws;
    if (!room.open || !ws || room.pongTimer) return;
    try {
      ws.send('ping');
    } catch {
      this.drop(room, ws, 'Relay connection lost');
      return;
    }
    room.pongTimer = setTimeout(() => {
      room.pongTimer = null;
      this.drop(room, ws, 'Relay stopped answering');
    }, PONG_TIMEOUT_MS);
  }

  private drop(room: Room, ws: WebSocket, reason: string): void {
    if (ws !== room.ws) return;
    this.lastError = reason;
    this.log.warn(reason);
    room.ws = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    this.scheduleRetry(room);
  }

  private scheduleRetry(room: Room): void {
    this.clearTimers(room);
    room.open = false;
    this.refreshState();
    if (!this.running || this.rooms.get(room.channel) !== room) return;
    room.retryTimer = setTimeout(
      () => {
        room.retryTimer = null;
        this.connect(room);
      },
      backoffDelay(room.attempt++, 600, 15_000),
    );
  }

  private teardown(room: Room): void {
    this.clearTimers(room);
    const ws = room.ws;
    room.ws = null;
    room.open = false;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  private clearTimers(room: Room): void {
    if (room.retryTimer) clearTimeout(room.retryTimer);
    if (room.connectTimer) clearTimeout(room.connectTimer);
    if (room.pingTimer) clearInterval(room.pingTimer);
    if (room.pongTimer) clearTimeout(room.pongTimer);
    room.retryTimer = room.connectTimer = room.pongTimer = null;
    room.pingTimer = null;
  }

  private refreshState(): void {
    if (!this.running) return;
    const rooms = [...this.rooms.values()];
    let next: TransportState;
    if (rooms.length === 0) next = 'idle';
    else if (rooms.some((r) => r.open)) next = 'open';
    else if (rooms.some((r) => r.ws)) next = 'connecting';
    else next = 'retrying';
    this.setState(next);
  }

  private setState(next: TransportState): void {
    if (this.state === next) return;
    this.state = next;
    this.events.emit('state', next);
  }
}
