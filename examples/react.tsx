import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createDriveSync, createJsonStorageAdapter } from "drive-sync-protocol";
import { DriveSyncModal } from "drive-sync-protocol/react";

const key = "fieldnotes.v1";
const engine = createDriveSync({
  appName: "Fieldnotes",
  clientId: document.querySelector("#mount")?.getAttribute("client-id") ?? "",
  pickerApiKey:
    document.querySelector("#mount")?.getAttribute("picker-api-key") ?? "",
  adapter: createJsonStorageAdapter({ key, initial: { text: "" } }),
  schema: {
    parse(value: unknown) {
      if (
        !value ||
        typeof value !== "object" ||
        !("text" in value) ||
        typeof value.text !== "string" ||
        Object.keys(value).length !== 1
      )
        throw Error("Invalid note");
      return { text: value.text };
    },
  },
});
function read() {
  return JSON.parse(localStorage.getItem(key) ?? '{"text":""}').text;
}
function Notes() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(read);
  return (
    <>
      <header>
        <strong>Fieldnotes · React</strong>
        <button id="launch" onClick={() => setOpen(true)}>
          Drive sync
        </button>
      </header>
      <textarea
        aria-label="Scratchpad"
        placeholder="Start a note…"
        value={text}
        onChange={(e) => {
          localStorage.setItem(key, JSON.stringify({ text: e.target.value }));
          setText(e.target.value);
        }}
      />
      <DriveSyncModal
        engine={engine}
        isOpen={open}
        onClose={() => setOpen(false)}
        onSyncComplete={() => setText(read())}
      />
    </>
  );
}
createRoot(document.getElementById("mount")!).render(<Notes />);
