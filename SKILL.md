---
name: drive-sync-protocol
description: Integrate, deploy or troubleshoot Drive Sync Protocol in a local-first browser app. Use for user-owned Google Drive backups, shared AppSync folders, auto-sync, snapshot recovery or encrypted backups or persistent Drive OAuth in HTML, React, localStorage, IndexedDB and OPFS apps.
---

# Drive Sync Protocol · v0.8.0

Keep the app usable offline. Sync one explicitly scoped local dataset to a versioned Google Drive folder. This is whole-library reconciliation. A shared folder can distribute an entire library, including retained history. It does not merge individual records.

Resolve links and helper paths relative to this skill. Edit the target app in its own workspace. The portable distribution includes the matching SDK tarball and backend sources. If given only this file, the CDN snippet below works for browser auth. Obtain the matching package or [source checkout](https://github.com/mallicka/google-drive-protocol) before attempting persistent auth or package imports. Check its version.

## Encryption decision

If the user asks for privacy, passkeys or encrypted backups, read [encryption and recovery](ENCRYPTION.md) first. Use the downloadable 0.8.0 SDK or self-host its browser script. The pinned public 0.6.0 scripts below do **not** support backup encryption. Never let a missing key, unavailable extension or older SDK silently select plaintext. Use `<drive-sync-encrypted>` or `encryption: "required"` and verify `engine.encrypted` before connecting. Keep secrets out of markup and persistent app data. For new encrypted libraries, offer **Manage backup keys** after the first backup. Confirm an offline recovery code before activation. Never ask users to send a code, phrase or PRF result to an assistant. For custom UI use the [key management API](ENCRYPTION.md#manage-unlock-methods). Test a fresh session with only the code and Drive access, replace the phrase, then restore an older revision with its attachments. Verify that key changes leave the history and object IDs intact. Test wrong-key rejection and lock with disposable records. Preserve 0.7 libraries in their original format. Key replacement cannot revoke previously copied keys and manifests. Keep plaintext exports separate. Do not present this preview as audited protection for regulated data.

## 1. Discover the real persistence boundary

- Trace startup, saves, debounced edits, migrations, import/export, logout and UI hydration. Identify the framework, build/deploy commands, dev port, canonical host, origin, CSP and existing auth. Inspect the names of configured settings without printing secret values.
- Map the exact user-owned keys, object stores, key paths, media references and OPFS subtree. Check for out-of-line keys, unsaved uploads and non-JSON types. Exclude secrets, auth state, caches, drafts unless requested, and all `__drive_sync__:` records. Use separate local datasets for different app users. Never back up an entire origin indiscriminately.
- Preserve existing app name, client ID, folder naming, data format and sync metadata across upgrades. A different origin, even another localhost port, has separate storage. Plan an explicit export/import or confirmed Drive restore when moving sites. Never treat a fresh origin as evidence that the original library is empty.
- Infer routine choices from the app. Ask only about genuinely ambiguous data ownership, missing public configuration or the deployment target when needed. Continue local work with unconfigured login disabled or the browser widget's client settings. Leave secret entry in a private environment or provider console.

## 2. Choose one UI and one auth path

| Need | Implementation |
| --- | --- |
| Existing JSON key or dedicated namespace | Use the HTML snippet below. The simple widget accepts any JSON for a single key. |
| Typed state, IndexedDB, media or custom UI | Supply an engine. See [adapter recipes](README2.md) and [IndexedDB + OPFS example](examples/indexeddb.ts). |
| React 18+ | Import `DriveSyncModal` from `drive-sync-protocol/react`. Keep it mounted with one stable client-side engine. See [React example](examples/react.tsx). |
| Static hosting, no backend | Default Google browser flow. Reconnect by click after reload or expiry. |
| Persistent login on one browser | [Node + SQLite](OAUTH-BACKEND.md#self-host-with-node-and-sqlite) behind the app's same-origin proxy. |
| Existing Supabase users or optional anonymous sign-in | [Supabase JS + Edge Function](OAUTH-BACKEND.md#supabase-with-an-edge-function). Use the existing signed-in client for multiple devices. |
| Host already supplies Google access tokens | Use `getAccessToken` alone. The host owns renewal, sign-out and consent. SDK expanded-grant controls are disabled. |

For a bundler copy the included `drive-sync-protocol-0.8.0.tgz` into the **app's** versioned `vendor/` directory, then install `npm install ./vendor/drive-sync-protocol-0.8.0.tgz` or the project equivalent. Keep the tarball and lockfile available to CI. In a source checkout use `npm ci` then `npm pack` to generate it. Avoid relying on a public registry release or an absolute path into the agent's home.

For a single HTML file use this exact script and adapt the key and app name. Omit `client-id` only for browser auth if users will supply their own ID. To mirror raw strings, replace `storage-key` with `key-prefix="notes:"`. Never use both.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.6.0/drive-sync.min.js"
  integrity="sha384-mwkVjXpuHjtVwBp8MZcdm7903nRAvfp395lHn+K4YA6Znd6X97v1CiKgpy8qq3dJ"
  crossorigin="anonymous"></script>
<drive-sync id="drive" app-name="Notes" storage-key="notes.v1"></drive-sync>
```

Keep the app's startup independent of the CDN. If the global is missing, show a retryable Drive-unavailable state and keep editing local. See [standalone app](examples/index.html). With a supplied engine, configure storage, auth, sharing and retention on the engine. Element attributes do not reconfigure an assigned engine.

## 3. Implement safe reads, writes and restores

1. Initialize the app's database and load its current user before mounting persistent controls. Choose `createJsonAdapter` for app-owned state, `createJsonStorageAdapter` for one JSON key, `createLocalStorageAdapter` with `raw: true` for literal strings, or `createIndexedDBOpfsAdapter` with explicit `storeNames` and an optional dedicated `opfsSubdir`. Custom adapters export and replace `{ data, files?, keys? }`. Preserve out-of-line keys and use relative paths mapped to Uint8Array. Never transfer buffers still owned by the app.
2. Validate the complete incoming **and outgoing** data with synchronous `schema.parse(unknown)`. Reject unknown incompatible versions and lossy transformations. Validate references to media in the adapter. Restore replaces selected stores and removes absent files in the selected directory. IndexedDB and OPFS cannot commit atomically. Keep an independent export before migration.
3. Bind `widget.engine = DriveSync.createDriveSync({ appName, clientId, adapter, schema, canAutoSync: () => !editing })` using the app's real editing and pending-save guards. Flush before manual operations and block competing writes through import and rehydration. Handle `sync-complete` by re-reading saved data and refreshing derived views, object URLs and selection. Avoid saving stale UI state back over a restore. Expose `sync-status` and `sync-error` even with the modal closed. React uses `onSyncComplete` and `onError`.
4. Use the widget's confirmation and conflict dialogs unless implementing equivalents. For custom controls, `connect()` runs from a click. `fetchManifest()` loads history and may create a personal folder. `sync()` reconciles in both directions. `push()` is manual backup. Confirm `pull(entry.fileId)` before replacing local state. A historical restore stays local until deliberately published. For a complete v2 ZIP use `downloadSnapshot(fileId)`. A raw Drive ZIP can reference external media.
5. On divergent versions, default to cancel or offer both downloads, local publication and remote replacement as permitted. A custom `onConflict` takes precedence over the built-in dialog. Neither `abort` nor `download-both` means data changed. Never resolve by automatic `push(true)`. Refresh history after a concurrent write. See [operations](README.md#operations) and [wire format](PROTOCOL.md) for limits, checksums, retention and migration.

## 4. Add requested collaboration and scheduling

- Start with `drive.file`. For a shared **My Drive** library, the owner makes a backup and shares the entire folder. The collaborator connects with the same Google project, selects the folder through Picker or pastes its URL, checks the account and destination, then confirms Restore. Shared Drives owned by organizations are outside this version.
- Configure the Picker API and restricted browser key via `pickerApiKey` or `picker-api-key`. If a shared link returns 404, verify account, folder and child-file access. Picker access to a folder may leave children inaccessible. Offer `allowSharedDriveAccess: true` or `allow-shared-drive-access` only for explicit Drive-wide consent. Align server `DRIVE_SCOPES` with allowed modes. Read-only and full Drive grants extend across Drive. Neither overrides a Viewer role.
- Keep the selected folder and grant level on reconnect. Never redirect a missing shared folder to personal Drive. Show Viewer errors, retain usable older history when snapshots disappear and pause on a missing head. See [recovery](README.md#recover-a-damaged-backup).
- Leave auto-sync opt-in. The mounted widget schedules 5–300 minute checks per destination and skips identical snapshots. It can automatically import remote changes. Defer during edits, study or recording. Keep the tab visible and online. A broker cannot access a closed tab's local files. Do not layer a second timer or `watch()` over the widget. Stop custom watchers on teardown.

## 5. Configure, deploy and prove the result

Use the [deployment checklist and diagnostics](DEPLOYMENT.md) for Google setup, hosting, callback verification and rollback. Enable Drive API, use a Google Web OAuth client and register the **app** origin, including port. Browser-only auth needs no callback. Persistent modes require the exact registered callback, offline consent, server secret and stable encryption key. Supabase also needs the public project ref or URL, publishable key, migration and Edge Function. Keep privileged settings out of browser env, logs, snapshots and git.

Run the bundled offline checker with the actual origin and mode from the app workspace. Point `--public-dir` only at the built public web directory. Omit it before building.

```sh
node "$SKILL_DIR/scripts/drive-check.mjs" --origin http://localhost:5173 --mode browser --public-dir dist
```

- Use the app's normal test/build commands. Test offline startup, save, backup, unchanged check, second revision, clean pull, historical restore, conflict cancellation and preservation of excluded data in disposable profiles. Compare media bytes. Exercise enabled grant, role, recovery and expiry paths. See [acceptance tests](DEPLOYMENT.md#acceptance-tests).
- Deploy only within the requested scope. Verify the production origin, routes, cache headers, OAuth and UI on the actual host when authorized. Leave an explicit blocked step for any human consent, unavailable secret or missing deployment access. Do not claim mock tests prove live authorization.
- Report what syncs and what stays private, app URL, public configuration still needed, tested paths, remaining risks and rollback steps. Include a short user guide for connecting, sharing, history, restoring, scheduling and disconnecting as applicable. Never include credentials or callback query strings.
