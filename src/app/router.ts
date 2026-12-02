import { useSyncExternalStore } from 'react';

export interface Route {
  /** Path inside the hash, e.g. "/monitor". */
  path: string;
  params: URLSearchParams;
}

/**
 * Hash routing: everything after `#` stays in the browser. GitHub Pages only
 * ever sees a request for the app shell, so no server rewrites are needed and
 * the pairing token in `#/camera?p=…` is never sent over the network.
 */
function parse(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const index = raw.indexOf('?');
  const path = (index === -1 ? raw : raw.slice(0, index)) || '/';
  return { path, params: new URLSearchParams(index === -1 ? '' : raw.slice(index + 1)) };
}

let cachedHash: string | null = null;
let cachedRoute: Route = parse('');

function snapshot(): Route {
  const hash = window.location.hash;
  if (hash !== cachedHash) {
    cachedHash = hash;
    cachedRoute = parse(hash);
  }
  return cachedRoute;
}

function subscribe(fn: () => void): () => void {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  const target = `#${to.startsWith('/') ? to : `/${to}`}`;
  if (options.replace) {
    const url = `${window.location.pathname}${window.location.search}${target}`;
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}
