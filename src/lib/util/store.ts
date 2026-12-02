import { useSyncExternalStore } from 'react';

/**
 * Tiny observable state container. The engine classes (sessions, camera
 * controller) own one of these; React reads it through `useStore`.
 */
export class Store<T extends object> {
  private state: T;
  private readonly subs = new Set<() => void>();

  constructor(initial: T) {
    this.state = initial;
  }

  get = (): T => this.state;

  set(patch: Partial<T> | ((prev: T) => Partial<T>)): void {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    let changed = false;
    for (const key in next) {
      if (!Object.is(next[key], this.state[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...next };
    for (const fn of [...this.subs]) fn();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  };
}

/** Subscribe a component to a whole store. */
export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
