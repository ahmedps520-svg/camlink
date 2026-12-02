export interface BatteryReading {
  /** 0..1 */
  level: number;
  charging: boolean;
}

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

/**
 * The Battery Status API exists in Chromium browsers only. Safari on iOS and
 * iPadOS does not expose battery information to web pages at all, so there the
 * watcher reports `null` and the HUD simply omits the battery read-out.
 */
export function watchBattery(onChange: (reading: BatteryReading | null) => void): () => void {
  const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> }).getBattery;
  if (typeof getBattery !== 'function') {
    onChange(null);
    return () => undefined;
  }
  let disposed = false;
  let manager: BatteryManagerLike | null = null;
  const emit = () => {
    if (!disposed && manager) onChange({ level: manager.level, charging: manager.charging });
  };
  getBattery
    .call(navigator)
    .then((m) => {
      if (disposed) return;
      manager = m;
      m.addEventListener('levelchange', emit);
      m.addEventListener('chargingchange', emit);
      emit();
    })
    .catch(() => onChange(null));
  return () => {
    disposed = true;
    manager?.removeEventListener('levelchange', emit);
    manager?.removeEventListener('chargingchange', emit);
  };
}

export function batterySupported(): boolean {
  return typeof (navigator as Navigator & { getBattery?: unknown }).getBattery === 'function';
}
