import { createLogger } from '../util/log';
import { errorMessage } from '../util/misc';

const log = createLogger('recorder');

export interface RecordingResult {
  blob: Blob;
  fileName: string;
  mimeType: string;
  durationMs: number;
  /** Set when the recording ended by itself rather than because the user pressed stop. */
  endedBecause: string | null;
}

export interface RecorderStatus {
  recording: boolean;
  startedAt: number;
  bytes: number;
}

/** Container/codec combinations in order of preference. Safari records MP4; Chromium records WebM. */
const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

/** Chunks are kept in memory until the file is saved; stop before the tab runs out of it. */
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

export function recordingSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && pickMimeType() !== null;
}

function pickMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const type of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/**
 * Records what the monitor receives.
 *
 * This is a proxy recording: the browser re-encodes the decoded picture, so it
 * is a convenient reference clip, not a camera original, and it is labelled as
 * such in the UI.
 */
export class MonitorRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private bytes = 0;
  private startedAt = 0;
  private mimeType = '';
  private endedBecause: string | null = null;
  private finish: ((result: RecordingResult) => void) | null = null;

  constructor(
    private readonly onStatus: (status: RecorderStatus) => void,
    private readonly onFinished: (result: RecordingResult) => void,
    private readonly onError: (message: string) => void,
  ) {}

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state !== 'inactive';
  }

  start(stream: MediaStream, bitsPerSecond: number): boolean {
    if (this.isRecording) return true;
    const mimeType = pickMimeType();
    if (!mimeType) {
      this.onError('This browser cannot record video.');
      return false;
    }
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.round(bitsPerSecond) });
    } catch (err) {
      this.onError(`Recording could not start: ${errorMessage(err)}`);
      return false;
    }
    this.recorder = recorder;
    this.chunks = [];
    this.bytes = 0;
    this.startedAt = Date.now();
    this.mimeType = recorder.mimeType || mimeType;
    this.endedBecause = null;

    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      this.chunks.push(ev.data);
      this.bytes += ev.data.size;
      this.onStatus({ recording: true, startedAt: this.startedAt, bytes: this.bytes });
      if (this.bytes >= MAX_BYTES && recorder.state !== 'inactive') {
        this.endedBecause = 'The clip reached 1.5 GB, the most this browser can hold in memory.';
        recorder.stop();
      }
    };
    recorder.onerror = (ev) => {
      const detail = (ev as Event & { error?: DOMException }).error?.message ?? 'unknown error';
      log.error('recorder error:', detail);
      this.endedBecause = `The recorder reported an error (${detail}).`;
      if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.onstop = () => {
      const durationMs = Date.now() - this.startedAt;
      const type = this.mimeType.split(';')[0] || 'video/mp4';
      const extension = type.includes('mp4') ? 'mp4' : 'webm';
      const stamp = new Date(this.startedAt).toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const result: RecordingResult = {
        blob: new Blob(this.chunks, { type }),
        fileName: `camlink-${stamp}.${extension}`,
        mimeType: type,
        durationMs,
        // A stop the user did not ask for means the incoming stream ended (the link was rebuilt).
        endedBecause: this.endedBecause ?? (this.finish ? null : 'The incoming stream was interrupted.'),
      };
      this.recorder = null;
      this.chunks = [];
      this.onStatus({ recording: false, startedAt: 0, bytes: 0 });
      log.info(`recording finished: ${(result.blob.size / 1e6).toFixed(1)} MB, ${Math.round(durationMs / 1000)} s`);
      const finish = this.finish;
      this.finish = null;
      if (finish) finish(result);
      else this.onFinished(result);
    };

    try {
      recorder.start(1000);
    } catch (err) {
      this.recorder = null;
      this.onError(`Recording could not start: ${errorMessage(err)}`);
      return false;
    }
    this.onStatus({ recording: true, startedAt: this.startedAt, bytes: 0 });
    log.info(`recording started (${this.mimeType}, ${(bitsPerSecond / 1e6).toFixed(1)} Mb/s)`);
    return true;
  }

  /** Stops and resolves with the finished clip. */
  stop(): Promise<RecordingResult | null> {
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') return Promise.resolve(null);
    return new Promise((resolve) => {
      this.finish = resolve;
      recorder.stop();
    });
  }

  dispose(): void {
    const recorder = this.recorder;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        recorder.stop();
      } catch {
        /* ignore */
      }
    }
    this.recorder = null;
    this.chunks = [];
  }
}

/**
 * Hands the clip to the user. On iOS the share sheet is the dependable way to
 * reach "Save Video" / "Save to Files"; elsewhere a normal download is used.
 */
export async function saveRecording(result: RecordingResult): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([result.blob], result.fileName, { type: result.mimeType });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  if (coarse && nav.canShare?.({ files: [file] }) && typeof nav.share === 'function') {
    try {
      await nav.share({ files: [file], title: 'CAMLINK recording' });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'cancelled';
      log.warn('share failed, falling back to download:', err);
    }
  }
  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}
