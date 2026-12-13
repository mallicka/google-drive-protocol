import type { StorageAdapter, SyncPayload } from "../types.js";
import { canonical, safePath } from "../archive.js";
type Dump = Record<string, unknown[]>;
type Files = Record<string, Uint8Array>;
export interface IndexedDBOpfsAdapterOptions {
  dbName: string;
  dbVersion?: number;
  storeNames?: string[];
  includeOpfs?: boolean;
  opfsSubdir?: string;
}
function open({ dbName, dbVersion }: IndexedDBOpfsAdapterOptions) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(dbName, dbVersion);
    r.onupgradeneeded = () => {
      r.transaction!.abort();
      reject(new Error("Initialize your IndexedDB schema before syncing"));
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function transaction(
  db: IDBDatabase,
  names: string[],
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(names, mode);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
    try {
      names.forEach((n) => work(tx.objectStore(n)));
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
async function readFiles(root: FileSystemDirectoryHandle) {
  const files: Files = Object.create(null);
  async function walk(dir: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, handle] of dir.entries()) {
      const path = prefix + name;
      if (handle.kind === "directory")
        await walk(await dir.getDirectoryHandle(name), path + "/");
      else {
        const file = await (await dir.getFileHandle(name)).getFile();
        files[safePath(path)] = new Uint8Array(await file.arrayBuffer());
      }
    }
  }
  await walk(root, "");
  return files;
}
async function writeFiles(
  root: FileSystemDirectoryHandle,
  next: Files,
  old: Files,
) {
  async function locate(path: string, create: boolean) {
    let dir = root;
    const parts = safePath(path).split("/");
    const name = parts.pop()!;
    for (const part of parts)
      dir = await dir.getDirectoryHandle(part, { create });
    return { dir, name };
  }
  for (const [path, value] of Object.entries(next)) {
    const { dir, name } = await locate(path, true);
    const file = await dir.getFileHandle(name, { create: true });
    const writer = await file.createWritable();
    try {
      await writer.write(value as Uint8Array<ArrayBuffer>);
      await writer.close();
    } catch (e) {
      await writer.abort().catch(() => {});
      throw e;
    }
  }
  for (const path of Object.keys(old)) {
    if (Object.hasOwn(next, path)) continue;
    const { dir, name } = await locate(path, false);
    await dir.removeEntry(name);
  }
}
export function createIndexedDBOpfsAdapter<T extends Dump = Dump>(
  options: IndexedDBOpfsAdapterOptions,
): StorageAdapter<T> {
  const namesFor = (db: IDBDatabase) =>
    options.storeNames ?? Array.from(db.objectStoreNames);
  async function mediaRoot() {
    if (!options.includeOpfs) return;
    const path = safePath(options.opfsSubdir ?? "media");
    let dir = await navigator.storage.getDirectory();
    for (const part of path.split("/"))
      dir = await dir.getDirectoryHandle(part, { create: true });
    return dir;
  }
  return {
    transferFiles: true,
    async exportState() {
      const db = await open(options);
      const data: Dump = Object.create(null),
        keys: Dump = Object.create(null);
      try {
        await transaction(db, namesFor(db), "readonly", (store) => {
          const values = store.getAll();
          values.onsuccess = () => {
            data[store.name] = values.result;
          };
          if (store.keyPath === null) {
            const request = store.getAllKeys();
            request.onsuccess = () => {
              keys[store.name] = request.result;
            };
          }
        });
      } finally {
        db.close();
      }
      // Fail before cloning or packing unsupported structured-clone objects.
      canonical([data, keys]);
      const root = await mediaRoot();
      const payload: SyncPayload<T> = { data: data as T };
      if (Object.keys(keys).length) payload.keys = keys;
      if (root) payload.files = await readFiles(root);
      return payload;
    },
    async importState({ data, keys = {}, files = {} }) {
      const db = await open(options);
      try {
        const names = namesFor(db);
        const external: string[] = [];
        if (Object.keys(data).length !== names.length)
          throw new Error("Unexpected IndexedDB stores");
        await transaction(db, names, "readonly", (store) => {
          const n = store.name;
          if (!Object.hasOwn(data, n) || !Array.isArray(data[n]))
            throw new Error("Missing IndexedDB store: " + n);
          if (store.keyPath === null) {
            external.push(n);
            if (
              !Object.hasOwn(keys, n) ||
              !Array.isArray(keys[n]) ||
              keys[n].length !== data[n].length
            )
              throw new Error("Missing IndexedDB keys: " + n);
          }
        });
        if (Object.keys(keys).length !== external.length)
          throw new Error("Unexpected IndexedDB keys");
        for (const path of Object.keys(files)) safePath(path);
        const root = await mediaRoot();
        if (!root && Object.keys(files).length)
          throw new Error("OPFS required for media restore");
        const old = root ? await readFiles(root) : {};
        try {
          if (root) await writeFiles(root, files, old);
          await transaction(db, names, "readwrite", (store) => {
            store.clear();
            data[store.name].forEach((v, i) => {
              if (store.keyPath === null)
                store.add(v, keys[store.name][i] as IDBValidKey);
              else store.add(v);
            });
          });
        } catch (error) {
          if (root) {
            try {
              await writeFiles(root, old, await readFiles(root));
            } catch (rollback) {
              throw new AggregateError(
                [error, rollback],
                "OPFS rollback incomplete",
              );
            }
          }
          throw error;
        }
      } finally {
        db.close();
      }
    },
  };
}
