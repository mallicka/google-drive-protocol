const player = document.querySelector("video");
const cover = document.querySelector("#play");
cover.hidden = false;
cover.onclick = async () => {
  cover.hidden = true;
  player.focus();
  try {
    await player.play();
  } catch {
    player.controls = true;
  }
};
player.onended = () => {
  cover.hidden = false;
};
player.onplay = () => {
  cover.hidden = true;
};
const source = "https://github.com/mallicka/google-drive-protocol/blob/master/";
const script = `<script
  src="https://drive-sync-protocol.vercel.app/v0.8.0/drive-sync.min.js"
  integrity="sha384-QXTt6Ule5HDwT9xThU7mSf7Lg3fu5Tuv19pPzugYkvf06yjefixzKBytHq8LgZYu"
  crossorigin="anonymous"></script>`;
const samples = [
  {
    file: "index.html",
    link: "DEPLOYMENT.md",
    title: "Google setup guide",
    guide: document.querySelector("#guide").textContent,
    code:
      script +
      `

<drive-sync app-name="Notes"
  storage-key="notes.v1"></drive-sync>`,
  },
  {
    file: "Sync.tsx",
    link: "examples/react.tsx",
    title: "Full React example",
    guide:
      "Install the npm tarball below and pass your configured sync engine to the React modal. The same engine works with a custom interface.",
    code: `import { useState } from "react"
import { DriveSyncModal } from "drive-sync-protocol/react"
import type { DriveSyncEngine } from "drive-sync-protocol"

export function Sync<T>({ engine }: { engine: DriveSyncEngine<T> }) {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(true)}>Drive sync</button>
    <DriveSyncModal engine={engine} isOpen={open}
      onClose={() => setOpen(false)} />
  </>
}`,
  },
  {
    file: "storage.ts",
    link: "examples/indexeddb.ts",
    title: "Full storage example",
    guide:
      "Install the npm tarball. Use your database name, object stores and media directory. Supply this adapter and your schema to createDriveSync.",
    code: `import { createIndexedDBOpfsAdapter } from "drive-sync-protocol"

export const adapter = createIndexedDBOpfsAdapter({
  dbName: "Library",
  storeNames: ["decks", "notes", "cards"],
  includeOpfs: true,
  opfsSubdir: "media"
})`,
  },
  {
    file: "encrypted.html",
    link: "ENCRYPTION.md",
    title: "Encryption and recovery",
    guide:
      "Use a separate encrypted library and a long passphrase or PRF-capable passkey. After the first backup, save and activate an offline recovery code.",
    code:
      script +
      `

<drive-sync-encrypted app-name="Notes"
  storage-key="notes.v1"></drive-sync-encrypted>`,
  },
];
const tabs = document.querySelectorAll(".tabs button");
const code = document.querySelector("#code");
const statusLine = document.querySelector("#status");
let timer;
function select(i) {
  const sample = samples[i];
  tabs.forEach((tab, j) => tab.setAttribute("aria-pressed", String(i === j)));
  document.querySelector("#guide").textContent = sample.guide;
  const guideLink = document.querySelector("#guideLink");
  guideLink.firstChild.nodeValue = sample.title + " ";
  guideLink.href = source + sample.link;
  document.querySelector("#syntax").textContent = sample.file;
  statusLine.textContent = "SDK v0.8.0";
  code.replaceChildren();
  for (const token of sample.code.split(
    /("[^"]*"|<\/?[\w-]+|\b(?:import|const|from|export|function|return|true)\b)/g,
  )) {
    if (!token) continue;
    const el = document.createElement(
      token.startsWith('"') ? "i" : /^[<a-z]/.test(token) ? "b" : "span",
    );
    el.textContent = token;
    code.append(el);
  }
  code.parentElement.scrollTop = 0;
}
tabs.forEach((button, i) => (button.onclick = () => select(i)));
select(0);
document.querySelector(".copy").onclick = async () => {
  clearTimeout(timer);
  try {
    await navigator.clipboard.writeText(code.textContent);
    statusLine.textContent = "Copied!";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    statusLine.textContent = "Use Ctrl/Cmd + C";
  }
  timer = setTimeout(() => (statusLine.textContent = "SDK v0.8.0"), 2800);
};
