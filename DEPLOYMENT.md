# Deploy a Drive Sync app

Use one stable app origin per environment. A normal static deployment is enough for browser sign-in. Persistent sign-in adds a server component. All three modes send the user's snapshots directly to Google Drive.

**Encryption preview** — use the [local 0.8.0 package](ENCRYPTION.md) for encrypted backups. The 0.6.0 CDN does not support them. Test key recovery on the final relying-party origin before depending on passkeys. Broker secrets protect OAuth grants only. Back up sample data, activate a recovery code offline and recover in a fresh profile. Test a passphrase change and verify the same snapshot and attachment IDs. Keep a compatible client available for each wire format in use.

## Choose the deployment

| Mode | Public app needs | Server needs | Recommended when |
| --- | --- | --- | --- |
| Browser | Main SDK, Web client ID or user-entered ID | None | Static site or single HTML file. Users reconnect after reload or expiry. |
| Broker | Main SDK, Web client ID, `broker-url="/drive-auth"` or `createBrokerAuth` | Node 24+, durable SQLite volume, private settings, same-origin reverse proxy | One trusted app and persistent login in a browser profile |
| Supabase | Main SDK, Supabase add-on or subpath import, Web client ID, project ref or URL, publishable key, same-origin callback | Supabase Auth, migration, Edge Function and function secrets | Existing app users or an explicitly enabled anonymous browser session |

If the host already owns Google OAuth, supply `getAccessToken` instead of a session provider. Keep the client ID consistent and arrange reauthorization in the host. Never put a Google client secret, broker key or service role in client code, `VITE_*`, `NEXT_PUBLIC_*`, source maps, the public directory or a support conversation.

## Configure Google and the host

1. Pick the final app origin, including scheme and port. For example, `http://localhost:5176` and `https://notes.example.com` are two origins. A page path, a CDN host and a Supabase function URL are not app origins. Use HTTP only on loopback during development. A local HTML file needs a web server.
2. In [Google Cloud](https://console.cloud.google.com/) use one project across the app's collaborating devices. Enable the [Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com), configure the audience, support details and data access, and include both the owner and collaborators as test users when required. Start with `https://www.googleapis.com/auth/drive.file`.
3. Create or reuse a [Web application OAuth client](https://console.cloud.google.com/auth/clients). Add each exact **Authorized JavaScript origin**. Browser-only Drive auth needs no redirect URI. For persistent auth also register the exact **Authorized redirect URI** for each deployment, normally `https://notes.example.com/drive-auth/callback`. Keep existing unrelated callbacks. Use a separate broker configuration and credentials for each environment as appropriate.
4. Optional Picker requires the [Picker API](https://developers.google.com/workspace/drive/picker/guides/web-picker), a browser key restricted to that API and allowed referrers for the app and the Google Docs iframe. Use the same project's numeric project number. See [Picker and shared access](README.md#google-picker-and-optional-shared-access). Review restricted-scope requirements before enabling Drive-wide prompts.
5. Allow the SDK origin, Google identity scripts and frames, the Drive API and `worker-src 'self' blob:` under the app's CSP as needed. Picker also loads `https://apis.google.com/js/api.js` and a Google frame. Supabase needs connections to its project origin. Preserve app CSP protections. Test popups with `Cross-Origin-Opener-Policy: same-origin-allow-popups`. Avoid caching OAuth responses or callback pages in a service worker, proxy or CDN.

### Generate settings and inspect public assets

Set `SKILL_DIR` to the extracted skill, installed SDK or built checkout root. Run in the app workspace using Node 24+. No secrets or network are needed.

```sh
node "$SKILL_DIR/scripts/drive-check.mjs" --origin http://localhost:5176 --mode broker --picker
node "$SKILL_DIR/scripts/drive-check.mjs" --origin https://notes.example.com --mode browser --public-dir dist
node "$SKILL_DIR/scripts/drive-check.mjs" --origin https://notes.example.com --mode supabase --callback-path /drive-callback.html --public-dir dist
```

Choose the command matching the deployment. The checker prints the values for Google, flags malformed origins, known credential patterns and private file types, and compares standard Drive Sync CDN script tags to the pinned published hashes. It exits nonzero on findings without printing matched values. It cannot prove the absence of secrets, validate arbitrary bundled JavaScript or inspect live OAuth settings. Review the final public output yourself.

## Static HTML and Vite

Start with [the HTML snippet](README.md#add-to-a-single-html-page) or [the complete standalone example](examples/index.html). Put only the page and public assets in a dedicated directory. For a local static check run `python3 -m http.server 5173 --bind 127.0.0.1 --directory public` and visit the registered origin. Do not serve a checkout, skill directory or private env directory as the web root.

For a Vite app, supply public values through the app's environment. These variable names are examples, not automatic SDK configuration.

```dotenv
VITE_GOOGLE_CLIENT_ID=YOUR_WEB_CLIENT_ID.apps.googleusercontent.com
VITE_GOOGLE_PICKER_API_KEY=
VITE_DRIVE_BROKER_URL=
```

```ts
import { createBrokerAuth, createDriveSync } from "drive-sync-protocol"

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || ""
const endpoint = import.meta.env.VITE_DRIVE_BROKER_URL
const engine = createDriveSync({
  appName, clientId, adapter, schema,
  pickerApiKey: import.meta.env.VITE_GOOGLE_PICKER_API_KEY || undefined,
  session: endpoint ? createBrokerAuth({ clientId, endpoint }) : undefined,
  canAutoSync: () => !hasUnsavedEdits(),
})
```

Use the app's own initialized `adapter`, `schema` and edit guard. Supabase apps use [createSupabaseAuth](OAUTH-BACKEND.md#existing-signed-in-app) in place of the broker branch. For standalone HTML, plain markup does not read Vite or server environment variables. Set the public attributes explicitly or use the dialog.

Build using the app's package manager and existing build script. On a static host such as Vercel, set the **app** directory as the project root, run the app's build and publish its static output (typically `dist` for Vite). For plain HTML publish the directory containing `index.html` without a build. The SDK checkout's `cdn/` directory is for SDK releases only. Rebuild when public environment values change. Use a stable preview domain for OAuth checks before promotion.

### Node broker in production

Follow [self-hosting](OAUTH-BACKEND.md#self-host-with-node-and-sqlite). Set `VITE_DRIVE_BROKER_URL=/drive-auth` or the widget's `broker-url`. The broker listens on loopback. Run the app proxy and broker on the same host or network namespace. Use one durable writable database path outside public assets. A static function with an ephemeral filesystem cannot retain this SQLite database.

For example, put these locations inside an existing HTTPS nginx server on the broker host, before any app fallback. Configure rate limiting separately. Protect request logs at every layer, including upstream proxies.

```nginx
location = /drive-auth {
    proxy_pass http://127.0.0.1:5188;
    proxy_set_header Origin $http_origin;
    proxy_cache off;
}
location = /drive-auth/callback {
    access_log off;
    proxy_pass http://127.0.0.1:5188;
    proxy_cache off;
}
```

Verify `GET /drive-auth/callback` serves the small callback HTML with no-store, not the app shell. From the actual app origin, this optional browser-console check sends no credentials and prints only the status. An unauthenticated **401** from the broker is expected. A 403 suggests origin or header filtering. A 200 with HTML often indicates an SPA rewrite.

```js
fetch("/drive-auth", {
  method: "POST", credentials: "omit", redirect: "error",
  headers: { "Content-Type": "application/json", "X-Drive-Sync": "1" },
  body: JSON.stringify({ action: "status", scope: "file" })
}).then(response => console.log(response.status))
```

### Supabase deployment

Follow [Supabase setup](OAUTH-BACKEND.md#supabase-with-an-edge-function). Copy the migration and both function directories into the chosen project without replacing existing config or functions. Verify pending migrations before applying them. Publish the static callback on the app origin. For Vite a simple option is copying `broker/callback.html` to `public/drive-callback.html` and setting the function's `DRIVE_REDIRECT_URI` and Google registration to the same absolute URL. Confirm the deployed response is HTML with no caching. Never proxy the OAuth redirect to a different origin.

A real Supabase user can access the same broker grants from a second signed-in device. That device still has separate local data, preferences and folder selection. A fresh browser may need an explicit Connect and Restore. Anonymous mode loses access if the app session is cleared. Verify two Supabase users cannot read one another's connection, and that neither can read `drive_broker` directly. Do not weaken RLS to fix a rejected request.

## Acceptance tests

Use disposable local profiles and a test app name, account and folder. Keep a separate export before testing recovery. Avoid deleting or overwriting real user data. Inspect public artifacts and test the actual deployed URL after release.

| Exercise | Expected observation |
| --- | --- |
| Block the SDK or start offline | Existing editing, saving and reopening work. Drive is unavailable with a retry path. |
| Connect and back up twice without editing | One initial revision. The same ID and revision remain on the second check. |
| Edit a record while retaining an attachment | A second revision appears. Unchanged media reuses its blob in v2. |
| Restore in a clean second profile | Confirm the correct folder, then Restore. Compare record counts, out-of-line keys and attachment bytes. Excluded stores and unrelated preferences stay untouched. |
| Change both profiles independently | The next reconciliation offers a conflict. Cancel preserves both versions. Confirm both ZIP downloads if supported. |
| Restore an older revision | UI rehydrates, Drive head stays intact and the current auto schedule pauses. Resuming publication requires a decision. |
| Enable a five-minute schedule | No duplicate revision. Defer when editing, hidden or offline. A clean remote change imports on an eligible check. |
| Share the test folder with a Viewer, then an Editor | Viewer restores when permitted. Publishing is disabled or reports the sharer's missing write grant. Editor writes require a writable OAuth grant and manifest. Test a downgrade after connection too. |
| Simulate a missing head, blob, folder or manifest | Mark affected revisions, preserve usable history, pause unsafe writes and avoid fallback into another folder. Restore test files from Trash or use mocks. |
| Reload, expire and revoke consent | Browser-only login needs a user gesture. A valid persisted grant resumes the saved scope without a popup. Verify renewal after access-token expiry and a reconnect path after revocation. Disconnect removes the grant. |
| Switch Supabase accounts | No cached Google token crosses users. Check separation of local app data as well. |

### Troubleshooting

| Symptom | First checks |
| --- | --- |
| Blank library on another port or domain | Return to the original origin and profile. Export there or use a confirmed restore. Never upload the blank state by default. |
| `origin_mismatch`, `redirect_uri_mismatch`, access denied | Compare scheme, host, port, callback path and trailing slash. Confirm OAuth Web client, test users, Workspace policy and consented scopes. |
| Picker fails or a shared link returns 404 | Verify selected account, project number and key restrictions. Try Shared with me. Check the manifest, ZIP and blob access separately. Only offer expanded consent explicitly. |
| Read-only while signed in | Check OAuth mode plus folder and manifest capabilities. Ask the owner for Editor access when needed. A wider token cannot promote a Viewer. |
| Login succeeds but popup never returns | Check callback HTML, BroadcastChannel, origin, CSP, popup policy, service worker interception, blocked cookies and app fallback rewrites. Redact callback query strings. |
| Broker 401 or repeated consent | Verify session cookie or Supabase login, deployment origin, stable encryption key, offline grant, test-mode expiry and app clock. Reconnect after revocation. |
| Storage error or missing audio | Check DB initialization, store allowlist, JSON compatibility, relative paths, quota and recording flush. Verify an independent backup before repair. |
| Missing version, changed manifest or cleanup error | Refresh history before retrying. A cleanup warning can follow a successful backup. Never force-push or delete ambiguous files as a retry. |

## Rollback and handoff

Disable scheduled checks. Revert app code and pinned scripts together, keeping the same origin, app name and user data. Preserve the broker key, database and Supabase rows. Revert server code only to a compatible schema. A v1-only client cannot read a v2 library. Use a compatible reader or a verified portable export. Do not roll back by clearing storage, deleting Drive history or revoking unrelated grants.

Record the production URL, exact public origin and callback, auth mode, included/excluded data, retention, and the last verified revision. Distinguish tests with synthetic responses from real Google consent and real Drive writes. Hand over a short procedure for backup, second-device restore, sharing, conflict choices and sign-out.
