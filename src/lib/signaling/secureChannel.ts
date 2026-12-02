import { concatBytes, fromUtf8, randomBytes, toBase64Url, utf8 } from '../util/bytes';
import { Emitter } from '../util/emitter';
import { createLogger } from '../util/log';
import { seal, unseal } from './crypto';
import type { RelayPool } from './relayPool';

export type Role = 'm' | 'c';

const FRAME_VERSION = 1;
/** Retransmission schedule for unacknowledged messages (ms after the previous attempt). */
const RETRY_SCHEDULE_MS = [600, 1000, 1500, 2500, 3500, 5000, 6000];
const MAX_SEEN_IDS = 512;

export interface IncomingMessage<T = unknown> {
  id: string;
  type: string;
  body: T;
}

interface Envelope {
  /** Message id, unique per message. Used for acknowledgement and de-duplication. */
  i: string;
  /** Message type. */
  t: string;
  /** Body. */
  b?: unknown;
  /** 1 = sender wants an acknowledgement. */
  r?: 1;
}

interface Pending {
  frame: Uint8Array<ArrayBuffer>;
  attempt: number;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface ChannelEvents {
  message: IncomingMessage;
}

export class DeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeliveryError';
  }
}

/**
 * Authenticated, encrypted, acknowledged messaging over untrusted relays.
 *
 * Wire frame: `version(1) | senderRole(1) | nonce(12) | AES-256-GCM ciphertext`.
 * The channel name and sender role are bound in as additional authenticated
 * data, so a relay can neither forge messages, move them to another channel,
 * nor reflect a peer's own messages back at it.
 *
 * Relays may drop, duplicate, delay or reorder frames. Messages are therefore
 * retransmitted until acknowledged and de-duplicated by id; consumers must not
 * rely on ordering (the session protocol tags everything with a generation).
 */
export class SecureChannel {
  readonly events = new Emitter<ChannelEvents>();
  private readonly log;
  private readonly pending = new Map<string, Pending>();
  private readonly seen = new Set<string>();
  private readonly seenOrder: string[] = [];
  private readonly aadOut: Uint8Array<ArrayBuffer>;
  private readonly aadIn: Uint8Array<ArrayBuffer>;
  private unsubscribe: (() => void) | null = null;
  private offReady: (() => void) | null = null;
  private closed = false;
  /** Frames that failed authentication: wrong key, corruption, or someone probing the channel. */
  rejectedFrames = 0;

  constructor(
    private readonly pool: RelayPool,
    readonly channel: string,
    private readonly key: CryptoKey,
    private readonly role: Role,
  ) {
    this.log = createLogger(`chan ${channel.slice(0, 6)}`);
    const peer: Role = role === 'm' ? 'c' : 'm';
    this.aadOut = utf8(`camlink/1|${channel}|${role}`);
    this.aadIn = utf8(`camlink/1|${channel}|${peer}`);
  }

  open(): void {
    if (this.unsubscribe || this.closed) return;
    this.unsubscribe = this.pool.subscribe(this.channel, (data) => void this.receive(data));
    // The moment any relay becomes usable, push out everything still waiting.
    this.offReady = this.pool.events.on('ready', (channel) => {
      if (channel !== this.channel) return;
      for (const item of this.pending.values()) this.pool.publish(this.channel, item.frame);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe?.();
    this.offReady?.();
    this.unsubscribe = this.offReady = null;
    for (const item of this.pending.values()) {
      if (item.timer) clearTimeout(item.timer);
      item.reject(new DeliveryError('Channel closed'));
    }
    this.pending.clear();
    this.events.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Number of relays that can currently carry this channel. */
  readyRelays(): number {
    return this.pool.readyCount(this.channel);
  }

  /**
   * Sends a message and resolves once the peer acknowledged it. Rejects with a
   * DeliveryError if no acknowledgement arrives (peer gone, or no relay in common).
   */
  async send(type: string, body?: unknown): Promise<void> {
    if (this.closed) throw new DeliveryError('Channel closed');
    const id = toBase64Url(randomBytes(9));
    const frame = await this.encode({ i: id, t: type, b: body, r: 1 });
    if (this.closed) throw new DeliveryError('Channel closed');
    return new Promise<void>((resolve, reject) => {
      const item: Pending = { frame, attempt: 0, timer: null, resolve, reject };
      this.pending.set(id, item);
      this.transmit(id, item);
    });
  }

  /** Best-effort send without acknowledgement (used for acks themselves and for "bye"). */
  async post(type: string, body?: unknown): Promise<void> {
    if (this.closed) return;
    const frame = await this.encode({ i: toBase64Url(randomBytes(9)), t: type, b: body });
    if (!this.closed) this.pool.publish(this.channel, frame);
  }

  private transmit(id: string, item: Pending): void {
    this.pool.publish(this.channel, item.frame);
    const wait = RETRY_SCHEDULE_MS[item.attempt];
    if (wait === undefined) {
      this.pending.delete(id);
      item.reject(new DeliveryError('The other device did not answer.'));
      return;
    }
    item.attempt++;
    item.timer = setTimeout(() => {
      if (this.pending.get(id) === item) this.transmit(id, item);
    }, wait);
  }

  private async encode(envelope: Envelope): Promise<Uint8Array<ArrayBuffer>> {
    const sealed = await seal(this.key, utf8(JSON.stringify(envelope)), this.aadOut);
    return concatBytes(new Uint8Array([FRAME_VERSION, this.role.charCodeAt(0)]), sealed);
  }

  private async receive(frame: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.closed || frame.length < 2 + 12 + 16) return;
    if (frame[0] !== FRAME_VERSION) return;
    // Our own publications come back from MQTT brokers; skip them before doing any crypto.
    if (frame[1] === this.role.charCodeAt(0)) return;

    let envelope: Envelope;
    try {
      const plain = await unseal(this.key, frame.slice(2), this.aadIn);
      envelope = JSON.parse(fromUtf8(plain)) as Envelope;
    } catch {
      this.rejectedFrames++;
      return;
    }
    if (this.closed || typeof envelope?.i !== 'string' || typeof envelope.t !== 'string') return;

    if (envelope.t === 'ack') {
      const ackId = (envelope.b as { i?: unknown } | undefined)?.i;
      if (typeof ackId !== 'string') return;
      const item = this.pending.get(ackId);
      if (!item) return;
      if (item.timer) clearTimeout(item.timer);
      this.pending.delete(ackId);
      item.resolve();
      return;
    }

    // Always (re-)acknowledge: our previous ack may have been lost.
    if (envelope.r === 1) void this.post('ack', { i: envelope.i });

    if (this.seen.has(envelope.i)) return;
    this.seen.add(envelope.i);
    this.seenOrder.push(envelope.i);
    if (this.seenOrder.length > MAX_SEEN_IDS) this.seen.delete(this.seenOrder.shift()!);

    this.log.debug(`← ${envelope.t}`);
    this.events.emit('message', { id: envelope.i, type: envelope.t, body: envelope.b });
  }
}
