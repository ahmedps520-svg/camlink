import { fullscreenSupported } from '../../lib/platform/fullscreen';
import { recordingSupported } from '../../lib/monitor/recorder';
import { Icon } from '../../ui/icons';
import { Divider, IconButton, cx } from '../../ui/primitives';
import type { ViewTools } from './Viewer';

interface Props {
  tools: ViewTools;
  onChange: (patch: Partial<ViewTools>) => void;
  visible: boolean;
  recording: boolean;
  fullscreen: boolean;
  zoomed: boolean;
  /** Camera remote, recording and re-pair are only meaningful with a live CAMLINK camera. */
  remote: boolean;
  onResetZoom: () => void;
  onRecord: () => void;
  onFullscreen: () => void;
  onOptions: () => void;
  onRemote: () => void;
  onInfo: () => void;
  onDisconnect: () => void;
}

const NEXT_ROTATION: Record<number, ViewTools['rotation']> = { 0: 90, 90: 180, 180: 270, 270: 0 };

/** Bottom row of monitoring tools. One tap toggles a tool; "Options" tunes them. */
export function ToolRail(props: Props) {
  const { tools, onChange, visible } = props;
  const canRecord = recordingSupported();
  const canFullscreen = fullscreenSupported();
  return (
    <div
      className={cx(
        'absolute inset-x-0 bottom-0 z-20 transition-opacity duration-200',
        visible ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
      data-testid="tool-rail"
      aria-hidden={!visible}
    >
      <div className="pb-safe px-safe bg-gradient-to-t from-black/80 to-transparent pt-6">
        <div className="mx-2 mb-2 flex items-center gap-0.5 overflow-x-auto rounded-[10px] border border-line bg-ink-1/85 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <IconButton label="Rule-of-thirds grid" caption="Grid" active={tools.grid} onClick={() => onChange({ grid: !tools.grid })} data-testid="tool-grid">
            <Icon.Grid />
          </IconButton>
          <IconButton label="Centre crosshair" caption="Cross" active={tools.crosshair} onClick={() => onChange({ crosshair: !tools.crosshair })} data-testid="tool-cross">
            <Icon.Crosshair />
          </IconButton>
          <IconButton
            label="Safe areas and frame guides"
            caption={tools.guide === 'off' ? 'Guide' : tools.guide === 'safe' ? 'Safe' : tools.guide}
            active={tools.guide !== 'off'}
            onClick={() => onChange({ guide: tools.guide === 'off' ? 'safe' : 'off' })}
            data-testid="tool-guide"
          >
            <Icon.Frame />
          </IconButton>
          <IconButton label="Focus peaking" caption="Peak" active={tools.peaking} onClick={() => onChange({ peaking: !tools.peaking })} data-testid="tool-peaking">
            <Icon.Peaking />
          </IconButton>
          <IconButton
            label="Zebra exposure warning"
            caption={`Zebra ${tools.zebraLevel}`}
            active={tools.zebra}
            onClick={() => onChange({ zebra: !tools.zebra })}
            data-testid="tool-zebra"
          >
            <Icon.Zebra />
          </IconButton>
          <IconButton label="Histogram" caption="Histo" active={tools.histogram} onClick={() => onChange({ histogram: !tools.histogram })} data-testid="tool-histogram">
            <Icon.Histogram />
          </IconButton>
          <IconButton label="Tool options" caption="Options" onClick={props.onOptions} data-testid="tool-options">
            <Icon.Sliders />
          </IconButton>

          <span className="mx-1">
            <Divider vertical />
          </span>

          <IconButton
            label={tools.fit === 'contain' ? 'Fill the screen (crops the picture)' : 'Fit the whole picture'}
            caption={tools.fit === 'contain' ? 'Fit' : 'Fill'}
            active={tools.fit === 'cover'}
            onClick={() => onChange({ fit: tools.fit === 'contain' ? 'cover' : 'contain' })}
            data-testid="tool-fit"
          >
            {tools.fit === 'contain' ? <Icon.Fit /> : <Icon.Fill />}
          </IconButton>
          <IconButton
            label="Rotate the picture 90°"
            caption={tools.rotation ? `${tools.rotation}°` : 'Rotate'}
            active={tools.rotation !== 0}
            onClick={() => onChange({ rotation: NEXT_ROTATION[tools.rotation] })}
            data-testid="tool-rotate"
          >
            <Icon.Rotate />
          </IconButton>
          <IconButton label="Mirror the picture" caption="Mirror" active={tools.mirror} onClick={() => onChange({ mirror: !tools.mirror })} data-testid="tool-mirror">
            <Icon.Flip />
          </IconButton>
          {props.zoomed && (
            <IconButton label="Reset zoom" caption="1:1" active onClick={props.onResetZoom} data-testid="tool-zoom-reset">
              <Icon.Zoom />
            </IconButton>
          )}

          <span className="mx-1">
            <Divider vertical />
          </span>

          {props.remote && (
            <IconButton label="Camera remote control" caption="Camera" onClick={props.onRemote} data-testid="tool-remote">
              <Icon.Camera />
            </IconButton>
          )}
          {canRecord && (
            <IconButton
              label={props.recording ? 'Stop recording' : 'Record what the monitor receives'}
              caption={props.recording ? 'Stop' : 'Rec'}
              active={props.recording}
              tone="rec"
              onClick={props.onRecord}
              data-testid="tool-record"
            >
              {props.recording ? <Icon.Stop /> : <Icon.Record />}
            </IconButton>
          )}
          {canFullscreen && (
            <IconButton
              label={props.fullscreen ? 'Leave full screen' : 'Full screen'}
              caption="Full"
              active={props.fullscreen}
              onClick={props.onFullscreen}
              data-testid="tool-fullscreen"
            >
              {props.fullscreen ? <Icon.ExitFullscreen /> : <Icon.Fullscreen />}
            </IconButton>
          )}
          {props.remote ? (
            <IconButton label="Diagnostics" caption="Info" onClick={props.onInfo} data-testid="tool-info">
              <Icon.Info />
            </IconButton>
          ) : (
            <IconButton label="Input device and format" caption="Source" onClick={props.onInfo} data-testid="tool-source">
              <Icon.Cable />
            </IconButton>
          )}

          <span className="min-w-1 flex-1" />

          <IconButton label={props.remote ? 'Disconnect' : 'Close wired input'} caption={props.remote ? 'End' : 'Close'} onClick={props.onDisconnect} data-testid="tool-disconnect">
            <Icon.Power />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
