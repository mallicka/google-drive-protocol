import { DriveSyncEngine, createDriveSync } from "./engine.js";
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
import { markup } from "./dialog.js";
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
  constructor() {
    super();
    this.root.innerHTML = markup;
    this.dialog = this.get("dialog") as HTMLDialogElement;
    this.client = this.get("client") as HTMLInputElement;
    this.get("open").onclick = () => this.showModal();
    this.get("close").onclick = () => this.close();
    this.dialog.oncancel = (e) => {
      e.preventDefault();
      this.close();
    };
    this.get("setup").onsubmit = (e) => {
      e.preventDefault();
      const id = this.client.value.trim();
      try {
        this.engine.setClientId(id);
        this.manifest = undefined;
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
    this.get("connect").onclick = () =>
      this.task(async () => {
        await this.engine.connect();
        await this.refresh();
      });
    this.get("disconnect").onclick = () => {
      this.manifest = undefined;
      this.engine.disconnect();
      this.message("Disconnected. Your local data is unchanged.");
      this.render();
    };
    this.get("refresh").onclick = () => this.task(() => this.refresh());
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
          this.manifest =
            op === "sync"
              ? await this.engine.sync(choose)
              : await this.engine.push(false, choose);
          if (cancelled) {
            this.message("Both versions were kept.");
            return;
          }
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
    if (error instanceof AuthRequiredError) this.manifest = undefined;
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
    const common = {
      appName,
      clientId: this.getAttribute("client-id") ?? "",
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
    if (this.current === engine) return;
    this.unsubscribe?.();
    this.current = engine;
    this.originalId = engine.clientId;
    this.manifest = undefined;
    if (this.isConnected) this.listen();
  }
  get engine(): DriveSyncEngine<any> {
    if (!this.current) this.engine = this.create();
    return this.current!;
  }
  connectedCallback() {
    this.get("label").textContent = this.getAttribute("label") || "Drive sync";
    this.get("open").hidden = this.hasAttribute("no-trigger");
    if (Object.hasOwn(this, "engine")) {
      const engine = this.engine;
      Reflect.deleteProperty(this, "engine");
      this.engine = engine;
    }
    this.listen();
  }
  private listen() {
    this.unsubscribe?.();
    this.unsubscribe = this.current?.subscribe((status) => {
      this.indicate(status);
      this.emit("sync-status", status);
    });
  }
  disconnectedCallback() {
    this.unsubscribe?.();
    this.decide?.("abort");
    this.dialog.close();
  }
  showModal() {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.message("");
    try {
      const engine = this.engine;
      this.storageKey = "__drive_sync__:client:" + engine.appName;
      this.get("app").textContent =
        this.getAttribute("app-name") || engine.appName;
      if (!engine.usesExternalAuth && !engine.isAuthenticated()) {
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
      this.error(e);
    }
  }
  close() {
    if (!this.dialog.open) return;
    this.decide?.("abort");
    this.dialog.close();
    this.emit("sync-close");
  }
  private async refresh() {
    this.manifest = (await this.engine.fetchManifest()).manifest;
  }
  private async task(fn: () => Promise<void>) {
    if (this.pending) return;
    this.pending = true;
    this.message("");
    this.render();
    try {
      await fn();
    } catch (e) {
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
    this.get("settings").hidden = this.engine.usesExternalAuth || this.settings;
    this.get("cancel").hidden = !this.engine.clientId;
    this.get("signedout").hidden = signedIn || this.settings;
    this.get("signedin").hidden = this.get("history").hidden =
      !signedIn || this.settings;
    this.get("disconnect").hidden = !signedIn;
    this.get("help").hidden = signedIn && !this.settings;
    this.get("privacy").hidden = signedIn;
    if (signedIn) this.historyList();
    for (const el of this.root.querySelectorAll("button,input")) {
      if (el.id !== "close" && !el.closest("#options"))
        el.toggleAttribute("disabled", this.pending);
    }
    if (!this.manifest?.history.length)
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
      action.onclick = () => this.restore(entry);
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
    const choices: [string, ConflictResolution][] = [
      ["Cancel", "abort"],
      ["Keep local", "use-local"],
    ];
    if (c.remoteManifest.rev)
      choices.push(
        ["Use Drive", "use-remote"],
        ["Download both", "download-both"],
      );
    return this.ask(
      "Choose a version",
      "Your last sync was version " +
        c.localRev +
        ". Drive is at version " +
        c.remoteManifest.rev +
        ". Keeping local publishes a backup. Using Drive replaces local data.",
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
      this.message("Restored version " + entry.rev + " on this device.");
      this.emit("sync-complete", { action: "restore", entry });
      await this.refresh();
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "drive-sync": DriveSyncElement;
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
