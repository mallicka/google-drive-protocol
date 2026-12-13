import { AuthRequiredError } from "./auth.js";
import { MAX_SIZE, sha256Hex } from "./archive.js";
import type { SnapshotHistoryEntry, BlobEntry } from "./types.js";
export const MAX_MANIFEST = 16 * 1024 * 1024;
const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const quote = (v: string) => "'" + v.replace(/[\\']/g, "\\$&") + "'";
const path = (id: string) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid Drive ID");
  return "/" + id;
};
export interface DriveFileMeta {
  id: string;
  name: string;
  modifiedTime?: string;
  version?: string;
  mimeType?: string;
  sha256Checksum?: string;
  capabilities?: { canModifyContent?: boolean; canDownload?: boolean };
}
export function parseDriveFolderId(input: string) {
  const value = input.trim();
  const match =
    /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?(?:[?#].*)?$/.exec(
      value,
    );
  const id = match?.[1] ?? value;
  if (!/^[\w-]{1,256}$/.test(id))
    throw Error("Enter a Google Drive folder link or folder ID.");
  return id;
}
export class ConcurrentWriteError extends Error {
  constructor(
    message = "Drive changed during sync. Review the latest history and retry.",
  ) {
    super(message);
    this.name = "ConcurrentWriteError";
  }
}
export class FolderUnavailableError extends Error {}
export class PersonalFolderMissingError extends FolderUnavailableError {}
export class WriteAccessError extends Error {}
export class SnapshotUnavailableError extends Error {}
export const VIEWER_MESSAGE =
  "Read-only folder. The sharer has not granted you write access. Ask them to make you an Editor in Google Drive.";
export const MISSING_FOLDER =
  "The backup folder was deleted, moved or is no longer accessible. Restore it from Drive Trash, check sharing or choose another folder. Your local data is unchanged.";
class MissingItemError extends Error {}
export class DriveRestClient {
  constructor(
    private getAccessToken: () => Promise<string>,
    private unauthorized?: () => void,
  ) {}
  private async request(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + (await this.getAccessToken()));
    const res = await fetch(url, { ...init, headers, cache: "no-store" });
    if (res.status === 401) {
      this.unauthorized?.();
      throw new AuthRequiredError();
    }
    if (res.status === 412) throw new ConcurrentWriteError();
    if (res.status === 404)
      throw new MissingItemError(
        "Drive item not found (404). It may have been deleted or access may have changed. Refresh history and check sharing.",
      );
    if (!res.ok) {
      const error = await res
        .json()
        .then((x) => x.error)
        .catch(() => null);
      const reason = error?.message;
      if (
        res.status === 403 &&
        init.method &&
        [
          "insufficientFilePermissions",
          "cannotModifyInheritedTeamDrivePermission",
          "teamDriveMembershipRequired",
        ].includes(error?.errors?.[0]?.reason)
      )
        throw new WriteAccessError(VIEWER_MESSAGE);
      throw new Error(
        "Drive request failed (" +
          res.status +
          ")" +
          (reason ? " " + reason : ""),
      );
    }
    return res;
  }
  /** Check retained IDs with paginated folder inventories. Never rewrite Drive during a read. */
  async unavailableVersions(parent: string, history: SnapshotHistoryEntry[]) {
    const issues: Record<string, string> = Object.create(null);
    if (!history.length) return issues;
    const archives = new Map<string, DriveFileMeta>();
    for await (const file of this.list(
      quote(parent) + " in parents and mimeType = 'application/zip'",
    ))
      archives.set(file.id, file);
    const media = new Set<string>();
    if (history.some((entry) => Object.keys(entry.blobs ?? {}).length)) {
      const dir = await this.findSubfolder(parent, "blobs");
      if (dir)
        for await (const file of this.list(
          quote(dir.id) +
            " in parents and mimeType = 'application/octet-stream'",
        ))
          if (file.capabilities?.canDownload !== false) media.add(file.id);
    }
    for (const entry of history) {
      const zip = archives.get(entry.fileId);
      if (!zip)
        issues[entry.fileId] = "Snapshot deleted, moved or inaccessible";
      else if (zip.capabilities?.canDownload === false)
        issues[entry.fileId] = "You cannot download this snapshot";
      else if (
        Object.values(entry.blobs ?? {}).some((blob) => !media.has(blob.fileId))
      )
        issues[entry.fileId] = "Media deleted, moved or inaccessible";
    }
    return issues;
  }
  async hasSnapshots(parent: string, pending: Set<string>) {
    for await (const file of this.list(
      quote(parent) + " in parents and mimeType = 'application/zip'",
    ))
      if (
        !pending.has(file.id) &&
        (file.appProperties?.driveSyncV1 ||
          /^snapshot-.*-rev\d+\.zip$/.test(file.name))
      )
        return true;
    return false;
  }
  private async *list(query: string) {
    const params = new URLSearchParams({
      q: query + " and trashed = false",
      spaces: "drive",
      fields:
        "nextPageToken,incompleteSearch,files(id,name,modifiedTime,version,mimeType,sha256Checksum,size,appProperties,capabilities(canModifyContent,canDownload))",
    });

    do {
      const page = await (await this.request(API + "?" + params)).json();
      if (page.incompleteSearch || !Array.isArray(page.files))
        throw new Error("Incomplete Drive search");
      yield* page.files;
      if (!page.nextPageToken) break;
      params.set("pageToken", page.nextPageToken);
    } while (true);
  }
  async account() {
    const { user } = await (
      await this.request(
        "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)",
      )
    ).json();
    if (!user?.permissionId)
      throw Error("Could not verify the connected Google account.");
    return {
      id: String(user.permissionId),
      email: String(user.emailAddress ?? ""),
    };
  }
  async checkMedia(parent: string, ids: Set<string>) {
    if (!ids.size) return;
    const dir = await this.findSubfolder(parent, "blobs");
    if (dir) {
      for await (const f of this.list(
        quote(dir.id) + " in parents and mimeType = 'application/octet-stream'",
      )) {
        if (f.capabilities?.canDownload) ids.delete(f.id);
      }
    }
    if (ids.size)
      throw Error(
        "Some media is unavailable in this shared backup. Check file access.",
      );
  }
  private async unique(query: string): Promise<DriveFileMeta | null> {
    let match: DriveFileMeta | null = null;
    for await (const file of this.list(query)) {
      if (match)
        throw new Error(
          "Multiple matching Drive folders or manifests. Resolve duplicates before syncing.",
        );
      match = file;
    }
    return match;
  }
  async verifiedBlobs(folderId: string) {
    const index = new Map<string, BlobEntry>();
    for await (const f of this.list(
      quote(folderId) + " in parents and mimeType = 'application/octet-stream'",
    )) {
      if (
        f.sha256Checksum &&
        f.name === f.sha256Checksum &&
        f.appProperties?.driveSyncBlob === f.name
      )
        index.set(f.name, {
          hash: f.name,
          fileId: f.id,
          sizeBytes: Number(f.size),
        });
    }
    return index;
  }
  findSubfolder(parent: string, name: string) {
    return this.unique(
      "name = " +
        quote(name) +
        " and mimeType = " +
        quote(FOLDER) +
        " and " +
        quote(parent) +
        " in parents",
    );
  }
  findPersonalFolder(name: string) {
    return this.unique(
      "name = " +
        quote(name) +
        " and mimeType = " +
        quote(FOLDER) +
        " and 'me' in owners",
    );
  }
  ensureSubfolder(parent: string, name: string) {
    return this.ensureAppFolder(name, parent);
  }
  async ensureAppFolder(
    name: string,
    parent?: string,
    expected?: string,
    requireNew = false,
  ): Promise<string> {
    const find = () =>
      parent ? this.findSubfolder(parent, name) : this.findPersonalFolder(name);
    const existing = await find();
    if (existing && requireNew)
      throw new ConcurrentWriteError(
        "A personal folder is available again. Refresh to inspect it.",
      );
    if (expected && !existing)
      throw new PersonalFolderMissingError(MISSING_FOLDER);
    if (expected && existing?.id !== expected)
      throw new FolderUnavailableError(MISSING_FOLDER);
    if (existing) return existing.id;
    const created = await (
      await this.request(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          mimeType: FOLDER,
          parents: parent ? [parent] : undefined,
        }),
      })
    ).json();
    if ((await find())?.id !== created.id) throw new ConcurrentWriteError();
    return created.id;
  }
  async checkFolder(id: string) {
    await this.folderInfo(id);
    return id;
  }
  async folderInfo(id: string) {
    const folder = await (
      await this.request(
        API +
          path(id) +
          "?fields=name,mimeType,trashed,ownedByMe,capabilities(canAddChildren)",
      ).catch((error) => {
        if (error instanceof MissingItemError)
          throw new FolderUnavailableError("Drive 404. " + MISSING_FOLDER);
        throw error;
      })
    ).json();
    if (folder.trashed)
      throw new FolderUnavailableError(
        "The backup folder is in Drive Trash. Restore it there or choose another folder. Your local data is unchanged.",
      );
    if (folder.mimeType !== FOLDER) throw new Error("Invalid Drive folder");
    return {
      name: String(folder.name ?? id),
      owned: folder.ownedByMe === true,
      canAdd: folder.capabilities?.canAddChildren === true,
    };
  }
  async checkSnapshot(parent: string, id: string) {
    const file = await (
      await this.request(
        API +
          path(id) +
          "?fields=parents,trashed,mimeType,capabilities(canDownload)",
      )
    ).json();
    if (
      file.trashed ||
      !file.parents?.includes(parent) ||
      file.mimeType !== "application/zip" ||
      file.capabilities?.canDownload !== true
    )
      throw Error(
        "This app cannot download the shared snapshot in that folder.",
      );
  }
  findFileInFolder(folderId: string, fileName: string) {
    return this.unique(
      "name = " + quote(fileName) + " and " + quote(folderId) + " in parents",
    );
  }
  private async media(id: string, limit: number) {
    const res = await this.request(API + path(id) + "?alt=media");
    if (Number(res.headers.get("content-length")) > limit)
      throw new Error("Drive file too large");
    const reader = res.body!.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) {
        await reader.cancel();
        throw new Error("Drive file too large");
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
    return {
      bytes: new Uint8Array(await new Blob(chunks).arrayBuffer()),
      etag: res.headers.get("etag"),
    };
  }
  async downloadBinary(id: string, limit = MAX_SIZE) {
    return (await this.media(id, Math.min(limit, MAX_SIZE))).bytes;
  }
  async readJson<T>(id: string) {
    const { bytes, etag } = await this.media(id, MAX_MANIFEST);
    return {
      data: JSON.parse(new TextDecoder().decode(bytes)) as T,
      etag,
      hash: await sha256Hex(bytes),
    };
  }
  async downloadJson<T>(id: string) {
    return (await this.readJson<T>(id)).data;
  }
  async uploadFile(params: {
    folderId: string;
    fileName: string;
    mimeType: string;
    content: string | Uint8Array;
    existingFileId?: string;
    etag?: string | null;
    snapshotHash?: string;
    blobHash?: string;
  }): Promise<DriveFileMeta> {
    const {
      folderId,
      fileName: name,
      mimeType,
      content,
      existingFileId,
      etag,
      snapshotHash,
    } = params;
    const metadata = JSON.stringify({
      name,
      mimeType,
      parents: existingFileId ? undefined : [folderId],
      appProperties: params.blobHash
        ? { driveSyncBlob: params.blobHash }
        : snapshotHash
          ? { driveSyncV1: snapshotHash }
          : undefined,
    });
    const media = new Blob([content as string | Uint8Array<ArrayBuffer>], {
      type: mimeType,
    });
    const url = UPLOAD + (existingFileId ? path(existingFileId) : "");
    const method = existingFileId ? "PATCH" : "POST";
    const headers = new Headers();
    if (etag && !etag.startsWith("W/")) headers.set("If-Match", etag);
    if (media.size > 5_000_000) {
      headers.set("Content-Type", "application/json");
      headers.set("X-Upload-Content-Type", mimeType);
      headers.set("X-Upload-Content-Length", String(media.size));
      const session = await this.request(
        url + "?uploadType=resumable&fields=id,name,sha256Checksum",
        { method, headers, body: metadata },
      );
      const location = session.headers.get("location");
      if (!location || new URL(location).origin !== new URL(UPLOAD).origin)
        throw new Error("Invalid Drive upload session");
      return (
        await this.request(location, { method: "PUT", body: media })
      ).json();
    }
    const boundary = "drive_" + crypto.randomUUID();
    const body = new Blob([
      "--" +
        boundary +
        "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        metadata +
        "\r\n--" +
        boundary +
        "\r\nContent-Type: " +
        mimeType +
        "\r\n\r\n",
      media,
      "\r\n--" + boundary + "--\r\n",
    ]);
    headers.set("Content-Type", "multipart/related; boundary=" + boundary);
    return (
      await this.request(
        url + "?uploadType=multipart&fields=id,name,sha256Checksum",
        { method, headers, body },
      )
    ).json();
  }
  /** Never trust manifest IDs alone to identify disposable files. */
  async trashSnapshot(folderId: string, entry: SnapshotHistoryEntry) {
    return this.trashOwned(
      folderId,
      entry.fileId,
      entry.fileName,
      entry.cipherHash ?? entry.checksum,
      false,
    );
  }
  async trashBlob(folderId: string, blob: BlobEntry) {
    const digest = blob.cipherHash ?? blob.hash;
    return this.trashOwned(folderId, blob.fileId, digest, digest, true);
  }
  private async trashOwned(
    folderId: string,
    id: string,
    name: string,
    hash: string,
    blob: boolean,
  ) {
    const url = API + path(id);
    const file = await (
      await this.request(
        url + "?fields=name,parents,mimeType,appProperties,sha256Checksum",
      )
    ).json();
    if (
      !file.parents?.includes(folderId) ||
      file.name !== name ||
      file.mimeType !==
        (blob ? "application/octet-stream" : "application/zip") ||
      file.appProperties?.[blob ? "driveSyncBlob" : "driveSyncV1"] !== hash ||
      file.sha256Checksum !== hash
    )
      throw new Error("Cannot verify snapshot ownership or contents");
    await this.request(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
  }
  async deleteFile(id: string) {
    await this.request(API + path(id), { method: "DELETE" });
  }
}
