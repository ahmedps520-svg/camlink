import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { useElementSize, useLatest } from '../../app/hooks';
import { ScopeRenderer, type PeakingColor, type PeakingLevel } from '../../lib/monitor/scopes';
import { createLogger } from '../../lib/util/log';
import { clamp } from '../../lib/util/misc';

const log = createLogger('viewer');

export type GuideKind = 'off' | 'safe' | '2.39:1' | '1.85:1' | '16:9' | '4:3' | '1:1' | '4:5' | '9:16';

export const GUIDE_OPTIONS: Array<{ value: GuideKind; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'safe', label: 'Safe areas' },
  { value: '2.39:1', label: '2.39:1' },
  { value: '1.85:1', label: '1.85:1' },
  { value: '16:9', label: '16:9' },
  { value: '4:3', label: '4:3' },
  { value: '1:1', label: '1:1' },
  { value: '4:5', label: '4:5' },
  { value: '9:16', label: '9:16' },
];

export interface ViewTools {
  grid: boolean;
  crosshair: boolean;
  guide: GuideKind;
  peaking: boolean;
  peakingColor: PeakingColor;
  peakingLevel: PeakingLevel;
  zebra: boolean;
  /** Percent of full scale, 70..100. */
  zebraLevel: number;
  histogram: boolean;
  fit: 'contain' | 'cover';
  rotation: 0 | 90 | 180 | 270;
  mirror: boolean;
  /** Keep the status bar on screen instead of fading it out. */
  pinHud: boolean;
}

export const DEFAULT_TOOLS: ViewTools = {
  grid: false,
  crosshair: false,
  guide: 'off',
  peaking: false,
  peakingColor: 'red',
  peakingLevel: 'medium',
  zebra: false,
  zebraLevel: 95,
  histogram: false,
  fit: 'contain',
  rotation: 0,
  mirror: false,
  pinHud: false,
};

export interface ViewerHandle {
  resetZoom(): void;
  video(): HTMLVideoElement | null;
  /** Retries playback from a user gesture (needed when the browser blocked autoplay). */
  play(): void;
}

interface ViewerProps {
  stream: MediaStream | null;
  tools: ViewTools;
  /** A tap that was not part of a pan or pinch. */
  onTap?: () => void;
  /** Any touch or pointer activity on the picture. */
  onInteract?: () => void;
  onZoomChange?: (zoom: number) => void;
  onVideoSize?: (size: { width: number; height: number } | null) => void;
  /** First frame of this stream has been presented. */
  onPlaying?: () => void;
  /** Capture-to-display time of a presented frame, when the browser can measure it. */
  onFrameLatency?: (ms: number) => void;
  /** The browser refused to start playback without a tap. */
  onAutoplayBlocked?: (blocked: boolean) => void;
  /** Frames actually presented per second, counted on this device. */
  onPresentedFps?: (fps: number) => void;
  children?: ReactNode;
}

const MAX_ZOOM = 10;
const DOUBLE_TAP_ZOOM = 2.5;

interface View {
  zoom: number;
  x: number;
  y: number;
}

type FrameMeta = {
  width?: number;
  height?: number;
  captureTime?: number;
  expectedDisplayTime?: number;
  presentationTime?: number;
};

type RvfcVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: FrameMeta) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const GUIDE_RATIOS: Partial<Record<GuideKind, number>> = {
  '2.39:1': 2.39,
  '1.85:1': 1.85,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '1:1': 1,
  '4:5': 4 / 5,
  '9:16': 9 / 16,
};

/**
 * The picture itself: a native <video> for the decoded stream, with assist
 * overlays stacked on top. Zoom, pan, rotate and mirror are CSS transforms on
 * the display only; the received stream is never altered or re-encoded.
 */
export const Viewer = forwardRef<ViewerHandle, ViewerProps>(function Viewer(
  { stream, tools, onTap, onInteract, onZoomChange, onVideoSize, onPlaying, onFrameLatency, onAutoplayBlocked, onPresentedFps, children },
  ref,
) {
  const [containerRef, container] = useElementSize<HTMLDivElement>();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
  const [zoomLabel, setZoomLabel] = useState(1);
  const view = useRef<View>({ zoom: 1, x: 0, y: 0 });

  const callbacks = useLatest({
    onTap,
    onInteract,
    onZoomChange,
    onVideoSize,
    onPlaying,
    onFrameLatency,
    onAutoplayBlocked,
    onPresentedFps,
  });
  const toolsRef = useLatest(tools);

  // ---------- layout ----------

  const stage = useMemo(() => {
    if (!videoSize || container.width === 0 || container.height === 0) return null;
    const rotated = tools.rotation % 180 !== 0;
    const contentW = rotated ? videoSize.height : videoSize.width;
    const contentH = rotated ? videoSize.width : videoSize.height;
    const aspect = contentW / contentH;
    const width =
      tools.fit === 'contain' ? Math.min(container.width, container.height * aspect) : Math.max(container.width, container.height * aspect);
    const height = width / aspect;
    return { width, height, innerWidth: rotated ? height : width, innerHeight: rotated ? width : height, aspect };
  }, [videoSize, container.width, container.height, tools.rotation, tools.fit]);
  const stageSize = useLatest(stage);
  const containerSize = useLatest(container);

  const applyView = useCallback(
    (next: View, announce = true) => {
      const s = stageSize.current;
      const c = containerSize.current;
      const zoom = clamp(next.zoom, 1, MAX_ZOOM);
      let { x, y } = next;
      if (s) {
        const maxX = Math.max(0, (s.width * zoom - c.width) / 2);
        const maxY = Math.max(0, (s.height * zoom - c.height) / 2);
        x = clamp(x, -maxX, maxX);
        y = clamp(y, -maxY, maxY);
      } else {
        x = 0;
        y = 0;
      }
      view.current = { zoom, x, y };
      const el = stageRef.current;
      if (el) {
        el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
        // Lets overlay strokes stay one device pixel wide however far the picture is magnified.
        el.style.setProperty('--zoom', String(zoom));
      }
      if (announce) {
        const rounded = Math.round(zoom * 10) / 10;
        setZoomLabel((prev) => (prev === rounded ? prev : rounded));
        callbacks.current.onZoomChange?.(zoom);
      }
    },
    [callbacks, containerSize, stageSize],
  );

  // Re-clamp when the layout changes (rotation, resize, fit mode).
  useEffect(() => {
    if (stage) applyView(view.current);
  }, [stage, applyView]);

  const play = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.srcObject) return;
    video.play().then(
      () => callbacks.current.onAutoplayBlocked?.(false),
      (err: unknown) => {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          log.warn('autoplay blocked; waiting for a tap');
          callbacks.current.onAutoplayBlocked?.(true);
        }
      },
    );
  }, [callbacks]);

  useImperativeHandle(
    ref,
    () => ({
      resetZoom: () => applyView({ zoom: 1, x: 0, y: 0 }),
      video: () => videoRef.current,
      play,
    }),
    [applyView, play],
  );

  // ---------- stream attachment and per-frame work ----------

  useEffect(() => {
    const video = videoRef.current as RvfcVideo | null;
    if (!video) return;
    video.srcObject = stream;
    setVideoSize(null);
    callbacks.current.onVideoSize?.(null);
    if (!stream) return;

    let disposed = false;
    let announcedPlaying = false;
    let lastW = 0;
    let lastH = 0;
    let frameHandle = 0;

    const noteSize = (width: number, height: number) => {
      if (!width || !height || (width === lastW && height === lastH)) return;
      lastW = width;
      lastH = height;
      setVideoSize({ width, height });
      callbacks.current.onVideoSize?.({ width, height });
    };
    const notePlaying = () => {
      if (announcedPlaying) return;
      announcedPlaying = true;
      callbacks.current.onPlaying?.();
    };

    const onMeta = () => noteSize(video.videoWidth, video.videoHeight);
    const onPlayingEvent = () => {
      onMeta();
      if (video.videoWidth) notePlaying();
    };
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('resize', onMeta);
    video.addEventListener('playing', onPlayingEvent);

    // requestVideoFrameCallback fires once per presented frame and, for WebRTC
    // sources, can carry the frame's capture time on this device's clock.
    if (typeof video.requestVideoFrameCallback === 'function') {
      let counted = 0;
      let countingSince = performance.now();
      const onFrame = (now: number, meta: FrameMeta) => {
        if (disposed) return;
        noteSize(meta.width ?? video.videoWidth, meta.height ?? video.videoHeight);
        notePlaying();
        counted++;
        const elapsed = now - countingSince;
        if (elapsed >= 1000) {
          callbacks.current.onPresentedFps?.((counted * 1000) / elapsed);
          counted = 0;
          countingSince = now;
        }
        if (typeof meta.captureTime === 'number' && meta.captureTime > 0) {
          const shown = meta.expectedDisplayTime ?? meta.presentationTime ?? now;
          callbacks.current.onFrameLatency?.(shown - meta.captureTime);
        }
        frameHandle = video.requestVideoFrameCallback!(onFrame);
      };
      frameHandle = video.requestVideoFrameCallback(onFrame);
    }

    play();

    return () => {
      disposed = true;
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('resize', onMeta);
      video.removeEventListener('playing', onPlayingEvent);
      if (frameHandle && typeof video.cancelVideoFrameCallback === 'function') video.cancelVideoFrameCallback(frameHandle);
    };
  }, [stream, callbacks, play]);

  // iOS pauses inline video when the app is backgrounded; resume it when the page returns.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') play();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [play]);

  // ---------- focus peaking and zebras ----------

  const scopesOn = tools.peaking || tools.zebra;
  useEffect(() => {
    const canvas = scopeCanvasRef.current;
    const video = videoRef.current as RvfcVideo | null;
    if (!scopesOn || !canvas || !video || !stream) return;
    let renderer: ScopeRenderer;
    try {
      renderer = new ScopeRenderer(canvas);
    } catch (err) {
      log.error('scope overlay unavailable:', err);
      return;
    }
    let disposed = false;
    let handle = 0;
    let lastDraw = 0;
    const useRvfc = typeof video.requestVideoFrameCallback === 'function';

    const draw = () => {
      if (disposed) return;
      const now = performance.now();
      const s = stageSize.current;
      // 40 draws a second is plenty for an assist overlay and leaves the GPU to the video.
      if (s && now - lastDraw >= 24 && !renderer.contextLost) {
        lastDraw = now;
        const t = toolsRef.current;
        renderer.resize(s.innerWidth, s.innerHeight, video.videoWidth, video.videoHeight);
        renderer.render(video, {
          peaking: t.peaking,
          peakingColor: t.peakingColor,
          peakingLevel: t.peakingLevel,
          zebra: t.zebra,
          zebraLevel: t.zebraLevel / 100,
        });
      }
      handle = useRvfc ? video.requestVideoFrameCallback!(draw) : requestAnimationFrame(draw);
    };
    handle = useRvfc ? video.requestVideoFrameCallback!(draw) : requestAnimationFrame(draw);

    return () => {
      disposed = true;
      if (useRvfc) video.cancelVideoFrameCallback?.(handle);
      else cancelAnimationFrame(handle);
      renderer.clear();
      renderer.dispose();
    };
  }, [scopesOn, stream, stageSize, toolsRef]);

  // ---------- gestures ----------

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    kind: 'pan' | 'pinch';
    startView: View;
    startX: number;
    startY: number;
    startDistance: number;
    moved: boolean;
    startedAt: number;
  } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);

  const localPoint = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    return rect
      ? { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 }
      : { x: 0, y: 0 };
  };

  /** Zooms so that the picture point under (px, py) stays under it. Coordinates are relative to the centre. */
  const zoomAround = useCallback(
    (from: View, zoom: number, px: number, py: number): View => {
      const next = clamp(zoom, 1, MAX_ZOOM);
      const contentX = (px - from.x) / from.zoom;
      const contentY = (py - from.y) / from.zoom;
      return { zoom: next, x: px - contentX * next, y: py - contentY * next };
    },
    [],
  );

  const beginGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = {
        kind: 'pinch',
        startView: { ...view.current },
        startX: (a.x + b.x) / 2,
        startY: (a.y + b.y) / 2,
        startDistance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        moved: true,
        startedAt: performance.now(),
      };
    } else if (pts.length === 1) {
      gesture.current = {
        kind: 'pan',
        startView: { ...view.current },
        startX: pts[0]!.x,
        startY: pts[0]!.y,
        startDistance: 0,
        moved: gesture.current?.moved ?? false,
        startedAt: gesture.current?.startedAt ?? performance.now(),
      };
    } else {
      gesture.current = null;
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, localPoint(e.clientX, e.clientY));
    const wasEmpty = pointers.current.size === 1;
    if (wasEmpty) gesture.current = null;
    beginGesture();
    callbacks.current.onInteract?.();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, localPoint(e.clientX, e.clientY));
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.kind === 'pinch' && pts.length >= 2) {
      const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const zoomed = zoomAround(g.startView, g.startView.zoom * (distance / g.startDistance), g.startX, g.startY);
      // Follow the fingers as well as the spread.
      applyView({ zoom: zoomed.zoom, x: zoomed.x + (midX - g.startX), y: zoomed.y + (midY - g.startY) });
    } else if (g.kind === 'pan' && pts.length === 1) {
      const dx = pts[0]!.x - g.startX;
      const dy = pts[0]!.y - g.startY;
      if (!g.moved && Math.hypot(dx, dy) > 8) g.moved = true;
      if (g.moved) applyView({ zoom: g.startView.zoom, x: g.startView.x + dx, y: g.startView.y + dy });
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!pointers.current.has(e.pointerId)) return;
    const point = pointers.current.get(e.pointerId)!;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      beginGesture();
      return;
    }
    gesture.current = null;
    if (cancelled || !g || g.moved || performance.now() - g.startedAt > 350) return;

    const now = performance.now();
    const previous = lastTap.current;
    if (previous && now - previous.at < 320 && Math.hypot(point.x - previous.x, point.y - previous.y) < 40) {
      lastTap.current = null;
      // Double tap: punch in on that spot, or back out.
      applyView(view.current.zoom > 1.05 ? { zoom: 1, x: 0, y: 0 } : zoomAround(view.current, DOUBLE_TAP_ZOOM, point.x, point.y));
    } else {
      lastTap.current = { at: now, x: point.x, y: point.y };
    }
    callbacks.current.onTap?.();
  };

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const point = localPoint(e.clientX, e.clientY);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
    applyView(zoomAround(view.current, view.current.zoom * factor, point.x, point.y));
    callbacks.current.onInteract?.();
  };

  // ---------- render ----------

  const hasPicture = stage !== null;
  return (
    <div
      ref={containerRef}
      className="no-touch absolute inset-0 overflow-hidden bg-black"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointer(e, false)}
      onPointerCancel={(e) => endPointer(e, true)}
      onWheel={onWheel}
      data-testid="viewer"
    >
      <div
        ref={stageRef}
        className="absolute left-1/2 top-1/2 will-change-transform"
        style={{
          width: stage?.width ?? 0,
          height: stage?.height ?? 0,
          marginLeft: -(stage?.width ?? 0) / 2,
          marginTop: -(stage?.height ?? 0) / 2,
          transformOrigin: '50% 50%',
          visibility: hasPicture ? 'visible' : 'hidden',
        }}
      >
        <div
          className="absolute left-1/2 top-1/2"
          style={{
            width: stage?.innerWidth ?? 0,
            height: stage?.innerHeight ?? 0,
            transform: `translate(-50%, -50%) ${tools.mirror ? 'scaleX(-1) ' : ''}rotate(${tools.rotation}deg)`,
          }}
        >
          <video
            ref={videoRef}
            className="absolute inset-0 h-full w-full"
            style={{ objectFit: 'fill' }}
            autoPlay
            playsInline
            muted
            disablePictureInPicture
            disableRemotePlayback
            data-testid="monitor-video"
          />
          <canvas
            ref={scopeCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ display: scopesOn ? 'block' : 'none' }}
          />
        </div>
        {hasPicture && <Guides tools={tools} aspect={stage.aspect} />}
      </div>

      {zoomLabel > 1.05 && (
        <div className="pointer-events-none absolute bottom-[calc(var(--sab)+76px)] left-1/2 -translate-x-1/2">
          <span className="glass readout rounded-full px-2.5 py-1 text-[11px] text-fg" data-testid="zoom-badge">
            {zoomLabel.toFixed(1)}× <span className="text-fg-3">view only</span>
          </span>
        </div>
      )}
      {children}
    </div>
  );
});

/** Framing aids drawn in the picture's own coordinate space, so they track zoom, pan and rotation. */
function Guides({ tools, aspect }: { tools: ViewTools; aspect: number }) {
  const stroke = 'calc(1px / var(--zoom, 1))';
  const line = { stroke: 'rgba(255,255,255,0.55)', strokeWidth: stroke, vectorEffect: 'non-scaling-stroke' as const, fill: 'none' };
  const ratio = GUIDE_RATIOS[tools.guide];

  let mask: ReactNode = null;
  if (ratio) {
    // Shade whatever falls outside the delivery frame and outline the frame itself.
    if (ratio > aspect) {
      const visible = (aspect / ratio) * 100;
      const bar = (100 - visible) / 2;
      mask = (
        <>
          <rect x="0" y="0" width="100" height={bar} fill="rgba(0,0,0,0.6)" />
          <rect x="0" y={100 - bar} width="100" height={bar} fill="rgba(0,0,0,0.6)" />
          <rect x="0" y={bar} width="100" height={visible} {...line} stroke="rgba(255,255,255,0.8)" />
        </>
      );
    } else if (ratio < aspect) {
      const visible = (ratio / aspect) * 100;
      const bar = (100 - visible) / 2;
      mask = (
        <>
          <rect x="0" y="0" width={bar} height="100" fill="rgba(0,0,0,0.6)" />
          <rect x={100 - bar} y="0" width={bar} height="100" fill="rgba(0,0,0,0.6)" />
          <rect x={bar} y="0" width={visible} height="100" {...line} stroke="rgba(255,255,255,0.8)" />
        </>
      );
    } else {
      mask = <rect x="0" y="0" width="100" height="100" {...line} stroke="rgba(255,255,255,0.8)" />;
    }
  }

  const anything = tools.grid || tools.crosshair || tools.guide !== 'off';
  if (!anything) return null;
  return (
    <div className="pointer-events-none absolute inset-0" data-testid="guides">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {mask}
        {tools.guide === 'safe' && (
          <>
            {/* Action safe 93 %, title safe 90 % (SMPTE ST 2046-1). */}
            <rect x="3.5" y="3.5" width="93" height="93" {...line} />
            <rect x="5" y="5" width="90" height="90" {...line} strokeDasharray="1.2 1.2" />
          </>
        )}
        {tools.grid && (
          <path d="M33.333 0V100M66.667 0V100M0 33.333H100M0 66.667H100" {...line} stroke="rgba(255,255,255,0.45)" />
        )}
      </svg>
      {tools.crosshair && (
        <div
          className="absolute left-1/2 top-1/2"
          style={{ transform: 'translate(-50%, -50%) scale(calc(1 / var(--zoom, 1)))' }}
          data-testid="crosshair"
        >
          <div className="relative h-9 w-9">
            <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-white/80" />
            <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-white/80" />
            <span className="absolute left-1/2 top-1/2 h-[5px] w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/90" />
          </div>
        </div>
      )}
    </div>
  );
}
