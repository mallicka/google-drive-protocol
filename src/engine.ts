import { GoogleBrowserAuth } from "./auth.js";
import {
  DriveRestClient,
  ConcurrentWriteError,
  MAX_MANIFEST,
} from "./drive-client.js";
import { run } from "./jobs.js";
import {
  DriveManifestSchema,
  type DriveManifest,
  type SnapshotHistoryEntry,
  type DriveSyncConfig,
  type SyncStatus,
  type ConflictContext,
} from "./types.js";

interface Remote {
  folderId: string;
  manifestFileId: string | null;
  manifest: DriveManifest;
  etag: string | null;
  manifestHash?: string;
}
interface Base {
  historical?: boolean;
  rev: number;
  checksum: string;
  local: string;
  fileId: string;
  folderId: string;
}
import type { Packed } from "./archive.js";
import { publishMedia, resolveMedia, orphanedMedia } from "./media.js";
export class SyncConflictError extends Error {
  constructor(public context: ConflictContext) {
    super("Local and Drive versions differ. Choose which to keep.");
    this.name = "SyncConflictError";
  }
}
function zipBlob(bytes: Uint8Array) {
  return new Blob([bytes as Uint8Array<ArrayBuffer>], {
    type: "application/zip",
  });
}

export class DriveSyncEngine<T> {
  private auth: GoogleBrowserAuth;
  private drive: DriveRestClient;
  private folderName: string;
  private limit: number;
  private metaKey: string;
  private id: string;
  private memory: string | null = null;
  private busy = false;
  private listeners = new Set<(s: SyncStatus) => void>();
  private externalConnected = false;
  private state: SyncStatus = "idle";
  constructor(private config: DriveSyncConfig<T>) {
    this.config = { ...config };
    this.limit = config.maxBackups ?? 10;
    if (
      !Number.isSafeInteger(this.limit) ||
      this.limit < 1 ||
      this.limit > 1000
    )
      throw new Error("maxBackups must be 1 to 1000");
    if (!config.appName.trim() || config.appName.length > 200)
      throw new Error("Invalid appName");
    if (
      config.deviceId !== undefined &&
      (!config.deviceId || config.deviceId.length > 128)
    )
      throw new Error("Invalid deviceId");
    if (!!config.adapter.getMeta !== !!config.adapter.setMeta)
      throw new Error("Supply getMeta and setMeta together");
    this.folderName = config.folderName ?? "AppSync - " + config.appName;
    this.metaKey =
      "__drive_sync__:" +
      JSON.stringify([
        config.clientId,
        config.appName,
        config.folderId ?? this.folderName,
      ]);
    this.id = config.deviceId ?? crypto.randomUUID();
    this.auth = new GoogleBrowserAuth(config.clientId);
    this.drive = new DriveRestClient(
      config.getAccessToken ?? (() => this.auth.getToken(false)),
      () => {
        this.auth.invalidate();
        this.externalConnected = false;
      },
    );
  }
  get status() {
    return this.state;
  }
  get appName() {
    return this.config.appName;
  }
  get clientId() {
    return this.config.clientId;
  }
  get usesExternalAuth() {
    return !!this.config.getAccessToken;
  }
  isAuthenticated() {
    return this.usesExternalAuth
      ? this.externalConnected
      : this.auth.isAuthenticated();
  }
  setClientId(clientId: string) {
    if (this.busy)
      throw new Error("Wait for sync to finish before switching clients");
    if (this.usesExternalAuth)
      throw new Error("Client managed by the host app");
    this.auth.signOut();
    this.config.clientId = clientId.trim();
    this.auth = new GoogleBrowserAuth(this.config.clientId);
    this.metaKey =
      "__drive_sync__:" +
      JSON.stringify([
        this.clientId,
        this.appName,
        this.config.folderId ?? this.folderName,
      ]);
    this.memory = null;
    this.id = this.config.deviceId ?? crypto.randomUUID();
    this.statusTo("idle");
  }
  subscribe(listener: (s: SyncStatus) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private statusTo(status: SyncStatus) {
    this.state = status;
    this.config.onStatusChange?.(status);
    for (const listener of this.listeners) listener(status);
  }
  private async getBase(): Promise<Base | null> {
    const { adapter, deviceId } = this.config;
    const text = adapter.getMeta
      ? await adapter.getMeta(this.metaKey)
      : typeof window === "undefined"
        ? this.memory
        : window.localStorage.getItem(this.metaKey);
    if (!text) return null;
    const meta = JSON.parse(text);
    this.id = deviceId ?? meta.deviceId ?? this.id;
    return meta;
  }
  private async remember(
    folderId: string,
    entry: SnapshotHistoryEntry,
    local: string,
    historical = false,
  ) {
    const { adapter } = this.config;
    const value = JSON.stringify({
      historical,
      folderId,
      fileId: entry.fileId,
      rev: entry.rev,
      checksum: entry.checksum,
      local,
      deviceId: this.id,
    });
    if (adapter.setMeta) await adapter.setMeta(this.metaKey, value);
    else if (typeof window !== "undefined")
      window.localStorage.setItem(this.metaKey, value);
    else this.memory = value;
  }
  private async exclusive<R>(fn: () => Promise<R>, lock = true) {
    if (this.busy) throw new Error("Sync already in progress");
    this.busy = true;
    try {
      const result =
        lock && globalThis.navigator?.locks
          ? await navigator.locks.request(this.metaKey, fn)
          : await fn();
      this.statusTo("idle");
      return result;
    } catch (e) {
      this.statusTo(e instanceof SyncConflictError ? "conflict" : "error");
      throw e;
    } finally {
      this.busy = false;
    }
  }
  async connect() {
    await this.exclusive(async () => {
      this.statusTo("authenticating");
      if (this.config.getAccessToken) {
        await this.config.getAccessToken();
        this.externalConnected = true;
      } else await this.auth.getToken(true);
    }, false);
  }
  disconnect(revoke = false) {
    this.externalConnected = false;
    this.auth.signOut(revoke);
    this.statusTo("idle");
  }
  private async read(folderId: string): Promise<Remote> {
    const { appName } = this.config;
    const file = await this.drive.findFileInFolder(folderId, "manifest.json");
    if (!file)
      return {
        folderId,
        manifestFileId: null,
        etag: null,
        manifest: {
          protocolVersion: "1.0",
          appName,
          rev: 0,
          updatedAt: new Date().toISOString(),
          deviceId: this.id,
          latestSnapshotId: null,
          checksum: null,
          history: [],
        },
      };
    if (file.mimeType !== "application/json")
      throw new Error("Unexpected manifest file type");
    const { data, etag, hash } = await this.drive.readJson(file.id);
    const manifest = DriveManifestSchema.parse(data);
    if (manifest.appName !== appName)
      throw new Error("Manifest belongs to another application");
    return {
      folderId,
      manifestFileId: file.id,
      etag,
      manifestHash: hash,
      manifest,
    };
  }
  async fetchManifest(): Promise<Remote> {
    return this.read(
      this.config.folderId
        ? await this.drive.checkFolder(this.config.folderId)
        : await this.drive.ensureAppFolder(this.folderName),
    );
  }
  private async check(remote: Remote) {
    const current = await this.read(remote.folderId);
    // Drive's version also tracks metadata changes. Compare the actual bytes
    // and file identity, then use the freshest validator for the conditional PATCH.
    if (
      current.manifestFileId !== remote.manifestFileId ||
      current.manifestHash !== remote.manifestHash
    )
      throw new ConcurrentWriteError(
        "Remote manifest changed during sync. Refresh and retry.",
      );
    return current.etag;
  }
  private async pack(validate = true) {
    const payload = await this.config.adapter.exportState();
    const data = validate
      ? this.config.schema.parse(payload.data)
      : payload.data;
    this.statusTo("hashing");
    return run(
      {
        pack: { ...payload, data },
        deduplicate: this.config.deduplicateBlobs !== false,
      },
      this.config.useWorker,
      this.config.adapter.transferFiles,
    );
  }
  private async portable(local: Packed) {
    if (!Object.keys(local.hashes).length) return zipBlob(local.bytes);
    const snapshot = await run(
      { unpack: local.bytes, checksum: local.checksum, expected: local.hashes },
      this.config.useWorker,
    );
    return zipBlob(
      (
        await run(
          { pack: { ...snapshot, files: local.files } },
          this.config.useWorker,
        )
      ).bytes,
    );
  }
  private async download(entry: SnapshotHistoryEntry, local?: Packed) {
    const bytes = await this.drive.downloadBinary(
      entry.fileId,
      entry.sizeBytes,
    );
    if (bytes.length !== entry.sizeBytes)
      throw new Error("Snapshot length mismatch");
    const snapshot = await run(
      {
        unpack: bytes,
        checksum: entry.checksum,
        expected: Object.fromEntries(
          Object.entries(entry.blobs ?? {}).map(([p, v]) => [p, v.hash]),
        ),
      },
      this.config.useWorker,
    );
    const data = this.config.schema.parse(snapshot.data);
    if (entry.blobs && Object.keys(entry.blobs).length)
      snapshot.files = await resolveMedia(
        this.drive,
        entry.blobs,
        local,
        this.config.useWorker,
      );
    return { bytes, payload: { ...snapshot, data } };
  }
  async downloadSnapshot(fileId?: string) {
    const { manifest } = await this.fetchManifest();
    const entry = this.entry(manifest, fileId);
    const { bytes, payload } = await this.download(entry);
    if (!entry.blobs || !Object.keys(entry.blobs).length) return zipBlob(bytes);
    return zipBlob((await run({ pack: payload }, this.config.useWorker)).bytes);
  }
  private entry(manifest: DriveManifest, id?: string) {
    const entry = manifest.history.find(
      (e) => e.fileId === (id ?? manifest.latestSnapshotId),
    );
    if (!entry) throw new Error("Snapshot not found in retained history");
    return entry;
  }
  private async restore(
    remote: Remote,
    entry: SnapshotHistoryEntry,
    before: Packed,
    validate = true,
  ) {
    this.statusTo("downloading");
    const { payload } = await this.download(entry, before);
    await this.check(remote);
    // A slow download must not overwrite an edit made since it began.
    const normalized = await run(
      { pack: payload, deduplicate: this.config.deduplicateBlobs !== false },
      this.config.useWorker,
    );
    if ((await this.pack(validate)).checksum !== before.checksum)
      throw new ConcurrentWriteError(
        "Local data changed during download. Retry the restore.",
      );
    await this.config.adapter.importState(payload);
    await this.remember(
      remote.folderId,
      entry,
      normalized.checksum,
      entry.fileId !== remote.manifest.latestSnapshotId,
    );
  }
  /** Explicit restore replaces local state. Automatic sync uses conflict checks. */
  async pull(targetSnapshotFileId?: string) {
    await this.exclusive(async () => {
      this.statusTo("checking");
      await this.getBase();
      const remote = await this.fetchManifest();
      if (!targetSnapshotFileId && !remote.manifest.latestSnapshotId) return;
      await this.restore(
        remote,
        this.entry(remote.manifest, targetSnapshotFileId),
        await this.pack(false),
        false,
      );
    });
  }
  private async commit(remote: Remote, local: Packed) {
    this.statusTo("uploading");
    const { manifest, folderId, manifestFileId } = remote;
    const rev = manifest.rev + 1,
      createdAt = new Date().toISOString();
    const fileName =
      "snapshot-" + createdAt.replace(/[:.]/g, "-") + "-rev" + rev + ".zip";
    const blobs = await publishMedia(this.drive, folderId, local);
    const v2 =
      manifest.protocolVersion === "2.0" || Object.keys(blobs).length > 0;
    const uploaded = await this.drive.uploadFile({
      folderId,
      fileName,
      mimeType: "application/zip",
      content: local.bytes,
      snapshotHash: local.checksum,
    });
    if (uploaded.sha256Checksum && uploaded.sha256Checksum !== local.checksum)
      throw new Error("Uploaded snapshot checksum mismatch");
    const head = {
      fileId: uploaded.id,
      fileName,
      rev,
      createdAt,
      deviceId: this.id,
      checksum: local.checksum,
      sizeBytes: local.bytes.length,
      ...(v2 ? { blobs } : {}),
    };
    const history = [head, ...manifest.history];
    const next = DriveManifestSchema.parse({
      ...manifest,
      ...(v2 ? { protocolVersion: "2.0", blobs } : {}),
      rev,
      updatedAt: createdAt,
      deviceId: this.id,
      latestSnapshotId: head.fileId,
      checksum: head.checksum,
      history: history.slice(0, this.limit),
    });
    if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_MANIFEST)
      throw new Error("Manifest too large");
    const etag = await this.check(remote);
    const saved = await this.drive.uploadFile({
      folderId,
      fileName: "manifest.json",
      mimeType: "application/json",
      content: JSON.stringify(next),
      existingFileId: manifestFileId ?? undefined,
      etag,
    });
    const result = await this.read(folderId);
    if (
      result.manifestFileId !== saved.id ||
      JSON.stringify(result.manifest) !== JSON.stringify(next)
    )
      throw new ConcurrentWriteError();
    await this.remember(folderId, head, local.checksum);
    for (const old of history.slice(this.limit)) {
      try {
        await this.drive.trashSnapshot(folderId, old);
      } catch (e) {
        this.config.onCleanupError?.(e, old.fileId);
      }
    }
    const orphans = orphanedMedia(next.history, history.slice(this.limit));
    if (orphans.length) {
      try {
        const dir = await this.drive.findSubfolder(folderId, "blobs");
        if (dir) {
          await this.check(result);
          for (const blob of orphans) {
            try {
              await this.drive.trashBlob(dir.id, blob);
            } catch (err) {
              this.config.onCleanupError?.(err, blob.fileId);
            }
          }
        }
      } catch (err) {
        this.config.onCleanupError?.(err, folderId);
      }
    }
    return next;
  }
  private reconcile(
    auto: boolean,
    force: boolean,
    dialog?: DriveSyncConfig<T>["onConflict"],
  ) {
    return this.exclusive(async () => {
      this.statusTo("checking");
      const base = await this.getBase();
      const remote = await this.fetchManifest();
      const { manifest, folderId } = remote;
      const head = manifest.history[0];
      const local = await this.pack();
      const sameFolder = base?.folderId === folderId;
      const sameHead =
        sameFolder &&
        base.rev === manifest.rev &&
        base.fileId === head?.fileId &&
        base.checksum === manifest.checksum;
      if (
        !force &&
        head &&
        (local.checksum === head.checksum ||
          (sameHead && base.local === local.checksum))
      ) {
        await this.remember(folderId, head, local.checksum);
        return manifest;
      }
      if (!force && !sameHead && (head || base)) {
        const clean =
          auto &&
          sameFolder &&
          !base.historical &&
          base.local === local.checksum &&
          manifest.rev > base.rev;
        if (!clean) this.statusTo("conflict");
        const context: ConflictContext = {
          localRev: base?.rev ?? 0,
          remoteManifest: structuredClone(manifest),
          downloadBoth: async () => ({
            local: await this.portable(local),
            remote: await this.downloadSnapshot(this.entry(manifest).fileId),
          }),
        };
        const choice = clean
          ? "use-remote"
          : await (this.config.onConflict ?? dialog)?.(context);
        if (choice === "abort") return manifest;
        if (choice === "download-both") {
          const both = await context.downloadBoth();
          for (const [key, blob] of Object.entries(both)) {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = key + ".zip";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          }
          return manifest;
        }
        if (choice === "use-remote") {
          await this.restore(remote, this.entry(manifest), local);
          return manifest;
        }
        if (choice !== "use-local") throw new SyncConflictError(context);
        if ((await this.pack()).checksum !== local.checksum)
          throw new ConcurrentWriteError();
      }
      return this.commit(remote, local);
    });
  }
  push(force = false, dialog?: DriveSyncConfig<T>["onConflict"]) {
    return this.reconcile(false, force, dialog);
  }
  sync(dialog?: DriveSyncConfig<T>["onConflict"]) {
    return this.reconcile(true, false, dialog);
  }
  /** Call after connect. Errors are reported to the caller without starting OAuth popups. */
  watch(onError: (error: unknown) => void) {
    const check = () => {
      if (!this.busy) this.sync().catch(onError);
    };
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    check();
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }
}
export function createDriveSync<T>(config: DriveSyncConfig<T>) {
  return new DriveSyncEngine(config);
}
