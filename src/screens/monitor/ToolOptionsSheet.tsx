import { webglAvailable, type PeakingColor, type PeakingLevel } from '../../lib/monitor/scopes';
import { Field, Notice, SectionTitle, Segmented, Sheet, Toggle } from '../../ui/primitives';
import { GUIDE_OPTIONS, type GuideKind, type ViewTools } from './Viewer';

const PEAK_COLORS: Array<{ value: PeakingColor; label: string }> = [
  { value: 'red', label: 'Red' },
  { value: 'green', label: 'Green' },
  { value: 'blue', label: 'Blue' },
  { value: 'yellow', label: 'Yellow' },
  { value: 'white', label: 'White' },
];

const PEAK_LEVELS: Array<{ value: PeakingLevel; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const ZEBRA_LEVELS = [70, 80, 90, 95, 100].map((value) => ({ value, label: `${value}%` }));

export function ToolOptionsSheet({
  tools,
  onChange,
  onClose,
}: {
  tools: ViewTools;
  onChange: (patch: Partial<ViewTools>) => void;
  onClose: () => void;
}) {
  const gl = webglAvailable();
  return (
    <Sheet title="Monitor tools" onClose={onClose} testId="tool-options-sheet">
      <SectionTitle>Framing</SectionTitle>
      <Field label="Frame guide" hint="Safe areas mark 93% action and 90% title. Ratios shade everything outside the delivery frame." stacked>
        <Segmented<GuideKind> ariaLabel="Frame guide" size="sm" options={GUIDE_OPTIONS} value={tools.guide} onChange={(guide) => onChange({ guide })} />
      </Field>
      <Field label="Thirds grid">
        <Toggle label="Thirds grid" checked={tools.grid} onChange={(grid) => onChange({ grid })} />
      </Field>
      <Field label="Centre crosshair">
        <Toggle label="Centre crosshair" checked={tools.crosshair} onChange={(crosshair) => onChange({ crosshair })} />
      </Field>

      <SectionTitle>Focus peaking</SectionTitle>
      {!gl && (
        <Notice tone="warn" title="WebGL is unavailable">
          Focus peaking and zebras are drawn on the GPU and cannot run in this browser.
        </Notice>
      )}
      <Field label="Peaking" hint="Outlines the sharpest edges. Edges are measured at the stream’s own pixel pitch.">
        <Toggle label="Focus peaking" checked={tools.peaking} disabled={!gl} onChange={(peaking) => onChange({ peaking })} />
      </Field>
      <Field label="Colour" stacked>
        <Segmented<PeakingColor> ariaLabel="Peaking colour" size="sm" options={PEAK_COLORS} value={tools.peakingColor} onChange={(peakingColor) => onChange({ peakingColor })} />
      </Field>
      <Field label="Sensitivity" stacked>
        <Segmented<PeakingLevel> ariaLabel="Peaking sensitivity" size="sm" options={PEAK_LEVELS} value={tools.peakingLevel} onChange={(peakingLevel) => onChange({ peakingLevel })} />
      </Field>

      <SectionTitle>Exposure</SectionTitle>
      <Field label="Zebras" hint="Stripes mark everything at or above the threshold.">
        <Toggle label="Zebras" checked={tools.zebra} disabled={!gl} onChange={(zebra) => onChange({ zebra })} />
      </Field>
      <Field label="Threshold" stacked>
        <Segmented<number> ariaLabel="Zebra threshold" size="sm" options={ZEBRA_LEVELS} value={tools.zebraLevel} onChange={(zebraLevel) => onChange({ zebraLevel })} />
      </Field>
      <Field label="Histogram" hint="Luma with red, green and blue overlaid.">
        <Toggle label="Histogram" checked={tools.histogram} onChange={(histogram) => onChange({ histogram })} />
      </Field>
      <p className="mt-1 text-[11px] leading-relaxed text-fg-3">
        These tools measure the picture after video compression, which softens fine detail and can shift levels
        slightly. Treat them as a guide to the stream, not as a calibrated scope on the sensor.
      </p>

      <SectionTitle>Display</SectionTitle>
      <Field label="Keep status bar visible" hint="Otherwise it fades out with the tools after a few seconds.">
        <Toggle label="Keep status bar visible" checked={tools.pinHud} onChange={(pinHud) => onChange({ pinHud })} />
      </Field>
      <p className="mt-1 text-[11px] leading-relaxed text-fg-3">
        Pinch to magnify, drag to pan, double-tap to punch in. Zoom, rotate, mirror and fill change only what this
        screen shows; the stream from the camera is untouched.
      </p>
    </Sheet>
  );
}
