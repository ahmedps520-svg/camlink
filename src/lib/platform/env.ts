import type { DeviceInfo } from '../rtc/protocol';

export type Platform = DeviceInfo['platform'];

export interface Environment {
  platform: Platform;
  isApple: boolean;
  /** iPhone, iPod touch. */
  isPhone: boolean;
  /** iPad, or an Android tablet-sized screen. */
  isTablet: boolean;
  /** Launched from the Home Screen (display-mode: standalone). */
  standalone: boolean;
  browser: string;
  browserVersion: string | null;
  osVersion: string | null;
  secureContext: boolean;
}

function detect(): Environment {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const touchPoints = typeof navigator === 'undefined' ? 0 : (navigator.maxTouchPoints ?? 0);

  const isIPhone = /iPhone|iPod/.test(ua);
  // iPadOS 13+ reports a desktop Mac user agent; the touch screen gives it away.
  const isIPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const isAndroid = /Android/.test(ua);

  let platform: Platform = 'desktop';
  if (isIPhone) platform = 'ios';
  else if (isIPad) platform = 'ipados';
  else if (isAndroid) platform = 'android';

  let browser = 'Browser';
  let browserVersion: string | null = null;
  const match = (re: RegExp) => re.exec(ua)?.[1] ?? null;
  if (/CriOS\//.test(ua)) {
    browser = 'Chrome (iOS)';
    browserVersion = match(/CriOS\/([\d.]+)/);
  } else if (/FxiOS\//.test(ua)) {
    browser = 'Firefox (iOS)';
    browserVersion = match(/FxiOS\/([\d.]+)/);
  } else if (/EdgiOS\//.test(ua)) {
    browser = 'Edge (iOS)';
    browserVersion = match(/EdgiOS\/([\d.]+)/);
  } else if (/Edg\//.test(ua)) {
    browser = 'Edge';
    browserVersion = match(/Edg\/([\d.]+)/);
  } else if (/Firefox\//.test(ua)) {
    browser = 'Firefox';
    browserVersion = match(/Firefox\/([\d.]+)/);
  } else if (/Chrome\//.test(ua)) {
    browser = 'Chrome';
    browserVersion = match(/Chrome\/([\d.]+)/);
  } else if (/Safari\//.test(ua)) {
    browser = 'Safari';
    browserVersion = match(/Version\/([\d.]+)/);
  }

  let osVersion: string | null = null;
  if (isIPhone || /iPad/.test(ua)) osVersion = match(/OS (\d+[_\d]*) like Mac OS X/)?.replace(/_/g, '.') ?? null;
  else if (isIPad) osVersion = browserVersion; // desktop-class iPad UA hides the OS version; Safari's tracks it
  else if (isAndroid) osVersion = match(/Android ([\d.]+)/);

  const standalone =
    typeof window !== 'undefined' &&
    ((navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      window.matchMedia?.('(display-mode: fullscreen)').matches === true);

  const shortSide = typeof window === 'undefined' ? 0 : Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);

  return {
    platform,
    isApple: isIPhone || isIPad,
    isPhone: isIPhone || (isAndroid && shortSide > 0 && shortSide < 600),
    isTablet: isIPad || (isAndroid && shortSide >= 600),
    standalone,
    browser,
    browserVersion,
    osVersion,
    secureContext: typeof window !== 'undefined' && window.isSecureContext === true,
  };
}

let cached: Environment | null = null;

export function env(): Environment {
  if (!cached) cached = detect();
  return cached;
}

export function deviceInfo(): DeviceInfo {
  const e = env();
  const device =
    e.platform === 'ios' ? 'iPhone' : e.platform === 'ipados' ? 'iPad' : e.platform === 'android' ? 'Android' : 'Computer';
  const major = e.browserVersion?.split('.').slice(0, 2).join('.') ?? '';
  return {
    label: `${device} · ${e.browser}${major ? ` ${major}` : ''}`,
    platform: e.platform,
    standalone: e.standalone,
    appVersion: __APP_VERSION__,
  };
}

export interface CompatibilityIssue {
  id: string;
  /** `blocker` stops the app from working at all in the given role. */
  severity: 'blocker' | 'warning';
  title: string;
  detail: string;
}

/** Checks the APIs each role cannot work without, and explains what to do when one is missing. */
export function checkCompatibility(role: 'camera' | 'monitor'): CompatibilityIssue[] {
  const issues: CompatibilityIssue[] = [];
  const e = env();

  if (!e.secureContext) {
    issues.push({
      id: 'insecure',
      severity: 'blocker',
      title: 'This page is not served over HTTPS',
      detail: 'Browsers only allow camera access and encryption on secure (https://) pages. Open CAMLINK from its https:// address.',
    });
  }
  if (typeof RTCPeerConnection === 'undefined') {
    issues.push({
      id: 'webrtc',
      severity: 'blocker',
      title: 'This browser has no WebRTC support',
      detail: 'CAMLINK streams with WebRTC. On iPhone and iPad use Safari (iOS 16.4 or later).',
    });
  }
  if (typeof WebSocket === 'undefined' || typeof crypto === 'undefined' || !crypto.subtle) {
    issues.push({
      id: 'platform',
      severity: 'blocker',
      title: 'Required browser features are missing',
      detail: 'WebSocket and Web Crypto are needed for pairing. Update the browser or open CAMLINK in Safari.',
    });
  }
  if (role === 'camera' && !navigator.mediaDevices?.getUserMedia) {
    issues.push({
      id: 'gum',
      severity: 'blocker',
      title: 'This browser cannot open the camera',
      detail:
        e.isApple && e.browser !== 'Safari'
          ? 'Open CAMLINK in Safari. In-app browsers (links opened inside other apps) often block camera access.'
          : 'Camera capture is not available here. Open CAMLINK in Safari or Chrome.',
    });
  }
  if (e.isApple && e.osVersion) {
    const [major = 0, minor = 0] = e.osVersion.split('.').map(Number);
    if (major < 16 || (major === 16 && minor < 4)) {
      issues.push({
        id: 'old-ios',
        severity: 'warning',
        title: `iOS ${e.osVersion} is older than CAMLINK is built for`,
        detail: 'iOS / iPadOS 16.4 or later is recommended. Older versions lack screen wake lock and have camera bugs in Home Screen apps.',
      });
    }
  }
  return issues;
}
