import type { StorageAdapter } from "../types.js";
import { canonical } from "../archive.js";
export * from "./indexed-db.js";
export function createJsonAdapter<T>(options: {
  getState: () => T | Promise<T>;
  setState: (data: T) => void | Promise<void>;
}): StorageAdapter<T> {
  return {
    async exportState() {
      return { data: await options.getState() };
    },
    async importState({ data }) {
      await options.setState(data);
    },
  };
}

export interface LocalStorageAdapterOptions {
  keyPrefix: string;
  storage?: Storage;
  /** Preserve every character of raw strings instead of parsing JSON values. */
  raw?: boolean;
}
export function createLocalStorageAdapter<
  T extends Record<string, unknown> = Record<string, unknown>,
>({
  keyPrefix,
  storage = localStorage,
  raw = false,
}: LocalStorageAdapterOptions): StorageAdapter<T> {
  if (
    !keyPrefix ||
    "__drive_sync__:".startsWith(keyPrefix) ||
    keyPrefix.startsWith("__drive_sync__:")
  )
    throw new Error("Use a dedicated localStorage prefix");
  function snapshot() {
    const pairs = new Map<string, string>();
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(keyPrefix)) pairs.set(key, storage.getItem(key)!);
    }
    return pairs;
  }
  function replace(pairs: Map<string, string>) {
    for (const key of snapshot().keys())
      if (!pairs.has(key)) storage.removeItem(key);
    for (const [key, v] of pairs) storage.setItem(key, v);
  }
  return {
    async exportState() {
      const data = Object.fromEntries(
        [...snapshot()].map(([key, value]) => {
          let v: unknown = value;
          if (!raw)
            try {
              v = JSON.parse(value);
            } catch {}
          return [key.slice(keyPrefix.length), v];
        }),
      );
      return { data: data as T };
    },
    async importState({ data }) {
      if (!data || typeof data !== "object" || Array.isArray(data))
        throw new Error("Invalid storage snapshot");
      const next = new Map<string, string>();
      for (const [key, v] of Object.entries(data)) {
        if (raw && typeof v !== "string")
          throw new Error("Expected raw string");
        let value = canonical(v);
        if (typeof v === "string") {
          if (raw) value = v;
          else
            try {
              JSON.parse(v);
            } catch {
              value = v;
            }
        }
        next.set(keyPrefix + key, value);
      }
      const old = snapshot();
      try {
        replace(next);
      } catch (err) {
        replace(old);
        throw err;
      }
    },
  };
}
/** A single key that always contains JSON, including JSON string literals. */
export function createJsonStorageAdapter<T>({
  key,
  initial,
  storage = localStorage,
}: {
  key: string;
  initial: T;
  storage?: Storage;
}) {
  if (!key || key.startsWith("__drive_sync__:"))
    throw new Error("Use an application storage key");
  return createJsonAdapter<T>({
    getState() {
      const value = storage.getItem(key);
      return value === null ? initial : JSON.parse(value);
    },
    setState(data) {
      storage.setItem(key, canonical(data));
    },
  });
}
