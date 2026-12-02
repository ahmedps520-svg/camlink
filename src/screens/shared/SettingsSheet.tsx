import { useState } from 'react';
import { loadUserIceSettings, parseTurnUrls, saveUserIceSettings } from '../../lib/rtc/iceConfig';
import {
  BUILT_IN_RELAYS,
  buildTimeRelayConfig,
  parseRelayConfig,
  saveRelayConfig,
  storedRelayConfig,
} from '../../lib/signaling/relayConfig';
import { errorMessage } from '../../lib/util/misc';
import { Button, Notice, SectionTitle, Sheet, Toggle } from '../../ui/primitives';

const inputClass =
  'selectable w-full rounded-[6px] border border-line-2 bg-ink-1 px-2.5 py-2 font-mono text-[12px] leading-relaxed text-fg outline-none placeholder:text-fg-4 focus:border-line-3';

/**
 * Connection settings for people who run their own infrastructure.
 * Only the monitor's relay list matters: it travels to the camera inside the
 * pairing code, so the phone never needs configuring.
 */
export function SettingsSheet({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const buildDefault = buildTimeRelayConfig();
  const [relays, setRelays] = useState(() => (storedRelayConfig() ?? buildDefault).split(',').join('\n'));
  const [relayError, setRelayError] = useState<string | null>(null);
  const [ice, setIce] = useState(loadUserIceSettings);
  const [saved, setSaved] = useState(false);

  const save = () => {
    const config = relays
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(',');
    try {
      const specs = parseRelayConfig(config);
      if (specs.length === 0) throw new Error('Add at least one relay, or reset to the built-in list.');
    } catch (err) {
      setRelayError(errorMessage(err));
      return;
    }
    if (ice.turnUrls.trim() && parseTurnUrls(ice.turnUrls).length === 0) {
      setRelayError('TURN addresses must start with turn: or turns:');
      return;
    }
    setRelayError(null);
    saveRelayConfig(config === buildDefault ? null : config);
    saveUserIceSettings(ice);
    setSaved(true);
    onChanged();
  };

  return (
    <Sheet title="Connection settings" onClose={onClose} wide testId="settings-sheet">
      <SectionTitle>Signaling relays</SectionTitle>
      <p className="mb-2 text-[12px] leading-relaxed text-fg-3">
        Relays only carry the encrypted handshake that lets the two devices find each other. Video never passes
        through them. One per line: <span className="font-mono text-fg-2">mqtt:wss://…</span> for an MQTT broker,{' '}
        <span className="font-mono text-fg-2">relay:wss://…</span> for a CAMLINK relay you host.
      </p>
      <textarea
        className={`${inputClass} h-28 resize-none`}
        value={relays}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => {
          setRelays(e.target.value);
          setSaved(false);
        }}
        aria-label="Signaling relays"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setRelays(buildDefault.split(',').join('\n'));
            setSaved(false);
          }}
        >
          Reset to built-in
        </Button>
      </div>
      {buildDefault === BUILT_IN_RELAYS && (
        <p className="mt-2 text-[11px] leading-relaxed text-fg-3">
          The built-in list uses free public brokers. They are fine for trying CAMLINK but come with no availability
          promise; for dependable use, deploy the relay in <span className="font-mono">server/</span> and enter it here.
        </p>
      )}

      <SectionTitle>TURN relay (optional)</SectionTitle>
      <p className="mb-2 text-[12px] leading-relaxed text-fg-3">
        Only needed when the two devices cannot reach each other directly, for example on separate networks or a
        guest Wi-Fi with client isolation. With TURN the video is relayed through that server, which adds delay.
      </p>
      <div className="flex flex-col gap-2">
        <input
          className={inputClass}
          placeholder="turn:turn.example.com:3478?transport=udp"
          value={ice.turnUrls}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => {
            setIce({ ...ice, turnUrls: e.target.value });
            setSaved(false);
          }}
          aria-label="TURN server URLs"
        />
        <div className="flex gap-2">
          <input
            className={inputClass}
            placeholder="Username"
            value={ice.username}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => {
              setIce({ ...ice, username: e.target.value });
              setSaved(false);
            }}
            aria-label="TURN username"
          />
          <input
            className={inputClass}
            placeholder="Credential"
            type="password"
            value={ice.credential}
            onChange={(e) => {
              setIce({ ...ice, credential: e.target.value });
              setSaved(false);
            }}
            aria-label="TURN credential"
          />
        </div>
        <div className="flex items-center justify-between gap-4 py-1">
          <div>
            <div className="label">Relay only</div>
            <div className="mt-1 text-[11px] leading-snug text-fg-3">Forces all video through TURN. Use it to test the server.</div>
          </div>
          <Toggle
            label="Relay only"
            checked={ice.relayOnly}
            onChange={(relayOnly) => {
              setIce({ ...ice, relayOnly });
              setSaved(false);
            }}
          />
        </div>
      </div>

      {relayError && (
        <div className="mt-3">
          <Notice tone="bad" title="Not saved">
            {relayError}
          </Notice>
        </div>
      )}
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={save}>
          Save and restart pairing
        </Button>
        {saved && <span className="label !text-ok">Saved</span>}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-fg-3">
        Settings are stored on this device only. The relay list and TURN details are passed to the camera inside the
        encrypted pairing exchange.
      </p>
    </Sheet>
  );
}
