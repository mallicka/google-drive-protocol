# Persistent Google Drive connections

Choose one backend per app. Both support the HTML widget, custom adapters, React, shared-folder grants and existing auto-sync settings. The default SDK still works without a server.

| Mode | Who owns the connection | What survives a reload |
| --- | --- | --- |
| Standard Google browser flow | Current page | Folder and schedule preferences only |
| Node + SQLite | Browser with an HttpOnly session cookie | Drive grants on the same browser |
| Supabase + Edge Function | Verified Supabase user ID | Drive grants anywhere that user signs in. Folder selection stays local. |

**Why two public IDs are insufficient.** Supabase JS needs a [publishable key](https://supabase.com/docs/guides/api/api-keys) in addition to a project URL or reference. Supabase refreshes its app session and [leaves provider token renewal to the application](https://supabase.com/docs/guides/auth/social-login#provider-tokens). The Edge Function handles a separate Google [offline authorization code flow](https://developers.google.com/identity/protocols/oauth2/web-server). A Supabase Google login provider is optional. Google refresh tokens never enter the page.

The broker protects OAuth credentials. [Backup encryption](ENCRYPTION.md) uses a separate local key and requires an unlock after reload. For encrypted apps self-host the 0.8.0 scripts in place of the published 0.6.0 examples here.

## Common setup

Start with the [deployment checklist](DEPLOYMENT.md). From a skill ZIP, the paths below are relative to the extracted `drive-sync-protocol` folder. Copy server files into a private, durable application directory before configuring secrets. A skill update must never replace a server’s database or credentials.

1. Enable the Drive API. Create a Google [Web application OAuth client](https://console.cloud.google.com/auth/clients). Add your app origin to Authorized JavaScript origins and the exact callback URL to **Authorized redirect URIs**. For Kardex these are `http://localhost:5176` and `http://localhost:5176/drive-auth/callback`. Use HTTPS in production.
2. Start with the settings in [broker/.env.example](broker/.env.example). Generate a private 32-byte key once with `openssl rand -hex 32`. Store it in `DRIVE_KEY` and keep it stable across restarts. Supply `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `DRIVE_ORIGIN` without a trailing slash. Keep server settings outside the web root, source control, browser build and logs. Use separate keys for separate installations.
3. Set `DRIVE_SCOPES=file` for normal use. To offer expanded shared-folder grants, set `file,read` or `file,read,write` and enable `allowSharedDriveAccess: true` or the `allow-shared-drive-access` attribute. Each scope needs consent. Read and write are [restricted Drive-wide scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). A viewer still cannot publish. Google may require verification.
4. Permit popups and the app's callback. Use `Cross-Origin-Opener-Policy: same-origin-allow-popups`. The app and callback must share the exact origin and support BroadcastChannel. Avoid logging callback queries or authorization headers.

## Self-host with Node and SQLite

Use Node 24 or newer. The broker imports `supabase/functions/_shared/broker.mjs` by relative path. Keep that directory layout along with `broker/server.mjs` and `broker/callback.html`. No Supabase account or JS dependencies are needed for SQLite. From a private checkout or extracted package, copy the template only for a new installation.

```sh
cp -n broker/.env.example broker/.env
chmod 600 broker/.env
# Fill in the server values above before starting.
node --env-file=broker/.env broker/server.mjs
```

The checkout also provides `npm run broker`. The server listens on `127.0.0.1:5188` by default. Set `PORT` to change it. Use durable storage for `DRIVE_DB` (default `broker/drive.sqlite`). Back up the database and encryption key separately. For an installed package, run `node --env-file=/private/path/drive.env node_modules/drive-sync-protocol/broker/server.mjs` with an explicit durable database path.

Proxy both `POST /drive-auth` and `GET /drive-auth/callback` from the app origin. Preserve Origin, Cookie and Set-Cookie. Disable caching and apply request rate limits. Example Vite setting

```js
server: {
  proxy: { "/drive-auth": { target: "http://127.0.0.1:5188", changeOrigin: false } }
}
```

A single HTML page can use the main bundle alone.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.6.0/drive-sync.min.js"
  integrity="sha384-mwkVjXpuHjtVwBp8MZcdm7903nRAvfp395lHn+K4YA6Znd6X97v1CiKgpy8qq3dJ" crossorigin="anonymous"></script>
<drive-sync app-name="Notes" storage-key="notes"
  client-id="YOUR_WEB_CLIENT_ID.apps.googleusercontent.com"
  broker-url="/drive-auth"></drive-sync>
```

For a custom adapter, pass `session: DriveSync.createBrokerAuth({ clientId })` to `createDriveSync`. The default endpoint is `/drive-auth`. This server uses one browser session on a dedicated app origin. It has no knowledge of your own login system. Disconnect before switching app users on a shared browser, or use the Supabase integration for user-level isolation.

## Supabase with an Edge Function

Copy [the migration](supabase/migrations/20261213000000_drive_broker.sql), [drive-broker](supabase/functions/drive-broker) and [the shared implementation](supabase/functions/_shared) into your Supabase project. Use the matching CLI project. Review pending migrations before pushing. The table has RLS, no client grants and a foreign key to the Auth user. Schedule periodic cleanup of expired rows with `delete from public.drive_broker where expires_at <= now()` using a privileged maintenance job. Expired rows cannot be reused.

Host [callback.html](broker/callback.html) on the **app origin** at `/drive-auth/callback` with HTML content type and no caching. A static host can serve it at `/drive-callback.html` instead. In that case set `DRIVE_REDIRECT_URI` in the function and register the same absolute URL in Google. Keep the callback free of analytics and other scripts. Allow its inline script via your CSP or move it to a same-origin script.

Set the five common server settings in a private env file for the Edge Function. The runtime supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Never include those privileged credentials in a browser bundle.

```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
supabase secrets set --env-file /private/path/drive-function.env
supabase functions deploy drive-broker --no-verify-jwt
```

The function checks the exact origin and verifies the bearer token with Supabase Auth at `/auth/v1/user` on every operation. It derives the owner from that response. The CLI flag disables the gateway's legacy JWT check. Do not remove the verification inside the function. This schema supports one app origin and Google client per project.

### Existing signed-in app

Pass your existing Supabase JS client. This is the recommended mode for cross-device use. Create the engine once for the signed-in user, and tear it down on logout or account changes. Use separate local app storage per user. A Supabase login does not isolate IndexedDB or OPFS for you.

```ts
import { createDriveSync } from "drive-sync-protocol";
import { createSupabaseAuth } from "drive-sync-protocol/supabase";

const session = createSupabaseAuth({
  clientId, // public Google Web client ID
  projectId: "YOUR_PROJECT_REF",
  publishableKey: "sb_publishable_...",
  client: supabase,
});
const engine = createDriveSync({ appName: "Notes", clientId, adapter, schema, session });
// Use the same engine with DriveSyncModal or a custom element.
```

Use `await engine.disconnect(false, true)` to clear just the running engine on app logout, then unmount it and sign out of Supabase. Use `await engine.disconnect()` while still signed in to remove all broker grants for that user across devices. Disconnect does not sign the user out of Supabase.

### Single HTML app

Enable [anonymous sign-ins](https://supabase.com/docs/guides/auth/auth-anonymous) only if appropriate. Review existing RLS policies first. Anonymous users have the authenticated role. Apply abuse controls and rate limits. A cleared browser profile loses access to that anonymous account. Use a regular sign-in for recoverable or cross-device accounts.

Load the add-on first so it is ready when the custom element upgrades. It bundles Supabase JS and creates a persistent client. For local testing replace `supabase-project` with `supabase-url="http://127.0.0.1:57421"`.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.6.0/drive-sync-supabase.min.js"
  integrity="sha384-zFaDdi3xjENQgbPB+QTLvUyWvbioi/m5hvPyYUCZvp5zqn3jhJICr5nSD50LgnP8" crossorigin="anonymous"></script>
<script src="https://drive-sync-protocol.vercel.app/v0.6.0/drive-sync.min.js"
  integrity="sha384-mwkVjXpuHjtVwBp8MZcdm7903nRAvfp395lHn+K4YA6Znd6X97v1CiKgpy8qq3dJ" crossorigin="anonymous"></script>
<drive-sync app-name="Notes" storage-key="notes"
  client-id="YOUR_WEB_CLIENT_ID.apps.googleusercontent.com"
  supabase-project="YOUR_PROJECT_REF" supabase-key="sb_publishable_..."
  supabase-anonymous></drive-sync>
```

For vanilla JS use `DriveSyncSupabase.createSupabaseAuth({ projectId, publishableKey, clientId, anonymous: true })`. Use a publishable or legacy anon key only. Never paste a service role key or Google secret into the app. Keep auth keys outside the data you back up.

## Lifecycle and limits

- The first connection requires a click and Google consent. One-time state and a PKCE verifier expire after ten minutes. The broker checks the Google Drive account and scope. It stores credentials encrypted with AES-GCM and coalesces concurrent refreshes. An expired or revoked grant requires a new connection. A Google app in external Testing generally has a [seven-day refresh token lifetime](https://developers.google.com/identity/protocols/oauth2#expiration) for Drive.
- Server records expire 30 days after being saved or refreshed. The Node cookie lasts 30 days from authorization. HTTPS cookies are Secure, HttpOnly and SameSite=Lax. Supabase has its own app-session lifetime. Keep the hosted app origin trusted. Any script on the page can use short-lived bearer tokens. This broker does not enforce a folder boundary on Drive-wide tokens.
- The widget remembers the account, folder, permission and schedule locally. On reload it reads the saved destination without a popup. A missing grant stops the operation. Auto-sync still requires an open, eligible page and an enabled schedule. Files travel directly between the page and Drive. The broker cannot read closed-tab IndexedDB or OPFS.
- Without a widget use `await engine.connect(false)` for silent standard access, or `await engine.reconnectFolder(id, "read", accountId, false)` for an existing read grant. Handle `AuthRequiredError` by offering a user-initiated connect. Never silently upgrade permissions or switch destinations.
- **Disconnect** deletes broker credentials. For Google revocation use `await engine.disconnect(true)` and warn the user that other grants in the Google project can be affected. Other devices may retain a previously issued access token until it expires. If the broker is unreachable, revoke access in the Google account.

## Reproduce the checks

The following maintainer checks require the source checkout, including its tests and local Supabase config. For an installed integration use the [app acceptance tests](DEPLOYMENT.md#acceptance-tests).

Run `npm test` for the SQLite restart, refresh, replay and SDK tests. With `npm run demo`, visit [component checks](http://localhost:5173/components) and [browser checks](http://localhost:5173/test-cdn).

For the local Supabase integration use Docker, the Supabase CLI and this checkout's isolated local config. Run `supabase start` and then `node tests/supabase-local.mjs`. This creates and removes two disposable local Auth users, checks database isolation, renews a Supabase login and exercises Google refresh with synthetic responses. To include the actual Edge HTTP endpoint, run `supabase functions serve drive-broker --no-verify-jwt --env-file supabase/functions/.env.test` in another terminal and add `--edge` to the test command. Use the common settings with origin `http://localhost:5176`, Google client ID `test.apps.googleusercontent.com`, dummy secret `test`, a new random key and scope `file` for that ignored test file.

For a live check use a disposable profile. Connect, reload, check the account and folder, and leave the app open through token expiry. Refresh history again. Disconnect and confirm that a subsequent reload stays disconnected. No backup or restore is required.
