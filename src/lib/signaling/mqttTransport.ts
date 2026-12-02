import { randomBytes, toHex } from '../util/bytes';
import { Emitter } from '../util/emitter';
import { createLogger } from '../util/log';
import { backoffDelay } from '../util/misc';
import {
  DISCONNECT_PACKET,
  MqttParser,
  PINGREQ_PACKET,
  PacketType,
  decodePublish,
  encodeConnect,
  encodePubAck,
  encodePublish,
  encodeSubscribe,
  encodeUnsubscribe,
  type MqttPacket,
} from './mqttCodec';
import { relayLabel, type RelaySpec } from './relayConfig';
import { MAX_FRAME_BYTES, type RelayTransport, type TransportEvents, type TransportState } from './transport';

const TOPIC_PREFIX = 'camlink/1/';
const KEEP_ALIVE_SECONDS = 45;
const PING_INTERVAL_MS = 20_000;
const PONG_TIMEOUT_MS = 8_000;
const CONNECT_TIMEOUT_MS = 10_000;

/** MQTT-over-WebSocket relay with automatic reconnection and resubscription. */
export class MqttTransport implements RelayTransport {
  readonly events = new Emitter<TransportEvents>();
  readonly label: string;
  private readonly log;
  private state: TransportState = 'idle';
  private lastError: string | null = null;
  private running = false;
  private ws: WebSocket | null = null;
  private readonly parser = new MqttParser();
  private readonly channels = new Set<string>();
  private readonly ready = new Set<string>();
  private readonly pendingSubs = new Map<number, string>();
  private nextPacketId = 1;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly spec: RelaySpec) {
    this.label = relayLabel(spec);
    this.log = createLogger(`mqtt ${this.label}`);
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
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(DISCONNECT_PACKET);
        ws.close();
      } catch {
        /* already gone */
      }
    }
    this.ready.clear();
    this.pendingSubs.clear();
    this.setState('stopped');
  }

  kick(): void {
    if (!this.running) return;
    if (this.state === 'retrying') {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.attempt = 0;
      this.connect();
    } else if (this.state === 'open') {
      // A socket can look open long after iOS suspended it. Prove it is alive.
      this.ping();
    }
  }

  subscribe(channel: string): void {
    if (this.channels.has(channel)) return;
    this.channels.add(channel);
    if (this.state === 'open') this.sendSubscribe(channel);
  }

  unsubscribe(channel: string): void {
    if (!this.channels.delete(channel)) return;
    this.ready.delete(channel);
    if (this.state === 'open') this.rawSend(encodeUnsubscribe(this.packetId(), TOPIC_PREFIX + channel));
  }

  isReady(channel: string): boolean {
    return this.state === 'open' && this.ready.has(channel);
  }

  publish(channel: string, data: Uint8Array<ArrayBuffer>): boolean {
    if (this.state !== 'open' || data.length > MAX_FRAME_BYTES) return false;
    return this.rawSend(encodePublish(TOPIC_PREFIX + channel, data));
  }

  private connect(): void {
    if (!this.running) return;
    this.clearTimers();
    this.parser.reset();
    this.ready.clear();
    this.pendingSubs.clear();
    this.setState('connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.spec.url, ['mqtt']);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Could not open WebSocket';
      this.scheduleRetry();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.connectTimer = setTimeout(() => this.drop(ws, 'Connection timed out'), CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (ws !== this.ws) return;
      // Client ids must be unique per connection on a shared broker.
      const credentials =
        this.spec.username !== undefined ? { username: this.spec.username, password: this.spec.password } : undefined;
      this.rawSend(encodeConnect(`cl-${toHex(randomBytes(8))}`, KEEP_ALIVE_SECONDS, credentials));
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (ws !== this.ws || !(ev.data instanceof ArrayBuffer)) return;
      let packets: MqttPacket[];
      try {
        packets = this.parser.push(new Uint8Array(ev.data));
      } catch (err) {
        this.drop(ws, err instanceof Error ? err.message : 'Protocol error');
        return;
      }
      for (const pkt of packets) this.handle(ws, pkt);
    };
    ws.onerror = () => {
      if (ws === this.ws && !this.lastError) this.lastError = 'Could not reach relay';
    };
    ws.onclose = (ev: CloseEvent) => {
      if (ws !== this.ws) return;
      this.ws = null;
      if (this.state === 'open') this.lastError = `Connection closed (${ev.code})`;
      else if (!this.lastError) this.lastError = `Could not reach relay (${ev.code})`;
      this.scheduleRetry();
    };
  }

  private handle(ws: WebSocket, pkt: MqttPacket): void {
    switch (pkt.type) {
      case PacketType.CONNACK: {
        const code = pkt.body[1] ?? 255;
        if (code !== 0) {
          this.drop(ws, `Broker refused the connection (code ${code})`);
          return;
        }
        if (this.connectTimer) clearTimeout(this.connectTimer);
        this.connectTimer = null;
        this.attempt = 0;
        this.lastError = null;
        this.setState('open');
        this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
        for (const channel of this.channels) this.sendSubscribe(channel);
        break;
      }
      case PacketType.SUBACK: {
        const id = ((pkt.body[0] ?? 0) << 8) | (pkt.body[1] ?? 0);
        const channel = this.pendingSubs.get(id);
        this.pendingSubs.delete(id);
        if (!channel || !this.channels.has(channel)) return;
        if (pkt.body[2] === 0x80) {
          this.lastError = 'Broker refused the subscription';
          this.log.warn('subscription refused');
          return;
        }
        this.ready.add(channel);
        this.events.emit('ready', channel);
        break;
      }
      case PacketType.PUBLISH: {
        let msg;
        try {
          msg = decodePublish(pkt);
        } catch {
          return;
        }
        if (msg.qos === 1 && msg.packetId !== null) this.rawSend(encodePubAck(msg.packetId));
        if (!msg.topic.startsWith(TOPIC_PREFIX)) return;
        const channel = msg.topic.slice(TOPIC_PREFIX.length);
        if (this.channels.has(channel)) this.events.emit('message', { channel, data: msg.payload });
        break;
      }
      case PacketType.PINGRESP:
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = null;
        break;
      default:
        break;
    }
  }

  private ping(): void {
    if (this.state !== 'open' || this.pongTimer) return;
    const ws = this.ws;
    if (!ws || !this.rawSend(PINGREQ_PACKET)) return;
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.drop(ws, 'Relay stopped answering');
    }, PONG_TIMEOUT_MS);
  }

  private sendSubscribe(channel: string): void {
    const id = this.packetId();
    this.pendingSubs.set(id, channel);
    this.rawSend(encodeSubscribe(id, TOPIC_PREFIX + channel));
  }

  private packetId(): number {
    const id = this.nextPacketId;
    this.nextPacketId = id >= 65_535 ? 1 : id + 1;
    return id;
  }

  private rawSend(bytes: Uint8Array<ArrayBuffer>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  private drop(ws: WebSocket, reason: string): void {
    if (ws !== this.ws) return;
    this.lastError = reason;
    this.log.warn(reason);
    this.ws = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    this.clearTimers();
    this.ready.clear();
    this.pendingSubs.clear();
    if (!this.running) return;
    this.setState('retrying');
    const delay = backoffDelay(this.attempt++, 600, 15_000);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) clearTimeout(this.pongTimer);
    this.retryTimer = this.connectTimer = this.pongTimer = null;
    this.pingTimer = null;
  }

  private setState(next: TransportState): void {
    if (this.state === next) return;
    this.state = next;
    this.events.emit('state', next);
  }
}
