import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraController, CameraState } from '../../src/lib/camera/controller';
import { CameraSession } from '../../src/lib/rtc/cameraSession';
import type { CodecFamily } from '../../src/lib/rtc/protocol';
import { Emitter } from '../../src/lib/util/emitter';
import { Store } from '../../src/lib/util/store';

/**
 * The codec has to be decided for the format that will be streamed, not for
 * the small format the camera uses while it scans the pairing code. Safari is
 * the only browser here with hardware HEVC, so this is tested with a stand-in
 * that offers the codecs Safari offers.
 */
interface Internals {
  codecPreference(): CodecFamily[];
  sendReady(reason: string): void;
  session: unknown;
  pc: unknown;
  appliedCodecFamily: CodecFamily | null;
}

function cameraState(requested: CameraState['requested']): CameraState {
  return {
    status: 'live',
    error: null,
    stream: null,
    devices: [],
    deviceId: null,
    deviceLabel: null,
    facing: 'environment',
    requested,
    actual: null,
    limits: null,
    resolutions: [],
    frameRates: [],
    controls: [],
    unavailableControls: [],
    modeNotice: null,
    interrupted: false,
    busy: false,
  };
}

let store: Store<CameraState>;
let session: CameraSession;
let internals: Internals;

beforeEach(() => {
  const noop = () => undefined;
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: noop, removeEventListener: noop });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop, removeItem: noop });
  vi.stubGlobal('RTCRtpSender', {
    getCapabilities: () => ({ codecs: [{ mimeType: 'video/H264' }, { mimeType: 'video/H265' }, { mimeType: 'video/VP8' }, { mimeType: 'video/rtx' }] }),
  });
  // The camera starts in the scanning format.
  store = new Store(cameraState({ width: 1280, height: 720, fps: 30 }));
  const camera = { store, events: new Emitter(), currentTrack: null } as unknown as CameraController;
  session = new CameraSession(camera);
  internals = session as unknown as Internals;
});

afterEach(() => {
  session.dispose();
  vi.unstubAllGlobals();
});

describe('codec choice follows the streaming format', () => {
  it('prefers H.264 for the scanning format and HEVC once a 4K stream is planned', () => {
    expect(internals.codecPreference()).toEqual(['H264', 'H265', 'VP8']);
    session.setPlannedMode({ width: 3840, height: 2160, fps: 30 });
    expect(internals.codecPreference()).toEqual(['H265', 'H264', 'VP8']);
    session.setPlannedMode({ width: 1920, height: 1080, fps: 30 });
    expect(internals.codecPreference()).toEqual(['H264', 'H265', 'VP8']);
  });

  it('puts an explicit choice first whatever the format', () => {
    session.updateSettings({ codec: 'VP8' });
    session.setPlannedMode({ width: 3840, height: 2160, fps: 30 });
    expect(internals.codecPreference()).toEqual(['VP8', 'H265', 'H264']);
  });

  it('renegotiates when a live session crosses from 1080p to 4K and the monitor can decode HEVC', () => {
    const sendReady = vi.spyOn(internals, 'sendReady').mockImplementation(() => undefined);
    internals.session = {};
    internals.pc = {};
    internals.appliedCodecFamily = 'H264';
    session.store.set({ monitorCodecs: ['H264', 'H265', 'VP8'] });

    store.set({ requested: { width: 1920, height: 1080, fps: 30 } });
    expect(sendReady).not.toHaveBeenCalled(); // still H.264 territory

    store.set({ requested: { width: 3840, height: 2160, fps: 30 } });
    expect(sendReady).toHaveBeenCalledExactlyOnceWith('codec');
  });

  it('does not interrupt the picture when the codec would stay the same', () => {
    const sendReady = vi.spyOn(internals, 'sendReady').mockImplementation(() => undefined);
    internals.session = {};
    internals.pc = {};
    internals.appliedCodecFamily = 'H264';

    // A monitor without HEVC: 4K is still sent as H.264, so there is nothing to renegotiate.
    session.store.set({ monitorCodecs: ['H264', 'VP8'] });
    store.set({ requested: { width: 3840, height: 2160, fps: 30 } });
    expect(sendReady).not.toHaveBeenCalled();

    // A codec picked by hand is left alone when the format changes.
    session.store.set({ monitorCodecs: ['H264', 'H265', 'VP8'], settings: { codec: 'H264', bitrateMode: 'max', priority: 'detail' } });
    store.set({ requested: { width: 2560, height: 1440, fps: 30 } });
    expect(sendReady).not.toHaveBeenCalled();
  });

  it('does not renegotiate while pairing is still applying the planned format', () => {
    const sendReady = vi.spyOn(internals, 'sendReady').mockImplementation(() => undefined);
    internals.session = {};
    internals.pc = {};
    // Negotiated as HEVC because 4K was planned before pairing.
    internals.appliedCodecFamily = 'H265';
    session.store.set({ monitorCodecs: ['H264', 'H265', 'VP8'] });
    session.setPlannedMode({ width: 3840, height: 2160, fps: 30 });

    store.set({ requested: { width: 3840, height: 2160, fps: 30 } });
    expect(sendReady).not.toHaveBeenCalled();
  });
});
