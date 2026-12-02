/**
 * Shared wire types for the two CAMLINK roles.
 *
 * Signaling (through relays, end-to-end encrypted, acknowledged):
 *   pairing channel   camera -> monitor  `join`
 *                     monitor -> camera  `welcome` | `reject`
 *   session channel   camera -> monitor  `ready`, `answer`, `ice`, `bye`
 *                     monitor -> camera  `hello`, `offer`, `ice`, `bye`
 *
 * The monitor is always the WebRTC offerer. Every peer connection has a
 * generation number; anything tagged with an older generation is ignored, which
 * makes the protocol immune to relays delivering messages late or out of order.
 *
 * Control (RTCDataChannel, once connected): telemetry and camera remote control.
 */
export const PROTOCOL_VERSION = 1;

export type CodecFamily = 'H265' | 'H264' | 'VP9' | 'AV1' | 'VP8';

export interface DeviceInfo {
  /** Human readable, e.g. "iPhone · Safari 18.4". */
  label: string;
  platform: 'ios' | 'ipados' | 'android' | 'desktop';
  standalone: boolean;
  appVersion: string;
}

// ---------- pairing channel ----------

export interface JoinMessage {
  v: number;
  cameraId: string;
  /** Camera's ephemeral ECDH public key, base64url. */
  pub: string;
  device: DeviceInfo;
}

export interface WelcomeMessage {
  to: string;
  /** Monitor's ephemeral ECDH public key, base64url. Must match the key id in the QR code. */
  pub: string;
  device: DeviceInfo;
  /** Seconds the session stays valid. */
  ttl: number;
}

export type RejectReason = 'busy' | 'expired' | 'version' | 'invalid';

export interface RejectMessage {
  to: string;
  reason: RejectReason;
}

// ---------- session channel ----------

export interface ReadyMessage {
  /** Why the camera wants a (new) peer connection. */
  reason: 'join' | 'resume' | 'recover' | 'codec';
  /** Codec families the camera can encode, most preferred first. */
  codecs: CodecFamily[];
}

export interface HelloMessage {
  reason: 'resume';
}

export interface OfferMessage {
  gen: number;
  seq: number;
  sdp: string;
  /** ICE servers the monitor is using (the camera merges its own). TURN credentials travel encrypted. */
  ice: RTCIceServer[];
  relayOnly: boolean;
  restart: boolean;
  /** Codec families the monitor can decode. */
  codecs: CodecFamily[];
}

export interface AnswerMessage {
  gen: number;
  seq: number;
  sdp: string;
}

export interface IceMessage {
  gen: number;
  c: RTCIceCandidateInit[];
}

export type ByeReason = 'user' | 'expired' | 'replaced' | 'error';

export interface ByeMessage {
  reason: ByeReason;
}

// ---------- data channel ----------

export interface FrameSize {
  w: number;
  h: number;
}

export type QualityLimitation = 'none' | 'cpu' | 'bandwidth' | 'other';

export interface PathInfo {
  /** `lan` = same network; `hotspot` = iOS Personal Hotspot subnet; `linklocal` = cable/no DHCP. */
  kind: 'lan' | 'hotspot' | 'linklocal' | 'internet' | 'relay' | 'unknown';
  localType: string | null;
  remoteType: string | null;
  protocol: string | null;
  relayProtocol: string | null;
  localAddress: string | null;
  remoteAddress: string | null;
  localPort?: number | null;
  remotePort?: number | null;
}

/** What the camera is doing right now. Sent once per second. */
export interface CameraTelemetry {
  /** Frames as delivered by the sensor (after iOS rotation). */
  capture: (FrameSize & { fps: number | null }) | null;
  /** What the user asked for, in landscape terms. */
  requested: (FrameSize & { fps: number }) | null;
  /** Frames as actually encoded and sent. */
  sent: (FrameSize & { fps: number | null }) | null;
  bitrate: number | null;
  targetBitrate: number | null;
  maxBitrate: number | null;
  codec: string | null;
  codecDetail: string | null;
  encoder: string | null;
  hardware: boolean | null;
  encodeMs: number | null;
  limitation: QualityLimitation | null;
  rttMs: number | null;
  lossPct: number | null;
  availableBitrate: number | null;
  path: PathInfo | null;
  battery: { level: number; charging: boolean } | null;
  visible: boolean;
  /** True while iOS has interrupted capture (phone call, Control Centre, app switch…). */
  interrupted: boolean;
  facing: 'user' | 'environment' | 'unknown';
  lens: string | null;
  torch: boolean | null;
  zoom: number | null;
  /** Explanation when the camera could not deliver the requested mode. */
  modeNotice: string | null;
}

export interface MonitorTelemetry {
  received: (FrameSize & { fps: number | null }) | null;
  bitrate: number | null;
  lossPct: number | null;
  jitterMs: number | null;
  latencyMs: number | null;
  decoder: string | null;
  framesDropped: number | null;
  freezes: number | null;
  quality: number;
  recording: boolean;
  visible: boolean;
  battery: { level: number; charging: boolean } | null;
}

export interface RemoteControlDescriptor {
  key: string;
  label: string;
  kind: 'range' | 'toggle' | 'select';
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  value: number | boolean | string | null;
}

/** Everything the monitor needs to draw a remote-control panel for the camera. */
export interface CameraCapsMessage {
  devices: Array<{ id: string; label: string; facing: 'user' | 'environment' | 'unknown' }>;
  deviceId: string | null;
  resolutions: Array<FrameSize & { label: string }>;
  frameRates: number[];
  requested: (FrameSize & { fps: number }) | null;
  controls: RemoteControlDescriptor[];
  /** Controls this camera/browser does not expose, by display name. */
  unavailable: string[];
  codecs: CodecFamily[];
  codec: CodecFamily | 'auto';
  bitrateMode: string;
  priority: 'detail' | 'motion';
}

export type CameraCommand =
  | { name: 'setMode'; width: number; height: number; fps: number }
  | { name: 'selectDevice'; deviceId: string }
  | { name: 'flip' }
  | { name: 'setControl'; key: string; value: number | boolean | string }
  | { name: 'setCodec'; codec: CodecFamily | 'auto' }
  | { name: 'setBitrateMode'; mode: string }
  | { name: 'setPriority'; priority: 'detail' | 'motion' }
  | { name: 'keyframe' };

export type ControlMessage =
  | { t: 'tele'; d: CameraTelemetry }
  | { t: 'mtele'; d: MonitorTelemetry }
  | { t: 'caps'; d: CameraCapsMessage }
  | { t: 'cmd'; id: number; c: CameraCommand }
  | { t: 'res'; id: number; ok: boolean; error?: string }
  | { t: 'ping'; id: number }
  | { t: 'pong'; id: number }
  | { t: 'bye'; reason: ByeReason };

export const DATA_CHANNEL_LABEL = 'camlink';
export const DATA_CHANNEL_ID = 0;

// ---------- timing ----------

/** How long a QR code stays valid before the monitor replaces it. */
export const PAIRING_TTL_SECONDS = 180;
/** An old code keeps working this long after rotation, so a scan in progress is not wasted. */
export const PAIRING_ROTATION_GRACE_MS = 20_000;
/** Absolute lifetime of a paired session. After this the devices must pair again. */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
/** A stored session is only resumed automatically if it was live this recently. */
export const RESUME_WINDOW_MS = 15 * 60 * 1000;
