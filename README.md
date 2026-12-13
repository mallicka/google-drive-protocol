# Drive Sync Protocol

Save a local-first browser app to the user's Google Drive. A ZIP stores the application state. Media is shared by hash across revisions, and the manifest tracks the ten most recent versions by default. No app server is required.

**[Quickstart, launch video and downloads](https://mallicka.github.io/google-drive-protocol/)** · **[AI integration skill](SKILL.md)** · [HTML](examples/index.html) · [React](examples/react.tsx) · [IndexedDB + OPFS](examples/indexeddb.ts) · [Recipes](README2.md) · [Deploy](DEPLOYMENT.md) · [Wire format](PROTOCOL.md) · [MIT license](LICENSE)

## Encrypted backups · preview

[Try the encrypted demo](http://localhost:5173/encrypted) after starting the local server. [Encryption setup, key choices and recovery](ENCRYPTION.md) cover passphrases, PRF-capable passkeys, offline recovery codes and host-managed AES keys. Owners can replace an unlock method without rewriting snapshots or attachments. The 0.8.0 CDN and downloadable SDK both support encrypted backups. Enable encryption explicitly. Keep existing data in place and test a separate library with disposable data.

## Give the integration to a coding agent

Use the **complete skill folder** for a new project. It includes the SDK tarball, pinned browser builds, examples, setup guides, deployment checker, Node broker and Supabase function and migration. The browser bundle alone still works without an agent.

1. If you already have `drive-sync-protocol-skill-0.8.0.zip`, skip the build. From a source checkout with Node 24+ run `npm ci` and `npm run skill:pack` to create it.
2. Extract the ZIP into the assistant's skills directory. For Codex, for example, run `unzip -n drive-sync-protocol-skill-0.8.0.zip -d "${CODEX_HOME:-$HOME/.codex}/skills"` on a fresh install. Check that `drive-sync-protocol/SKILL.md` and the other files sit together. When upgrading, replace the complete previous folder after saving any customizations. Keep the folder outside the public site. For assistants without skill discovery, attach the extracted folder and point them to `SKILL.md`.
3. Open the target app in a new session and adapt this prompt.

> Use $drive-sync-protocol to add optional Google Drive sync to my app. Trace its save and restore paths, preserve offline editing and exclude private state. Use the existing UI framework. Add history, conflict handling and opt-in auto-sync. Test with disposable data and prepare deployment for my existing host. Tell me the exact Google settings and which checks used simulated responses.

Add “Use my existing signed-in Supabase client” for per-user persistent grants, “Use the Node broker behind my app origin” for same-browser persistence, or “Support shared folders with Picker and Viewer-safe restores” for collaboration. For a simple site the browser flow is enough.

The [deployment guide](DEPLOYMENT.md) includes an offline configuration checker, public build checks, host setup, smoke tests, troubleshooting and rollback. The code examples use the local tarball or the pinned CDN. No public npm release is assumed.

## Persistent sign-in (optional)

[Setup and examples](OAUTH-BACKEND.md) cover both options. Keep the standard browser flow for a static site without a backend.

- **Self-hosted** — run the included Node and SQLite server behind your site and add `broker-url="/drive-auth"` to the widget.
- **Supabase** — install the migration and Edge Function, then use the companion Supabase JS bundle. Supply an existing signed-in client for cross-device use or enable anonymous sign-in for a single browser. The browser needs the project ref, a publishable key and the Google Web client ID.

Both options keep Google refresh tokens encrypted on the server. Files move directly between the browser and Drive. The widget resumes the saved account and permission level on reload. Silent resume loads history. Automatic writes require an enabled schedule. An explicit **Reconnect and sync** also checks for changes.

## Try it

Run `npm ci` and `npm run demo` with Node 24 or newer. Open [the local build](http://localhost:5173/), [the pinned CDN demo](http://localhost:5173/cdn) or [the React demo](http://localhost:5173/react). The same example file works independently on any authorized HTTP localhost or HTTPS origin.

Write a note and click **Download ZIP** to try the archive without signing in. Connecting creates or finds the app folder and reads history. Click **Back up** to upload. To test a second device, open the same origin in another browser profile, connect with the same Google account and client, and choose **Restore**. Use a disposable note first.

### Google setup

1. In one Google Cloud project, enable the [Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com), configure the OAuth audience and add your test account if the app is in testing.
2. Create a [Web application OAuth client](https://console.cloud.google.com/auth/clients). Under Authorized JavaScript origins, add both `http://localhost` and `http://localhost:5173` for local tests, plus each production app origin. Register the page origin, including its port, without a path. The CDN host only serves JavaScript. Opening a page via `file://` will not work for OAuth.
3. Enter the public ID ending in `.apps.googleusercontent.com`. Keep all client secrets out of the page. In browser-only mode the SDK loads [Google Identity Services](https://developers.google.com/identity/oauth2/web/guides/use-token-model) on demand, uses [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), and holds the token in memory. After expiration or a 401, ask the user to reconnect.

### Shared folders

1. Have the owner make a backup, open the folder link in the widget and share that **My Drive folder** with a trusted collaborator through Google Drive. Share the complete folder, including its manifest, snapshots and media. Everyone with access may be able to read earlier versions.
2. Connect in the same app with the same Google Cloud project. Check the connected account. Under **Change folder**, choose **Choose a folder in Google Drive** if configured, or paste the link or ID and select **Open folder**. Check the folder link and access label. Choose **Restore** to adopt its contents. For testing, use a second browser profile with disposable local data.
3. **Use My Drive** switches back. Both targets use the same local library. The SDK remembers the linked destination for this app and client. A different last-synced folder with differing data requires a decision before publication. Keeping local publishes the entire local library. There is no record-level merge.

Google [folder sharing](https://developers.google.com/workspace/drive/api/guides/manage-sharing) and [per-file OAuth authorization](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) are separate. A link cannot grant the app access. Standard access uses `drive.file`. If the folder or its files are invisible to this app, linking can fail despite access in Drive. No automatic permission upgrade is attempted. Check both accounts, app test users and organization sharing policies. This feature targets individually shared My Drive folders. Organization-owned Shared Drives are outside this release.

The widget checks the linked folder, matching manifest, latest snapshot access and media directory when needed. Restoring verifies the requested files. Viewers can restore downloadable versions. Publishing requires permission to add children and update the manifest. Google can still restrict individual media, uploads or cleanup. Some old files owned by another user may remain after history rolls off.

### Google Picker and optional shared access

Enable the [Google Picker API](https://developers.google.com/workspace/drive/picker/guides/web-picker) in the OAuth project. Create a browser key restricted to the Picker API and to your app origins (e.g. `http://localhost:5173/*`) plus `https://docs.google.com/*` for the Picker iframe. This key is visible to browsers. Keep OAuth secrets out of frontend settings.

Set `picker-api-key` on a standalone element or supply `pickerApiKey` to `createDriveSync` for React and custom engines. In the examples, set `GOOGLE_PICKER_API_KEY` in the ignored `.env.local` and restart the demo. The numeric Cloud project number defaults to the prefix of the OAuth client ID. Override with `picker-app-id` or `pickerAppId` if needed. The SDK loads Google Picker on demand. Cancellation preserves the destination.

If Drive returns 404, confirm the exact connected account can open the folder in Drive. Pick it using **Shared with me**. Google can still limit access to the manifest or individual backup files. For deployments that need it, enable the optional consent buttons with `allowSharedDriveAccess: true` or the `allow-shared-drive-access` attribute. The SDK defaults this setting to off. A user must choose a separate Google prompt for Drive-wide reading (`drive.readonly`) or full read/write/delete access (`drive`). These are [restricted scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Review verification requirements and Workspace policies before deployment. The owner must still grant Drive sharing rights.

The SDK checks that the second grant belongs to the same account and uses it for the selected library. The widget saves the linked folder ID, name, Google permission ID when available and the selected permission level in browser storage. **Disconnect** clears memory and, with persistent OAuth, removes the server connection. **Reconnect and sync** requests the saved scope, checks the account and current sharing permissions, then immediately checks for changes. Google may prompt again. If the app is busy or offline, sync waits for a manual check. Conflicting changes require review. **Forget saved connection** removes this browser's destination preference. Switching to My Drive also clears that selection. External token providers manage their own grants.

Upgrading from 0.4.0 preserves the folder ID. Re-select an expanded permission once to save it. Google's browser flow provides no refresh token. For silent reconnect and automatic token renewal, use the [self-hosted broker or Supabase integration](OAUTH-BACKEND.md).

### Recover a damaged backup

**Refresh** checks retained ZIPs and referenced media against the current folder contents. An unavailable file can be missing, moved, trashed or inaccessible to the app. The widget marks affected versions and keeps working versions available. Refresh never rewrites history.

- If the latest version is unavailable, automatic sync pauses. Restore the original files in Drive Trash and refresh, or restore a working revision. An editor can choose **New backup** after checking the local library. This creates a new revision after rechecking the same missing head.
- If the linked folder or its manifest disappears, restore it in Drive or ask the owner to check sharing. The app keeps local data and does not redirect a failed sync to another folder.
- If an established personal folder disappears, you can explicitly create a new one from local data. This starts separate history. Previous sharing settings do not carry over.
- A viewer can restore accessible versions. Only a user with both an appropriate OAuth grant and write permission on the folder and manifest can publish.

### Scheduled sync

The HTML and React widgets offer **Auto-sync** with any whole number of minutes from 5 to 300. It defaults to off. Settings and the next check are stored per app, OAuth client and destination in this browser. A check can publish local edits or restore a clean remote update. Equal snapshots reuse the current revision. Conflicts and errors pause scheduled checks for manual review. Historical restores pause the current schedule until a manual sync or a return to the latest version.

Keep the component mounted. Checks wait while the tab is hidden, offline or busy. Closing the dialog is fine. The [Google browser token model](https://developers.google.com/identity/oauth2/web/guides/use-token-model) requires a user gesture to reconnect after expiry. An overdue check can run on reconnect. For long-lived sessions, the host can supply a token provider. Use `canAutoSync: () => !editing` to defer checks while editing. Listen for `sync-error` and `sync-complete` (action `auto`) outside the dialog. Checks still read and hash local data, including attached media.

### Live smoke test

Optionally set `GOOGLE_CLIENT_ID` in a git-ignored `.env.local` before starting the demo. The server prefills this public ID in the local pages. The distributed examples contain no ID. Open [the live check](http://localhost:5173/live) and approve the Google prompt. It uses the pinned CDN release, creates a randomly named test folder, uploads two small samples, checks duplicate skipping, verifies media reuse and restores both versions in memory. The folder is left for inspection. Only stage names and pass or fail codes are sent to the local development server.

This smoke test covers browser OAuth. Test persistent sign-in, cross-account sharing and deployment separately using the [acceptance tests](DEPLOYMENT.md#acceptance-tests).

## Add to a single HTML page

For a page that already saves JSON under `notes.v1`, add the script and one element. Change the app name and key to match your app. The button opens a dialog with connection settings, sync, backup, conflicts and a version history. Restores ask for confirmation.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.8.0/drive-sync.min.js"
  integrity="sha384-QXTt6Ule5HDwT9xThU7mSf7Lg3fu5Tuv19pPzugYkvf06yjefixzKBytHq8LgZYu"
  crossorigin="anonymous"></script>
<drive-sync app-name="MyNotes" storage-key="notes.v1"></drive-sync>
```

Omit `client-id` to let users supply their own public Web client ID in the dialog. The component remembers a custom ID on this device per app. To provide a default, add `client-id="YOUR_ID.apps.googleusercontent.com"`. Set attributes before first opening the dialog.

| Setting | Behavior |
| --- | --- |
| `app-name`, `client-id` | Stable library identity and public Google Web client. A persistent provider requires the matching ID. |
| `picker-api-key`, `picker-app-id` | Optional Picker browser key and numeric Google project number override. |
| `allow-shared-drive-access` | Offer separate, explicit Drive-wide consent prompts. Omit the attribute to disable. |
| `broker-url` | Same-origin broker endpoint, typically `/drive-auth`. |
| `supabase-project` or `supabase-url`, `supabase-key` | Alternative to a broker URL. Requires the Supabase add-on loaded first and the server setup. |
| `supabase-anonymous` | Opt into anonymous app login. For an existing signed-in Supabase client, assign an engine instead. |
| `storage-key` | One JSON key, with null for an absent value. The default accepts any JSON. |
| `key-prefix` | Alternative to storage-key. Mirrors all matching keys as exact strings. Choose a dedicated namespace. |
| `label`, `max-backups` | Change the trigger text or number of versions retained including the latest. |
| `no-trigger` | Hide the built-in button and call `showModal()` or `close()` yourself. |
| `.engine` | Assign an existing engine for strict schemas, IndexedDB, OPFS or custom adapters. This takes precedence over storage attributes. |

Presence enables boolean attributes, even if their value is the string `false`. With an assigned engine, pass storage, auth, Picker, consent and retention settings to the engine itself.

Listen for `sync-complete` to reload your app state after a sync or restore. The event detail contains `action` and either `manifest` or the restored `entry`. Other events are `sync-status`, `sync-error`, and `sync-close`. The element uses a shadow root. Customize the trigger with `drive-sync::part(trigger)` or set `--drive-sync-color`.

### React

Use the optional `drive-sync-protocol/react` entry with React 18 or later. Keep a stable engine instance in your app. The wrapper uses the same native dialog and styles. React is never included in the CDN script. See the [complete React example](examples/react.tsx).

```tsx
import { useState } from 'react'
import { DriveSyncModal } from 'drive-sync-protocol/react'
import type { DriveSyncEngine } from 'drive-sync-protocol'

export function BackupButton<T>({ engine, reload }: {
  engine: DriveSyncEngine<T>
  reload: () => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>Drive sync</button>
    <DriveSyncModal engine={engine} isOpen={open}
      onClose={() => setOpen(false)} onSyncComplete={reload} />
  </>
}
```

### Bring your own controls

The same script exposes `window.DriveSync`. To build your own controls, use the following instead of the element after loading the script.

```html
<button id="backup">Connect and sync</button>
<output id="result"></output>
<script>
  const engine = DriveSync.createDriveSync({
    appName: 'MyNotes',
    clientId: 'YOUR_WEB_CLIENT_ID.apps.googleusercontent.com',
    adapter: DriveSync.createJsonStorageAdapter({
      key: 'notes.v1', initial: { text: '' }
    }),
    schema: {
      parse(value) {
        if (!value || typeof value.text !== 'string' || Object.keys(value).length !== 1)
          throw new Error('Invalid note')
        return value
      }
    }
  })
  document.querySelector('#backup').onclick = async () => {
    const output = document.querySelector('#result')
    try {
      await engine.connect()
      const manifest = await engine.sync()
      output.textContent = 'Synced revision ' + manifest.rev
      // Refresh your UI from notes.v1 after a pull.
    } catch (error) {
      output.textContent = error.message
    }
  }
</script>
```

This minimal example stops on conflicts. The [full standalone page](examples/index.html) includes local editing, conflict choices, ZIP export and history. Self-host `dist/drive-sync.min.js` if preferred. For strict CSP, allow the script origin, Google's identity script and frames, connections to `https://www.googleapis.com`, and `worker-src 'self' blob:`. Set `useWorker: false` for main-thread processing if blob workers are blocked. Use [Google’s recommended popup policy](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid), `Cross-Origin-Opener-Policy: same-origin-allow-popups`. Call `DriveSync.loadGoogleIdentity()` before enabling Connect if a browser blocks popups after loading GIS.

## TypeScript package

The npm package is built locally. Run `npm pack` in the checkout or use the packaged tarball. Copy it to the app’s `vendor/` directory and run `npm install ./vendor/drive-sync-protocol-0.8.0.tgz`. Include that file in the CI build context. The ESM distribution includes type declarations. The following example uses an app-installed copy of Zod 4. Any compatible synchronous `parse` method works.

```ts
import { createDriveSync, createIndexedDBOpfsAdapter } from 'drive-sync-protocol'
import { z } from 'zod'

const schema = z.strictObject({
  decks: z.array(z.looseObject({ id: z.string() })),
  cards: z.array(z.looseObject({ id: z.string() })),
})

export function makeKardexSync(clientId: string) {
  return createDriveSync({
    appName: 'Kardex', clientId, schema,
    adapter: createIndexedDBOpfsAdapter<z.infer<typeof schema>>({
      dbName: 'kardex', storeNames: ['decks', 'cards'],
      includeOpfs: true, opfsSubdir: 'media',
    }),
    maxBackups: 10,
    onStatusChange: status => console.info(status),
    onCleanupError: (error, fileId) => console.warn(fileId, error),
  })
}
```

Adjust the example to your app's actual store names, schema and dedicated media folder. Initialize the database before syncing. The SDK never creates or migrates an application schema.

### Choose an adapter

| Storage | Factory | Restore behavior |
| --- | --- | --- |
| App state or plain JSON | `createJsonAdapter({getState, setState})` | Passes the full replacement value to the setter |
| One JSON key | `createJsonStorageAdapter({key, initial})` | Writes JSON for that key only |
| Namespaced localStorage | `createLocalStorageAdapter({keyPrefix: 'app:', raw: true})` | Mirrors only matching keys and preserves exact strings. Omit raw for parsed values with plain text fallback. Quoting and whitespace may change in parsed mode. |
| IndexedDB and optional OPFS | `createIndexedDBOpfsAdapter({dbName, storeNames, includeOpfs, opfsSubdir})` | Replaces the selected stores in a transaction and mirrors the dedicated media folder, removing obsolete files |
| Custom | Implement `StorageAdapter<T>` | Export and import `{ data, files?: Record<string, Uint8Array> }`. Optional paired getMeta/setMeta hooks replace localStorage metadata. |

Use JSON-compatible values and keys only. Encode Date, Blob, binary keys and other structured-clone types explicitly. Keep tokens, private preferences and sync metadata outside the selected data. Omitted storeNames includes every store. OPFS is opt-in and defaults to the media subdirectory. IndexedDB and OPFS cannot commit atomically together. The adapter attempts to restore previous media on failure. Pause edits during imports and keep a separate backup before migrations.

### Deduplicated backups

The SDK reads 1.0 and 2.0 manifests. A new folder stays on 1.0 for JSON alone. By default, the first commit with media upgrades the folder to 2.0. Update all devices before that commit. Older SDKs cannot read the new manifest. To keep all files inline in a new or existing 1.0 folder, choose `deduplicateBlobs: false`. This setting does not downgrade a 2.0 folder.

For media backups the worker hashes each file. The SDK checks available files in the Drive `blobs` folder, uploads one copy of each missing hash, and records the mapping for each revision. A restore reuses matching local content and verifies downloaded files. `downloadSnapshot()` assembles a standalone ZIP including the media. Copying only the ZIP from the Drive folder will omit external files.

The OPFS adapter transfers fresh buffers to workers. Custom adapters should keep the default copy behavior unless each export hands over fresh disposable buffers via `transferFiles: true`. For direct worker access, `new ArchiveWorkerClient()` exposes `hashFiles(files)`, `pack(dataJson, files)`, `unpack(zipBytes, zipChecksum)` and `terminate()`.

### Operations

| Method | What it does |
| --- | --- |
| `setClientId(id)` | Switch browser-only client while idle. Host auth and persistent providers manage their own client IDs. |
| `isAuthenticated()` | Check local auth state. A server grant or folder permission may have expired since the last request. |
| `subscribe(listener)` | Observe status including hashing, uploading and downloading. Returns an unsubscribe function |
| `connect()` | Start authorization from a user action. Use `connect(false)` to resume a persistent session without a popup. |
| `sync()` | Compare against the last successful local and remote hashes, then upload, restore, skip or ask for conflict resolution |
| `selectFolder(linkOrId?)` | Validate a linked AppSync folder and load its history. Omit the argument for My Drive. A host-provided `folderId` locks the destination. |
| `reconnectFolder(id, access, accountId, interactive?)` | Verify a saved expanded grant. Pass false for silent persistent resume. Only the widget’s interactive reconnect also requests sync. |
| `repairLatest(folderId, fileId)` | After user confirmation, back up local data only if the same unavailable revision still heads the folder. |
| `replaceMissingPersonalFolder()` | After user confirmation, start new personal history if the known personal folder is still absent. |
| `pickFolder(signal?)` | Open the configured Google Picker and return an ID or null. Pass the ID to selectFolder after selection. |
| `authorizeFolder(linkOrId, "read" \| "write")` | Explicitly request expanded access from a user action. Requires the optional consent setting. |
| `syncScheduled(folderId)` | Check a connected destination without invoking conflict callbacks. The widget handles scheduling. |
| `watch(onError)` | Sync now and on focus or reconnect to the network. Call the returned stop function on teardown. |
| `push()` | Back up local data, skipping identical snapshots and protecting a changed remote head |
| `push(true)` | Explicitly publish local data over the current head as a new revision. Reserve for confirmed overrides. |
| `fetchManifest()` | Return folder information, the manifest, writeError when read-only and unavailable reasons indexed by snapshot ID. The first personal connection can create a folder. |
| `downloadSnapshot(fileId?)` | Return a verified retained ZIP as a Blob without importing |
| `pull(fileId?)` | Replace local data with the latest or a selected retained snapshot. Confirm first. |
| `await disconnect()` | Clear the local token and remove broker credentials. Pass true to also request Google grant revocation. |

The engine exposes `persistent`, `accountId`, `accountEmail`, `selectedFolderId`, `sharedAccess`, `hasPicker`, `canAutoSync` and `status`. The saved preference and the live authorization are distinct. See [auth lifecycle](OAUTH-BACKEND.md#lifecycle-and-limits) for provider-specific sign-out.

With no handler, conflicts throw `SyncConflictError` and leave both versions intact. Supply `onConflict({localRev, remoteManifest, downloadBoth})` to return `'abort'`, `'use-local'`, `'use-remote'` or `'download-both'`. The last choice requests two downloads and skips sync. Browsers may block multiple downloads. Use `await downloadBoth()` for two Blobs and custom save links. On a new device with different content, choose the desired copy explicitly. An old revision stays local until you choose to back it up.

Use `folderName` for a custom dedicated folder or `folderId` for one already accessible to the app, for example via Google Picker. A folder ID alone grants no permissions. The optional `getAccessToken` callback lets a host manage authentication and expiry itself.

### Limits and verification

- By default snapshots and media are unencrypted. The [optional preview](ENCRYPTION.md) protects Drive contents while leaving local app data unchanged. Drive sharing settings apply. SHA-256 verifies integrity. Conflicting edits require a decision.
- The in-memory ZIP limit is 256 MiB compressed and uncompressed, up to 10,000 entries. External media is limited to 9,998 paths, 256 MiB per file, 1 GiB in aggregate, and a 16 MiB manifest. Standalone ZIP downloads still have the 256 MiB ZIP limit. Memory use can exceed archive size. Large uploads use a Drive resumable session with one PUT. Interrupted sessions require a retry.
- The engine rechecks the manifest, uses a strong ETag when available and verifies the result. Cross-device writes are not atomic. Concurrent or interrupted writes can leave unreferenced archives. Review history on `ConcurrentWriteError`. Cleanup only trashes verified evicted files.
- Run `npm test` for mocked Google API flows, data integrity and adapter tests. With the demo server running, open [browser tests](http://localhost:5173/test), [component tests](http://localhost:5173/components) or [the CDN tests](http://localhost:5173/test-cdn) for real IndexedDB, OPFS, localStorage and worker checks with simulated Drive responses.
- Run `npm run skill:pack` to refresh the portable skill and package. See [installation](#give-the-integration-to-a-coding-agent).

### Release

`npm run build` emits ESM, declarations, the main and optional Supabase browser bundles, the main script’s SHA-384 integrity hash and, only when the published version in `package.json` matches the build, a static Vercel directory under `cdn/`. Keep `driveSyncCDN` version and integrity hashes pinned to the public release during previews. Deploy only that directory to publish browser assets. Keep old version directories available on future deployments. Bump the version for any byte change, preserve prior pinned bundles and update the example and integrity values together. Public npm publication is separate.


### Landing page and video

The [GitHub Pages site](https://mallicka.github.io/google-drive-protocol/) publishes through the Pages workflow on pushes to `master`. Run `npm run skill:pack` followed by `node scripts/site.mjs` to assemble `public-site/` locally. Serve that folder alone. The workflow checks the SDK against the CDN integrity hashes. For a release, update the pinned version, hashes, examples and download names together.

The [42-second walkthrough](https://mallicka.github.io/google-drive-protocol/drive-sync.mp4) uses the Kardex sample deck with simulated Google responses. See the [HyperFrames source](https://github.com/mallicka/google-drive-protocol/tree/master/launch) for the editable project. The browser demo uses recorded states of the real widget.
