import {
  DriveSyncEngine,
  createDriveSync,
  SyncConflictError,
} from "./engine.js";
import {
  createJsonStorageAdapter,
  createLocalStorageAdapter,
} from "./adapters/index.js";
import type {
  DriveManifest,
  SyncStatus,
  ConflictContext,
  ConflictResolution,
  SnapshotHistoryEntry,
} from "./types.js";
import {
  FolderUnavailableError,
  PersonalFolderMissingError,
  WriteAccessError,
  SnapshotUnavailableError,
} from "./drive-client.js";
import {
  passphraseKey,
  passkeyKey,
  recoveryKey,
  generateRecoveryCode,
  type BackupKey,
  type KeySettings,
  type UnlockMethod,
} from "./encryption.js";
import { markup } from "./dialog.js";
import { createBrokerAuth } from "./backend.js";
import { AuthRequiredError, loadGoogleIdentity } from "./auth.js";

const labels: Record<SyncStatus, string> = {
  idle: "Connected",
  authenticating: "Connecting…",
  checking: "Checking Drive…",
  hashing: "Hashing files…",
  uploading: "Uploading…",
  downloading: "Downloading…",
  conflict: "Choose a version",
  error: "Sync failed",
};
const size = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + " KB"
      : (bytes / 1048576).toFixed(1) + " MB";

export class DriveSyncElement extends (globalThis.HTMLElement ??
  (class {} as typeof HTMLElement)) {
  private root = this.attachShadow({ mode: "open" });
  private get = (id: string) => this.root.getElementById(id)!;
  private dialog: HTMLDialogElement;
  private client: HTMLInputElement;
  private current?: DriveSyncEngine<any>;
  private unsubscribe?: () => void;
  private manifest?: DriveManifest;
  private pending = false;
  private decide?: (choice: ConflictResolution) => void;
  private storageKey = "";
  private settings = false;
  private originalId = "";
  private destination?: {
    folderId: string;
    folderName: string;
    canWrite: boolean;
    writeError?: string;
    unavailable: Record<string, string>;
  };
  private timer?: number;
  private due = 0;
  private paused = "";
  private auto: HTMLInputElement;
  private interval: HTMLInputElement;
  private folderInput: HTMLInputElement;
  private picker?: AbortController;
  private get targetKey() {
    return (
      (this.engine.encrypted
        ? "__drive_sync__:target:encrypted:"
        : "__drive_sync__:target:") +
      JSON.stringify([this.engine.clientId, this.engine.appName])
    );
  }
  private connection() {
    if (this.engine.fixedFolder) return;
    const raw = this.saved(this.targetKey);
    if (!raw) return;
    if (/^[\w-]{1,256}$/.test(raw))
      return {
        id: raw,
        access: "file" as const,
        accountId: "",
        name: "Shared folder",
      };
    try {
      const { id, access, accountId, name } = JSON.parse(raw);
      if (
        typeof id !== "string" ||
        !/^[\w-]{1,256}$/.test(id) ||
        typeof accountId !== "string" ||
        typeof name !== "string"
      )
        return;
      if (
        access !== "file" &&
        (!this.engine.allowSharedDriveAccess ||
          !accountId ||
          (access !== "read" && access !== "write"))
      )
        return;
      return {
        id: id as string,
        access: access as "file" | "read" | "write",
        accountId: accountId as string,
        name: name as string,
      };
    } catch {
      return;
    }
  }
  private rememberFolder(name: string) {
    const id = this.engine.selectedFolderId;
    this.save(
      this.targetKey,
      id
        ? JSON.stringify({
            id,
            name,
            access: this.engine.sharedAccess ?? "file",
            accountId: this.engine.accountId ?? "",
          })
        : "",
    );
  }
  private async resume(interactive = true) {
    const saved = this.connection();
    if (!saved) throw Error("Saved folder changed. Reopen Drive sync.");
    this.forgetTarget();
    if (saved.access === "file") {
      await this.engine.connect(interactive);
      if (saved.accountId && saved.accountId !== this.engine.accountId) {
        this.engine.disconnect(false, true);
        throw Error("Choose the same Google account used to save this folder.");
      }
      await this.chooseFolder(saved.id);
    } else {
      const remote = await this.engine.reconnectFolder(
        saved.id,
        saved.access,
        saved.accountId,
        interactive,
      );
      this.loaded(remote);
    }
    if (!interactive || !this.destination || this.headIssue()) return;
    if (!this.engine.canAutoSync || !navigator.onLine) {
      this.message(
        "Connected. Finish editing or go online, then choose Sync now.",
      );
      return;
    }
    try {
      this.manifest = await this.engine.syncScheduled(
        this.destination.folderId,
      );
      this.resetSchedule();
      this.message("Connected and synced version " + this.manifest.rev + ".");
      this.emit("sync-complete", { action: "sync", manifest: this.manifest });
    } catch (error) {
      this.paused = "Paused. Review changes with Sync now.";
      this.schedule();
      throw error;
    }
  }
  private headIssue() {
    const id = this.manifest?.latestSnapshotId;
    return id ? this.destination?.unavailable[id] : undefined;
  }
  private get scheduleKey() {
    return this.targetKey + ":" + this.destination?.folderId;
  }
  private saved(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  private save(key: string, value: string) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {
      this.message("Settings are available for this session only.");
    }
  }
  private keySettings?: KeySettings;
  private get keys() {
    return this.get("keys") as HTMLDetailsElement;
  }
  private clearCode() {
    (this.get("activate") as HTMLFormElement).reset();
    this.get("activate").hidden = true;
    this.get("code").textContent = "";
    this.get("generate").hidden = false;
  }
  private clearKeys() {
    this.keySettings = undefined;
    this.clearCode();
    for (const id of ["unlock", "recover", "updatePhrase"])
      (this.get(id) as HTMLFormElement).reset();
    (this.get("editPhrase") as HTMLDetailsElement).open = false;
    this.get("methods").textContent = "";
    this.get("manage").hidden = true;
    this.get("removeMethods").replaceChildren();
  }
  private closeKeys() {
    this.keys.open = false;
    this.clearKeys();
  }
  private showKeys(settings: KeySettings) {
    this.clearKeys();
    if (
      !this.keys.open ||
      !this.dialog.open ||
      this.destination?.folderId !== settings.folderId
    )
      return;
    const { current, methods, legacy, canManage } = settings;
    const label: Record<UnlockMethod, string> = {
      passphrase: "passphrase",
      passkey: "passkey",
      recovery: "recovery code",
      key: "app key",
    };
    this.get("methods").textContent = legacy
      ? "This library uses the original single key format. Create a separate encrypted library to add recovery."
      : "Unlocked with " +
        label[current] +
        ". Available methods include " +
        methods.map((m) => label[m]).join(", ") +
        ". " +
        (!canManage
          ? "Only the folder owner with write access can change keys."
          : current === "recovery"
            ? "Set a new primary method, then lock and test it."
            : "");
    if (!canManage) return;
    this.keySettings = settings;
    this.get("manage").hidden = false;
    this.get("phraseAction").textContent = methods.includes("passphrase")
      ? "Replace passphrase"
      : "Add passphrase";
    this.get("newPasskey").textContent = methods.includes("passkey")
      ? "Replace passkey"
      : "Add passkey";
    this.get("generate").textContent = methods.includes("recovery")
      ? "Replace recovery code"
      : "Create recovery code";
    for (const method of methods) {
      if (
        method === current ||
        !methods.some((m) => m !== method && m !== "recovery")
      )
        continue;
      const button = document.createElement("button");
      button.className = "link";
      button.textContent = "Remove " + label[method];
      button.onclick = () =>
        this.task(async () => {
          const answer = await this.ask(
            "Remove " + label[method] + "?",
            "Keep another working key offline. Devices using this method will need to unlock again.",
            [
              ["Cancel", "abort"],
              ["Remove", "use-local"],
            ],
          );
          if (answer !== "use-local" || this.keySettings !== settings) return;
          this.showKeys(await this.engine.removeUnlockMethod(settings, method));
          this.message("Unlock method removed.");
        }, true);
      this.get("removeMethods").append(button);
    }
  }
  private setMethod(getKey: () => Promise<BackupKey>) {
    const settings = this.keySettings;
    if (!settings) return;
    return this.task(async () => {
      const key = await getKey();
      if (this.keySettings !== settings || !this.keys.open || !this.dialog.open)
        return;
      const updated = await this.engine.setUnlockMethod(settings, key);
      this.showKeys(updated);
      this.message(
        "Unlock method saved. Test it before discarding your other keys.",
      );
    }, true);
  }
  private setupKeys() {
    this.keys.ontoggle = () => {
      this.clearKeys();
      if (!this.keys.open) return;
      if (this.pending) {
        this.keys.open = false;
        return;
      }
      this.get("methods").textContent = "Checking backup keys…";
      void this.task(async () => {
        try {
          const remote = await this.engine.fetchManifest();
          if (!this.dialog.open || !this.keys.open) return;
          this.loaded(remote);
          if (remote.keySettings) this.showKeys(remote.keySettings);
          else this.closeKeys();
        } catch (error) {
          this.closeKeys();
          throw error;
        }
      }, true);
    };
    this.get("updatePhrase").onsubmit = (e) => {
      e.preventDefault();
      const phrase = (this.get("newPhrase") as HTMLInputElement).value;
      const confirm = (this.get("confirmPhrase") as HTMLInputElement).value;
      (this.get("updatePhrase") as HTMLFormElement).reset();
      if (phrase !== confirm)
        return this.message("Passphrases do not match.", true);
      void this.setMethod(() => passphraseKey(phrase));
    };
    this.get("newPasskey").onclick = () =>
      this.setMethod(() =>
        passkeyKey({ create: true, label: this.engine.appName + " backups" }),
      );
    this.get("generate").onclick = () =>
      this.task(async () => {
        const settings = this.keySettings;
        const code = await generateRecoveryCode();
        if (!settings || this.keySettings !== settings || !this.keys.open)
          return;
        this.get("code").textContent = code;
        this.get("generate").hidden = true;
        this.get("activate").hidden = false;
      }, true);
    this.get("cancelCode").onclick = () => this.clearCode();
    this.get("activate").onsubmit = (e) => {
      e.preventDefault();
      const input = this.get("confirmCode") as HTMLInputElement;
      const code = input.value;
      input.value = "";
      if (
        !code ||
        code.replace(/[\s-]/g, "").toUpperCase() !==
          this.get("code").textContent?.replaceAll("-", "")
      )
        return this.message(
          "That code does not match. Check your saved copy.",
          true,
        );
      void this.setMethod(() => recoveryKey(code));
    };
  }
  private forgetTarget() {
    this.closeKeys();
    this.get("replaceFolder").hidden = true;
    window.clearTimeout(this.timer);
    this.destination = undefined;
    this.manifest = undefined;
    this.get("destination").hidden = true;
    this.paused = "";
  }
  private storageChanged = (event: StorageEvent) => {
    if (
      this.current?.persistent &&
      (event.key === this.targetKey + ":session" || event.key === null) &&
      !event.newValue
    ) {
      this.forgetTarget();
      this.engine.disconnect(false, true);
      this.render();
      return;
    }
    if (!this.destination || !this.auto.checked) return;
    if (event.key === this.targetKey || event.key === null) {
      this.paused =
        "Paused. The folder changed in another tab. Check the destination before syncing.";
      this.schedule();
    } else if (event.key === this.scheduleKey) {
      // Another tab may have disabled sync or just completed the same check.
      this.readSchedule();
      this.schedule();
    }
  };
  private async chooseFolder(id?: string, access?: "read" | "write") {
    let remote;
    try {
      remote =
        access && id
          ? await this.engine.authorizeFolder(id, access)
          : await this.engine.selectFolder(id);
    } catch (error) {
      if (id) {
        this.get("destination").hidden = false;
        this.folderInput.value = id;
        if (this.engine.allowSharedDriveAccess)
          (this.get("expanded") as HTMLDetailsElement).open = true;
      }
      throw error;
    }
    (this.get("expanded") as HTMLDetailsElement).open = false;
    this.rememberFolder(remote.folderName);
    this.forgetTarget();
    this.loaded(remote);
    this.message("Folder selected. Local data is unchanged.");
  }
  private loaded(
    remote: Awaited<ReturnType<DriveSyncEngine<any>["fetchManifest"]>>,
  ) {
    const changed = this.destination?.folderId !== remote.folderId;
    this.get("replaceFolder").hidden = true;
    this.destination = remote;
    if (this.engine.persistent && this.engine.accountId) {
      this.save(
        this.targetKey + ":session",
        JSON.stringify({
          account: this.engine.accountId,
          folder: this.engine.selectedFolderId ?? "",
          access: this.engine.sharedAccess ?? "file",
        }),
      );
    }
    this.manifest = remote.manifest;
    if (changed) {
      this.readSchedule();
      this.paused = "";
    }
    if (this.headIssue()) this.paused = "Paused. Latest backup unavailable.";
    else if (this.paused === "Paused. Latest backup unavailable.")
      this.paused = "";
    this.schedule();
  }
  private readSchedule() {
    const [minutes, due] = (this.saved(this.scheduleKey) ?? "")
      .split(",")
      .map(Number);
    this.auto.checked =
      Number.isInteger(minutes) && minutes >= 5 && minutes <= 300;
    this.interval.value = this.auto.checked ? String(minutes) : "15";
    this.due =
      Number.isSafeInteger(due) && due > 0
        ? Math.min(due, Date.now() + minutes * 60000)
        : Date.now() + minutes * 60000;
  }
  private resetSchedule() {
    if (!this.destination) return;
    if (!this.interval.validity.valid) {
      this.interval.value = "15";
      this.auto.checked = false;
    }
    this.paused = "";
    this.due = Date.now() + Number(this.interval.value) * 60000;
    this.save(
      this.scheduleKey,
      this.auto.checked ? this.interval.value + "," + this.due : "",
    );
    this.schedule();
  }
  private schedule(retry = false) {
    window.clearTimeout(this.timer);
    if (
      !this.isConnected ||
      !this.destination ||
      !this.engine.isAuthenticated()
    )
      return;
    const note = this.get("autoNote");
    note.textContent = !this.auto.checked
      ? "5–300 minutes. Only changes create a new version."
      : this.paused ||
        (retry
          ? "Waiting for an active tab, connection and idle app."
          : "Next check " +
            new Date(this.due).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            }) +
            " · Keep this tab open and connected.");
    if (!this.auto.checked || this.paused) return;
    this.timer = window.setTimeout(
      this.tick,
      retry ? 30000 : Math.max(0, this.due - Date.now()),
    );
  }
  private tick = async () => {
    if (
      !this.isConnected ||
      !this.destination ||
      !this.auto.checked ||
      this.paused
    )
      return;
    if (!this.engine.isAuthenticated()) {
      this.forgetTarget();
      this.render();
      this.error(new AuthRequiredError());
      return;
    }
    if (
      this.pending ||
      (this.dialog.open &&
        (this.settings || this.keys.open || !this.get("destination").hidden)) ||
      document.hidden ||
      !navigator.onLine ||
      !this.engine.canAutoSync
    ) {
      this.schedule(true);
      return;
    }
    const engine = this.engine;
    const target = this.destination.folderId;
    await this.task(async () => {
      try {
        const manifest = await engine.syncScheduled(target);
        if (engine !== this.current || target !== this.destination?.folderId)
          return;
        this.manifest = manifest;
        this.resetSchedule();
        this.emit("sync-complete", { action: "auto", manifest });
      } catch (e) {
        this.paused =
          e instanceof SyncConflictError
            ? "Paused. Choose Sync now to review conflicting changes."
            : "Paused. Check Drive access and sync manually to resume.";
        this.schedule();
        throw e;
      }
    });
  };
  constructor() {
    super();
    this.root.innerHTML = markup;
    this.auto = this.get("auto") as HTMLInputElement;
    this.interval = this.get("interval") as HTMLInputElement;
    this.folderInput = this.get("folderId") as HTMLInputElement;
    this.dialog = this.get("dialog") as HTMLDialogElement;
    this.client = this.get("client") as HTMLInputElement;
    this.get("open").onclick = () => this.showModal();
    this.get("close").onclick = () => this.close();
    this.dialog.oncancel = (e) => {
      e.preventDefault();
      this.close();
    };
    this.setupKeys();
    const useKey = async (getKey: () => Promise<BackupKey>) => {
      const engine = this.engine;
      await this.task(async () => {
        const key = await getKey();
        if (this.current !== engine || !this.dialog.open || !this.isConnected)
          return;
        engine.unlock(key);
        this.message(
          "Key ready. Connecting checks it against existing backups.",
        );
      });
      if (this.current === engine && !engine.locked && engine.persistent)
        this.listen();
    };
    this.get("unlock").onsubmit = (event) => {
      event.preventDefault();
      const phrase = (this.get("phrase") as HTMLInputElement).value;
      const repeat = (this.get("repeat") as HTMLInputElement).value;
      (this.get("unlock") as HTMLFormElement).reset();
      if (phrase !== repeat)
        return this.message("Passphrases do not match.", true);
      void useKey(() => passphraseKey(phrase));
    };
    this.get("recover").onsubmit = (e) => {
      e.preventDefault();
      const input = this.get("recoveryInput") as HTMLInputElement;
      const code = input.value;
      input.value = "";
      void useKey(() => recoveryKey(code));
    };
    this.get("passkey").onclick = () => void useKey(() => passkeyKey());
    this.get("enroll").onclick = () =>
      void useKey(() =>
        passkeyKey({ create: true, label: this.engine.appName + " backups" }),
      );
    this.get("lock").onclick = () => {
      try {
        this.engine.lock();
        this.forgetTarget();
        this.historyList();
        this.message("Backups locked. Local app data is still accessible.");
        this.render();
      } catch (e) {
        this.error(e);
      }
    };
    this.get("setup").onsubmit = (e) => {
      e.preventDefault();
      const id = this.client.value.trim();
      try {
        this.engine.setClientId(id);
        this.forgetTarget();
        this.settings = false;
        try {
          localStorage.setItem(this.storageKey, id);
          this.message("Client ID saved on this device.");
        } catch {
          this.message(
            "Client ID set for this session. Browser storage is unavailable.",
          );
        }
        this.render();
      } catch (e) {
        this.error(e);
      }
    };
    this.get("settings").onclick = () => {
      this.settings = !this.settings;
      this.client.value = this.engine.clientId;
      this.render();
      if (this.settings) this.client.focus();
    };
    this.get("cancel").onclick = () => {
      this.settings = false;
      this.render();
    };
    this.get("resume").onclick = () => this.task(() => this.resume());
    this.get("forget").onclick = () => {
      this.save(this.targetKey, "");
      if (this.engine.persistent) this.save(this.targetKey + ":session", "");
      this.message(
        "Saved connection removed from this browser. Your backups are unchanged.",
      );
      this.render();
    };
    this.get("connect").onclick = () =>
      this.task(async () => {
        this.forgetTarget();
        await this.engine.connect();
        this.loaded(await this.engine.fetchManifest());
      });
    this.get("change").onclick = () => {
      this.closeKeys();
      const form = this.get("destination");
      form.hidden = !form.hidden;
      this.get("change").textContent = form.hidden ? "Change folder" : "Cancel";
      if (!form.hidden) {
        this.folderInput.value = this.engine.selectedFolderId ?? "";
        this.folderInput.focus();
      }
    };
    this.get("destination").onsubmit = (e) => {
      e.preventDefault();
      void this.task(() => this.chooseFolder(this.folderInput.value));
    };
    this.get("personal").onclick = () => this.task(() => this.chooseFolder());
    this.get("pick").onclick = () =>
      this.task(async () => {
        const controller = new AbortController();
        this.picker = controller;
        // Native modal dialogs make Google's iframe outside the shadow root inert.
        this.dialog.close();
        let id;
        try {
          id = await this.engine.pickFolder(controller.signal);
        } finally {
          this.picker = undefined;
          if (!controller.signal.aborted && this.isConnected)
            this.dialog.showModal();
        }
        if (id && !controller.signal.aborted) {
          this.folderInput.value = id;
          await this.chooseFolder(id);
        }
      });
    for (const access of ["read", "write"] as const) {
      this.get(access + "Grant").onclick = () => {
        if (this.folderInput.reportValidity())
          void this.task(() =>
            this.chooseFolder(this.folderInput.value, access),
          );
      };
    }
    this.auto.onchange = this.interval.onchange = () => {
      if (!this.interval.reportValidity()) {
        this.interval.value = "15";
        this.auto.checked = false;
      }
      this.resetSchedule();
    };
    this.get("disconnect").onclick = () => {
      this.save(this.targetKey + ":session", "");
      this.forgetTarget();
      const pending = this.engine.disconnect();
      const done = () =>
        this.message("Disconnected. Your local data is unchanged.");
      if (pending)
        return this.task(async () => {
          await pending;
          done();
        });
      done();
      this.render();
    };
    this.get("refresh").onclick = () => this.task(() => this.refresh());
    this.get("replaceFolder").onclick = () =>
      this.task(async () => {
        const choice = await this.ask(
          "Start a new personal backup?",
          "Restore the original folder from Drive Trash if possible. Continuing uploads this entire local library to a new folder with separate history and no previous sharing settings.",
          [
            ["Cancel", "abort"],
            ["Create and back up", "use-local"],
          ],
        );
        if (choice !== "use-local") return;
        const manifest = await this.engine.replaceMissingPersonalFolder();
        this.save(this.targetKey, "");
        this.forgetTarget();
        await this.refresh();
        this.emit("sync-complete", { action: "backup", manifest });
        this.message("New personal backup created.");
      });
    for (const op of ["sync", "backup"]) {
      this.get(op).onclick = () =>
        this.task(async () => {
          let cancelled = false;
          const choose = async (c: ConflictContext) => {
            const decision = await this.conflict(c);
            cancelled = decision === "abort" || decision === "download-both";
            return decision;
          };
          const old = this.manifest?.rev;
          if (
            op === "backup" &&
            this.headIssue() &&
            this.manifest?.latestSnapshotId &&
            this.destination
          ) {
            const decision = await this.ask(
              "Make a replacement backup?",
              "The latest Drive version is unavailable. This publishes all local data as a new version. Check that your local library is complete first.",
              [
                ["Cancel", "abort"],
                ["Back up local data", "use-local"],
              ],
            );
            if (decision !== "use-local") return;
            this.manifest = await this.engine.repairLatest(
              this.destination.folderId,
              this.manifest.latestSnapshotId,
            );
            this.resetSchedule();
            this.emit("sync-complete", {
              action: "backup",
              manifest: this.manifest,
            });
            await this.refresh();
            this.message(
              "Created replacement version " + this.manifest.rev + ".",
            );
            return;
          }
          this.manifest =
            op === "sync"
              ? await this.engine.sync(choose)
              : await this.engine.push(false, choose);
          if (cancelled) {
            this.message("Both versions were kept.");
            return;
          }
          this.resetSchedule();
          this.message(
            old === this.manifest.rev
              ? "Drive is at version " + old + "."
              : "Synced version " + this.manifest.rev + ".",
          );
          this.emit("sync-complete", { action: op, manifest: this.manifest });
        });
    }
    this.get("restore").onclick = () => this.restore(this.manifest?.history[0]);
  }
  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(
      new CustomEvent(name, { detail, bubbles: true, composed: true }),
    );
  }
  private message(text: string, error = false) {
    this.get("message").textContent = text;
    this.get("message").classList.toggle("error", error);
  }
  private error(error: unknown) {
    if (error instanceof AuthRequiredError || !this.engine.isAuthenticated())
      this.forgetTarget();
    if (
      error instanceof FolderUnavailableError &&
      this.get("destination").hidden
    ) {
      this.forgetTarget();
      this.get("destination").hidden = false;
      this.folderInput.value =
        this.engine.selectedFolderId ?? this.connection()?.id ?? "";
    }
    if (
      error instanceof PersonalFolderMissingError &&
      !this.engine.selectedFolderId
    )
      this.get("replaceFolder").hidden = false;
    if (error instanceof WriteAccessError && this.destination) {
      this.destination.canWrite = false;
      this.destination.writeError = error.message;
    }
    this.message(error instanceof Error ? error.message : String(error), true);
    this.emit("sync-error", error);
  }
  private create() {
    const appName = this.getAttribute("app-name") ?? "";
    const key = this.getAttribute("storage-key");
    const prefix = this.getAttribute("key-prefix");
    if (!appName.trim() || !!key === !!prefix)
      throw Error(
        "Set app-name and either storage-key or key-prefix, or supply an engine.",
      );
    const clientId = this.getAttribute("client-id") ?? "";
    const endpoint = this.getAttribute("broker-url");
    const projectId = this.getAttribute("supabase-project");
    const url = this.getAttribute("supabase-url");
    const sb = (
      globalThis as typeof globalThis & {
        DriveSyncSupabase?: typeof import("./supabase.js");
      }
    ).DriveSyncSupabase;
    if ((projectId || url) && (!sb || endpoint))
      throw Error("Load the Supabase extension and select only one backend.");
    const encryption =
      this.localName === "drive-sync-encrypted"
        ? "required"
        : this.getAttribute("encryption");
    if (encryption !== null && encryption !== "required")
      throw Error('Use encryption="required" for encrypted backups.');
    const common = {
      encryption: encryption === null ? undefined : ("required" as const),
      session: endpoint
        ? createBrokerAuth({ clientId, endpoint })
        : projectId || url
          ? sb!.createSupabaseAuth({
              projectId: projectId ?? undefined,
              url: url ?? undefined,
              clientId,
              publishableKey: this.getAttribute("supabase-key") ?? "",
              anonymous: this.hasAttribute("supabase-anonymous"),
            })
          : undefined,
      appName,
      allowSharedDriveAccess: this.hasAttribute("allow-shared-drive-access"),
      pickerApiKey: this.getAttribute("picker-api-key") || undefined,
      pickerAppId: this.getAttribute("picker-app-id") || undefined,
      clientId,
      maxBackups: Number(this.getAttribute("max-backups") ?? 10),
    };
    if (key)
      return createDriveSync({
        ...common,
        adapter: createJsonStorageAdapter<unknown>({ key, initial: null }),
        schema: { parse: (v) => v },
      });
    return createDriveSync({
      ...common,
      adapter: createLocalStorageAdapter({ keyPrefix: prefix!, raw: true }),
      schema: {
        parse(value) {
          if (
            !value ||
            typeof value !== "object" ||
            Array.isArray(value) ||
            Object.values(value).some((v) => typeof v !== "string")
          )
            throw Error("Invalid storage snapshot");
          return value as Record<string, string>;
        },
      },
    });
  }
  set engine(engine: DriveSyncEngine<any>) {
    if (
      (this.localName === "drive-sync-encrypted" ||
        this.hasAttribute("encryption")) &&
      !engine.encrypted
    )
      throw Error("Supply an encryption-enabled Drive engine.");
    if (this.current === engine) return;
    this.picker?.abort();
    this.unsubscribe?.();
    this.current = engine;
    this.originalId = engine.clientId;
    this.forgetTarget();
    if (this.isConnected) this.listen();
  }
  get engine(): DriveSyncEngine<any> {
    if (!this.current) this.engine = this.create();
    return this.current!;
  }
  connectedCallback() {
    window.addEventListener("storage", this.storageChanged);
    this.get("label").textContent = this.getAttribute("label") || "Drive sync";
    this.get("open").hidden = this.hasAttribute("no-trigger");
    if (Object.hasOwn(this, "engine")) {
      const engine = this.engine;
      Reflect.deleteProperty(this, "engine");
      this.engine = engine;
    }
    this.listen();
    this.schedule();
    if (
      this.hasAttribute("broker-url") ||
      this.hasAttribute("supabase-project") ||
      this.hasAttribute("supabase-url")
    ) {
      queueMicrotask(() => {
        if (this.isConnected && !this.current)
          try {
            void this.engine;
          } catch (e) {
            this.emit("sync-error", e);
          }
      });
    }
  }
  private listen() {
    this.unsubscribe?.();
    this.unsubscribe = this.current?.subscribe((status) => {
      this.indicate(status);
      this.emit("sync-status", status);
    });
    const engine = this.current;
    if (engine?.persistent)
      queueMicrotask(() => {
        if (
          !this.isConnected ||
          this.current !== engine ||
          engine.locked ||
          this.pending ||
          engine.isAuthenticated()
        )
          return;
        const raw = this.saved(this.targetKey + ":session");
        if (!raw) return;
        void this.task(async () => {
          const { account, folder, access } = JSON.parse(raw);
          if (
            typeof account !== "string" ||
            !account ||
            typeof folder !== "string"
          )
            return;
          if (engine.fixedFolder) {
            if (engine.selectedFolderId !== folder) return;
          } else if (folder) {
            const saved = this.connection();
            if (
              saved &&
              saved.accountId === account &&
              saved.id === folder &&
              saved.access === access
            )
              return this.resume(false);
            return;
          }
          await engine.connect(false);
          if (account !== engine.accountId) {
            engine.disconnect(false, true);
            throw Error("Drive account changed. Reconnect to continue.");
          }
          this.loaded(await engine.fetchManifest());
        });
      });
  }
  disconnectedCallback() {
    this.closeKeys();
    this.picker?.abort();
    window.removeEventListener("storage", this.storageChanged);
    window.clearTimeout(this.timer);
    this.unsubscribe?.();
    this.decide?.("abort");
    this.dialog.close();
  }
  showModal() {
    if (this.dialog.open || this.picker) return;
    this.dialog.showModal();
    this.message("");
    try {
      const engine = this.engine;
      this.storageKey = "__drive_sync__:client:" + engine.appName;
      this.get("app").textContent =
        this.getAttribute("app-name") || engine.appName;
      if (
        !engine.persistent &&
        !engine.usesExternalAuth &&
        !engine.isAuthenticated()
      ) {
        let saved = "";
        try {
          saved = localStorage.getItem(this.storageKey) ?? "";
        } catch {}
        const id = saved || this.getAttribute("client-id") || this.originalId;
        if (id && id !== engine.clientId) engine.setClientId(id);
        void loadGoogleIdentity().catch(() => {});
      }
      this.client.value = engine.clientId;
      this.settings = !engine.usesExternalAuth && !engine.clientId;
      this.render();
      if (this.settings) this.client.focus();
      if (engine.isAuthenticated()) void this.task(() => this.refresh());
    } catch (e) {
      for (const id of [
        "setup",
        "settings",
        "signedout",
        "signedin",
        "history",
        "disconnect",
      ])
        this.get(id).hidden = true;
      this.message(e instanceof Error ? e.message : String(e), true);
      this.emit("sync-error", e);
    }
  }
  close() {
    this.closeKeys();
    if (this.picker) {
      this.picker.abort();
      this.emit("sync-close");
      return;
    }
    if (!this.dialog.open) return;
    this.decide?.("abort");
    this.dialog.close();
    this.emit("sync-close");
  }
  private async refresh() {
    if (
      !this.destination &&
      !this.engine.fixedFolder &&
      !this.engine.sharedAccess
    ) {
      const connection = this.connection();
      if (
        connection &&
        connection.access === "file" &&
        (!connection.accountId ||
          connection.accountId === this.engine.accountId)
      ) {
        const saved = connection.id;
        this.get("destination").hidden = false;
        this.folderInput.value = saved;
        return this.chooseFolder(saved);
      }
    }
    this.loaded(await this.engine.fetchManifest());
  }
  private async task(fn: () => Promise<void>, editingKeys = false) {
    if (this.pending) return;
    if (!editingKeys && this.keys.open) this.closeKeys();
    this.pending = true;
    this.message("");
    this.render();
    try {
      await fn();
    } catch (e) {
      if (e instanceof SnapshotUnavailableError && this.destination) {
        try {
          this.loaded(await this.engine.fetchManifest());
        } catch (refreshError) {
          this.error(refreshError);
          return;
        }
      }
      this.error(e);
    } finally {
      this.pending = false;
      this.render();
    }
  }
  private indicate(status: SyncStatus) {
    const el = this.get("status");
    const signedIn = this.engine.isAuthenticated();
    const active = !["idle", "error", "conflict"].includes(status);
    el.dataset.state = active
      ? "busy"
      : status === "error"
        ? "error"
        : signedIn
          ? "ok"
          : "";
    el.textContent =
      status === "idle" && !signedIn ? "Disconnected" : labels[status];
  }
  private render() {
    const signedIn = this.engine.isAuthenticated();
    this.indicate(this.engine.status);
    this.get("setup").hidden = !this.settings;
    this.get("settings").hidden =
      this.engine.usesExternalAuth || this.engine.persistent || this.settings;
    this.get("privacy").textContent = this.engine.persistent
      ? "Refresh tokens stored on server"
      : "Tokens stay in memory";
    this.get("cancel").hidden = !this.engine.clientId;
    this.get("secure").hidden = !this.engine.locked || this.settings;
    this.get("seal").hidden = !this.engine.encrypted || this.engine.locked;
    if (this.engine.locked) this.get("status").textContent = "Locked";
    this.get("signedout").hidden =
      signedIn || this.settings || this.engine.locked;
    const saved = this.connection();
    this.get("remembered").hidden = !saved;
    this.get("connect").textContent = saved
      ? "Connect separately with standard access"
      : "Connect Google Drive";
    if (saved) {
      this.get("savedName").textContent = saved.name;
      this.get("savedScope").textContent =
        (saved.access === "read"
          ? "Read access to all Drive files"
          : saved.access === "write"
            ? "Full access to all Drive files, including editing and deletion"
            : "Standard app file access") +
        " · Syncs this library immediately. Conflicts require review.";
    }
    this.get("signedin").hidden = this.get("history").hidden =
      !signedIn || this.settings;
    this.get("disconnect").hidden = !signedIn;
    this.get("help").hidden = signedIn && !this.settings;
    this.get("privacy").hidden = signedIn;
    if (signedIn) this.historyList();
    else if (this.engine.encrypted) this.get("list").replaceChildren();
    const dest = this.destination;
    const email = this.engine.accountEmail;
    this.keys.hidden =
      !signedIn ||
      !dest ||
      !this.manifest?.rev ||
      !this.engine.encrypted ||
      this.settings;
    if (this.keys.hidden && this.keys.open) this.closeKeys();
    this.get("account").hidden = !email;
    this.get("account").textContent = email || "";
    this.get("expanded").hidden = !this.engine.allowSharedDriveAccess;
    this.get("change").hidden = this.engine.fixedFolder;
    this.get("pick").hidden = !this.engine.hasPicker;
    this.get("change").textContent = this.get("destination").hidden
      ? "Change folder"
      : "Cancel";
    this.get("access").textContent = dest
      ? (this.engine.selectedFolderId ? "Linked folder" : "My Drive") +
        (dest.canWrite ? " · Read and write" : " · Read only") +
        (this.engine.sharedAccess === "write"
          ? " · Full Drive grant"
          : this.engine.sharedAccess === "read"
            ? " · Drive read grant"
            : "")
      : "Select a folder to continue";
    const link = this.get("folder") as HTMLAnchorElement;
    link.hidden = !dest;
    if (dest) {
      link.href =
        "https://drive.google.com/drive/folders/" +
        encodeURIComponent(dest.folderId);
      link.textContent = dest.folderName + " ↗";
    }
    for (const el of this.root.querySelectorAll("button,input")) {
      if (
        el.id !== "close" &&
        !el.closest("#options") &&
        !el.hasAttribute("data-missing")
      )
        el.toggleAttribute("disabled", this.pending);
    }
    const issue = this.headIssue();
    this.get("warning").textContent = [
      dest?.writeError,
      issue
        ? "Latest version unavailable. " +
          issue +
          ". Check Drive Trash or restore a working version below."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    this.get("backup").textContent = issue ? "New backup" : "Back up";
    if (issue) this.get("sync").toggleAttribute("disabled", true);
    if (!dest?.canWrite) this.get("backup").toggleAttribute("disabled", true);
    if (!dest) {
      this.auto.disabled = this.interval.disabled = true;
      this.get("sync").toggleAttribute("disabled", true);
    }
    if (issue || !this.manifest?.history.length)
      this.get("restore").toggleAttribute("disabled", true);
  }
  private historyList() {
    const list = this.get("list");
    list.replaceChildren();
    if (!this.manifest) {
      list.textContent = "Refresh to load backups.";
      return;
    }
    if (!this.manifest.history.length) {
      list.textContent =
        "No backups yet. Choose Back up to save the first version.";
      return;
    }
    this.manifest.history.forEach((entry, i) => {
      const item = document.createElement("div");
      item.className = "item";
      const meta = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = "Version " + entry.rev;
      meta.append(title);
      if (!i) {
        const tag = document.createElement("span");
        tag.textContent = "Latest";
        tag.className = "tag";
        meta.append(tag);
      }
      const note = document.createElement("small");
      const count = Object.keys(entry.blobs ?? {}).length;
      note.textContent =
        new Date(entry.createdAt).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }) +
        " · " +
        size(entry.sizeBytes) +
        " ZIP · " +
        count +
        " media";
      meta.append(note);
      const action = document.createElement("button");
      action.textContent = "Restore";
      action.setAttribute("aria-label", "Restore version " + entry.rev);
      const problem = this.destination?.unavailable[entry.fileId];
      if (problem) {
        note.className = "missing";
        note.textContent += " · " + problem;
        action.textContent = "Unavailable";
        action.dataset.missing = "true";
        action.disabled = true;
      } else action.onclick = () => this.restore(entry);
      item.append(meta, action);
      list.append(item);
    });
  }
  private ask(
    title: string,
    description: string,
    options: [string, ConflictResolution][],
  ) {
    if (!this.dialog.open) return Promise.resolve<ConflictResolution>("abort");
    this.get("question").textContent = title;
    this.get("detail").textContent = description;
    this.get("choice").hidden = false;
    const actions = this.get("options");
    actions.replaceChildren();
    return new Promise<ConflictResolution>((resolve) => {
      this.decide = (value) => {
        this.get("choice").hidden = true;
        this.decide = undefined;
        resolve(value);
      };
      for (const [name, value] of options) {
        const b = document.createElement("button");
        b.textContent = name;
        b.onclick = () => this.decide?.(value);
        actions.append(b);
      }
      actions.querySelector("button")?.focus();
    });
  }
  private conflict(c: ConflictContext) {
    if (this.destination) {
      this.destination.canWrite = !c.writeError;
      this.destination.writeError = c.writeError;
    }
    const choices: [string, ConflictResolution][] = [["Cancel", "abort"]];
    if (this.destination?.canWrite) choices.push(["Keep local", "use-local"]);
    if (c.remoteManifest.rev)
      choices.push(
        ["Use Drive", "use-remote"],
        [
          this.engine.encrypted ? "Download both unencrypted" : "Download both",
          "download-both",
        ],
      );
    return this.ask(
      "Choose a version",
      "Your last sync was version " +
        c.localRev +
        ". Drive is at version " +
        c.remoteManifest.rev +
        (this.destination?.canWrite
          ? ". Keeping local publishes everything to this folder."
          : ". " + c.writeError) +
        " Using Drive replaces local data.",
      choices,
    );
  }
  private restore(entry?: SnapshotHistoryEntry) {
    if (!entry) return;
    return this.task(async () => {
      const choice = await this.ask(
        "Restore version " + entry.rev + "?",
        "This replaces local data, including unsynced changes. Your Drive history stays intact.",
        [
          ["Cancel", "abort"],
          ["Replace local data", "use-remote"],
        ],
      );
      if (choice !== "use-remote") return;
      await this.engine.pull(entry.fileId);
      if (entry.rev === this.manifest?.rev) this.resetSchedule();
      else {
        this.paused =
          "Paused after historical restore. Choose Sync now when ready.";
        this.schedule();
      }
      this.message("Restored version " + entry.rev + " on this device.");
      this.emit("sync-complete", { action: "restore", entry });
      await this.refresh();
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "drive-sync": DriveSyncElement;
    "drive-sync-encrypted": DriveSyncElement;
  }
}
export function defineDriveSync(tag = "drive-sync") {
  if (typeof customElements !== "undefined" && !customElements.get(tag))
    customElements.define(
      tag,
      tag === "drive-sync"
        ? DriveSyncElement
        : class extends DriveSyncElement {},
    );
}
defineDriveSync();
defineDriveSync("drive-sync-encrypted");
