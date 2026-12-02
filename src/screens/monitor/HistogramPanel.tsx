import { useEffect, useRef, useState } from 'react';
import { HistogramSampler, drawHistogram } from '../../lib/monitor/histogram';

/** Luma + RGB histogram of the picture on screen, refreshed about eight times a second. */
export function HistogramPanel({ getVideo, raised }: { getVideo: () => HTMLVideoElement | null; raised: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [clip, setClip] = useState({ high: 0, low: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(200 * dpr);
    canvas.height = Math.round(72 * dpr);
    const sampler = new HistogramSampler();
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      const video = getVideo();
      if (!video) return;
      const data = sampler.sample(video);
      if (!data) return;
      drawHistogram(canvas, data);
      setClip((prev) => {
        const high = Math.round(data.clippedHigh * 1000) / 10;
        const low = Math.round(data.clippedLow * 1000) / 10;
        return prev.high === high && prev.low === low ? prev : { high, low };
      });
    };
    tick();
    const id = setInterval(tick, 125);
    return () => clearInterval(id);
  }, [getVideo]);

  return (
    <div
      className="pointer-events-none absolute z-10 transition-[bottom] duration-200"
      style={{ right: 'calc(var(--sar) + 10px)', bottom: raised ? 'calc(var(--sab) + 76px)' : 'calc(var(--sab) + 12px)' }}
      data-testid="histogram"
    >
      <div className="glass rounded-[8px] p-1.5">
        <div className="relative">
          <canvas ref={canvasRef} className="block h-[72px] w-[200px]" />
          <span className="absolute inset-y-0 left-1/4 w-px bg-white/10" />
          <span className="absolute inset-y-0 left-1/2 w-px bg-white/10" />
          <span className="absolute inset-y-0 left-3/4 w-px bg-white/10" />
        </div>
        <div className="mt-1 flex items-center justify-between px-0.5">
          <span className={`label !text-[8px] ${clip.low >= 2 ? '!text-warn' : ''}`}>Crushed {clip.low.toFixed(1)}%</span>
          <span className={`label !text-[8px] ${clip.high >= 1 ? '!text-bad' : ''}`}>Clipped {clip.high.toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}
