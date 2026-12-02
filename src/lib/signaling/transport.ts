import { Emitter } from '../util/emitter';
import type { RelaySpec } from './relayConfig';

export type TransportState = 'idle' | 'connecting' | 'open' | 'retrying' | 'stopped';

export interface TransportEvents {
  /** Connection state changed. */
  state: TransportState;
  /** `channel` is now subscribed and can carry messages in both directions. */
  ready: string;
  message: { channel: string; data: Uint8Array<ArrayBuffer> };
}

/**
 * A relay is a dumb publish/subscribe pipe for opaque byte strings.
 * Encryption, acknowledgement and de-duplication live above it (SecureChannel).
 */
export interface RelayTransport {
  readonly spec: RelaySpec;
  readonly label: string;
  readonly events: Emitter<TransportEvents>;
  getState(): TransportState;
  getLastError(): string | null;
  start(): void;
  stop(): void;
  /** Reconnect now instead of waiting for the back-off timer (network came back, app was foregrounded). */
  kick(): void;
  subscribe(channel: string): void;
  unsubscribe(channel: string): void;
  isReady(channel: string): boolean;
  /** Returns false when the frame could not be handed to the network right now. */
  publish(channel: string, data: Uint8Array<ArrayBuffer>): boolean;
}

export const CHANNEL_PATTERN = /^[a-f0-9]{32}$/;

/** Frames above this size are refused; SDP plus ICE candidates stay far below it. */
export const MAX_FRAME_BYTES = 60_000;
