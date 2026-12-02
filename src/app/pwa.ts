import { useSyncExternalStore } from 'react';
import { createLogger } from '../lib/util/log';

const log = createLogger('pwa');

interface PwaState {
  /** A newer build has been downloaded and is waiting to take over. */
  updateReady: boolean;
  /** The app shell is cached and will open without a network. */
  offlineReady: boolean;
}

let state: PwaState = { updateReady: false, offlineReady: false };
const subs = new Set<() => void>();
let applyUpdate: ((reload?: boolean) => Promise<void>) | null = null;

function set(patch: Partial<PwaState>): void {
  state = { ...state, ...patch };
  for (const fn of [...subs]) fn();
}

/**
 * Registers the service worker that caches the app shell.
 *
 * Updates are never applied automatically: swapping the page out from under a
 * live stream would cut it. The home screen offers the update instead.
 */
export async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  try {
    const { registerSW } = await import('virtual:pwa-register');
    applyUpdate = registerSW({
      immediate: true,
      onNeedRefresh: () => set({ updateReady: true }),
      onOfflineReady: () => set({ offlineReady: true }),
      onRegisterError: (err: unknown) => log.warn('service worker registration failed:', err),
    });
  } catch (err) {
    log.warn('service worker unavailable:', err);
  }
}

export function installUpdate(): void {
  void applyUpdate?.(true);
}

export function usePwaState(): PwaState {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => state,
    () => state,
  );
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: InstallPromptEvent | null = null;
let promptAvailable = false;
const promptSubs = new Set<() => void>();

if (typeof window !== 'undefined') {
  // Chromium offers a scripted install prompt. Safari does not: there the user adds the app from the Share menu.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as InstallPromptEvent;
    promptAvailable = true;
    for (const fn of [...promptSubs]) fn();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    promptAvailable = false;
    for (const fn of [...promptSubs]) fn();
  });
}

export function useInstallPrompt(): { available: boolean; prompt: () => Promise<void> } {
  const available = useSyncExternalStore(
    (fn) => {
      promptSubs.add(fn);
      return () => promptSubs.delete(fn);
    },
    () => promptAvailable,
    () => false,
  );
  return {
    available,
    prompt: async () => {
      const event = deferredPrompt;
      if (!event) return;
      await event.prompt();
      await event.userChoice.catch(() => undefined);
      deferredPrompt = null;
      promptAvailable = false;
      for (const fn of [...promptSubs]) fn();
    },
  };
}
