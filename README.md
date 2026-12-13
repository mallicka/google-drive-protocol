# Drive Sync Protocol

Save a local-first browser app to the user's Google Drive. Each backup is a standalone ZIP with JSON and optional binary files. A small manifest tracks the current snapshot and up to ten revisions by default. No app server is required.

**[Single HTML example](examples/index.html)** · [Wire format](PROTOCOL.md) · [Coding skill](SKILL.md) · [MIT license](LICENSE)

## Try it

Run `npm ci` and `npm run demo` with Node 22.9 or newer. Open [the local build](http://localhost:5173/) or [the pinned CDN demo](http://localhost:5173/cdn). The same example file works independently on any authorized HTTP localhost or HTTPS origin.

Write a note and click **Download ZIP** to try the archive without signing in. Connecting creates or finds the app folder and reads history. Click **Back up** to upload. To test a second device, open the same origin in another browser profile, connect with the same Google account and client, and choose **Restore**. Use a disposable note first.

### Google setup

1. In one Google Cloud project, enable the [Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com), configure the OAuth audience and add your test account if the app is in testing.
2. Create a [Web application OAuth client](https://console.cloud.google.com/auth/clients). Under Authorized JavaScript origins, add both `http://localhost` and `http://localhost:5173` for local tests, plus each production app origin. Register the page origin, including its port, without a path. The CDN host only serves JavaScript. Opening a page via `file://` will not work for OAuth.
3. Enter the public ID ending in `.apps.googleusercontent.com`. Keep all client secrets out of the page. The SDK loads [Google Identity Services](https://developers.google.com/identity/oauth2/web/guides/use-token-model) on demand, uses [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), and holds the token in memory. After expiration or a 401, ask the user to reconnect.

### Live smoke test

Optionally set `GOOGLE_CLIENT_ID` in a git-ignored `.env.local` before starting the demo. The server prefills this public ID in the local pages. The distributed examples contain no ID. Open [the live check](http://localhost:5173/live) and approve the Google prompt. It uses the pinned CDN release, creates a randomly named test folder, uploads two small samples, checks duplicate skipping and restores both versions in memory. The folder is left for inspection. Only stage names and pass or fail codes are sent to the local development server.

## Add to a single HTML page

The classic script exposes `window.DriveSync`. ZIP, validation, and the worker are bundled. Supply your own synchronous validator for the app data. This example synchronizes one key containing a JSON object with a single text field.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.1.1/drive-sync.min.js"
  integrity="sha384-Tk4pxl3E4u8+fZk8N0M8lk1j5jCXnowhcAPKLHvy3uw2RlBehKhC3VAvJcUoP4Pu"
  crossorigin="anonymous"></script>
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

The npm package is built locally. Run `npm pack`, then install the resulting file in your app with `npm install /path/to/drive-sync-protocol-0.1.1.tgz`. The ESM distribution includes type declarations. The following example uses an app-installed copy of Zod 4. Any compatible synchronous `parse` method works.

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

### Operations

| Method | What it does |
| --- | --- |
| `connect()` | Start authorization from a user action |
| `sync()` | Compare against the last successful local and remote hashes, then upload, restore, skip or ask for conflict resolution |
| `watch(onError)` | Sync now and on focus or reconnect to the network. Call the returned stop function on teardown. |
| `push()` | Back up local data, skipping identical snapshots and protecting a changed remote head |
| `push(true)` | Explicitly publish local data over the current head as a new revision. Reserve for confirmed overrides. |
| `fetchManifest()` | Find or create the folder and return manifest, folderId and manifestFileId |
| `downloadSnapshot(fileId?)` | Return a verified retained ZIP as a Blob without importing |
| `pull(fileId?)` | Replace local data with the latest or a selected retained snapshot. Confirm first. |
| `disconnect()` | Forget the in-memory token. Pass true to also request Google grant revocation. |

With no handler, conflicts throw `SyncConflictError` and leave both versions intact. Supply `onConflict({localRev, remoteManifest, downloadBoth})` to return `'abort'`, `'use-local'`, `'use-remote'` or `'download-both'`. The last choice requests two downloads and skips sync. Browsers may block multiple downloads. Use `await downloadBoth()` for two Blobs and custom save links. On a new device with different content, choose the desired copy explicitly. An old revision stays local until you choose to back it up.

Use `folderName` for a custom dedicated folder or `folderId` for one already accessible to the app, for example via Google Picker. A folder ID alone grants no permissions. The optional `getAccessToken` callback lets a host manage authentication and expiry itself.

### Limits and verification

- Every snapshot is a complete, unencrypted ZIP. Drive sharing settings apply. SHA-256 verifies integrity. There is no end-to-end encryption, automatic merge or incremental media upload.
- The in-memory ZIP limit is 256 MiB compressed and uncompressed, up to 10,000 entries. Memory use can exceed archive size. Large uploads use a Drive resumable session with one PUT. Interrupted sessions require a retry.
- The engine rechecks the manifest, uses a strong ETag when available and verifies the result. Cross-device writes are not atomic. Concurrent or interrupted writes can leave unreferenced archives. Review history on `ConcurrentWriteError`. Cleanup only trashes verified evicted files.
- Run `npm test` for mocked Google API flows, data integrity and adapter tests. With the demo server running, open [browser tests](http://localhost:5173/test) or [the CDN tests](http://localhost:5173/test-cdn) for real IndexedDB, OPFS, localStorage and worker checks with simulated Drive responses.
- To reuse the coding skill, copy [SKILL.md](SKILL.md) into a `drive-sync-protocol/` directory in your agent's skills folder.

### Release

`npm run build` emits ESM, declarations, the classic script, its SHA-384 integrity hash and a static Vercel directory under `cdn/`. Deploy only that directory to publish browser assets. Keep old version directories available on future deployments. Bump the version for any byte change, preserve prior pinned bundles and update the example and integrity values together. Public npm publication is separate.
