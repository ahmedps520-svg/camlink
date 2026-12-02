type FsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FsElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

/**
 * Element fullscreen exists on iPad, Android and desktop. iPhone Safari only
 * offers fullscreen for <video> with native controls, which would hide the
 * monitor overlays, so on iPhone this reports false and the button is not shown.
 */
export function fullscreenSupported(): boolean {
  const doc = document as FsDocument;
  const el = document.documentElement as FsElement;
  const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false;
  return Boolean(enabled && (el.requestFullscreen || el.webkitRequestFullscreen));
}

export function isFullscreen(): boolean {
  const doc = document as FsDocument;
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}

export async function enterFullscreen(target: HTMLElement = document.documentElement): Promise<void> {
  const el = target as FsElement;
  if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
  else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
}

export async function exitFullscreen(): Promise<void> {
  const doc = document as FsDocument;
  if (!isFullscreen()) return;
  if (doc.exitFullscreen) await doc.exitFullscreen();
  else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
}

export function onFullscreenChange(fn: () => void): () => void {
  document.addEventListener('fullscreenchange', fn);
  document.addEventListener('webkitfullscreenchange', fn);
  return () => {
    document.removeEventListener('fullscreenchange', fn);
    document.removeEventListener('webkitfullscreenchange', fn);
  };
}
