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
<script src="https://drive-sync-protocol.vercel.app/v0.6.0/drive-sync.min.js"
  integrity="sha384-mwkVjXpuHjtVwBp8MZcdm7903nRAvfp395lHn+K4YA6Znd6X97v1CiKgpy8qq3dJ"
  crossorigin="anonymous"></script>
```

```js
const engine = DriveSync.createDriveSync({
  appName, clientId, schema, adapter, maxBackups: 10,
  onStatusChange: renderStatus,
  onConflict: showConflictDialog,
})
```

## Drop-in controls

- For an existing JSON key, add `<drive-sync app-name="Notes" storage-key="notes.v1"></drive-sync>` after the pinned script. For raw strings, use a dedicated `key-prefix` instead. Supply the public `client-id` attribute or let users enter it in the dialog.
- For a strict app schema or media, assign the engine to the element’s `.engine` property. Reload app state on `sync-complete`. Let the built-in dialog handle conflicts unless the app provides its own `onConflict` callback.
- In React, import `DriveSyncModal` from `drive-sync-protocol/react`. Pass a stable `engine`, `isOpen`, `onClose` and `onSyncComplete`. The root package has no React runtime dependency.
- Upgrade all clients before writing deduplicated media into a v1 folder. Set `deduplicateBlobs: false` to stay on v1. For v2 use `downloadSnapshot()` to get a complete ZIP. The stored media index depends on the manifest and the blobs folder.

## Adapter choices

- Use `createJsonAdapter({getState, setState})` for app-controlled state. Supply a full replacement setter.
- Use `createJsonStorageAdapter({key, initial})` for one JSON key. Use `createLocalStorageAdapter({keyPrefix, raw: true})` to preserve exact strings across a dedicated namespace.
- Use `createIndexedDBOpfsAdapter({dbName, storeNames, includeOpfs: true, opfsSubdir})` after the app has initialized its schema. Choose a dedicated media path. Restore removes files missing from the snapshot there. Only JSON-compatible values and keys round-trip. Use custom serialization for Date, Blob or binary keys.
- For custom storage, implement `exportState()` and `importState({data, files})`. Map relative paths to Uint8Array. Supply both `getMeta` and `setMeta` if localStorage is unsuitable.

## Verify

Use disposable data. Exercise first backup, duplicate skip, second-device pull, two divergent edits, cancelled conflict, historical restore, expired access, and corrupt ZIP rejection. Compare media bytes and untouched private keys. Distinguish simulated API tests from live user-authorized tests. Document the in-memory size limits and per-revision media retention, the lack of end-to-end encryption, and the possibility of concurrent writers.

For persistent OAuth, use the [broker or Supabase instructions](OAUTH-BACKEND.md). Never bundle the Google secret, encryption key or Supabase service role. Keep the user’s app data separate from auth storage.
