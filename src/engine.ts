import {
  GoogleBrowserAuth,
  DRIVE_FILE_SCOPE,
  DRIVE_READ_SCOPE,
  DRIVE_WRITE_SCOPE,
} from "./auth.js";
import {
  DriveRestClient,
  ConcurrentWriteError,
  parseDriveFolderId,
  FolderUnavailableError,
  PersonalFolderMissingError,
  WriteAccessError,
  VIEWER_MESSAGE,
  SnapshotUnavailableError,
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
  folderName: string;
  canWrite: boolean;
  writeError?: string;
  unavailable: Record<string, string>;
  manifestFileId: string | null;
  manifest: DriveManifest;
  etag: string | null;
  manifestHash?: string;
}
interface Base {
  personalId?: string;
  accountId?: string;
  historical?: boolean;
  rev: number;
  checksum: string;
  local: string;
  fileId: string;
  folderId: string;
}
import type { Packed } from "./archive.js";
import { publishMedia, resolveMedia, orphanedMedia } from "./media.js";
import { pickGoogleFolder } from "./picker.js";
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
  private primary: DriveRestClient;
  private account?: { id: string; email: string };
  private grant?: {
    client: DriveRestClient;
    auth: GoogleBrowserAuth;
    access: "read" | "write";
  };
  private get drive() {
    return this.grant?.client ?? this.primary;
  }
  get accountId() {
    return this.account?.id;
  }
  get accountEmail() {
    return this.account?.email;
  }
  // A restored Drive-wide session never becomes the token for personal storage.
  private async ensurePrimary() {
    if (this.usesExternalAuth || this.auth.isAuthenticated()) return;
    if (!this.grant || !this.account)
      throw Error("Reconnect Google Drive first.");
    const id = this.account.id;
    await this.auth.getToken(true);
    try {
      if ((await this.primary.account()).id !== id)
        throw Error("Choose the same Google account used to connect.");
    } catch (e) {
      this.auth.invalidate();
      throw e;
    }
  }
  get hasPicker() {
    return !this.fixedFolder && !!this.config.pickerApiKey;
  }
  /** The Picker receives only the primary token. Selection alone never syncs. */
  pickFolder(signal?: AbortSignal) {
    return this.exclusive(async () => {
      if (!this.hasPicker) throw Error("Google Picker is not configured.");
      this.statusTo("checking");
      await this.ensurePrimary();
      const token = this.config.getAccessToken
        ? await this.config.getAccessToken()
        : await this.auth.getToken(false);
      const appId = this.config.pickerAppId ?? this.clientId.split("-")[0];
      return pickGoogleFolder({
        token,
        key: this.config.pickerApiKey!,
        appId,
        signal,
      });
    }, false);
  }
  get sharedAccess() {
    return this.grant?.access;
  }
  get allowSharedDriveAccess() {
    return (
      !!this.config.allowSharedDriveAccess &&
      !this.usesExternalAuth &&
      !this.fixedFolder
    );
  }
  private clearGrant() {
    this.grant?.auth.invalidate();
    this.grant = undefined;
  }
  private folderName: string;
  private pendingArchives = new Set<string>();
  // Keep one sync baseline for the same local dataset, across target changes.
  // Returning to an old target must never silently push another folder's data.
  private linkedId?: string;
  private personalId?: string;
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
    if (
      config.session &&
      (config.getAccessToken || config.session.clientId !== config.clientId)
    )
      throw Error("Use one auth provider with the same Google client ID.");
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
    this.auth = new GoogleBrowserAuth(
      config.clientId,
      DRIVE_FILE_SCOPE,
      undefined,
      config.session,
    );
    this.primary = new DriveRestClient(
      config.getAccessToken ?? (() => this.auth.getToken(false)),
      () => {
        this.auth.unauthorized();
        this.clearGrant();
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
  get selectedFolderId() {
    return this.config.folderId ?? this.linkedId;
  }
  get fixedFolder() {
    return !!this.config.folderId;
  }
  get canAutoSync() {
    return (
      !this.busy &&
      this.isAuthenticated() &&
      (this.config.canAutoSync?.() ?? true)
    );
  }
  get clientId() {
    return this.config.clientId;
  }
  get usesExternalAuth() {
    return !!this.config.getAccessToken;
  }
  get persistent() {
    return !!this.config.session;
  }
  isAuthenticated() {
    return this.usesExternalAuth
      ? this.externalConnected
      : (this.grant?.auth ?? this.auth).isAuthenticated();
  }
  setClientId(clientId: string) {
    if (this.busy)
      throw new Error("Wait for sync to finish before switching clients");
    if (this.usesExternalAuth || this.persistent)
      throw new Error("Client managed by the host app");
    this.auth.signOut();
    this.clearGrant();
    this.account = undefined;
    this.linkedId = this.personalId = undefined;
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
      personalId: this.personalId,
      accountId: this.accountId,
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
  async connect(interactive = true) {
    await this.exclusive(async () => {
      this.statusTo("authenticating");
      if (this.config.getAccessToken) {
        await this.config.getAccessToken();
        this.externalConnected = true;
      } else {
        this.clearGrant();
        this.linkedId = this.personalId = undefined;
        this.account = undefined;
        await this.auth.getToken(interactive);
        // Identity is optional for ordinary file access, mandatory for a second grant.
        this.account = this.persistent
          ? await this.primary.account()
          : await this.primary.account().catch(() => undefined);
      }
    }, false);
  }
  disconnect(revoke = false, localOnly = false) {
    if (revoke && this.grant && !this.auth.isAuthenticated())
      this.grant.auth.signOut(true);
    this.clearGrant();
    this.account = undefined;
    this.linkedId = this.personalId = undefined;
    this.externalConnected = false;
    this.auth.signOut(revoke && !this.persistent);
    this.statusTo("idle");
    if (!localOnly) return this.config.session?.disconnect(revoke);
  }
  private async read(
    folderId: string,
    info?: Awaited<ReturnType<DriveRestClient["folderInfo"]>>,
    client = this.drive,
  ): Promise<Remote> {
    const { appName } = this.config;
    const folderName = info?.name ?? this.folderName;
    const file = await client.findFileInFolder(folderId, "manifest.json");
    if (!file && info && (!info.owned || !this.fixedFolder))
      throw new FolderUnavailableError(
        "No accessible manifest.json. Check Drive Trash, restore the original manifest or ask the owner to check sharing. Your local data is unchanged.",
      );
    if (!file)
      return {
        folderId,
        folderName,
        canWrite: info?.canAdd ?? true,
        unavailable: {},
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
    const { data, etag, hash } = await client.readJson(file.id);
    const manifest = DriveManifestSchema.parse(data);
    if (manifest.appName !== appName)
      throw new Error("Manifest belongs to another application");
    return {
      folderId,
      folderName,
      unavailable: {},
      canWrite: info
        ? info.canAdd && file.capabilities?.canModifyContent === true
        : file.capabilities?.canModifyContent !== false,
      manifestFileId: file.id,
      etag,
      manifestHash: hash,
      manifest,
    };
  }
  async fetchManifest(): Promise<Remote> {
    return this.loadTarget(this.selectedFolderId);
  }
  private async loadTarget(
    id?: string,
    grant: typeof this.grant | null = this.grant,
  ) {
    const client = grant?.client ?? this.primary;
    const base = await this.getBase();
    const prior =
      base && base.accountId === this.accountId ? base.personalId : undefined;
    const expected = this.personalId ?? prior;
    const folderId =
      id ??
      (await this.primary.ensureAppFolder(
        this.folderName,
        undefined,
        expected,
      ));
    const info = id ? await client.folderInfo(id) : undefined;
    const remote = await this.read(folderId, info, client);
    if (
      !remote.manifestFileId &&
      (base?.folderId === folderId ||
        (!id && expected) ||
        (await client.hasSnapshots(folderId, this.pendingArchives)))
    )
      throw new FolderUnavailableError(
        "The backup manifest was deleted or access changed. Restore manifest.json from Drive Trash and refresh. Local data is unchanged.",
      );
    if (!id && remote.manifestFileId) this.personalId = folderId;
    remote.unavailable = await client.unavailableVersions(
      folderId,
      remote.manifest.history,
    );
    if (grant?.access === "read") {
      remote.canWrite = false;
      remote.writeError =
        "Read-only Google connection. To upload, reconnect with full Drive access and make sure you have Editor access to this folder.";
      if (info && !info.owned && !info.canAdd)
        remote.writeError =
          VIEWER_MESSAGE + " You also chose read-only Google access.";
    } else if (!remote.canWrite)
      remote.writeError =
        info && !info.owned
          ? VIEWER_MESSAGE
          : "Read-only folder. Check your Drive write permission for this folder and its manifest.";
    return remote;
  }
  /** Select an existing AppSync library. Omit the argument to return to My Drive. */
  selectFolder(input?: string) {
    return this.exclusive(async () => {
      if (this.fixedFolder) throw Error("This app manages the sync folder.");
      const id = input === undefined ? undefined : parseDriveFolderId(input);
      if (this.grant) await this.ensurePrimary();
      const remote = await this.loadTarget(id, null);
      this.clearGrant();
      this.linkedId = id;
      return remote;
    });
  }
  /** Explicit user gesture only. A Drive-wide token is isolated from personal sync. */
  authorizeFolder(input: string, access: "read" | "write") {
    return this.requestGrant(input, access);
  }
  /** Reacquire only the saved scope, after a labeled user gesture. */
  reconnectFolder(
    input: string,
    access: "read" | "write",
    accountId: string,
    interactive = true,
  ) {
    if (!accountId || this.isAuthenticated())
      throw Error("Disconnect before reconnecting a saved Drive session.");
    return this.requestGrant(input, access, accountId, interactive);
  }
  private requestGrant(
    input: string,
    access: "read" | "write",
    resumeId?: string,
    interactive = true,
  ) {
    return this.exclusive(async () => {
      const id = parseDriveFolderId(input);
      if (!this.allowSharedDriveAccess || !["read", "write"].includes(access))
        throw Error("Expanded access is disabled for this app.");
      if (!resumeId && (!this.account || !this.isAuthenticated()))
        throw Error("Reconnect Google Drive to verify your account first.");
      this.statusTo("authenticating");
      const account = this.account;
      const auth = new GoogleBrowserAuth(
        this.clientId,
        access === "read" ? DRIVE_READ_SCOPE : DRIVE_WRITE_SCOPE,
        account?.email,
        this.config.session,
        resumeId ?? account?.id,
      );
      const client = new DriveRestClient(
        () => auth.getToken(false),
        () => auth.unauthorized(),
      );
      try {
        await auth.getToken(interactive, !!resumeId);
        const verified = await client.account();
        if (verified.id !== (resumeId ?? account?.id))
          throw Error("Choose the same Google account used to connect.");
        const grant = { auth, client, access };
        const remote = await this.loadTarget(id, grant);
        if (account !== this.account || (!resumeId && !this.isAuthenticated()))
          throw Error("Connection changed. Please reconnect.");
        this.clearGrant();
        this.account = verified;
        this.grant = grant;
        this.linkedId = id;
        return remote;
      } catch (error) {
        auth.invalidate();
        throw error;
      }
    }, false);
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
  private async download(
    remote: Remote,
    entry: SnapshotHistoryEntry,
    local?: Packed,
  ) {
    if (remote.unavailable[entry.fileId])
      throw new SnapshotUnavailableError(
        "Version " +
          entry.rev +
          " is unavailable. " +
          remote.unavailable[entry.fileId] +
          ". Restore files from Drive Trash or choose another version.",
      );
    if (this.selectedFolderId) {
      await this.drive.checkSnapshot(this.selectedFolderId, entry.fileId);
      await this.drive.checkMedia(
        this.selectedFolderId,
        new Set(Object.values(entry.blobs ?? {}).map((b) => b.fileId)),
      );
    }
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
    const remote = await this.fetchManifest();
    const { manifest } = remote;
    const entry = this.entry(manifest, fileId);
    const { bytes, payload } = await this.download(remote, entry);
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
    const { payload } = await this.download(remote, entry, before);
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
    if (!remote.canWrite) throw new WriteAccessError(remote.writeError);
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
    if (!manifestFileId) this.pendingArchives.add(uploaded.id);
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
    this.pendingArchives.clear();
    if (
      result.manifestFileId !== saved.id ||
      JSON.stringify(result.manifest) !== JSON.stringify(next)
    )
      throw new ConcurrentWriteError();
    if (!this.selectedFolderId) this.personalId = folderId;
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
    scheduledFolder?: string,
    repair?: { folderId: string; fileId: string },
  ) {
    return this.exclusive(async () => {
      this.statusTo("checking");
      const base = await this.getBase();
      const remote = await this.fetchManifest();
      const { manifest, folderId } = remote;
      if (scheduledFolder && folderId !== scheduledFolder)
        throw Error(
          "Drive folder changed. Check the destination before syncing.",
        );
      const head = manifest.history[0];
      if (
        repair &&
        (folderId !== repair.folderId ||
          head?.fileId !== repair.fileId ||
          !remote.unavailable[head.fileId])
      )
        throw new ConcurrentWriteError(
          "Drive changed. Refresh history before replacing the missing backup.",
        );
      if (!auto && !remote.canWrite)
        throw new WriteAccessError(remote.writeError);
      if (!force && head && remote.unavailable[head.fileId])
        throw new SnapshotUnavailableError(
          "Latest version unavailable. " +
            remote.unavailable[head.fileId] +
            ". Restore it in Drive Trash, choose an older version or make a new backup.",
        );
      const local = await this.pack();
      const sameFolder =
        base?.folderId === folderId &&
        (!base.accountId || base.accountId === this.accountId);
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
          writeError: remote.writeError,
          localRev: base?.rev ?? 0,
          remoteManifest: structuredClone(manifest),
          downloadBoth: async () => ({
            local: await this.portable(local),
            remote: await this.downloadSnapshot(this.entry(manifest).fileId),
          }),
        };
        if (!clean && scheduledFolder) throw new SyncConflictError(context);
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
  /** Confirmed replacement only if the same head is still unavailable. */
  repairLatest(folderId: string, fileId: string) {
    return this.reconcile(false, true, undefined, undefined, {
      folderId,
      fileId,
    });
  }
  /** User-confirmed recovery. Never creates a replacement for a linked folder. */
  replaceMissingPersonalFolder() {
    return this.exclusive(async () => {
      if (this.selectedFolderId || this.grant)
        throw Error("Cannot replace a shared folder.");
      this.statusTo("checking");
      try {
        await this.fetchManifest();
        throw new ConcurrentWriteError(
          "The folder is available again. Refresh history.",
        );
      } catch (error) {
        if (!(error instanceof PersonalFolderMissingError)) throw error;
      }
      const local = await this.pack();
      const id = await this.primary.ensureAppFolder(
        this.folderName,
        undefined,
        undefined,
        true,
      );
      const remote = await this.read(id);
      if (remote.manifestFileId) throw new ConcurrentWriteError();
      return this.commit(remote, local);
    });
  }
  sync(dialog?: DriveSyncConfig<T>["onConflict"]) {
    return this.reconcile(true, false, dialog);
  }
  /** Never opens OAuth or invokes conflict handlers from a timer. */
  syncScheduled(folderId: string) {
    if (!folderId || !this.canAutoSync)
      throw Error("Automatic sync is unavailable.");
    return this.reconcile(true, false, undefined, folderId);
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
