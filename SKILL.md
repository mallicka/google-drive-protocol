---
name: drive-sync-protocol
description: Add user-owned Google Drive backups, cross-device sync, or version restores to local-first browser apps and single HTML files using drive-sync-protocol. Use for JSON, localStorage, IndexedDB, or OPFS snapshots.
---

# Integrate Drive Sync Protocol

1. Inspect the app's actual save and hydration paths. Identify the user-owned keys, stores, and media directory. Exclude credentials, session records, caches and SDK metadata. Choose a stable app name and use the same Google project on each device.
2. Use the installed ESM package or local tarball. For a standalone page, load the pinned browser build below and use the `DriveSync` global. Both builds include ZIP support and an inline worker.
3. Choose the smallest matching adapter. Give the engine a strict, non-mutating synchronous `schema.parse(unknown)` that returns the complete validated data or throws. Preserve schema versions. Migrate deliberately before replacing user data.
4. Create the engine once per app, client ID and folder. Request only `https://www.googleapis.com/auth/drive.file`. Enable the Drive API and authorize the page's exact origin on a Google OAuth Web client. Keep secrets out of the browser. Call `connect()` from a user gesture and handle `AuthRequiredError` with a reconnect button.
5. Flush pending edits before syncing. Pause writes during restore and refresh the UI afterwards. Use `sync()` for two-way reconciliation. Use `push()` for a manual backup. Read `(await engine.fetchManifest()).manifest.history` for restore options. Confirm before `pull(fileId)`, which replaces local data. A historical restore stays local until explicitly published.
6. Surface conflicts. Let users compare revisions, cancel, or download both ZIPs. Return `use-local` or `use-remote` only for a deliberate choice. On a concurrent write, reload history. Avoid automatic force pushes. Stop any `watch()` subscription on disconnect.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.1.1/drive-sync.min.js"
  integrity="sha384-Tk4pxl3E4u8+fZk8N0M8lk1j5jCXnowhcAPKLHvy3uw2RlBehKhC3VAvJcUoP4Pu"
  crossorigin="anonymous"></script>
```

```js
const engine = DriveSync.createDriveSync({
  appName, clientId, schema, adapter, maxBackups: 10,
  onStatusChange: renderStatus,
  onConflict: showConflictDialog,
})
```

## Adapter choices

- Use `createJsonAdapter({getState, setState})` for app-controlled state. Supply a full replacement setter.
- Use `createJsonStorageAdapter({key, initial})` for one JSON key. Use `createLocalStorageAdapter({keyPrefix, raw: true})` to preserve exact strings across a dedicated namespace.
- Use `createIndexedDBOpfsAdapter({dbName, storeNames, includeOpfs: true, opfsSubdir})` after the app has initialized its schema. Choose a dedicated media path. Restore removes files missing from the snapshot there. Only JSON-compatible values and keys round-trip. Use custom serialization for Date, Blob or binary keys.
- For custom storage, implement `exportState()` and `importState({data, files})`. Map relative paths to Uint8Array. Supply both `getMeta` and `setMeta` if localStorage is unsuitable.

## Verify

Use disposable data. Exercise first backup, duplicate skip, second-device pull, two divergent edits, cancelled conflict, historical restore, expired access, and corrupt ZIP rejection. Compare media bytes and untouched private keys. Distinguish simulated API tests from live user-authorized tests. Document the limits of whole-archive sync, the lack of end-to-end encryption, and the possibility of concurrent writers.
