# Integration recipes

Use these examples when the [one-element setup](README.md#add-to-a-single-html-page) needs app-specific validation, media or lifecycle management. [Deployment](DEPLOYMENT.md) covers hosting and [persistent OAuth](OAUTH-BACKEND.md) covers both server options.

## Choose the local data contract

| Existing source of truth | Select | What import replaces |
| --- | --- | --- |
| One JSON value | `createJsonStorageAdapter({ key: "notes.v1", initial: { text: "" } })` | That key, including a valid JSON string literal |
| Prefixed raw keys | `createLocalStorageAdapter({ keyPrefix: "notes:", raw: true })` | All matching keys. Export strips the prefix. Absent entries are removed. |
| Redux, Zustand, Vue or custom state | `createJsonAdapter({ getState, setState })` | The exported slice. Replace it completely, persist and notify subscribers. |
| IndexedDB and optional media | `createIndexedDBOpfsAdapter({ dbName, storeNames, includeOpfs, opfsSubdir })` | The selected stores and the entire chosen media subtree |
| Multiple stores or special encodings | Implement `StorageAdapter<T>` | The data contract you define, including rollback on partial failure |

Keep snapshots deterministic. Exclude timestamps generated only at export, loading flags, caches, auth sessions and per-device settings. Preserve array ordering when significant. Validate every field needed for a complete import. A parser that silently strips fields can make a valid-looking backup incomplete.

### Plain state with an existing save queue

The `DriveSync` global comes from the main script in [the HTML example](examples/index.html). Replace the host functions with the app's real persistence methods. Use an allowlist for fields and preserve the schema version.

```js
const adapter = DriveSync.createJsonAdapter({
  async getState() {
    await flushPendingSaves()
    return structuredClone(readSavedDocument())
  },
  async setState(next) {
    await replaceSavedDocument(next)
    resetUndoAndReloadDocument()
  }
})
```

Give the engine a synchronous `schema.parse` that accepts unknown input and either returns the complete validated value or throws. Use the same rule for upload and import. Keep migrations explicit and reversible. For JSON in one localStorage key, [the standalone sample](examples/index.html) includes an editable note, validated storage, history UI, and a local ZIP download.

### IndexedDB and OPFS

[The typed sample](examples/indexeddb.ts) expects one existing `notes` store with an inline string `id`, a `text` field and optional relative `audio` path. It validates both missing and extra attachments in a dedicated `media/` directory. Adapt **all three** of the store allowlist, schema and reference checks. Call it from a client-side module after initializing the database.

```ts
import { makeNotesSync } from "./indexeddb"

const widget = document.createElement("drive-sync")
widget.engine = makeNotesSync({
  clientId, dbName: db.name,
  isEditingOrSaving: () => editor.dirty || recorder.active || saves.pending,
  // Add session, pickerApiKey and allowSharedDriveAccess only as configured.
})
widget.addEventListener("sync-complete", () => reloadFromDatabase())
widget.addEventListener("sync-error", event => showSyncError((event as CustomEvent).detail))
document.querySelector("#toolbar")!.append(widget)
```

- Allowlist all related stores together, such as notes, decks, schedules and review history. Omitting `storeNames` selects **every** store. Initialize the application schema first. The adapter aborts a database upgrade.
- Store arrays of plain JSON records. For stores without a key path, preserve `payload.keys[store]` in record order through any wrapper. Serialize Date, Map, Blob, binary keys and other unsupported values explicitly. Never sort records without moving their corresponding keys.
- OPFS is opt-in. Media paths are relative to the selected directory, e.g. `clips/a.webm` under `media/`. Place pending recordings, caches and unrelated files outside it. On import the adapter mirrors files and runs a single IndexedDB write transaction. It attempts media rollback on failure. Keep a separate export and enough space for staging.
- The example blocks export when local attachments are missing. Explicit restore still reads local data for change detection, so this stricter adapter also blocks repair of a broken local dataset. Use `downloadSnapshot()` to save a known-good archive, then provide a separate, confirmed repair workflow. Avoid deleting local records to get past validation.
- The first deduplicated media commit upgrades a 1.0 library to 2.0. Upgrade all readers first or use `deduplicateBlobs: false` on 1.0. Each history entry has its own mapping. Obtain a complete ZIP with `downloadSnapshot(fileId)`, subject to [size limits](README.md#limits-and-verification). A ZIP copied directly from Drive can omit media.

### Custom adapters

```ts
import type { StorageAdapter } from "drive-sync-protocol"

const adapter: StorageAdapter<DocumentData> = {
  async exportState() {
    await flushPendingSaves()
    return { data: await readValidatedData(), files: await readAttachmentBytes() }
  },
  async importState({ data, files = {} }) {
    await validateAllReferences(data, files)
    await replaceDocumentAndFilesWithRollback(data, files)
  },
}
```

Those functions belong to the app. Use a record of safe relative paths to Uint8Array. Set `transferFiles: true` only when every export hands over fresh disposable buffers. Use paired async `getMeta(key)` and `setMeta(key, value)` hooks for metadata outside localStorage. Missing metadata returns null. Keep metadata outside exports. The widget still stores its folder and schedule preferences in localStorage.

## Mount the controls

**HTML** — set attributes before the first opening. For a custom engine use `<drive-sync id="drive" no-trigger></drive-sync>` and assign `.engine` before calling `.showModal()`. Use `.close()` to dismiss. Style the trigger with `::part(trigger)` or `--drive-sync-color`. The widget loads Google services on demand.

**React** — see [the React app](examples/react.tsx). Import the wrapper from `drive-sync-protocol/react`. Keep the engine stable per signed-in user and dataset. Initialize on the client after app storage is ready. Keep the wrapper mounted with `isOpen={false}` between openings to retain scheduling. Use `onClose`, `onSyncComplete` and `onError`. On account change stop observers, clear in-memory state, unmount and create a new user-scoped engine. [Sign-out behavior](OAUTH-BACKEND.md#existing-signed-in-app) differs from forgetting the server grant.

**Host lifecycle** — flush pending writes before manual operations. Use a host-controlled trigger if that requires awaiting work. Disable competing editors through local replacement and rehydration. Guard against late writes from other tabs too. Use `canAutoSync` to defer scheduled checks. It does not guard a manual restore. If the app boots offline or a script fails, preserve local editing and provide a retry path for Drive.

| Element event | Detail and response |
| --- | --- |
| `sync-status` | Status string. Show progress for authenticating, checking, hashing, uploading and downloading. Treat conflict as awaiting a choice. |
| `sync-complete` | `{ action: "restore", entry }` or `{ action: "backup" | "sync" | "auto", manifest }`. Re-read saved state. Equal snapshots may share the same revision. |
| `sync-error` | Error object. Keep messages visible when the dialog is closed. Offer an appropriate recovery action. |
| `sync-close` | The dialog closed. Work may still be running. |

## Build a custom sync UI

Use [engine operations](README.md#operations). Standard login starts on a click. A persisted login may resume silently. For a custom folder picker, `const id = await engine.pickFolder()` returns null on cancellation. Only call `await engine.selectFolder(id)` for a real selection. Omitting the ID switches to personal storage. Switching destinations does not create separate local datasets.

Read `const remote = await engine.fetchManifest()`. Show `folderName`, `folderId`, `canWrite`, `writeError` and `manifest.history`. Disable restores for entries with `remote.unavailable[entry.fileId]`. Validate permissions on every attempted publication. A missing latest snapshot needs [recovery](README.md#recover-a-damaged-backup), not an automatic overwrite.

With no handler a conflict throws `SyncConflictError`. A host `onConflict` overrides the widget. Offer `abort` by default, `use-local` only if writable and confirmed, and `use-remote` or `download-both` only with a usable remote revision. For explicit links, await `context.downloadBoth()` and save the two returned Blobs. Revoke object URLs when done. A resolved promise can also mean cancel, download or no change.

The widget owns the interval preference. For a headless scheduler, check visibility, online state, `engine.canAutoSync` and the user-approved destination, then call `engine.syncScheduled(folderId)`. Pause and surface errors or conflicts. `watch(onError)` runs a normal sync immediately and again on focus and network return. It does not implement the widget's interval or editing guards. Call the returned disposer during teardown.
