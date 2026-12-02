import { useState } from 'react';
import { familyLabel } from '../../lib/rtc/codecs';
import type { CameraCapsMessage, CameraCommand, CameraTelemetry, CodecFamily, RemoteControlDescriptor } from '../../lib/rtc/protocol';
import { BITRATE_MODES } from '../../lib/rtc/quality';
import { errorMessage, formatBitrate } from '../../lib/util/misc';
import { Icon } from '../../ui/icons';
import { Button, Field, Notice, SectionTitle, Segmented, Slider, Toggle, cx } from '../../ui/primitives';

export type FormatReadback = Pick<CameraTelemetry, 'capture' | 'sent' | 'bitrate' | 'maxBitrate' | 'modeNotice'>;

interface Props {
  caps: CameraCapsMessage;
  telemetry: FormatReadback | null;
  /** Runs a camera command; on the monitor this travels over the data channel. */
  onCommand: (command: CameraCommand) => Promise<void> | void;
  /** Hide the stream section (wired capture input has no encoder). */
  captureOnly?: boolean;
}

function formatControlValue(control: RemoteControlDescriptor): string {
  if (typeof control.value !== 'number') return '';
  if (control.key === 'zoom') return `${control.value.toFixed(1)}×`;
  if (control.key === 'colorTemperature') return `${Math.round(control.value)} K`;
  if (control.key === 'exposureTime') return `${control.value.toFixed(1)}`;
  return Number.isInteger(control.value) ? String(control.value) : control.value.toFixed(2);
}

function optionLabel(key: string, option: string): string {
  if (option === 'continuous') return 'Auto';
  // Safari's white balance has no manual value to set: "manual" simply holds the current balance.
  if (option === 'manual') return key === 'whiteBalanceMode' ? 'Locked' : 'Manual';
  if (option === 'single-shot') return 'Once';
  if (option === 'none') return 'Off';
  return option;
}

/**
 * Camera format, lens and image controls. The same panel is used on the phone
 * (acting on the local camera) and on the monitor (acting on the phone remotely),
 * and it only offers what the camera reported it can do.
 */
export function CameraControls({ caps, telemetry, onCommand, captureOnly }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const run = (command: CameraCommand) => {
    setError(null);
    let result: Promise<void> | void;
    try {
      result = onCommand(command);
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    if (result instanceof Promise) {
      setPending(true);
      result
        .catch((err: unknown) => setError(errorMessage(err)))
        .finally(() => setPending(false));
    }
  };

  const requested = caps.requested;
  const resolutionValue = requested ? `${requested.w}x${requested.h}` : null;
  const capture = telemetry?.capture;
  const sent = telemetry?.sent;

  return (
    <div className={cx(pending && 'opacity-80')} data-testid="camera-controls">
      {error && (
        <div className="mb-3">
          <Notice tone="bad" title="The camera could not apply that">
            {error}
          </Notice>
        </div>
      )}

      <SectionTitle>Format</SectionTitle>
      <Field label="Resolution" stacked>
        <Segmented<string>
          ariaLabel="Resolution"
          size="sm"
          value={resolutionValue}
          options={caps.resolutions.map((r) => ({ value: `${r.w}x${r.h}`, label: r.label, hint: `${r.w}×${r.h}` }))}
          onChange={(value) => {
            const [w, h] = value.split('x').map(Number) as [number, number];
            run({ name: 'setMode', width: w, height: h, fps: requested?.fps ?? 30 });
          }}
        />
      </Field>
      <Field
        label="Frame rate"
        hint="If a rate is not offered at the chosen size, the camera steps the size down and reports what it delivers."
        stacked
      >
        <Segmented<number>
          ariaLabel="Frame rate"
          size="sm"
          value={requested?.fps ?? null}
          options={caps.frameRates.map((r) => ({ value: r, label: `${r}` }))}
          onChange={(fps) => {
            if (requested) run({ name: 'setMode', width: requested.w, height: requested.h, fps });
          }}
        />
      </Field>
      <div className="mt-1 rounded-[6px] border border-line bg-ink-1 px-2.5 py-2" data-testid="format-actual">
        <div className="flex items-baseline justify-between gap-3">
          <span className="label">Capturing</span>
          <span className="readout text-[12px] text-fg">
            {capture ? `${capture.w}×${capture.h}${capture.fps != null ? ` @ ${Math.round(capture.fps)}` : ''}` : '—'}
          </span>
        </div>
        {!captureOnly && (
          <div className="mt-1 flex items-baseline justify-between gap-3">
            <span className="label">Sending</span>
            <span className="readout text-[12px] text-fg">
              {sent ? `${sent.w}×${sent.h}${sent.fps != null ? ` @ ${Math.round(sent.fps)}` : ''}` : '—'}
              {telemetry?.bitrate != null && <span className="text-fg-3"> · {formatBitrate(telemetry.bitrate)}</span>}
            </span>
          </div>
        )}
      </div>
      {telemetry?.modeNotice && (
        <div className="mt-2">
          <Notice tone="warn">{telemetry.modeNotice}</Notice>
        </div>
      )}

      <SectionTitle>Lens</SectionTitle>
      <div className="flex flex-col gap-1">
        {caps.devices.map((device) => {
          const selected = device.id === caps.deviceId;
          return (
            <button
              key={device.id}
              type="button"
              onClick={() => !selected && run({ name: 'selectDevice', deviceId: device.id })}
              className={cx(
                'flex h-10 items-center justify-between rounded-[6px] border px-3 text-left text-[13px] transition-colors',
                selected ? 'border-line-3 bg-fg/10 text-fg' : 'border-line bg-ink-2 text-fg-2 active:bg-ink-3',
              )}
            >
              <span className="truncate">{device.label}</span>
              {selected && <Icon.Check size={16} />}
            </button>
          );
        })}
        {caps.devices.length === 0 && <p className="text-[12px] text-fg-3">The camera list is not available yet.</p>}
      </div>
      {!captureOnly && caps.devices.length > 1 && (
        <div className="mt-2">
          <Button size="sm" onClick={() => run({ name: 'flip' })}>
            <Icon.SwitchCamera size={16} /> Front / rear
          </Button>
        </div>
      )}

      {(caps.controls.length > 0 || caps.unavailable.length > 0) && <SectionTitle>Image</SectionTitle>}
      {caps.controls.map((control) => {
        if (control.kind === 'range' && control.min !== undefined && control.max !== undefined) {
          return (
            <Field key={control.key} label={`${control.label}  ${formatControlValue(control)}`} stacked>
              <Slider
                label={control.label}
                min={control.min}
                max={control.max}
                step={control.step ?? (control.max - control.min) / 100}
                value={typeof control.value === 'number' ? control.value : control.min}
                onChange={(value) => run({ name: 'setControl', key: control.key, value })}
              />
            </Field>
          );
        }
        if (control.kind === 'toggle') {
          return (
            <Field key={control.key} label={control.label}>
              <Toggle
                label={control.label}
                checked={control.value === true}
                onChange={(value) => run({ name: 'setControl', key: control.key, value })}
              />
            </Field>
          );
        }
        if (control.kind === 'select' && control.options) {
          return (
            <Field key={control.key} label={control.label} stacked>
              <Segmented<string>
                ariaLabel={control.label}
                size="sm"
                value={typeof control.value === 'string' ? control.value : null}
                options={control.options.map((o) => ({ value: o, label: optionLabel(control.key, o) }))}
                onChange={(value) => run({ name: 'setControl', key: control.key, value })}
              />
            </Field>
          );
        }
        return null;
      })}
      {caps.unavailable.length > 0 && (
        <p className="mt-2 text-[11px] leading-relaxed text-fg-3">
          Not offered by this camera in this browser: {caps.unavailable.join(', ')}. Browsers decide which camera
          controls web apps get. Safari on iPhone offers zoom, torch and white-balance lock; manual focus, exposure
          and ISO are not available there.
        </p>
      )}

      {!captureOnly && (
        <>
          <SectionTitle>Stream</SectionTitle>
          <Field label="Codec" hint="Changing the codec renegotiates the link; the picture drops for about a second." stacked>
            <Segmented<CodecFamily | 'auto'>
              ariaLabel="Codec"
              size="sm"
              value={caps.codec}
              options={[{ value: 'auto' as const, label: 'Auto' }, ...caps.codecs.map((c) => ({ value: c, label: familyLabel(c) }))]}
              onChange={(codec) => run({ name: 'setCodec', codec })}
            />
          </Field>
          <Field label="Bitrate ceiling" hint={BITRATE_MODES.find((m) => m.id === caps.bitrateMode)?.hint} stacked>
            <Segmented<string>
              ariaLabel="Bitrate ceiling"
              size="sm"
              value={caps.bitrateMode}
              options={BITRATE_MODES.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(mode) => run({ name: 'setBitrateMode', mode })}
            />
          </Field>
          <Field
            label="When the link is short of capacity"
            hint={
              caps.priority === 'detail'
                ? 'Keeps full resolution and lowers the frame rate.'
                : 'Keeps the frame rate and lets the encoder reduce resolution.'
            }
            stacked
          >
            <Segmented<'detail' | 'motion'>
              ariaLabel="Priority"
              size="sm"
              value={caps.priority}
              options={[
                { value: 'detail', label: 'Protect detail' },
                { value: 'motion', label: 'Protect motion' },
              ]}
              onChange={(priority) => run({ name: 'setPriority', priority })}
            />
          </Field>
          {telemetry?.maxBitrate != null && (
            <p className="text-[11px] leading-relaxed text-fg-3">
              Encoder ceiling for the current format: <span className="readout text-fg-2">{formatBitrate(telemetry.maxBitrate)}</span>.
              Congestion control still lowers the rate if the network cannot carry it, and the monitor says so.
            </p>
          )}
        </>
      )}
    </div>
  );
}
