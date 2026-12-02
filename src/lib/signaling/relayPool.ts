import { Emitter } from '../util/emitter';
import { MqttTransport } from './mqttTransport';
import { type RelaySpec } from './relayConfig';
import { RoomTransport } from './roomTransport';
import type { RelayTransport, TransportState } from './transport';

export interface RelayStatus {
  label: string;
  kind: RelaySpec['kind'];
  state: TransportState;
  error: string | null;
}

export type ChannelHandler = (data: Uint8Array<ArrayBuffer>, via: string) => void;

interface PoolEvents {
  /** Any relay changed state. */
  change: undefined;
  /** A relay can now carry `channel`. */
  ready: string;
}

export function createTransport(spec: RelaySpec): RelayTransport {
  return spec.kind === 'mqtt' ? new MqttTransport(spec) : new RoomTransport(spec);
}

/**
 * Fans every channel out over all configured relays. Signaling stays up as long
 * as a single relay is reachable from both devices.
 */
export class RelayPool {
  readonly events = new Emitter<PoolEvents>();
  readonly transports: RelayTransport[];
  private readonly handlers = new Map<string, Set<ChannelHandler>>();
  private readonly cleanups: Array<() => void> = [];
  private started = false;

  constructor(specs: RelaySpec[], factory: (spec: RelaySpec) => RelayTransport = createTransport) {
    this.transports = specs.map(factory);
    for (const transport of this.transports) {
      transport.events.on('state', () => this.events.emit('change', undefined));
      transport.events.on('ready', (channel) => {
        this.events.emit('ready', channel);
        this.events.emit('change', undefined);
      });
      transport.events.on('message', ({ channel, data }) => {
        const set = this.handlers.get(channel);
        if (!set) return;
        for (const handler of [...set]) handler(data, transport.label);
      });
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const transport of this.transports) transport.start();
    if (typeof window !== 'undefined') {
      // Sockets die silently when iOS suspends the page or the network changes.
      const kick = () => this.kick();
      const onVisible = () => {
        if (document.visibilityState === 'visible') this.kick();
      };
      window.addEventListener('online', kick);
      window.addEventListener('pageshow', kick);
      document.addEventListener('visibilitychange', onVisible);
      this.cleanups.push(() => {
        window.removeEventListener('online', kick);
        window.removeEventListener('pageshow', kick);
        document.removeEventListener('visibilitychange', onVisible);
      });
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    for (const fn of this.cleanups.splice(0)) fn();
    for (const transport of this.transports) transport.stop();
    this.handlers.clear();
  }

  kick(): void {
    for (const transport of this.transports) transport.kick();
  }

  subscribe(channel: string, handler: ChannelHandler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      for (const transport of this.transports) transport.subscribe(channel);
    }
    set.add(handler);
    return () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(channel);
        for (const transport of this.transports) transport.unsubscribe(channel);
      }
    };
  }

  /** Publishes on every relay that is up. Returns how many accepted the frame. */
  publish(channel: string, data: Uint8Array<ArrayBuffer>): number {
    let accepted = 0;
    for (const transport of this.transports) if (transport.publish(channel, data)) accepted++;
    return accepted;
  }

  readyCount(channel: string): number {
    let count = 0;
    for (const transport of this.transports) if (transport.isReady(channel)) count++;
    return count;
  }

  openCount(): number {
    let count = 0;
    for (const transport of this.transports) if (transport.getState() === 'open') count++;
    return count;
  }

  status(): RelayStatus[] {
    return this.transports.map((t) => ({
      label: t.label,
      kind: t.spec.kind,
      state: t.getState(),
      error: t.getLastError(),
    }));
  }
}
