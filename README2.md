# drive-sync-protocol

**Zero-backend, Bring-Your-Own-Cloud (BYOC) Google Drive sync protocol & TypeScript SDK for local-first web apps.**

Give your users complete data ownership, local-first speed, and cross-device synchronization using their own personal Google Drive—without hosting a database, managing user accounts, or paying for storage.

---

## Why `drive-sync-protocol`?

Local-first apps (`IndexedDB`, `OPFS`, `localStorage`) offer instant performance and total privacy, but syncing across devices usually forces you to build and pay for a backend. 

`drive-sync-protocol` solves this by treating a dedicated folder in the user's personal Google Drive (`AppSync - <AppName>`) as a versioned, content-addressed snapshot store:

- **Zero Backend Required**: Pure client-side Google Identity Services (GIS) OAuth 2.0 + Google Drive v3 REST API.
- **No Expensive Google Security Audits**: Uses the restricted `https://googleapis.com` scope, which only grants access to files and folders created by your app.
- **Bring Your Own Client ID**: Ship a default OAuth Client ID *and* let power users paste their own Google Cloud Client ID in settings so your app works forever independently.
- **Non-Blocking Web Worker Pipeline**: Runs `fflate` ZIP compression and `SHA-256` hashing off the main thread so large media decks never stall your UI.
- **Content-Addressed Blob Deduplication (`/blobs/<sha256>`)**: Binary media files (audio, images, attachments) are hashed and uploaded once. Incremental syncs only zip and upload lightweight JSON changes.
- **Built-In Snapshot History & Rollback**: Retains the last \(N\) immutable ZIP snapshots with 1-click restore and automatic garbage collection.

---

## Installation

```bash
npm install drive-sync-protocol zod fflate
```

*(If using the drop-in `<DriveSyncModal />` component, `react` and `react-dom` are peer dependencies.)*

---

## Quick Start (IndexedDB + OPFS Media)

```tsx
import React, { useState } from 'react';
import {
  DriveSyncEngine,
  DriveSyncModal,
  createIndexedDBOpfsAdapter,
} from 'drive-sync-protocol';
import { z } from 'zod';

// 1. Define a strict Zod schema to validate synced JSON state
const AppSchema = z.object({
  decks: z.array(z.record(z.unknown())),
  cards: z.array(z.record(z.unknown())),
});

// 2. Initialize the sync engine
export const syncEngine = new DriveSyncEngine({
  appName: 'Kardex',
  clientId:
    localStorage.getItem('drive_sync_custom_client_id_Kardex') ||
    import.meta.env.VITE_GOOGLE_CLIENT_ID ||
    '',
  schema: AppSchema,
  adapter: createIndexedDBOpfsAdapter({
    dbName: 'kardex',
    includeOpfs: true, // Automatically syncs binary files from OPFS
  }),
  deduplicateBlobs: true,
  maxBackups: 10,
  onConflict: async ({ localRev, remoteManifest }) => {
    const keepCloud = window.confirm(
      `Cloud backup (Rev #${remoteManifest.rev}) is newer than local (Rev #${localRev}). Overwrite local data?`
    );
    return keepCloud ? 'use-remote' : 'use-local';
  },
});

// 3. Render the drop-in Sync Modal
export function SyncButton({ onReloadApp }: { onReloadApp: () => void }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <button onClick={() => setIsOpen(true)}>Cloud Sync</button>
      <DriveSyncModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        engine={syncEngine}
        appName="Kardex"
        onSyncComplete={onReloadApp}
      />
    </>
  );
}
```

---

## Storage Adapters

Choose the built-in adapter that matches your app's storage layer, or implement the `StorageAdapter<TData>` interface for custom stores (like SQLite WASM):

### 1. IndexedDB + OPFS (`createIndexedDBOpfsAdapter`)
Dumps all IndexedDB object stores into `data.json` and recursively syncs binary files from the Origin Private File System (OPFS).

```ts
import { createIndexedDBOpfsAdapter } from 'drive-sync-protocol';

const adapter = createIndexedDBOpfsAdapter({
  dbName: 'my-app-db',
  storeNames: ['notes', 'settings'], // Optional: defaults to all stores
  includeOpfs: true,
  opfsSubdir: 'media', // Optional: defaults to OPFS root
});
```

### 2. `localStorage` (`createLocalStorageAdapter`)
Syncs all `window.localStorage` keys matching a namespace prefix.

```ts
import { createLocalStorageAdapter } from 'drive-sync-protocol';

const adapter = createLocalStorageAdapter({
  keyPrefix: 'myapp_',
});
```

### 3. Plain JSON / State Stores (`createJsonAdapter`)
Works with Zustand, Redux, Vue Pinia, or plain in-memory objects.

```ts
import { createJsonAdapter } from 'drive-sync-protocol';

const adapter = createJsonAdapter({
  getState: () => store.getState(),
  setState: (newState) => store.setState(newState),
});
```

---

## Drive Folder & Wire Format (v2.0)

When a user connects their Google Drive, the SDK creates a dedicated folder named `AppSync - <AppName>` with the following layout:

```text
My Drive/
└── AppSync - Kardex/
    ├── manifest.json                        # Source-of-truth revision & blob index
    ├── snapshot-2026-12-13T18-00-00Z-rev2.zip
    ├── snapshot-2026-12-13T17-30-00Z-rev1.zip
    └── blobs/
        ├── 9f86d081884c7d659a2feaa0c55ad015... # SHA-256 content-addressed audio/image
        └── 4b227777d4dd1fc61c6f884f48641d02...
```

### How Deduplication Works
1. **Hash**: On `push()`, the Web Worker computes the `SHA-256` digest of every local binary file.
2. **Diff**: Hashes already present in `manifest.json` or retained snapshot history are skipped.
3. **Upload**: Only new binary blobs are uploaded to `/blobs/<sha256>`, while `data.json` is zipped and uploaded as a lightweight `snapshot-*.zip`.
4. **Garbage Collect**: Snapshots older than `maxBackups` are deleted along with any `/blobs/<sha256>` files no longer referenced by any active or historical snapshot.

---

## Google Cloud Console OAuth Setup Guide

To use `drive-sync-protocol`—either as a **developer** deploying an app or as an **end user** supplying your own Client ID—create a free Google Cloud OAuth 2.0 Web Client ID:

### Step 1: Create a Google Cloud Project
1. Go to the [Google Cloud Console](https://google.com).
2. Click the **Project Dropdown** in the top navigation bar and select **New Project**.
3. Give it a name (e.g., `My Local App Sync`) and click **Create**.

### Step 2: Enable the Google Drive API
1. In the left sidebar, navigate to **APIs & Services → Library**.
2. Search for **Google Drive API**.
3. Click **Google Drive API** and press **Enable**.

### Step 3: Configure the OAuth Consent Screen
1. Go to **APIs & Services → OAuth consent screen**.
2. Select **External** as the User Type and click **Create**.
3. Fill in the required fields:
   - **App name**: Your app's name (e.g., `Kardex Personal Sync`).
   - **User support email**: Select your email address.
   - **Developer contact information**: Enter your email address.
4. Click **Save and Continue**.
5. On the **Scopes** step, click **Add or Remove Scopes**, search for `drive.file`, select **`.../auth/drive.file`**, and click **Update → Save and Continue**.
   > **Note:** Because `drive.file` is a non-sensitive, per-file scope, you do **not** need to submit your app for Google's restricted-scope security verification.
6. *(Optional for Personal / Testing Mode)*: If you keep the app in **Testing** mode instead of clicking **Publish App**, add your own Google email address under **Test users** so you can sign in immediately.

### Step 4: Create a Web OAuth 2.0 Client ID
1. Go to **APIs & Services → Credentials**.
2. Click **+ Create Credentials → OAuth client ID**.
3. Set **Application type** to **Web application**.
4. Under **Authorized JavaScript origins**, add the exact URL(s) where your app runs (do **not** include a trailing slash):
   - Local development: `http://localhost:5173` (or your local dev port)
   - Production domain: `https://example.com`
5. Leave **Authorized redirect URIs** blank (Google Identity Services handles token popups via JavaScript origins).
6. Click **Create**.

### Step 5: Copy Your Client ID
Copy the generated **Client ID** (it looks like `https://googleusercontent.com`).
- **Developers**: Set it as `VITE_GOOGLE_CLIENT_ID` (or pass it into `new DriveSyncEngine({ clientId })`).
- **End Users**: Open the app's **Cloud Sync → Custom Client ID** settings, paste your Client ID, and click **Save**.

---

## AI Coding Skill (`SKILL.md`)

This repository includes a portable [`SKILL.md`](./SKILL.md) specification. Drop `SKILL.md` into your AI coding assistant's skills folder (Claude Code, Cursor, Windsurf, etc.) to automatically scaffold `drive-sync-protocol` integration for any client-side web project.

---

## License

MIT

