# Drive Sync Protocol 1.0, 2.0 and encrypted 3.0 / 4.0

The protocol stores versioned snapshots of a single application in a dedicated My Drive folder. The folder defaults to `AppSync - <appName>`. A caller can select an existing accessible folder by ID. Select a stable app name, folder and OAuth project across devices. Files can be visible to anyone with access to that folder.

## Manifest

One UTF-8 `application/json` file named `manifest.json` identifies the committed snapshot. Only a new, eligible library starts at revision zero with a null head ID and checksum and empty history. An inaccessible manifest in a linked library, or a missing manifest for an established folder, is a recovery condition. Never infer an empty remote library from a failed lookup. A nonempty manifest has the following shape. Values here are illustrative.

```json
{
  "protocolVersion": "1.0",
  "appName": "Fieldnotes",
  "rev": 1,
  "updatedAt": "2026-12-13T18:00:00.000Z",
  "deviceId": "8f67fbe2-7288-4356-baa4-e0d27abe13b8",
  "latestSnapshotId": "drive_file_id",
  "checksum": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "history": [
    {
      "fileId": "drive_file_id",
      "fileName": "snapshot-2026-12-13T18-00-00-000Z-rev1.zip",
      "rev": 1,
      "createdAt": "2026-12-13T18:00:00.000Z",
      "deviceId": "8f67fbe2-7288-4356-baa4-e0d27abe13b8",
      "checksum": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "sizeBytes": 147
    }
  ]
}
```

Use safe positive integers for committed revisions and byte lengths. Use UTC ISO timestamps and a stable, opaque device identifier. History has unique file IDs and strictly descending revisions. Its first entry matches the head's ID, revision, checksum, device and timestamp. The checksum is lowercase hexadecimal SHA-256 of the complete ZIP. The SDK rejects multiple matching folders or manifests, an unexpected app name or version, inconsistent history, and manifests over 16 MiB.

## Version 2.0 media

New media backups use protocolVersion `2.0`. The top-level `blobs` object equals the latest history entry's mapping. Each key is a relative path. Each value contains `hash` (SHA-256 lowercase hex of the raw bytes), `fileId` (Drive ID of the binary) and `sizeBytes` (nonnegative integer). A historical entry without a map uses only its own inline ZIP. Never substitute the current mapping for an earlier entry.

The ZIP contains `media.json` when external media is present. This file maps each path to its hash alone. It must exactly match the manifest entry after removing IDs and lengths. Do not mix external and inline files in one archive. The ZIP digest therefore covers path and content changes, while staying independent of Drive IDs. Keep `checksum` as the SHA-256 of the ZIP and `sizeBytes` as the ZIP length.

Use a single `blobs` child folder with one `application/octet-stream` file per distinct hash. Use the digest as its name and set the private property `driveSyncBlob` to the digest. Reuse verified files, including those uploaded before a failed commit. Transfer up to five at once. On restore, reuse matching local hashes and verify every missing file's size and SHA-256 before import. Limit external media to 9,998 paths, 256 MiB per file and 1 GiB total.

When pruning, subtract all retained file IDs from the blob IDs in evicted revisions. Recheck the committed manifest, then verify each candidate's parent, name, MIME type, private property and checksum before trashing. Leave ambiguous objects intact.

Version 1.0 writers must reject 2.0 manifests. Version 2.0 readers also accept 1.0. A folder may keep 1.0 until the first external media commit. Continue writing 2.0 after upgrade even when a later snapshot has no external media.

## Immutable snapshot

Each commit creates a new `application/zip` file. Filenames replace colons and periods in UTC timestamps with hyphens. Use Drive IDs for lookups.

| ZIP entry | Contents |
| --- | --- |
| `data.json` | Required UTF-8 JSON matching the application schema |
| `media.json` | Version 2.0 external content hashes, when present |
| `files/<path>` | Optional binary asset, one entry per file |
| `keys.json` | Optional UTF-8 JSON mapping each IndexedDB store without a key path to its keys, in the same order as the store's array in data.json |

Entry names are unique. Asset paths are relative, slash-delimited, and contain no empty, dot or parent segments, backslashes or NUL. Omit explicit directory entries. The SDK allows 10,000 entries and 256 MiB each for total compressed and uncompressed bytes. Set lower application limits on memory-constrained devices.

The reference writer sorts object keys and asset paths with JavaScript string ordering, uses JSON.stringify on the sorted structure, writes data then optional keys then assets, and uses fflate level 6 with a fixed local ZIP timestamp of 2000-01-01 00:00. Other valid ZIP writers can produce different hashes. The SDK records the normalized local hash separately after import.

## Reconciliation

Persist the last successful folder ID, revision, snapshot ID, remote checksum, local hash and device ID outside the payload. The browser implementation uses a namespaced localStorage record or the adapter's metadata hooks.

| Condition | Default sync action |
| --- | --- |
| New writable library with no head and no baseline | Create revision 1 |
| Local archive equals head | Adopt head without an upload |
| Same head and unchanged local hash | Skip |
| Same head and local changes | Commit revision + 1 |
| Newer remote in the same folder and unchanged local data | Verify and import the remote head |
| Unknown baseline with different data, simultaneous edits, historical restore, missing previous head or folder change | Request a decision and fail closed without one |

An explicit pull selects only a retained ID, checks length and digest before extraction, validates the data and rechecks for changes before replacing local state. A historical pull changes local state only. To publish it, choose the local version at the next conflict. This creates a fresh revision. No automatic merge occurs.

## Access and damaged history

A linked destination uses the same snapshot format as personal storage. The selected OAuth account, scope, folder preference, schedule, tokens and local sync baseline are client or broker state. Never store them as part of the manifest. A broader OAuth grant does not change a collaborator's Drive role. Each operation must respect the effective OAuth and Drive permissions.

The SDK reports unavailable entries by file ID alongside the fetched manifest. It checks retained ZIPs and referenced media. Missing, moved, inaccessible or trashed files can affect multiple entries. Keep these diagnostics separate from committed history. A listing is not a checksum verification. Verify bytes during restore.

If the latest revision is unavailable, suspend normal reconciliation. Keep valid historical restores accessible. Prefer restoring files from Trash. A confirmed replacement rechecks the expected folder ID, missing head ID and current availability before publishing a new revision. A confirmed personal-folder replacement starts separate history. A missing linked folder must never trigger a switch to another library.

## Commit and recovery

1. Read the manifest, recording its Drive file ID and the digest of its bytes. Validate local data and construct the ZIP.
2. Upload the ZIP with private Drive app property `driveSyncV1` set to its SHA-256. Compare the server checksum when returned. Check the manifest ID and digest again. A Drive metadata version change alone does not invalidate identical content.
3. Create or patch the manifest, using a strong If-Match validator when exposed. Read it back and verify its file ID and parsed contents. Only then advance local metadata.
4. Keep the newest N entries including the current head. For evicted files, verify parent, filename, MIME type, private property and Drive checksum before moving them to trash. Report cleanup failures separately. Older writers without that property require manual cleanup.

The SDK uses Web Locks where available within one origin. Drive folder creation, uploads and manifest updates are separate operations. Simultaneous writers can still race, particularly when a conditional validator is unavailable. Keep ambiguous ZIPs for manual recovery. After failure, fetch fresh history before retrying. Never infer the current version from filenames or timestamps alone.

A checksum detects corruption. A writer with access to both ZIP and manifest can change both. Plaintext snapshots are readable ZIPs and may reference external media.

## Encrypted envelope 3.0

The legacy single-key format from SDK 0.7 wraps a validated 1.0 or 2.0 manifest. The Drive file `manifest.json` contains exactly four fields. `protocolVersion` is `"3.0"`, `kdf` is `PBKDF2-SHA256-600000`, `HKDF-SHA256` or `AES-256-GCM`, `salt` is the 16-byte library salt, and `sealed` contains the encrypted JSON manifest. Binary fields use standard padded base64. Fail on unsupported formats or authentication errors. Never treat failure as a new library.

Each sealed object consists of a fresh 12-byte IV followed by ciphertext and a 16-byte AES-GCM tag. Associated data is UTF-8 JSON serialization of the array `[context, appName, folderId, kdf, salt, kind]` without whitespace. The context is `Drive Sync Protocol / encrypted backups / v3`. Use the same UTF-8 context for the WebAuthn PRF input and HKDF info. Use the decoded library salt for PBKDF2 or HKDF. Direct AES keys bypass derivation.

| Kind | Encrypted bytes | Storage |
| --- | --- | --- |
| `manifest` | Inner JSON manifest | Base64 in the outer envelope |
| `snapshot:<decimal revision>` | Complete deterministic inner ZIP | One stored entry named `sealed.bin` in an opaque outer ZIP |
| `media:<plaintext SHA-256 hex>` | Original media bytes | Binary file named by SHA-256 of the sealed bytes |

Inner entries retain the deterministic plaintext ZIP checksum and original media hashes for comparison. Each history entry also contains `cipherHash` of its outer ZIP and the stored ZIP length in `sizeBytes`. Each blob includes `cipherHash` of the sealed binary and the original plaintext byte length. Drive app properties use ciphertext digests. Only reuse encrypted media whose authenticated history mapping and Drive inventory agree. Verify the authenticated outer ZIP digest before parsing, then decrypt and verify the inner checksum, schema and attachment mapping before import.

The SDK returns the inner manifest to the unlocked app. No automatic downgrade or mixed history is permitted. AES-GCM detects substitution but cannot distinguish a complete valid historical state from a replay. Drive can still observe metadata such as size and timing.


## Encrypted envelope 4.0

New encrypted libraries in the [0.8 preview](ENCRYPTION.md) use a random 32-byte master key per library. Retain 3.0 when updating legacy libraries. Inner manifests, archive structure, kinds, digests and media layout follow the 3.0 section above. All encryption uses AES-256-GCM with a fresh random 12-byte IV, ciphertext and 16-byte tag in that order. Binary JSON fields use standard padded base64.

The UTF-8 JSON envelope has exactly four fields.

| Field | Value |
| --- | --- |
| `protocolVersion` | String `"4.0"` |
| `salt` | Random 16-byte library salt |
| `slots` | Ordered array of one to four objects with distinct methods |
| `sealed` | Sealed inner manifest under the master key |

Each slot has exactly `method`, `salt` (fresh random 16 bytes per wrap) and `wrapped` (60 sealed bytes containing the 32-byte master key). Require at least one non-recovery method. Associated data is UTF-8 JSON without whitespace, with object keys sorted lexicographically and arrays in stored order. Use base64 strings for salts inside these arrays. Define `prefix` as `["Drive Sync Protocol / encrypted backups / v4", appName, folderId, librarySalt]`.

- A wrapped key authenticates `[...prefix, "wrap", method, slotSalt]`.
- The manifest authenticates `[...prefix, "manifest", slots]`, including every wrapped key, even inactive ones.
- Each snapshot or media object authenticates `[...prefix, kind]`. Changing slots leaves these objects untouched.

| Method | Wrapping key |
| --- | --- |
| `passphrase` | PBKDF2-HMAC-SHA-256 over the original UTF-8 phrase, decoded slot salt, 600,000 iterations, 32-byte output |
| `passkey` | HKDF-SHA-256 over the 32-byte WebAuthn PRF result using the stable 3.0 PRF input described above |
| `recovery` | HKDF-SHA-256 over 32 random bytes from the recovery code |
| `key` | Dedicated app-provided AES-256-GCM key used directly |

For both HKDF paths use the decoded slot salt, the wrapping associated data as info and 32-byte output. A code starts with `DSR1-` followed by nine hyphen-separated groups of eight uppercase hex digits. The first eight groups encode the secret. The ninth encodes the first four bytes of SHA-256 of the raw secret to catch transcription errors. Ignore case, whitespace and hyphens on input. Never upload the code itself.

For an edit, authenticate the current envelope first. Unwrap the master key, verify any new wrapping by opening it, then seal the unchanged inner manifest with the new slot list and a fresh IV. Recheck the manifest identity and hash, PATCH with a strong ETag when available and verify the saved bytes and decryption. The revision, snapshots and media stay unchanged. No conditional write is guaranteed where Drive omits a usable validator. A historical manifest and matching credential can still unlock the same master key.
