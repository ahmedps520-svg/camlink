import type { CameraController, CaptureMode } from '../camera/controller';
import { modePriority } from '../camera/localCommands';
import type { ModePriority } from '../camera/preferences';
import { watchBattery, type BatteryReading } from '../platform/battery';
import { deviceInfo } from '../platform/env';
import {
  derivePairingKeys,
  deriveSessionSecrets,
  ecdhSharedSecret,
  generateEcdhIdentity,
  importAesKey,
  keyId,
} from '../signaling/crypto';
import { assertNotExpired, decodeTicket, extractPairingToken, PairingError } from '../signaling/pairing';
import { buildTimeRelayConfig, parseRelayConfig } from '../signaling/relayConfig';
import { RelayPool, type RelayStatus } from '../signaling/relayPool';
import { DeliveryError, SecureChannel, type IncomingMessage } from '../signaling/secureChannel';
import { bytesEqual, fromBase64Url, randomBytes, toBase64Url } from '../util/bytes';
import { createLogger } from '../util/log';
import { errorMessage, SerialQueue, sleep } from '../util/misc';
import { Store } from '../util/store';
import { cameraCodecPreference, codecFamily, describeCodec, sendCodecFamilies } from './codecs';
import { mergeIceServers, resolveIceSetup } from './iceConfig';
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
  PROTOCOL_VERSION,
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
  type RejectMessage,
  type WelcomeMessage,
} from './protocol';
import { startBitrate, targetBitrate, type BitrateMode } from './quality';
import { addVideoBitrateHints, listVideoCodecs } from './sdp';
import { clearSession, loadResumableSession, saveSession, touchSession, type StoredSession } from './sessionStore';
import { SenderStatsReader, type SenderSample } from './stats';

const log = createLogger('camera-link');

export type CameraPhase = 'idle' | 'joining' | 'connecting' | 'live' | 'reconnecting';

export interface StreamSettings {
  codec: CodecFamily | 'auto';
  bitrateMode: BitrateMode;
  /** What to protect when the link or the encoder cannot keep up: picture detail, or smooth motion. */
  priority: 'detail' | 'motion';
}

export interface JoinFailure {
  code: 'not-camlink' | 'expired' | 'version' | 'busy' | 'unreachable' | 'no-relay' | 'security' | 'error';
  title: string;
  detail: string;
}

export interface CameraLinkState {
  phase: CameraPhase;
  relays: RelayStatus[];
  relaysOpen: number;
  monitor: DeviceInfo | null;
  iceState: RTCIceConnectionState;
  channelOpen: boolean;
  stats: SenderSample | null;
  monitorTelemetry: MonitorTelemetry | null;
  /** The monitor's control channel has been heard from in the last few seconds. */
  monitorAlive: boolean;
  monitorCodecs: CodecFamily[];
  settings: StreamSettings;
  /** Bitrate ceiling currently given to the encoder. */
  maxBitrate: number | null;
  joinFailure: JoinFailure | null;
  notice: string | null;
  problem: { title: string; detail: string } | null;
  sessionExpiresAt: number | null;
  battery: BatteryReading | null;
  /** Addresses this device offered for the direct link (shown in diagnostics to verify Wi-Fi vs Ethernet). */
  localAddresses: string[];
  /**
   * Set when this device's encoder has been unable to keep up with the chosen
   * format for a while. The format is never changed on its own; the user is
   * offered a smaller one and decides.
   */
  suggestion: { text: string; mode: CaptureMode } | null;
}

const SETTINGS_KEY = 'camlink.stream';
const DEFAULT_SETTINGS: StreamSettings = { codec: 'auto', bitrateMode: 'max', priority: 'detail' };

const JOIN_REPLY_TIMEOUT_MS = 15_000;
const OFFER_TIMEOUT_MS = 10_000;
const MONITOR_SILENCE_MS = 3_500;
const RECOVER_REQUEST_INTERVAL_MS = 6_000;
const ENCODER_STALL_MS = 7_000;
/** How long the encoder must fall clearly short before a smaller format is suggested. */
const ENCODER_SHORTFALL_MS = 8_000;
/** Mode used when a larger one turns out to be more than the device's encoder can handle. */
const SAFE_MODE: CaptureMode = { width: 1920, height: 1080, fps: 30 };

function loadSettings(): StreamSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StreamSettings>;
      return {
        codec: typeof parsed.codec === 'string' ? (parsed.codec as StreamSettings['codec']) : DEFAULT_SETTINGS.codec,
        bitrateMode: typeof parsed.bitrateMode === 'string' ? (parsed.bitrateMode as BitrateMode) : DEFAULT_SETTINGS.bitrateMode,
        priority: parsed.priority === 'motion' ? 'motion' : 'detail',
      };
    }
  } catch {
    /* fall through */
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: StreamSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}

/**
 * The camera (sender) side of a CAMLINK link.
 *
 * Joins a monitor from a scanned pairing code, answers its WebRTC offers,
 * feeds the camera track into the connection with quality-first encoder
 * settings, and reports once a second exactly what is being captured and sent.
 */
export class CameraSession {
  readonly store: Store<CameraLinkState>;
  private pool: RelayPool | null = null;
  private relayConfig = '';
  private session: StoredSession | null = null;
  private channel: SecureChannel | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private sender: RTCRtpSender | null = null;
  private gen = 0;
  private lastOfferSeq = 0;
  private pendingRemote: RTCIceCandidateInit[] = [];
  private batcher: CandidateBatcher | null = null;
  private readonly book = new CandidateBook();
  private readonly queue = new SerialQueue();
  private readonly statsReader = new SenderStatsReader();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private offerTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private capsTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMonitorHeard = 0;
  private lastRecoverRequest = 0;
  private lastTouch = 0;
  private lastFramesEncoded: number | null = null;
  private lastEncodeProgressAt = 0;
  private lastModeChangeAt = 0;
  private shortfallSince = 0;
  private disconnectedSince = 0;
  private appliedCodecFamily: CodecFamily | null = null;
  /** The streaming format about to be applied, when the camera is still in its scanning format. */
  private plannedMode: CaptureMode | null = null;
  private stopBattery: (() => void) | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private disposed = false;
  private ticking = false;
  private joining = false;

  constructor(
    private readonly camera: CameraController,
    /** Called when the monitor picks a new capture format, so the choice can be remembered. */
    private readonly onModeChosen?: (mode: CaptureMode, priority: ModePriority) => void,
  ) {
    this.store = new Store<CameraLinkState>({
      phase: 'idle',
      relays: [],
      relaysOpen: 0,
      monitor: null,
      iceState: 'new',
      channelOpen: false,
      stats: null,
      monitorTelemetry: null,
      monitorAlive: false,
      monitorCodecs: [],
      settings: loadSettings(),
      maxBitrate: null,
      joinFailure: null,
      notice: null,
      problem: null,
      sessionExpiresAt: null,
      battery: null,
      localAddresses: [],
      suggestion: null,
    });

    this.unsubscribers.push(
      this.camera.events.on('track', (track) => void this.queue.run(() => this.onCameraTrack(track))),
      this.camera.store.subscribe(() => this.onCameraStateChanged()),
    );
    this.stopBattery = watchBattery((battery) => this.store.set({ battery }));
    document.addEventListener('visibilitychange', this.onVisibility);
    this.tickTimer = setInterval(() => void this.tick(), 1000);
  }

  // ---------- lifecycle ----------

  /** Releases everything. A paired session stays stored so a page reload can pick it up again. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const off of this.unsubscribers.splice(0)) off();
    this.stopBattery?.();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.clearTimers();
    this.closePeer();
    this.channel?.close();
    this.channel = null;
    this.pool?.stop();
    this.pool = null;
  }

  /** Ends the session on both devices. */
  async disconnect(): Promise<void> {
    if (this.session) {
      sendControl(this.dc, { t: 'bye', reason: 'user' });
      // Give the goodbye a moment to leave before the channel is closed.
      await Promise.race([this.channel?.post('bye', { reason: 'user' }) ?? Promise.resolve(), sleep(400)]);
      await sleep(120);
    }
    this.endSession();
  }

  hasSession(): boolean {
    return this.session !== null;
  }

  /**
   * Tells the session which format streaming will use, before pairing. The
   * codec is chosen when the connection is negotiated, and at that moment the
   * camera is still in its small scanning format; without this, a 4K stream
   * would be negotiated with the codec meant for 720p.
   */
  setPlannedMode(mode: CaptureMode): void {
    this.plannedMode = mode;
  }

  /** Codec families this device would like to send with, best first, for the format in use or planned. */
  private codecPreference(): CodecFamily[] {
    const mode = this.plannedMode ?? this.camera.store.get().requested;
    return cameraCodecPreference(this.store.get().settings.codec, Math.max(mode.width, mode.height));
  }

  /** The family that would actually be negotiated: the first preference the monitor can also decode. */
  private wantedCodecFamily(): CodecFamily | null {
    const monitor = this.store.get().monitorCodecs;
    return this.codecPreference().find((family) => monitor.length === 0 || monitor.includes(family)) ?? null;
  }

  // ---------- joining ----------

  /**
   * Pairs with the monitor whose code was scanned (or pasted). Resolves true
   * once the encrypted session exists; the video connection follows on its own.
   */
  async join(input: string): Promise<boolean> {
    if (this.joining || this.disposed) return false;
    this.joining = true;
    this.store.set({ joinFailure: null, problem: null });
    try {
      const token = extractPairingToken(input);
      if (!token) {
        return this.failJoin({
          code: 'not-camlink',
          title: 'Not a CAMLINK code',
          detail: 'Point the camera at the code shown on the monitor.',
        });
      }
      let ticket;
      try {
        ticket = decodeTicket(token);
        assertNotExpired(ticket);
      } catch (err) {
        const code = err instanceof PairingError ? err.code : 'malformed';
        return this.failJoin({
          code: code === 'expired' ? 'expired' : code === 'version' ? 'version' : 'not-camlink',
          title: code === 'expired' ? 'This code has expired' : code === 'version' ? 'Version mismatch' : 'Not a CAMLINK code',
          detail: errorMessage(err),
        });
      }

      this.endSession();
      // The monitor decides where to meet: its relay list is in the code when it differs from the built-in one.
      this.startPool(ticket.relays ?? buildTimeRelayConfig());
      const pool = this.pool!;
      this.store.set({ phase: 'joining' });

      const keys = await derivePairingKeys(ticket.secret);
      const pairing = new SecureChannel(pool, keys.channel, keys.key, 'c');
      pairing.open();
      try {
        const identity = await generateEcdhIdentity();
        const cameraId = toBase64Url(randomBytes(12));
        const reply = this.awaitJoinReply(pairing, cameraId);
        // Avoid an unhandled rejection if the request itself fails first.
        reply.catch(() => undefined);

        const join: JoinMessage = { v: PROTOCOL_VERSION, cameraId, pub: toBase64Url(identity.publicRaw), device: deviceInfo() };
        try {
          await pairing.send('join', join);
        } catch (err) {
          if (!(err instanceof DeliveryError)) throw err;
          if (pool.openCount() === 0) {
            return this.failJoin({
              code: 'no-relay',
              title: 'No signaling relay is reachable',
              detail: 'This device appears to be offline, or the network blocks the relays. Pairing needs internet access on both devices.',
            });
          }
          return this.failJoin({
            code: 'unreachable',
            title: 'The monitor did not answer',
            detail: 'Check that the code is still on the monitor’s screen and that both devices are online, then scan again.',
          });
        }

        const answer = await reply;
        if (answer.type === 'reject') {
          const reason = (answer.body as RejectMessage).reason;
          if (reason === 'busy') {
            return this.failJoin({
              code: 'busy',
              title: 'That monitor already has a camera',
              detail: 'Tap “Re-pair” on the monitor, then scan the new code.',
            });
          }
          if (reason === 'expired') {
            return this.failJoin({
              code: 'expired',
              title: 'This code has expired',
              detail: 'Scan the code currently shown on the monitor.',
            });
          }
          return this.failJoin({
            code: 'version',
            title: 'The monitor refused the connection',
            detail: 'Reload CAMLINK on both devices so they run the same version, then scan again.',
          });
        }

        const welcome = answer.body as WelcomeMessage;
        const monitorPublic = fromBase64Url(welcome.pub);
        // The QR code pins the monitor's key. Whoever answered must hold the matching private key.
        if (!bytesEqual(await keyId(monitorPublic), ticket.monitorKeyId)) {
          return this.failJoin({
            code: 'security',
            title: 'Security check failed',
            detail: 'The device that answered is not the monitor that displayed this code. Scan the code again.',
          });
        }
        const shared = await ecdhSharedSecret(identity.privateKey, monitorPublic);
        const secrets = await deriveSessionSecrets(shared, ticket.secret, identity.publicRaw, monitorPublic);
        const now = Date.now();
        const ttlSeconds = typeof welcome.ttl === 'number' && welcome.ttl > 0 ? welcome.ttl : 12 * 60 * 60;
        const session: StoredSession = {
          role: 'camera',
          channel: secrets.channel,
          keyRaw: secrets.keyRaw,
          cameraId,
          createdAt: now,
          expiresAt: now + ttlSeconds * 1000,
          lastActive: now,
          peer: welcome.device ?? null,
          relays: this.relayConfig,
        };
        await this.openSession(session);
        saveSession(session);
        log.info(`paired with ${session.peer?.label ?? 'monitor'}`);
        this.store.set({ phase: 'connecting', monitor: session.peer, sessionExpiresAt: session.expiresAt });
        this.sendReady('join');
        return true;
      } finally {
        pairing.close();
      }
    } catch (err) {
      log.error('join failed:', err);
      return this.failJoin({ code: 'error', title: 'Pairing failed', detail: errorMessage(err) });
    } finally {
      this.joining = false;
    }
  }

  /** Picks up a session that was live shortly before this page was (re)loaded. */
  async tryResume(): Promise<boolean> {
    if (this.session || this.joining || this.disposed) return false;
    const stored = loadResumableSession('camera');
    if (!stored) return false;
    try {
      this.startPool(stored.relays || buildTimeRelayConfig());
      await this.openSession(stored);
    } catch (err) {
      log.warn('could not resume the stored session:', err);
      clearSession('camera');
      return false;
    }
    log.info('resuming the previous session');
    this.store.set({ phase: 'reconnecting', monitor: stored.peer, sessionExpiresAt: stored.expiresAt, joinFailure: null });
    this.sendReady('resume');
    return true;
  }

  clearJoinFailure(): void {
    this.store.set({ joinFailure: null });
  }

  private failJoin(failure: JoinFailure): false {
    log.warn(`join failed: ${failure.code}`);
    if (!this.session) {
      this.pool?.stop();
      this.pool = null;
      this.store.set({ phase: 'idle', relays: [], relaysOpen: 0 });
    }
    this.store.set({ joinFailure: failure });
    return false;
  }

  private awaitJoinReply(pairing: SecureChannel, cameraId: string): Promise<IncomingMessage> {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new DeliveryError('The monitor did not answer.'));
      }, JOIN_REPLY_TIMEOUT_MS + 20_000);
      const off = pairing.events.on('message', (msg) => {
        if (msg.type !== 'welcome' && msg.type !== 'reject') return;
        if ((msg.body as { to?: string } | undefined)?.to !== cameraId) return;
        clearTimeout(timer);
        off();
        resolve(msg);
      });
    });
  }

  private startPool(config: string): void {
    this.pool?.stop();
    this.relayConfig = config;
    const pool = new RelayPool(parseRelayConfig(config));
    this.pool = pool;
    const sync = () => {
      if (this.pool === pool) this.store.set({ relays: pool.status(), relaysOpen: pool.openCount() });
    };
    pool.events.on('change', sync);
    pool.start();
    sync();
  }

  private async openSession(session: StoredSession): Promise<void> {
    const pool = this.pool;
    if (!pool) throw new Error('Signaling is not running');
    const key = await importAesKey(session.keyRaw);
    const channel = new SecureChannel(pool, session.channel, key, 'c');
    channel.events.on('message', (msg) => this.onSessionMessage(msg));
    channel.open();
    this.channel?.close();
    this.channel = channel;
    this.session = session;
  }

  private endSession(notice?: string): void {
    this.clearTimers();
    this.closePeer();
    this.channel?.close();
    this.channel = null;
    this.pool?.stop();
    this.pool = null;
    this.session = null;
    clearSession('camera');
    this.store.set({
      phase: 'idle',
      relays: [],
      relaysOpen: 0,
      monitor: null,
      iceState: 'new',
      channelOpen: false,
      stats: null,
      monitorTelemetry: null,
      monitorAlive: false,
      monitorCodecs: [],
      maxBitrate: null,
      problem: null,
      sessionExpiresAt: null,
      localAddresses: [],
      suggestion: null,
    });
    if (notice) this.flashNotice(notice);
  }

  // ---------- signaling ----------

  private onSessionMessage(msg: IncomingMessage): void {
    switch (msg.type) {
      case 'offer':
        void this.queue.run(() => this.onOffer(msg.body as OfferMessage));
        break;
      case 'ice':
        void this.queue.run(() => this.onRemoteIce(msg.body as IceMessage));
        break;
      case 'hello':
        // The monitor reloaded and lost its connection state.
        this.sendReady('resume');
        break;
      case 'bye':
        this.onPeerBye((msg.body as { reason?: ByeReason } | undefined)?.reason ?? 'user');
        break;
      default:
        break;
    }
  }

  /** Asks the monitor for a (new) peer connection, stating which codecs this device prefers. */
  private sendReady(reason: ReadyMessage['reason']): void {
    const channel = this.channel;
    if (!channel || this.disposed) return;
    const message: ReadyMessage = { reason, codecs: this.codecPreference() };
    this.lastRecoverRequest = Date.now();
    if (this.offerTimer) clearTimeout(this.offerTimer);
    channel.send('ready', message).then(
      () => {
        if (this.channel !== channel) return;
        // Delivered. If no offer follows, ask again rather than wait forever.
        this.offerTimer = setTimeout(() => {
          this.offerTimer = null;
          if (this.channel === channel && !isConnected(this.pc)) this.sendReady('recover');
        }, OFFER_TIMEOUT_MS);
      },
      () => {
        if (this.channel !== channel) return;
        this.store.set({
          problem: {
            title: 'The monitor is not answering',
            detail: 'Make sure CAMLINK is open on the monitor and that both devices are online.',
          },
        });
        this.offerTimer = setTimeout(() => {
          this.offerTimer = null;
          if (this.channel === channel && !isConnected(this.pc)) this.sendReady('recover');
        }, 3000);
      },
    );
  }

  private onPeerBye(reason: ByeReason): void {
    if (!this.session) return;
    log.info(`monitor ended the session (${reason})`);
    this.endSession(
      reason === 'expired' ? 'The session expired. Scan the monitor’s code to pair again.' : 'The monitor ended the session.',
    );
  }

  private sayBye(reason: ByeReason): void {
    sendControl(this.dc, { t: 'bye', reason });
    void this.channel?.post('bye', { reason });
  }

  // ---------- peer connection ----------

  private async onOffer(body: OfferMessage): Promise<void> {
    const channel = this.channel;
    if (!channel || !body || typeof body.sdp !== 'string' || typeof body.gen !== 'number') return;
    if (body.gen < this.gen) return;
    if (body.gen === this.gen && body.seq <= this.lastOfferSeq) return;
    if (this.offerTimer) clearTimeout(this.offerTimer);
    this.offerTimer = null;

    let pc = this.pc;
    if (body.gen > this.gen || !pc) {
      this.closePeer();
      this.gen = body.gen;
      this.lastOfferSeq = 0;
      const local = await resolveIceSetup();
      if (this.channel !== channel || this.gen !== body.gen) return;
      const servers = mergeIceServers(Array.isArray(body.ice) ? body.ice : [], local.hasTurn ? local.servers : []);
      try {
        pc = new RTCPeerConnection({
          iceServers: servers,
          iceTransportPolicy: body.relayOnly || local.relayOnly ? 'relay' : 'all',
          bundlePolicy: 'max-bundle',
        });
      } catch (err) {
        log.error('RTCPeerConnection could not be created:', err);
        this.store.set({ problem: { title: 'WebRTC could not start', detail: errorMessage(err) } });
        return;
      }
      this.pc = pc;
      this.wirePeer(pc, body.gen, channel);
      this.statsReader.reset();
      this.lastFramesEncoded = null;
      this.lastEncodeProgressAt = Date.now();
      this.appliedCodecFamily = null;
      this.store.set({
        // A fresh connection replaces a live one (codec change, or the monitor rebuilt it): not live until it connects.
        phase: this.store.get().phase === 'live' ? 'reconnecting' : this.store.get().phase,
        iceState: 'new',
        channelOpen: false,
        stats: null,
        monitorCodecs: Array.isArray(body.codecs) ? body.codecs : [],
        localAddresses: [],
      });
    }
    this.lastOfferSeq = body.seq;
    log.info(`offer received${body.restart ? ' (ICE restart)' : ''}, gen ${body.gen % 100000} seq ${body.seq}`);

    // The first codec the monitor lists is the one this device will encode with.
    const first = listVideoCodecs(body.sdp)[0];
    const family = codecFamily(first ? `video/${first.name}` : null);
    const target = this.computeTargetBitrate(family);
    const hinted = addVideoBitrateHints(body.sdp, { startKbps: startBitrate(target) / 1000, maxKbps: target / 1000 });
    try {
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: hinted });
      } catch (err) {
        log.warn('offer with bitrate hints was refused, applying it unmodified:', err);
        await pc.setRemoteDescription({ type: 'offer', sdp: body.sdp });
      }
      if (pc !== this.pc) return;

      const transceiver = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
      if (transceiver) {
        if (transceiver.direction !== 'sendonly') transceiver.direction = 'sendonly';
        this.sender = transceiver.sender;
        const track = this.camera.currentTrack;
        if (track && transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
      } else {
        log.error('the offer contains no video section');
      }

      const answer = await pc.createAnswer();
      if (pc !== this.pc) return;
      await pc.setLocalDescription(answer);
    } catch (err) {
      log.error('could not answer the offer:', err);
      this.requestRecovery('negotiation failed');
      return;
    }

    const message: AnswerMessage = { gen: body.gen, seq: body.seq, sdp: pc.localDescription?.sdp ?? '' };
    channel.send('answer', message).catch(() => {
      if (pc === this.pc) this.requestRecovery('answer not delivered');
    });

    const queued = this.pendingRemote;
    this.pendingRemote = [];
    for (const candidate of queued) await this.addRemoteCandidate(pc, candidate);
    await this.applySenderParameters(family);
  }

  private wirePeer(pc: RTCPeerConnection, gen: number, channel: SecureChannel): void {
    const dc = createControlChannel(pc);
    this.dc = dc;
    dc.onopen = () => {
      if (pc !== this.pc) return;
      this.lastMonitorHeard = Date.now();
      this.store.set({ channelOpen: true });
      this.sendCaps();
      this.sendTelemetry(this.store.get().stats);
    };
    dc.onclose = () => {
      if (pc === this.pc) this.store.set({ channelOpen: false });
    };
    dc.onmessage = (ev) => {
      if (pc !== this.pc) return;
      const msg = parseControl(ev.data);
      if (msg) this.onControl(msg);
    };

    const batcher = new CandidateBatcher((batch) => {
      channel.send('ice', { gen, c: batch } satisfies IceMessage).catch(() => undefined);
    });
    this.batcher = batcher;
    pc.onicecandidate = (ev) => {
      if (pc !== this.pc || !ev.candidate?.candidate) return;
      this.book.addLocal(ev.candidate.candidate);
      this.store.set({ localAddresses: this.book.localHostAddresses() });
      batcher.add(ev.candidate);
    };
    pc.oniceconnectionstatechange = () => this.onConnectionState(pc);
    pc.onconnectionstatechange = () => this.onConnectionState(pc);
  }

  private async onRemoteIce(body: IceMessage): Promise<void> {
    if (!body || !Array.isArray(body.c) || body.gen < this.gen) return;
    const pc = this.pc;
    for (const candidate of body.c) {
      // Candidates can overtake the offer they belong to; hold them until it is applied.
      if (!pc || body.gen > this.gen || !pc.remoteDescription) {
        this.pendingRemote.push(candidate);
        continue;
      }
      this.book.addRemote(candidate.candidate);
      await this.addRemoteCandidate(pc, candidate);
    }
  }

  private async addRemoteCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit): Promise<void> {
    this.book.addRemote(candidate.candidate);
    try {
      await pc.addIceCandidate(candidate);
    } catch (err) {
      log.debug('remote candidate ignored:', errorMessage(err));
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
    this.sender = null;
    closePeerConnection(this.pc);
    this.pc = null;
    this.pendingRemote = [];
    this.book.clear();
    this.disconnectedSince = 0;
  }

  private onConnectionState(pc: RTCPeerConnection): void {
    if (pc !== this.pc) return;
    const ice = pc.iceConnectionState;
    this.store.set({ iceState: ice });
    if (ice === 'connected' || ice === 'completed') {
      if (this.store.get().phase !== 'live') log.info(`connected (${ice})`);
      this.disconnectedSince = 0;
      this.lastEncodeProgressAt = Date.now();
      this.store.set({ phase: 'live', problem: null });
      touchSession('camera');
    } else if (ice === 'disconnected' || ice === 'failed' || pc.connectionState === 'failed') {
      if (!this.disconnectedSince) this.disconnectedSince = Date.now();
      if (this.store.get().phase === 'live') {
        log.warn(`link ${ice}`);
        this.store.set({ phase: 'reconnecting' });
      }
    }
  }

  /** The monitor drives recovery. If it stays silent, this nudges it with a fresh `ready`. */
  private requestRecovery(reason: string): void {
    if (!this.session) return;
    const now = Date.now();
    if (now - this.lastRecoverRequest < RECOVER_REQUEST_INTERVAL_MS) return;
    log.warn(`asking the monitor to reconnect (${reason})`);
    this.sendReady('recover');
  }

  // ---------- encoder settings ----------

  private computeTargetBitrate(family: CodecFamily | null): number {
    const { actual, requested } = this.camera.store.get();
    const width = actual?.width ?? requested.width;
    const height = actual?.height ?? requested.height;
    const fps = actual?.fps ?? requested.fps;
    return targetBitrate(width, height, fps, family, this.store.get().settings.bitrateMode);
  }

  /**
   * Quality-first sender configuration:
   *  - a real bitrate ceiling (WebRTC's built-in one is about 2.5 Mbit/s at any resolution)
   *  - never scale the resolution down by default
   *  - when something has to give, drop frames rather than detail (or the reverse, if the user chose motion)
   * Each setting is applied separately where needed, because Safari rejects the
   * whole call when it dislikes a single field.
   */
  private async applySenderParameters(family: CodecFamily | null = this.appliedCodecFamily): Promise<void> {
    const sender = this.sender;
    if (!sender) return;
    const settings = this.store.get().settings;
    const track = sender.track;
    if (track) {
      try {
        track.contentHint = settings.priority;
      } catch {
        /* contentHint unsupported */
      }
    }
    const maxBitrate = this.computeTargetBitrate(family);
    this.appliedCodecFamily = family;
    const degradation: RTCDegradationPreference = settings.priority === 'detail' ? 'maintain-resolution' : 'maintain-framerate';

    const attempt = async (full: boolean): Promise<void> => {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      const encoding = params.encodings[0]!;
      encoding.maxBitrate = maxBitrate;
      if (full) {
        encoding.scaleResolutionDownBy = 1;
        encoding.priority = 'high';
        encoding.networkPriority = 'high';
        params.degradationPreference = degradation;
      }
      await sender.setParameters(params);
    };

    try {
      await attempt(true);
    } catch (err) {
      log.warn('full sender parameters refused, applying the bitrate ceiling only:', err);
      try {
        await attempt(false);
      } catch (err2) {
        log.error('could not raise the bitrate ceiling; the stream stays at the browser default:', err2);
        this.store.set({ maxBitrate: null });
        return;
      }
    }
    this.store.set({ maxBitrate });
    log.info(`encoder ceiling ${(maxBitrate / 1e6).toFixed(1)} Mb/s, protect ${settings.priority}`);
  }

  /** Makes the encoder emit a keyframe by switching the encoding off and on. */
  private async forceKeyframe(): Promise<void> {
    const sender = this.sender;
    if (!sender) return;
    try {
      const off = sender.getParameters();
      if (!off.encodings?.length) return;
      off.encodings[0]!.active = false;
      await sender.setParameters(off);
      const on = sender.getParameters();
      on.encodings[0]!.active = true;
      await sender.setParameters(on);
    } catch (err) {
      log.warn('keyframe request failed:', err);
    }
  }

  updateSettings(patch: Partial<StreamSettings>): void {
    const previous = this.store.get().settings;
    const settings = { ...previous, ...patch };
    this.store.set({ settings });
    saveSettings(settings);
    if (settings.codec !== previous.codec && this.session) {
      // The codec is fixed when a connection is negotiated, so changing it means a new connection.
      this.lastRecoverRequest = 0;
      this.sendReady('codec');
    } else {
      void this.queue.run(() => this.applySenderParameters());
    }
    this.scheduleCaps();
  }

  // ---------- camera events ----------

  private async onCameraTrack(track: MediaStreamTrack | null): Promise<void> {
    const sender = this.sender;
    if (!sender) return;
    try {
      await sender.replaceTrack(track);
      this.lastModeChangeAt = Date.now();
      if (track) await this.applySenderParameters();
    } catch (err) {
      log.error('could not hand the new camera track to the connection:', err);
      this.requestRecovery('track replace failed');
    }
  }

  private lastCaptureKey = '';

  private onCameraStateChanged(): void {
    const { actual, requested } = this.camera.store.get();
    const key = `${actual?.width}x${actual?.height}@${actual?.fps}|${requested.width}x${requested.height}@${requested.fps}`;
    if (key !== this.lastCaptureKey) {
      this.lastCaptureKey = key;
      this.lastModeChangeAt = Date.now();
      // The camera now reflects the format that was planned.
      if (this.plannedMode && this.plannedMode.width === requested.width && this.plannedMode.height === requested.height) {
        this.plannedMode = null;
      }
      // A different frame size or rate needs a different bitrate ceiling.
      void this.queue.run(() => this.applySenderParameters());
      this.followFormatWithCodec();
    }
    this.scheduleCaps();
  }

  /**
   * On "Auto" the codec follows the format: H.264 up to 1080p, HEVC above it.
   * Crossing that line mid-session means negotiating again, which interrupts
   * the picture for about a second. Nothing happens if the codec would not change.
   */
  private followFormatWithCodec(): void {
    if (!this.session || !this.pc || this.plannedMode || this.store.get().settings.codec !== 'auto') return;
    const wanted = this.wantedCodecFamily();
    if (!wanted || !this.appliedCodecFamily || wanted === this.appliedCodecFamily) return;
    log.info(`format now calls for ${wanted} instead of ${this.appliedCodecFamily}; renegotiating`);
    this.lastRecoverRequest = 0;
    this.sendReady('codec');
  }

  private readonly onVisibility = () => {
    const visible = document.visibilityState === 'visible';
    // Tell the monitor at once why the picture is about to stop: iOS suspends this page next.
    this.sendTelemetry(this.store.get().stats);
    if (visible) {
      this.pool?.kick();
      setTimeout(() => {
        if (this.session && !isConnected(this.pc)) this.requestRecovery('back in foreground');
      }, 1500);
    }
  };

  // ---------- control channel ----------

  private onControl(msg: ControlMessage): void {
    this.lastMonitorHeard = Date.now();
    switch (msg.t) {
      case 'mtele':
        this.store.set({ monitorTelemetry: msg.d, monitorAlive: true });
        break;
      case 'cmd':
        void this.runCommand(msg.id, msg.c);
        break;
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

  private async runCommand(id: number, command: CameraCommand): Promise<void> {
    try {
      switch (command.name) {
        case 'setMode': {
          const mode = { width: command.width, height: command.height, fps: command.fps };
          const priority = modePriority(this.camera.store.get().requested, mode);
          await this.camera.setMode(mode, priority);
          this.onModeChosen?.(mode, priority);
          break;
        }
        case 'selectDevice':
          await this.camera.selectDevice(command.deviceId);
          break;
        case 'flip':
          await this.camera.flip();
          break;
        case 'setControl':
          this.camera.setControl(command.key, command.value);
          break;
        case 'setCodec':
          this.updateSettings({ codec: command.codec });
          break;
        case 'setBitrateMode':
          this.updateSettings({ bitrateMode: command.mode as BitrateMode });
          break;
        case 'setPriority':
          this.updateSettings({ priority: command.priority });
          break;
        case 'keyframe':
          await this.forceKeyframe();
          break;
        default:
          throw new Error('Unknown command');
      }
      sendControl(this.dc, { t: 'res', id, ok: true });
    } catch (err) {
      sendControl(this.dc, { t: 'res', id, ok: false, error: errorMessage(err) });
    }
  }

  private scheduleCaps(): void {
    if (this.capsTimer) return;
    this.capsTimer = setTimeout(() => {
      this.capsTimer = null;
      this.sendCaps();
    }, 150);
  }

  private sendCaps(): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    const cam = this.camera.store.get();
    const state = this.store.get();
    const mine = sendCodecFamilies();
    const caps: CameraCapsMessage = {
      devices: cam.devices,
      deviceId: cam.deviceId,
      resolutions: cam.resolutions,
      frameRates: cam.frameRates,
      requested: { w: cam.requested.width, h: cam.requested.height, fps: cam.requested.fps },
      controls: cam.controls,
      unavailable: cam.unavailableControls,
      codecs: state.monitorCodecs.length ? mine.filter((f) => state.monitorCodecs.includes(f)) : mine,
      codec: state.settings.codec,
      bitrateMode: state.settings.bitrateMode,
      priority: state.settings.priority,
    };
    sendControl(this.dc, { t: 'caps', d: caps });
  }

  private sendTelemetry(stats: SenderSample | null): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    const cam = this.camera.store.get();
    const state = this.store.get();
    const zoom = cam.controls.find((c) => c.key === 'zoom');
    const torch = cam.controls.find((c) => c.key === 'torch');
    // Prefer what the encoder pipeline measured; fall back to what the track reports.
    const capture =
      stats?.captureWidth && stats.captureHeight
        ? { w: stats.captureWidth, h: stats.captureHeight, fps: stats.captureFps ?? cam.actual?.fps ?? null }
        : cam.actual
          ? { w: cam.actual.width, h: cam.actual.height, fps: cam.actual.fps }
          : null;
    const telemetry: CameraTelemetry = {
      capture,
      requested: { w: cam.requested.width, h: cam.requested.height, fps: cam.requested.fps },
      sent: stats?.width && stats.height ? { w: stats.width, h: stats.height, fps: stats.fps } : null,
      bitrate: stats?.bitrate ?? null,
      targetBitrate: stats?.targetBitrate ?? null,
      maxBitrate: state.maxBitrate,
      codec: stats?.codecMime ?? null,
      codecDetail: stats?.codecMime ? describeCodec(stats.codecMime, stats.codecFmtp) : null,
      encoder: stats?.encoder ?? null,
      hardware: stats?.hardware ?? null,
      encodeMs: stats?.encodeMs ?? null,
      limitation: stats?.limitation ?? null,
      rttMs: stats?.rttMs ?? null,
      lossPct: stats?.lossPct ?? null,
      availableBitrate: stats?.availableBitrate ?? null,
      path: stats?.path ?? null,
      battery: state.battery,
      visible: document.visibilityState === 'visible',
      interrupted: cam.interrupted,
      facing: cam.facing,
      lens: cam.deviceLabel,
      torch: typeof torch?.value === 'boolean' ? torch.value : null,
      zoom: typeof zoom?.value === 'number' ? zoom.value : null,
      modeNotice: cam.modeNotice,
    };
    sendControl(this.dc, { t: 'tele', d: telemetry });
  }

  // ---------- periodic work ----------

  private async tick(): Promise<void> {
    if (this.ticking || this.disposed) return;
    this.ticking = true;
    try {
      const now = Date.now();
      if (this.session && now >= this.session.expiresAt) {
        this.sayBye('expired');
        this.endSession('The session expired after 12 hours. Scan the monitor’s code to pair again.');
        return;
      }
      const pc = this.pc;
      if (!pc) return;

      if (!isConnected(pc)) {
        // The monitor normally repairs the link by itself. Ask only if it has been quiet for a while.
        if (this.disconnectedSince && now - this.disconnectedSince > 5000) this.requestRecovery('link down');
        return;
      }

      const raw = await this.statsReader.read(pc);
      if (!raw || pc !== this.pc) return;
      const stats: SenderSample = { ...raw, path: this.book.refine(raw.path) };
      this.store.set({ stats, monitorAlive: now - this.lastMonitorHeard < MONITOR_SILENCE_MS });

      // The bitrate budget depends on the codec, which is only known for certain once frames flow.
      const family = codecFamily(stats.codecMime);
      if (family && family !== this.appliedCodecFamily) await this.applySenderParameters(family);

      this.sendTelemetry(stats);
      this.watchEncoder(stats, now);

      if (now - this.lastTouch > 10_000) {
        this.lastTouch = now;
        touchSession('camera', now);
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Detects an encoder that produces nothing at all (typically a frame size the
   * device cannot encode). That is the one case where the mode is changed
   * automatically, because the alternative is a black monitor, and the user is
   * told exactly what happened. Merely slow encoding is reported, never "fixed".
   */
  private watchEncoder(stats: SenderSample, now: number): void {
    const cam = this.camera.store.get();
    this.watchShortfall(stats, now);
    if (stats.framesEncoded != null) {
      if (this.lastFramesEncoded == null || stats.framesEncoded > this.lastFramesEncoded) this.lastEncodeProgressAt = now;
      this.lastFramesEncoded = stats.framesEncoded;
    }
    const capturing = cam.status === 'live' && !cam.interrupted && !cam.busy && document.visibilityState === 'visible';
    if (!capturing || stats.framesEncoded == null) {
      this.lastEncodeProgressAt = now;
      return;
    }
    const settledFor = now - Math.max(this.lastEncodeProgressAt, this.lastModeChangeAt);
    if (settledFor < ENCODER_STALL_MS) return;

    this.lastEncodeProgressAt = now;
    const { requested } = cam;
    if (requested.width * requested.height > SAFE_MODE.width * SAFE_MODE.height) {
      const text = `This device could not encode ${requested.width}×${requested.height}. Switched to ${SAFE_MODE.width}×${SAFE_MODE.height}; pick another format to try again.`;
      log.error(text);
      this.flashNotice(text, 15_000);
      void this.camera.setMode({ ...SAFE_MODE, fps: Math.min(requested.fps, SAFE_MODE.fps) }, 'resolution');
    } else {
      log.warn('encoder produced no frames for 7 s, renegotiating');
      this.lastRecoverRequest = 0;
      this.requestRecovery('encoder stalled');
    }
  }

  /**
   * A format the encoder cannot sustain shows up as far fewer frames sent than
   * captured, with the cause reported as the encoder rather than the network.
   * When that lasts, offer the next size down. Nothing changes unless the user accepts.
   */
  private watchShortfall(stats: SenderSample, now: number): void {
    const cam = this.camera.store.get();
    const captureFps = stats.captureFps ?? cam.actual?.fps ?? null;
    const pixels = (cam.actual?.width ?? 0) * (cam.actual?.height ?? 0);
    const short =
      cam.status === 'live' &&
      !cam.interrupted &&
      !cam.busy &&
      document.visibilityState === 'visible' &&
      stats.limitation !== 'bandwidth' &&
      captureFps != null &&
      captureFps > 5 &&
      stats.fps != null &&
      stats.fps < captureFps * 0.6 &&
      pixels > 1280 * 720 &&
      now - this.lastModeChangeAt > 4000;
    if (!short) {
      this.shortfallSince = 0;
      if (this.store.get().suggestion) this.store.set({ suggestion: null });
      return;
    }
    if (!this.shortfallSince) this.shortfallSince = now;
    if (now - this.shortfallSince < ENCODER_SHORTFALL_MS || this.store.get().suggestion) return;
    const smaller = cam.resolutions.find((r) => r.w * r.h < pixels * 0.75 && Math.abs(r.w / r.h - 16 / 9) < 0.02);
    if (!smaller) return;
    this.store.set({
      suggestion: {
        text: `This device encodes only ${Math.round(stats.fps!)} of ${Math.round(captureFps!)} fps at ${cam.actual!.width}×${cam.actual!.height}.`,
        mode: { width: smaller.w, height: smaller.h, fps: cam.requested.fps },
      },
    });
  }

  // ---------- misc ----------

  private flashNotice(text: string, ms = 8000): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.store.set({ notice: text });
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      this.store.set({ notice: null });
    }, ms);
  }

  dismissNotice(): void {
    this.store.set({ notice: null });
  }

  private clearTimers(): void {
    for (const timer of [this.offerTimer, this.capsTimer]) if (timer) clearTimeout(timer);
    this.offerTimer = this.capsTimer = null;
  }
}
