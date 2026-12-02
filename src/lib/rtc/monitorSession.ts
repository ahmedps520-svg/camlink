import { watchBattery, type BatteryReading } from '../platform/battery';
import { deviceInfo } from '../platform/env';
import {
  deriveSessionSecrets,
  derivePairingKeys,
  ecdhSharedSecret,
  generateEcdhIdentity,
  importAesKey,
  keyId,
  type EcdhIdentity,
} from '../signaling/crypto';
import { buildPairingUrl, encodeTicket, SECRET_LENGTH, type PairingTicket } from '../signaling/pairing';
import { effectiveRelayConfig } from '../signaling/relayConfig';
import { RelayPool, type RelayStatus } from '../signaling/relayPool';
import { SecureChannel, type IncomingMessage } from '../signaling/secureChannel';
import { fromBase64Url, randomBytes, toBase64Url } from '../util/bytes';
import { createLogger } from '../util/log';
import { errorMessage, SerialQueue, sleep } from '../util/misc';
import { Store } from '../util/store';
import { orderReceiveCodecs, receiveCodecFamilies } from './codecs';
import { resolveIceSetup, type IceSetup } from './iceConfig';
import {
  CandidateBatcher,
  CandidateBook,
  closePeerConnection,
  createControlChannel,
  isConnected,
  parseControl,
  sendControl,
} from './peerUtils';
import {
  PAIRING_ROTATION_GRACE_MS,
  PAIRING_TTL_SECONDS,
  PROTOCOL_VERSION,
  SESSION_TTL_SECONDS,
  type AnswerMessage,
  type ByeReason,
  type CameraCapsMessage,
  type CameraCommand,
  type CameraTelemetry,
  type CodecFamily,
  type ControlMessage,
  type DeviceInfo,
  type IceMessage,
  type JoinMessage,
  type MonitorTelemetry,
  type OfferMessage,
  type ReadyMessage,
  type RejectReason,
  type WelcomeMessage,
} from './protocol';
import {
  buildAlerts,
  estimateLatency,
  RollingMedian,
  scoreLink,
  type LatencyBreakdown,
  type LinkAlert,
  type LinkQuality,
} from './quality';
import { clearSession, loadResumableSession, saveSession, touchSession, type StoredSession } from './sessionStore';
import { ReceiverStatsReader, type ReceiverSample } from './stats';

const log = createLogger('monitor');

export type MonitorPhase = 'starting' | 'pairing' | 'connecting' | 'live' | 'reconnecting';

export interface PairingView {
  url: string;
  token: string;
  issuedAt: number;
  expiresAt: number;
}

export interface LinkProblem {
  title: string;
  detail: string;
}

export interface MonitorState {
  phase: MonitorPhase;
  relays: RelayStatus[];
  relaysOpen: number;
  /** True when this device uses a relay list typed into Settings instead of the built-in one. */
  relayOverride: boolean;
  pairing: PairingView | null;
  /** Waiting for a previously paired camera after a reload. */
  resuming: boolean;
  camera: DeviceInfo | null;
  stream: MediaStream | null;
  /** A frame of the current connection has reached the screen. */
  hasVideo: boolean;
  /** This session has been live at least once, so a drop is a reconnect rather than a first connection. */
  everLive: boolean;
  /** The link is being rebuilt on purpose (the camera asked for another codec), not because it failed. */
  switchingCodec: boolean;
  iceState: RTCIceConnectionState;
  channelOpen: boolean;
  reconnectAttempt: number;
  stats: ReceiverSample | null;
  cameraTelemetry: CameraTelemetry | null;
  cameraCaps: CameraCapsMessage | null;
  /** The camera's control channel has been heard from in the last few seconds. */
  cameraAlive: boolean;
  latency: LatencyBreakdown | null;
  quality: LinkQuality;
  alerts: LinkAlert[];
  /** Short-lived message, e.g. "The camera disconnected." */
  notice: string | null;
  /** Something is wrong and the app is still trying; explains what the user can do. */
  problem: LinkProblem | null;
  ice: Pick<IceSetup, 'hasTurn' | 'relayOnly' | 'turnSource'> | null;
  sessionExpiresAt: number | null;
  recording: boolean;
  battery: BatteryReading | null;
}

interface PairingOffer {
  ticket: PairingTicket;
  identity: EcdhIdentity;
  channel: SecureChannel;
  expiresAtMs: number;
  view: PairingView;
  retireTimer: ReturnType<typeof setTimeout> | null;
}

const NO_SIGNAL: LinkQuality = { score: 0, bars: 0, label: 'No signal', worst: null };
const KNOWN_FAMILIES: CodecFamily[] = ['H265', 'H264', 'VP9', 'AV1', 'VP8'];

/** Replace the QR code this long before it expires, so a code on screen is never about to die. */
const ROTATE_BEFORE_EXPIRY_MS = 15_000;
const READY_TIMEOUT_MS = 20_000;
const CONNECT_TIMEOUT_MS = 15_000;
const DISCONNECT_GRACE_MS = 2_500;
const RESUME_GIVE_UP_MS = 25_000;
const CAMERA_SILENCE_MS = 3_500;
const COMMAND_TIMEOUT_MS = 8_000;
const STALL_KEYFRAME_MS = 4_000;
const STALL_REBUILD_MS = 12_000;

/**
 * The monitor (receiver) side of a CAMLINK link.
 *
 * Owns pairing (QR tickets and their rotation), the encrypted signaling
 * session, the RTCPeerConnection and its recovery. The monitor is always the
 * WebRTC offerer, so it alone decides when a connection is restarted or rebuilt.
 */
export class MonitorSession {
  readonly store: Store<MonitorState>;
  private pool: RelayPool | null = null;
  private relayConfig = '';
  private relayOverride = false;
  private ice: IceSetup | null = null;
  private offers: PairingOffer[] = [];
  private issuing = false;
  private binding = false;
  private session: StoredSession | null = null;
  private channel: SecureChannel | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private gen = 0;
  private offerSeq = 0;
  private cameraCodecs: CodecFamily[] = [];
  private pendingRemote: RTCIceCandidateInit[] = [];
  private batcher: CandidateBatcher | null = null;
  private readonly book = new CandidateBook();
  private readonly queue = new SerialQueue();
  private readonly statsReader = new ReceiverStatsReader();
  private readonly latencySamples = new RollingMedian(60);
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private recoverTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private resumeStartedAt = 0;
  private lastCameraHeard = 0;
  private lastFramesDecoded: number | null = null;
  private lastFrameProgressAt = 0;
  private lastKeyframeRequestAt = 0;
  private lastFreezeCount: number | null = null;
  private lastFreezeAt = 0;
  private lastTouch = 0;
  private commandSeq = 0;
  private readonly commands = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private stopBattery: (() => void) | null = null;
  private started = false;
  private disposed = false;
  private ticking = false;

  constructor() {
    this.store = new Store<MonitorState>({
      phase: 'starting',
      relays: [],
      relaysOpen: 0,
      relayOverride: false,
      pairing: null,
      resuming: false,
      camera: null,
      stream: null,
      hasVideo: false,
      everLive: false,
      switchingCodec: false,
      iceState: 'new',
      channelOpen: false,
      reconnectAttempt: 0,
      stats: null,
      cameraTelemetry: null,
      cameraCaps: null,
      cameraAlive: false,
      latency: null,
      quality: NO_SIGNAL,
      alerts: [],
      notice: null,
      problem: null,
      ice: null,
      sessionExpiresAt: null,
      recording: false,
      battery: null,
    });
  }

  // ---------- lifecycle ----------

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;

    const relay = effectiveRelayConfig();
    this.relayConfig = relay.config;
    this.relayOverride = relay.isOverride;
    const pool = new RelayPool(relay.specs);
    this.pool = pool;
    pool.events.on('change', () => this.syncRelays());
    pool.start();
    this.syncRelays();
    this.store.set({ relayOverride: relay.isOverride });

    this.stopBattery = watchBattery((battery) => this.store.set({ battery }));
    this.tickTimer = setInterval(() => void this.tick(), 1000);

    this.ice = await resolveIceSetup();
    if (this.disposed) return;
    this.store.set({ ice: { hasTurn: this.ice.hasTurn, relayOnly: this.ice.relayOnly, turnSource: this.ice.turnSource } });

    const stored = loadResumableSession('monitor');
    if (stored && stored.relays === relay.config) {
      await this.resume(stored);
    } else {
      if (stored) clearSession('monitor');
      await this.beginPairing();
    }
  }

  /** Releases everything. A paired session stays stored so a page reload can pick it up again. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimers();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.stopBattery?.();
    this.closePeer();
    this.closeOffers();
    this.channel?.close();
    this.channel = null;
    this.pool?.stop();
    this.pool = null;
    for (const pending of this.commands.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Session closed'));
    }
    this.commands.clear();
  }

  /** Ends the current session (if any) and shows a fresh pairing code. Codes issued earlier stop working at once. */
  async disconnect(notice?: string): Promise<void> {
    if (this.disposed) return;
    await this.farewell('user');
    if (this.disposed) return;
    await this.beginPairing(notice);
  }

  /** Alias kept for clarity at call sites: "Re-pair" always means a brand-new code. */
  repair(): Promise<void> {
    return this.disconnect();
  }

  /** Tells the camera to end the session, then releases everything (used when leaving the monitor screen). */
  leave(): void {
    clearSession('monitor');
    void this.farewell('user').finally(() => this.dispose());
  }

  // ---------- public controls ----------

  /** Remote-controls the camera. Resolves once the camera confirmed the change. */
  sendCommand(command: CameraCommand): Promise<void> {
    const id = ++this.commandSeq;
    if (!sendControl(this.dc, { t: 'cmd', id, c: command })) {
      return Promise.reject(new Error('The camera is not connected.'));
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.commands.delete(id);
        reject(new Error('The camera did not respond.'));
      }, COMMAND_TIMEOUT_MS);
      this.commands.set(id, { resolve, reject, timer });
    });
  }

  setRecording(recording: boolean): void {
    this.store.set({ recording });
  }

  /** Called by the video view for each presented frame that carries a capture timestamp. */
  noteFrameLatency(ms: number): void {
    if (ms > 0 && ms < 10_000) this.latencySamples.push(ms);
  }

  /** Called by the video view when the first frame of a stream is on screen. */
  noteVideoPlaying(): void {
    if (!this.store.get().hasVideo) {
      this.store.set({ hasVideo: true });
      log.info('first frame on screen');
    }
  }

  dismissNotice(): void {
    this.store.set({ notice: null });
  }

  // ---------- pairing ----------

  private async beginPairing(notice?: string): Promise<void> {
    this.clearTimers();
    this.closePeer();
    // Starting over invalidates every code handed out so far. Only the routine
    // refresh in tick() lets the previous code linger for a few seconds.
    this.closeOffers();
    this.store.set({ pairing: null });
    this.channel?.close();
    this.channel = null;
    this.session = null;
    clearSession('monitor');
    this.cameraCodecs = [];
    this.store.set({
      phase: 'pairing',
      resuming: false,
      camera: null,
      stream: null,
      hasVideo: false,
      everLive: false,
      switchingCodec: false,
      iceState: 'new',
      channelOpen: false,
      reconnectAttempt: 0,
      stats: null,
      cameraTelemetry: null,
      cameraCaps: null,
      cameraAlive: false,
      latency: null,
      quality: NO_SIGNAL,
      alerts: [],
      problem: null,
      sessionExpiresAt: null,
      recording: false,
    });
    if (notice) this.flashNotice(notice);
    await this.issueTicket();
  }

  private async issueTicket(): Promise<void> {
    const pool = this.pool;
    if (!pool || this.issuing || this.disposed) return;
    this.issuing = true;
    try {
      const identity = await generateEcdhIdentity();
      const secret = randomBytes(SECRET_LENGTH);
      const expiresAt = Math.floor(Date.now() / 1000) + PAIRING_TTL_SECONDS;
      const ticket: PairingTicket = {
        version: 1,
        secret,
        expiresAt,
        monitorKeyId: await keyId(identity.publicRaw),
        // The camera must rendezvous on the same relays. Only spelled out when they differ from the build default.
        relays: this.relayOverride ? this.relayConfig : undefined,
      };
      const keys = await derivePairingKeys(secret);
      if (this.disposed || this.session) return;

      const token = encodeTicket(ticket);
      const view: PairingView = { url: buildPairingUrl(token), token, issuedAt: Date.now(), expiresAt: expiresAt * 1000 };
      const channel = new SecureChannel(pool, keys.channel, keys.key, 'm');
      const offer: PairingOffer = { ticket, identity, channel, expiresAtMs: expiresAt * 1000, view, retireTimer: null };
      channel.events.on('message', (msg) => {
        if (msg.type === 'join') void this.onJoin(offer, msg.body as JoinMessage);
      });
      channel.open();

      // The previous code keeps working briefly so a scan already in progress still succeeds.
      for (const old of this.offers) {
        if (old.retireTimer) continue;
        old.retireTimer = setTimeout(() => {
          old.channel.close();
          this.offers = this.offers.filter((o) => o !== old);
        }, PAIRING_ROTATION_GRACE_MS);
      }
      this.offers.push(offer);
      this.store.set({ pairing: view });
      log.info(`pairing code issued, valid ${PAIRING_TTL_SECONDS}s`);
    } catch (err) {
      log.error('could not create a pairing code:', err);
      this.store.set({ problem: { title: 'Could not create a pairing code', detail: errorMessage(err) } });
    } finally {
      this.issuing = false;
    }
  }

  private closeOffers(): void {
    for (const offer of this.offers) {
      if (offer.retireTimer) clearTimeout(offer.retireTimer);
      offer.channel.close();
    }
    this.offers = [];
  }

  private reject(offer: PairingOffer, cameraId: string, reason: RejectReason): void {
    void offer.channel.post('reject', { to: cameraId, reason });
  }

  private async onJoin(offer: PairingOffer, body: JoinMessage): Promise<void> {
    if (!body || typeof body.cameraId !== 'string' || typeof body.pub !== 'string') return;
    // First camera wins. Anyone else holding the same code is turned away.
    if (this.binding || this.session) {
      this.reject(offer, body.cameraId, 'busy');
      return;
    }
    if (body.v !== PROTOCOL_VERSION) {
      this.reject(offer, body.cameraId, 'version');
      return;
    }
    if (Date.now() > offer.expiresAtMs + PAIRING_ROTATION_GRACE_MS) {
      this.reject(offer, body.cameraId, 'expired');
      return;
    }

    this.binding = true;
    try {
      let cameraPublic: Uint8Array<ArrayBuffer>;
      try {
        cameraPublic = fromBase64Url(body.pub);
      } catch {
        this.reject(offer, body.cameraId, 'invalid');
        return;
      }
      const shared = await ecdhSharedSecret(offer.identity.privateKey, cameraPublic);
      const secrets = await deriveSessionSecrets(shared, offer.ticket.secret, cameraPublic, offer.identity.publicRaw);
      const now = Date.now();
      const session: StoredSession = {
        role: 'monitor',
        channel: secrets.channel,
        keyRaw: secrets.keyRaw,
        cameraId: body.cameraId,
        createdAt: now,
        expiresAt: now + SESSION_TTL_SECONDS * 1000,
        lastActive: now,
        peer: sanitiseDevice(body.device),
        relays: this.relayConfig,
      };
      // Listen on the session channel before answering, so the camera's first message cannot be missed.
      await this.openSession(session);
      this.store.set({ phase: 'connecting', camera: session.peer, sessionExpiresAt: session.expiresAt, problem: null });

      const welcome: WelcomeMessage = {
        to: body.cameraId,
        pub: toBase64Url(offer.identity.publicRaw),
        device: deviceInfo(),
        ttl: SESSION_TTL_SECONDS,
      };
      await offer.channel.send('welcome', welcome);
      if (this.disposed) return;

      // Paired. The QR code is dead from here on: its channel is closed and its secret is discarded.
      saveSession(session);
      this.closeOffers();
      this.store.set({ pairing: null });
      log.info(`paired with ${session.peer?.label ?? 'camera'}`);
      this.armReadyTimer();
    } catch (err) {
      log.warn('pairing attempt failed:', err);
      this.channel?.close();
      this.channel = null;
      this.session = null;
      const current = this.offers[this.offers.length - 1];
      this.store.set({ phase: 'pairing', camera: null, sessionExpiresAt: null, pairing: current?.view ?? null });
      if (!current) await this.issueTicket();
    } finally {
      this.binding = false;
    }
  }

  // ---------- session ----------

  private async openSession(session: StoredSession): Promise<void> {
    const pool = this.pool;
    if (!pool) throw new Error('Signaling is not running');
    this.session = session;
    const key = await importAesKey(session.keyRaw);
    const channel = new SecureChannel(pool, session.channel, key, 'm');
    channel.events.on('message', (msg) => this.onSessionMessage(msg));
    channel.open();
    this.channel?.close();
    this.channel = channel;
  }

  private async resume(stored: StoredSession): Promise<void> {
    log.info('resuming the previous session');
    await this.openSession(stored);
    this.resumeStartedAt = Date.now();
    this.store.set({
      phase: 'reconnecting',
      resuming: true,
      camera: stored.peer,
      pairing: null,
      sessionExpiresAt: stored.expiresAt,
    });
    this.sendHello();
  }

  /** After a reload the monitor has no peer connection; ask the camera to start a new one. */
  private sendHello(): void {
    const channel = this.channel;
    if (!channel || this.disposed) return;
    channel.send('hello', { reason: 'resume' }).then(
      () => undefined,
      () => {
        if (this.channel !== channel || !this.store.get().resuming) return;
        this.helloTimer = setTimeout(() => this.sendHello(), 2000);
      },
    );
  }

  private onSessionMessage(msg: IncomingMessage): void {
    switch (msg.type) {
      case 'ready':
        this.onReady(msg.body as ReadyMessage);
        break;
      case 'answer':
        void this.queue.run(() => this.onAnswer(msg.body as AnswerMessage));
        break;
      case 'ice':
        void this.queue.run(() => this.onRemoteIce(msg.body as IceMessage));
        break;
      case 'bye':
        this.onPeerBye((msg.body as { reason?: ByeReason } | undefined)?.reason ?? 'user');
        break;
      default:
        break;
    }
  }

  private onReady(body: ReadyMessage): void {
    if (!this.session) return;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    if (this.helloTimer) clearTimeout(this.helloTimer);
    this.helloTimer = null;
    const codecs = Array.isArray(body?.codecs) ? body.codecs.filter((c) => KNOWN_FAMILIES.includes(c)) : [];
    this.cameraCodecs = codecs;
    log.info(`camera ready (${body?.reason ?? '?'}), codecs ${codecs.join(' > ') || 'unspecified'}`);
    this.store.set({ resuming: false, switchingCodec: body?.reason === 'codec' && this.store.get().phase === 'live' });
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    this.recoverTimer = null;
    void this.queue.run(() => this.startGeneration());
  }

  private onPeerBye(reason: ByeReason): void {
    if (!this.session) return;
    log.info(`camera ended the session (${reason})`);
    const text =
      reason === 'expired'
        ? 'The session expired. Scan the new code to pair again.'
        : reason === 'replaced'
          ? 'The camera paired with another monitor.'
          : 'The camera disconnected.';
    void this.beginPairing(text);
  }

  private sayBye(reason: ByeReason): void {
    sendControl(this.dc, { t: 'bye', reason });
    void this.channel?.post('bye', { reason });
  }

  /** Says goodbye on both paths and gives the messages a moment to leave before anything is closed. */
  private async farewell(reason: ByeReason): Promise<void> {
    if (!this.session) return;
    sendControl(this.dc, { t: 'bye', reason });
    await Promise.race([this.channel?.post('bye', { reason }) ?? Promise.resolve(), sleep(400)]);
    await sleep(120);
  }

  // ---------- peer connection ----------

  private async startGeneration(): Promise<void> {
    const channel = this.channel;
    if (!this.session || !channel || this.disposed) return;
    this.closePeer();
    const gen = Math.max(Date.now(), this.gen + 1);
    this.gen = gen;
    this.offerSeq = 0;

    const ice = await resolveIceSetup();
    if (this.channel !== channel || this.gen !== gen) return;
    this.ice = ice;

    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({
        iceServers: ice.servers,
        iceTransportPolicy: ice.relayOnly ? 'relay' : 'all',
        bundlePolicy: 'max-bundle',
      });
    } catch (err) {
      log.error('RTCPeerConnection could not be created:', err);
      this.store.set({ problem: { title: 'WebRTC could not start', detail: errorMessage(err) } });
      return;
    }
    this.pc = pc;

    const transceiver = pc.addTransceiver('video', { direction: 'recvonly' });
    this.preferCodecs(transceiver);
    this.tuneReceiver(transceiver.receiver);
    this.dc = createControlChannel(pc);
    this.wireControlChannel(this.dc, pc);

    const batcher = new CandidateBatcher((batch) => {
      channel.send('ice', { gen, c: batch } satisfies IceMessage).catch(() => undefined);
    });
    this.batcher = batcher;
    pc.onicecandidate = (ev) => {
      if (pc !== this.pc || !ev.candidate?.candidate) return;
      this.book.addLocal(ev.candidate.candidate);
      batcher.add(ev.candidate);
    };
    pc.oniceconnectionstatechange = () => this.onConnectionState(pc);
    pc.onconnectionstatechange = () => this.onConnectionState(pc);

    this.statsReader.reset();
    this.latencySamples.clear();
    this.lastFramesDecoded = null;
    this.lastFrameProgressAt = Date.now();
    this.lastFreezeCount = null;
    this.store.set({
      stream: new MediaStream([transceiver.receiver.track]),
      hasVideo: false,
      iceState: 'new',
      channelOpen: false,
      stats: null,
      latency: null,
      ice: { hasTurn: ice.hasTurn, relayOnly: ice.relayOnly, turnSource: ice.turnSource },
      phase: this.store.get().phase === 'live' ? 'reconnecting' : this.store.get().phase,
    });

    await this.sendOffer(pc, false);
  }

  /** Puts the camera's preferred codec first; the sender uses the first codec of the negotiated list. */
  private preferCodecs(transceiver: RTCRtpTransceiver): void {
    if (this.cameraCodecs.length === 0 || typeof transceiver.setCodecPreferences !== 'function') return;
    try {
      const capabilities = RTCRtpReceiver.getCapabilities('video')?.codecs;
      if (!capabilities?.length) return;
      transceiver.setCodecPreferences(orderReceiveCodecs(capabilities, this.cameraCodecs));
    } catch (err) {
      log.warn('codec preference not applied:', err);
    }
  }

  /** Asks for the smallest playout buffer the browser allows. A no-op where the property is absent. */
  private tuneReceiver(receiver: RTCRtpReceiver): void {
    const tunable = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number | null };
    try {
      if ('jitterBufferTarget' in tunable) tunable.jitterBufferTarget = 0;
      if ('playoutDelayHint' in tunable) tunable.playoutDelayHint = 0;
    } catch (err) {
      log.debug('playout delay hint rejected:', err);
    }
  }

  private async sendOffer(pc: RTCPeerConnection, restart: boolean): Promise<void> {
    const channel = this.channel;
    const ice = this.ice;
    if (!channel || !ice || pc !== this.pc) return;
    const gen = this.gen;
    const seq = ++this.offerSeq;
    try {
      const offer = await pc.createOffer(restart ? { iceRestart: true } : undefined);
      if (pc !== this.pc) return;
      await pc.setLocalDescription(offer);
    } catch (err) {
      log.error('could not create an offer:', err);
      this.scheduleRecovery('offer failed');
      return;
    }
    const message: OfferMessage = {
      gen,
      seq,
      sdp: pc.localDescription?.sdp ?? '',
      ice: ice.servers,
      relayOnly: ice.relayOnly,
      restart,
      codecs: receiveCodecFamilies(),
    };
    log.info(`offer ${restart ? '(ICE restart) ' : ''}sent, gen ${gen % 100000} seq ${seq}`);
    this.armConnectTimer(pc);
    channel.send('offer', message).catch(() => {
      if (pc !== this.pc || this.offerSeq !== seq) return;
      // The camera cannot be reached through any relay: it is offline, asleep or in the background.
      this.store.set({
        problem: {
          title: 'The camera is not answering',
          detail: 'Make sure CAMLINK is open and in front on the iPhone, and that the iPhone is online.',
        },
      });
    });
  }

  private async onAnswer(body: AnswerMessage): Promise<void> {
    const pc = this.pc;
    if (!pc || !body || body.gen !== this.gen || body.seq !== this.offerSeq) return;
    if (pc.signalingState !== 'have-local-offer') return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: body.sdp });
    } catch (err) {
      log.error('answer rejected:', err);
      this.scheduleRecovery('bad answer');
      return;
    }
    const queued = this.pendingRemote;
    this.pendingRemote = [];
    for (const candidate of queued) await this.addRemoteCandidate(pc, candidate);
  }

  private async onRemoteIce(body: IceMessage): Promise<void> {
    const pc = this.pc;
    if (!pc || !body || body.gen !== this.gen || !Array.isArray(body.c)) return;
    for (const candidate of body.c) {
      this.book.addRemote(candidate.candidate);
      if (pc.remoteDescription) await this.addRemoteCandidate(pc, candidate);
      else this.pendingRemote.push(candidate);
    }
  }

  private async addRemoteCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await pc.addIceCandidate(candidate);
    } catch (err) {
      // Candidates from before an ICE restart are refused by design; anything else is worth a log line.
      log.debug('remote candidate ignored:', errorMessage(err));
    }
  }

  private wireControlChannel(dc: RTCDataChannel, pc: RTCPeerConnection): void {
    dc.onopen = () => {
      if (pc !== this.pc) return;
      this.lastCameraHeard = Date.now();
      this.store.set({ channelOpen: true });
    };
    dc.onclose = () => {
      if (pc === this.pc) this.store.set({ channelOpen: false });
    };
    dc.onmessage = (ev) => {
      if (pc !== this.pc) return;
      const msg = parseControl(ev.data);
      if (msg) this.onControl(msg);
    };
  }

  private onControl(msg: ControlMessage): void {
    this.lastCameraHeard = Date.now();
    switch (msg.t) {
      case 'tele':
        this.store.set({ cameraTelemetry: msg.d, cameraAlive: true });
        break;
      case 'caps':
        this.store.set({ cameraCaps: msg.d });
        break;
      case 'res': {
        const pending = this.commands.get(msg.id);
        if (!pending) break;
        clearTimeout(pending.timer);
        this.commands.delete(msg.id);
        if (msg.ok) pending.resolve();
        else pending.reject(new Error(msg.error || 'The camera refused the change.'));
        break;
      }
      case 'ping':
        sendControl(this.dc, { t: 'pong', id: msg.id });
        break;
      case 'bye':
        this.onPeerBye(msg.reason);
        break;
      default:
        break;
    }
  }

  private closePeer(): void {
    this.batcher?.dispose();
    this.batcher = null;
    if (this.dc) {
      this.dc.onopen = this.dc.onclose = this.dc.onmessage = null;
      try {
        this.dc.close();
      } catch {
        /* ignore */
      }
    }
    this.dc = null;
    closePeerConnection(this.pc);
    this.pc = null;
    this.pendingRemote = [];
    this.book.clear();
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.connectTimer = this.disconnectTimer = null;
  }

  // ---------- connection state and recovery ----------

  private onConnectionState(pc: RTCPeerConnection): void {
    if (pc !== this.pc) return;
    const ice = pc.iceConnectionState;
    this.store.set({ iceState: ice });
    if (ice === 'connected' || ice === 'completed') {
      if (this.connectTimer) clearTimeout(this.connectTimer);
      if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
      if (this.recoverTimer) clearTimeout(this.recoverTimer);
      this.connectTimer = this.disconnectTimer = this.recoverTimer = null;
      if (this.store.get().phase !== 'live') log.info(`connected (${ice})`);
      this.lastFrameProgressAt = Date.now();
      this.store.set({ phase: 'live', everLive: true, switchingCodec: false, reconnectAttempt: 0, problem: null, resuming: false });
      touchSession('monitor');
    } else if (ice === 'disconnected') {
      log.warn('link interrupted');
      if (this.store.get().phase === 'live') this.store.set({ phase: 'reconnecting' });
      // Brief interruptions heal by themselves; only step in if this one lasts.
      if (!this.disconnectTimer) {
        this.disconnectTimer = setTimeout(() => {
          this.disconnectTimer = null;
          if (pc === this.pc && !isConnected(pc)) this.scheduleRecovery('still disconnected');
        }, DISCONNECT_GRACE_MS);
      }
    } else if (ice === 'failed' || pc.connectionState === 'failed') {
      log.warn('link failed');
      this.scheduleRecovery('ice failed');
    }
  }

  private armConnectTimer(pc: RTCPeerConnection): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (pc === this.pc && !isConnected(pc)) this.scheduleRecovery('connection timed out');
    }, CONNECT_TIMEOUT_MS);
  }

  private armReadyTimer(): void {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.session && !this.pc) void this.beginPairing('The camera did not finish pairing. Scan the code again.');
    }, READY_TIMEOUT_MS);
  }

  /**
   * Recovery ladder. The first two attempts restart ICE on the existing
   * connection (fast, keeps the decoder running). After that the connection is
   * rebuilt from scratch. It keeps trying, with capped back-off, until the
   * session ends, and tells the user what is going on meanwhile.
   */
  private scheduleRecovery(reason: string): void {
    if (this.recoverTimer || !this.session || this.disposed) return;
    const attempt = this.store.get().reconnectAttempt + 1;
    const delay = attempt === 1 ? 0 : Math.min(8000, 1000 * 2 ** (attempt - 2));
    log.warn(`recovering (${reason}), attempt ${attempt}${delay ? ` in ${delay} ms` : ''}`);
    this.store.set({
      phase: this.store.get().phase === 'connecting' && attempt < 2 ? 'connecting' : 'reconnecting',
      reconnectAttempt: attempt,
      problem: attempt >= 3 ? this.describeFailure() : this.store.get().problem,
    });
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null;
      void this.queue.run(async () => {
        const pc = this.pc;
        if (!this.session || this.disposed) return;
        if (pc && attempt <= 2 && pc.signalingState === 'stable' && pc.remoteDescription) {
          await this.sendOffer(pc, true);
        } else {
          await this.startGeneration();
        }
      });
    }, delay);
  }

  private describeFailure(): LinkProblem {
    if (this.pool && this.pool.openCount() === 0) {
      return {
        title: 'No signaling relay is reachable',
        detail: 'This device is offline or the network blocks the relays. Reconnecting needs internet access on both devices.',
      };
    }
    if (!this.ice?.hasTurn) {
      return {
        title: 'The devices cannot reach each other directly',
        detail:
          'Put both on the same Wi-Fi network or connect the iPad to the iPhone’s Personal Hotspot. Guest networks and client isolation block direct links; a TURN relay (Settings) works around that.',
      };
    }
    return {
      title: 'Still trying to connect',
      detail: 'Neither a direct path nor the TURN relay answered. Check that both devices are online.',
    };
  }

  // ---------- periodic work ----------

  private syncRelays(): void {
    const pool = this.pool;
    if (!pool) return;
    this.store.set({ relays: pool.status(), relaysOpen: pool.openCount() });
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.disposed) return;
    this.ticking = true;
    try {
      const now = Date.now();
      const state = this.store.get();

      // Replace the QR code shortly before it expires.
      const current = this.offers[this.offers.length - 1];
      if (state.phase === 'pairing' && !this.binding && (!current || now >= current.expiresAtMs - ROTATE_BEFORE_EXPIRY_MS)) {
        await this.issueTicket();
      }

      if (this.session && now >= this.session.expiresAt) {
        log.info('session expired');
        this.sayBye('expired');
        await this.beginPairing('The session expired after 12 hours. Scan the new code to pair again.');
        return;
      }

      if (state.resuming && this.resumeStartedAt && now - this.resumeStartedAt > RESUME_GIVE_UP_MS) {
        log.info('previous session did not come back');
        await this.beginPairing('The previous camera did not reconnect. Scan the code to pair.');
        return;
      }

      const pc = this.pc;
      if (pc && isConnected(pc)) await this.sample(pc, now);
      else if (state.quality !== NO_SIGNAL && state.phase !== 'live') this.store.set({ quality: NO_SIGNAL });
    } finally {
      this.ticking = false;
    }
  }

  private async sample(pc: RTCPeerConnection, now: number): Promise<void> {
    const raw = await this.statsReader.read(pc);
    if (!raw || pc !== this.pc) return;
    const stats: ReceiverSample = { ...raw, path: this.book.refine(raw.path) };
    const state = this.store.get();
    const camera = state.cameraTelemetry;
    const cameraAlive = now - this.lastCameraHeard < CAMERA_SILENCE_MS;

    if (stats.framesDecoded != null) {
      if (this.lastFramesDecoded == null || stats.framesDecoded > this.lastFramesDecoded) this.lastFrameProgressAt = now;
      this.lastFramesDecoded = stats.framesDecoded;
    }
    if (stats.freezeCount != null) {
      if (this.lastFreezeCount != null && stats.freezeCount > this.lastFreezeCount) this.lastFreezeAt = now;
      this.lastFreezeCount = stats.freezeCount;
    }

    const estimate = estimateLatency(stats, camera, null);
    let measured = this.latencySamples.count >= 8 ? this.latencySamples.median() : null;
    // Trust a per-frame capture timestamp only if it agrees with what was measured piece by piece.
    if (measured != null && estimate && (measured < estimate.totalMs * 0.5 - 15 || measured > estimate.totalMs + 500)) {
      measured = null;
    }
    const latency = estimateLatency(stats, camera, measured);

    const stalledFor = now - this.lastFrameProgressAt;
    const expectingFrames = cameraAlive && camera != null && camera.visible && !camera.interrupted && (camera.sent?.fps ?? 0) > 1;
    const quality = scoreLink({
      connected: true,
      lossPct: stats.lossPct,
      rttMs: stats.rttMs ?? camera?.rttMs ?? null,
      jitterMs: stats.jitterMs,
      fps: stats.fps,
      expectedFps: camera?.sent?.fps ?? null,
      recentFreeze: now - this.lastFreezeAt < 5000 || (expectingFrames && stalledFor > 1500),
      bitrate: camera?.bitrate ?? stats.bitrate,
      targetBitrate: camera?.maxBitrate ?? null,
      limitation: camera?.limitation ?? null,
      relayed: stats.path?.kind === 'relay',
    });

    this.store.set({
      stats,
      latency,
      quality,
      cameraAlive,
      alerts: buildAlerts(cameraAlive ? camera : null, stats),
    });

    const telemetry: MonitorTelemetry = {
      received: stats.width && stats.height ? { w: stats.width, h: stats.height, fps: stats.fps } : null,
      bitrate: stats.bitrate,
      lossPct: stats.lossPct,
      jitterMs: stats.jitterMs,
      latencyMs: latency?.totalMs ?? null,
      decoder: stats.decoder,
      framesDropped: stats.framesDropped,
      freezes: stats.freezeCount,
      quality: quality.score,
      recording: state.recording,
      visible: document.visibilityState === 'visible',
      battery: state.battery,
    };
    sendControl(this.dc, { t: 'mtele', d: telemetry });

    // The transport is up and the camera says it is sending, yet nothing decodes: the decoder lost
    // its reference. Ask for a keyframe first; rebuild the connection if that does not help.
    if (expectingFrames && stalledFor > STALL_REBUILD_MS) {
      log.warn('no frames decoded for 12 s, rebuilding the connection');
      this.lastFrameProgressAt = now;
      void this.queue.run(() => this.startGeneration());
    } else if (expectingFrames && stalledFor > STALL_KEYFRAME_MS && now - this.lastKeyframeRequestAt > 5000) {
      log.warn('picture stalled, requesting a keyframe');
      this.lastKeyframeRequestAt = now;
      this.sendCommand({ name: 'keyframe' }).catch(() => undefined);
    }

    if (now - this.lastTouch > 10_000) {
      this.lastTouch = now;
      touchSession('monitor', now);
    }
  }

  // ---------- misc ----------

  private flashNotice(text: string): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.store.set({ notice: text });
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      this.store.set({ notice: null });
    }, 8000);
  }

  private clearTimers(): void {
    for (const timer of [this.readyTimer, this.connectTimer, this.disconnectTimer, this.recoverTimer, this.helloTimer]) {
      if (timer) clearTimeout(timer);
    }
    this.readyTimer = this.connectTimer = this.disconnectTimer = this.recoverTimer = this.helloTimer = null;
    this.resumeStartedAt = 0;
  }
}

function sanitiseDevice(device: unknown): DeviceInfo | null {
  if (!device || typeof device !== 'object') return null;
  const d = device as Partial<DeviceInfo>;
  const platform = d.platform === 'ios' || d.platform === 'ipados' || d.platform === 'android' ? d.platform : 'desktop';
  return {
    label: typeof d.label === 'string' ? d.label.slice(0, 60) : 'Camera',
    platform,
    standalone: d.standalone === true,
    appVersion: typeof d.appVersion === 'string' ? d.appVersion.slice(0, 20) : '',
  };
}
