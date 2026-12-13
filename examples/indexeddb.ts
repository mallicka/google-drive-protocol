// Adapt the data model, DB name and dedicated media directory to the host app.
// Expected store: notes, keyPath "id". Attachment paths are relative to media/.
import {
  createDriveSync,
  createIndexedDBOpfsAdapter,
  type DriveSession,
  type StorageAdapter,
  type SyncPayload,
} from "drive-sync-protocol";

type Note = { id: string; text: string; audio?: string };
type Library = { notes: Note[] };

export const librarySchema = {
  parse(input: unknown): Library {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).length !== 1 ||
      !("notes" in input) ||
      !Array.isArray(input.notes)
    )
      throw Error("Expected exactly the notes store.");
    const ids = new Set<string>();
    for (const note of input.notes) {
      if (
        !note ||
        typeof note !== "object" ||
        Array.isArray(note) ||
        Object.keys(note).some((k) => !["id", "text", "audio"].includes(k)) ||
        typeof note.id !== "string" ||
        !note.id ||
        ids.has(note.id) ||
        typeof note.text !== "string" ||
        ("audio" in note && (typeof note.audio !== "string" || !note.audio))
      ) {
        throw Error("Invalid note or duplicate ID.");
      }
      ids.add(note.id);
    }
    return input as Library;
  },
};

function checkAttachments(payload: SyncPayload<Library>) {
  const { notes } = librarySchema.parse(payload.data);
  const paths = new Set(
    notes.flatMap((note) => (note.audio ? [note.audio] : [])),
  );
  const files = payload.files ?? {};
  for (const path of paths) {
    if (!Object.hasOwn(files, path) || !(files[path] instanceof Uint8Array))
      throw Error("Missing attachment for a saved note.");
  }
  // This example uses a dedicated directory containing only saved attachments.
  if (Object.keys(files).some((path) => !paths.has(path)))
    throw Error("Unexpected attachment. Resolve unsaved media before syncing.");
}

// Validate both sides before allowing an import. The SDK itself validates ZIP
// paths, sizes and hashes. Keep a separate export for repairing invalid local data.
export function checkedNotes(
  storage: StorageAdapter<Library>,
): StorageAdapter<Library> {
  return {
    ...storage,
    async exportState() {
      const payload = await storage.exportState();
      checkAttachments(payload);
      return payload;
    },
    async importState(payload) {
      checkAttachments(payload);
      await storage.importState(payload);
    },
  };
}

export function makeNotesSync(options: {
  clientId: string;
  dbName: string;
  session?: DriveSession;
  pickerApiKey?: string;
  allowSharedDriveAccess?: boolean;
  isEditingOrSaving: () => boolean;
}) {
  const storage = createIndexedDBOpfsAdapter<Library>({
    dbName: options.dbName,
    storeNames: ["notes"],
    includeOpfs: true,
    opfsSubdir: "media",
  });
  return createDriveSync({
    appName: "Audio Notes",
    clientId: options.clientId,
    session: options.session,
    pickerApiKey: options.pickerApiKey,
    allowSharedDriveAccess: options.allowSharedDriveAccess,
    adapter: checkedNotes(storage),
    schema: librarySchema,
    maxBackups: 10,
    deduplicateBlobs: true,
    canAutoSync: () => !options.isEditingOrSaving(),
  });
}
