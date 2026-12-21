import { addDatabaseChangeListener, useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useSyncExternalStore } from 'react';

import { getSettings, setSetting, type Settings } from './settings';
import type { QueryState } from './use-db-query';

const SETTINGS_DEBOUNCE_MS = 25;

type SettingsStore = {
  snapshot: QueryState<Settings>;
  listeners: Set<() => void>;
  sub: ReturnType<typeof addDatabaseChangeListener> | null;
  pending: ReturnType<typeof setTimeout> | undefined;
  latestRun: number;
};

const stores = new WeakMap<SQLiteDatabase, SettingsStore>();

function getStore(db: SQLiteDatabase): SettingsStore {
  let store = stores.get(db);
  if (store) return store;
  store = {
    snapshot: { status: 'loading', data: undefined, error: undefined },
    listeners: new Set(),
    sub: null,
    pending: undefined,
    latestRun: 0,
  };
  stores.set(db, store);
  return store;
}

function runQuery(db: SQLiteDatabase, store: SettingsStore) {
  const thisRun = ++store.latestRun;
  getSettings(db).then(
    (data) => {
      if (thisRun !== store.latestRun) return;
      store.snapshot = { status: 'success', data, error: undefined };
      store.listeners.forEach((l) => l());
    },
    (error: Error) => {
      if (thisRun !== store.latestRun) return;
      store.snapshot = { status: 'error', data: undefined, error };
      store.listeners.forEach((l) => l());
    },
  );
}

/**
 * Shares one `getSettings(db)` query and one debounced `'setting'` change listener per database
 * across every mounted caller, tearing down the listener when the last subscriber unmounts.
 */
export function useSettings(): QueryState<Settings> {
  const db = useSQLiteContext();

  const subscribe = useCallback(
    (listener: () => void) => {
      const store = getStore(db);
      store.listeners.add(listener);
      if (store.listeners.size === 1) {
        runQuery(db, store);
        store.sub = addDatabaseChangeListener(({ tableName }) => {
          if (tableName !== 'setting') return;
          clearTimeout(store.pending);
          store.pending = setTimeout(() => runQuery(db, store), SETTINGS_DEBOUNCE_MS);
        });
      }
      return () => {
        store.listeners.delete(listener);
        if (store.listeners.size === 0) {
          clearTimeout(store.pending);
          store.pending = undefined;
          store.sub?.remove();
          store.sub = null;
          store.latestRun += 1;
        }
      };
    },
    [db],
  );

  const getSnapshot = useCallback(() => getStore(db).snapshot, [db]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Returns a function that saves one setting (screens update through the change listener). */
export function useSetSetting() {
  const db = useSQLiteContext();
  return useCallback(
    <K extends keyof Settings>(key: K, value: Settings[K]) => setSetting(db, key, value),
    [db],
  );
}
