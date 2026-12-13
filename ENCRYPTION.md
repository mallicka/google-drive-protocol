# Encrypted Drive backups · 0.8.0 preview

Use sample data first. This preview protects backup contents on Drive. It does not encrypt the app's local storage or defend an unlocked page against malicious scripts. It has not had an independent security review. Do not rely on this preview as the security boundary for a password manager, patient records or regulated financial data.

**Run locally** with `npm run demo` from the source checkout. Open the [encrypted note demo](http://localhost:5173/encrypted) or [automated browser checks](http://localhost:5173/test-encrypted). The checks use simulated Drive responses. The note demo uses live Drive after you consent. It keeps the sample note in memory and loses the draft on reload. Use a fresh, disposable passphrase or a test passkey.

**Browser ZIP** — extract the archive to its own public directory. Run `python3 -m http.server 5173 --bind 127.0.0.1` there on an available port and open `http://localhost:5173/examples/encrypted.html`. Keep the relative paths intact. Enable the Google Drive API and register the exact origin for your Google OAuth Web client. Enter the public client ID in the widget. The automated test route is available only from the source demo server. Never serve the repository, private settings or the full skill folder as static files.

## Choose a key

| Method | Best fit | Recovery requirement |
| --- | --- | --- |
| Passphrase | Portable between devices and browsers | Keep a long, unique, randomly generated phrase somewhere safe. Anyone who obtains the backup can try guesses offline. |
| Passkey | Devices with discoverable WebAuthn credentials and the PRF extension | The same relying party and credential must yield the same PRF output. Prove restore on another device before relying on provider sync. |
| Host-managed CryptoKey | App with an existing key management and recovery system | Supply the same AES-256-GCM key with encrypt and decrypt usages. Prefer a non-extractable key dedicated to this SDK. |
| Recovery code | Emergency access after the first backup | Keep an offline copy separate from the library. Anyone who has the code and the encrypted files can decrypt the data. |

New libraries use a random 256-bit master key. Each enabled method can independently unlock it. The SDK supports one credential of each type per library. These are alternatives, not a second factor. Use a strong secret for every method. Google OAuth, Supabase Auth and the broker's `DRIVE_KEY` cannot unlock a backup. Never put a code, phrase, PRF output or raw key in markup, logs, URLs, app snapshots, client env vars or web storage.

## HTML

Use the 0.8.0 CDN script below or self-host the matching build. The earlier 0.6.0 script cannot encrypt backups. Do not mix releases. The dedicated element below stays inactive if only the older script loads.

```html
<script src="https://drive-sync-protocol.vercel.app/v0.8.0/drive-sync.min.js"
  integrity="sha384-QXTt6Ule5HDwT9xThU7mSf7Lg3fu5Tuv19pPzugYkvf06yjefixzKBytHq8LgZYu" crossorigin="anonymous"></script>
<drive-sync-encrypted app-name="Notebook" storage-key="notebook.v1"
  client-id="YOUR_WEB_CLIENT_ID.apps.googleusercontent.com">
</drive-sync-encrypted>
```

To self-host, change the script URL and copy `dist/drive-sync.min.js` to the site's public `vendor/` directory and keep license notices. Use the Google setup above. The encrypted widget also accepts the other widget options, including broker and Supabase configuration. Supply an encryption-enabled engine for strict schemas or custom storage. See [the demo](examples/encrypted.html).

1. Choose **Use passphrase** or **Use existing passkey**. Create a new backup passkey only for a new library. Use a secure context such as HTTPS or localhost. Passkeys created by the demo belong to its relying party. The PRF extension requires authenticator support and local user verification. Unsupported or cancelled operations leave the existing setup unchanged.
2. Connect to Google. The widget verifies the selected key when reading an existing manifest. On a new library, the first successful backup establishes the key. The widget cannot detect a typo for a new library beyond requiring confirmation.
3. Save a sample, edit it and back up again. Open **Manage backup keys** and choose **Create recovery code**. Save the code offline, re-enter it and select **Activate recovery code**. A generated code has no effect until activation succeeds. Closing the dialog discards any unconfirmed code.
4. Choose **Lock** and reload. Select **Use a recovery code**, enter the saved code and reconnect to the same Drive account and library. Open **Manage backup keys** and replace your passphrase or add a passkey. Lock again and verify both versions with that new method before retiring any other credential. Use **Lock** to retry a failed unlock. A wrong key or damaged backup must stop without importing data.
5. Lock removes the running engine's key reference and local Drive session. It preserves broker grants and local app data. Closing the dialog alone leaves the key available for scheduled checks. Disconnect also removes broker credentials when authorized. A page reload needs another local unlock even with persistent Google OAuth.

## TypeScript and React

Install `drive-sync-protocol-0.8.0.tgz` from the local package. Use the same engine with [React or a custom adapter](README2.md). The host supplies the adapter and schema.

```ts
import { createDriveSync, passphraseKey, passkeyKey } from "drive-sync-protocol"

const engine = createDriveSync({
  appName: "Notebook", clientId, adapter, schema, encryption: "required"
})
if (!engine.encrypted || !engine.locked) throw Error("Encryption unavailable")

// Choose one action. Trigger WebAuthn directly from a user gesture.
async function unlockPhrase(input: HTMLInputElement) {
  const pending = passphraseKey(input.value)
  input.value = ""
  engine.unlock(await pending)
}
async function unlockCredential() {
  engine.unlock(await passkeyKey())
}
async function enrollCredentialForNewLibrary() {
  engine.unlock(await passkeyKey({ create: true, label: "Notebook backups" }))
}
// Use a separate click for engine.connect() and Google consent.
// Wait for current sync work to finish before calling engine.lock().
```

For a pre-unlocked host pass `encryptionKey: key` instead of starting locked. The key can be a Web Crypto AES-256-GCM CryptoKey or the result of any unlock helper. An explicitly present undefined key is rejected. If a key provider fails, **stop**. Omitting both encryption options selects plaintext mode. No secret is automatically persisted. A host retaining a key must release its own references. JavaScript does not guarantee memory erasure.

## Manage unlock methods

The folder owner needs Drive write access. Read settings from the currently unlocked library after a successful first backup. Treat the snapshot of settings as single-use. The SDK checks the destination and manifest again before changing anything.

```ts
import { generateRecoveryCode, recoveryKey, type KeySettings } from "drive-sync-protocol"

async function settingsForOwner() {
  const { keySettings } = await engine.fetchManifest()
  if (!keySettings?.canManage) throw Error("Cannot manage keys for this library")
  return keySettings
}

// Show the result only in a private UI. Keep it in memory until confirmation.
async function beginRecoverySetup() {
  return { settings: await settingsForOwner(), code: await generateRecoveryCode() }
}
async function confirmRecoverySetup(
  pending: { settings: KeySettings, code: string }, entered: string
) {
  if (entered !== pending.code) throw Error("Check the saved copy")
  return engine.setUnlockMethod(pending.settings, await recoveryKey(entered))
}

// From a locked session, then reconnect separately to the same library.
async function recover(entered: string) {
  engine.unlock(await recoveryKey(entered))
}
async function resetPassphrase(phrase: string, confirmation: string) {
  if (phrase !== confirmation) throw Error("Passphrases differ")
  const settings = await settingsForOwner()
  return engine.setUnlockMethod(settings, await passphraseKey(phrase))
}
```

- Clear the pending code and input fields on completion, cancellation, destination change or close. The code cannot be retrieved from Drive. It remains reusable until replaced or removed. Replace it after use if someone else might have seen it.
- Use `engine.setUnlockMethod(settings, key)` to add or replace the method matching the key. Call `passkeyKey({ create: true })` directly from a click after loading settings. Replacing the currently active method switches this engine to the new credential. Otherwise the active method stays the same.
- To disable a method, unlock with another one first. For example, call `engine.removeUnlockMethod(settings, "recovery")` after unlocking with the new passphrase. Keep at least one primary method. Both operations return fresh settings. On a conflict, reload the latest settings and review them. After a network interruption during a write, test the new and previous methods before assuming either succeeded.
- **Losing every method is permanent.** The recovery code unlocks the encrypted data only. You still need access to Drive and the encrypted manifest. Keep a separate, tested backup.
- **Replacing a credential leaves the master key intact.** A saved or historical manifest and its old credential can still reveal that key, including access to later ciphertext under it. For suspected compromise, create a separate encrypted library with fresh credentials and a new master key, then review Drive sharing and historical copies. An owner check in the SDK cannot prevent someone with direct edit rights and the master key from changing files.

## Storage, migration and sharing

- New encrypted personal backups default to `AppSync - <appName> (encrypted)` with separate local sync metadata and widget preferences. Plain and encrypted histories cannot be mixed. A configured custom name or folder ID overrides the default. Choose a distinct, empty destination.
- The 0.7 SDK uses envelope 3.0 with one direct key. Version 0.8 can read and update that history using its original credential. Adding recovery requires a fresh library. This preview’s demo uses a new app name, `Drive Sync Recovery Demo`, so the earlier demo remains separate.
- To migrate, verify the original local dataset, keep an independent backup and create a fresh encrypted library. Restore and compare from a second profile. Existing plaintext versions, Drive Trash, exports and shares remain unchanged. Do not remove originals until recovery is proven.
- Keep the original folder ID and app name stable. Copying encrypted files into a new folder changes authenticated context. Use a verified restore and fresh backup to move libraries or rotate the master key. The current implementation has no standalone encrypted archive importer.
- Drive permissions still govern reads and writes. A collaborator needs both Drive access and a valid unlock method. Passkey credentials are a poor fit for independent collaborators. Do not share account credentials. For a shared secret, distribute it through an appropriate secure channel. Removing someone's Drive access cannot revoke previously obtained copies or keys.
- `downloadSnapshot()` and conflict downloads deliberately produce **plaintext** portable ZIPs. The SDK's standalone archive utilities are also plaintext. Handle downloads accordingly. Do not serve the private SDK checkout or broker config as static content.
- Drive still sees enabled method types, folder and object names, sizes, timestamps, counts, permissions and reuse patterns. Choose a neutral app and folder name. Media hashes and paths, revision details, device IDs, records and IndexedDB keys are inside the encrypted data. The app's own storage, local reconciliation hashes, routine API metadata and unlocked history are outside this boundary.

## Cryptography and limits

Each method encrypts a separate copy of the random master key. Changing methods re-encrypts the manifest alone. The SDK compresses locally before encryption to preserve compression and deterministic duplicate checks. The outer ZIP carries only ciphertext. Every encryption uses fresh random 96-bit IVs, AES-256-GCM with a 128-bit tag and authenticated context. The library and each method have independent random public 128-bit salts. The passphrase path uses UTF-8 without normalization and PBKDF2-HMAC-SHA-256 with a fixed 600,000 iterations. The minimum input length is a usability guard, not a measure of strength. The passkey path uses a local [WebAuthn PRF](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API/WebAuthn_extensions#prf) operation and HKDF-SHA-256. No authentication assertion or PRF output is sent to a broker. See [AES-GCM parameters](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams), [OWASP work factor guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2) and the [wire format](PROTOCOL.md#encrypted-envelope-40).

Existing size limits apply to the stored objects, including encryption overhead. A media file adds 28 bytes. The encrypted manifest includes base64 expansion within 16 MiB. Encryption and ZIP processing need additional memory. The SDK cannot prevent deletion, replay of a complete previously valid manifest or exposure on a compromised endpoint. Plan independent key recovery, audit, anti-rollback controls and a threat model before using real sensitive data.
