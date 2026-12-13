const cloud =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18H6a5 5 0 0 1-.3-10 7 7 0 0 1 13.5 2.5A4 4 0 0 1 18 18h-1M12 21V11m-4 4 4-4 4 4"/></svg>';
export const markup = `
<style>
:host{display:inline-block;--ink:#182e2a;--muted:#586963;--line:#dfe5e1;--accent:var(--drive-sync-color,#136654)}
*{box-sizing:border-box}
dialog,button,input{font:400 14px/1.5 system-ui,sans-serif;letter-spacing:normal}
button{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid var(--line);background:white;color:var(--ink);padding:9px 14px;cursor:pointer;border-radius:10px;font-weight:600}
button:hover{background:#f3f7f5}
button:disabled{cursor:default;opacity:.5}
button:focus-visible,input:focus-visible{outline:3px solid #78bba6;outline-offset:2px}
button.primary{background:var(--accent);color:white;border-color:transparent}button.primary:hover{filter:brightness(.92)}
button.link{border:none;background:none;color:var(--accent);font-size:13px;padding:5px 0}button.link:hover{text-decoration:underline}
[hidden]{display:none!important}
dialog{width:min(478px,calc(100vw - 24px));max-height:calc(100dvh - 32px);padding:0;background:#fff;color:var(--ink);border:none;border-radius:22px;box-shadow:0 22px 110px #112c2844;text-align:left;overflow:auto}
dialog::backdrop{background:#10231f69;backdrop-filter:blur(4px)}
header,footer,.row,.actions,.item{display:flex;align-items:center;gap:12px}
.row,footer,.item{justify-content:space-between}
header{padding:22px 24px;border-bottom:1px solid var(--line)}
.icon{background:#e5f4ec;color:var(--accent);width:44px;height:44px;display:grid;place-items:center;border-radius:14px;flex-shrink:0}
.icon svg{width:25px;height:25px}
h2,h3,p{margin:0}
h2{font-size:19px;letter-spacing:-.5px;line-height:1.25}
h3{font-size:14px;font-weight:650}
small,p,label{font-size:13px;color:var(--muted);overflow-wrap:anywhere}
#close{font-size:23px;line-height:1;margin-left:auto;width:34px;height:34px;border:0;padding:0;color:var(--muted)}
main{padding:20px 24px 22px}
#status{background:#f1f4f3;padding:5px 11px;border-radius:30px;color:var(--muted);display:flex;align-items:center;gap:7px;font-size:12px;font-weight:600}
#status:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
#status[data-state="ok"]{background:#e7f5ec;color:#166348}
#status[data-state="busy"]{background:#edf1fc;color:#3659ab}
#status[data-state="error"],#message.error{background:#fff1ec;color:#a14128}
#message:not(:empty){padding:12px 14px;background:#f2f6f4;border-radius:10px;margin:14px 0 0}
form{margin:16px 0 0}
input{padding:11px;border:1px solid #bdcbc6;color:var(--ink);width:100%;border-radius:9px;margin:6px 0 12px}
label{font-weight:600;color:var(--ink)}
#connect{width:100%;margin-top:18px}
#keys,#secure{padding:14px;margin-top:14px;border:1px solid var(--line);border-radius:12px;background:#f6faf8}
#secure p{margin-top:6px}
#secure button{width:100%;margin-top:7px}
#secure details,#keys details,#keys button{margin-top:10px}
#keys summary,#secure summary{cursor:pointer;font-weight:600;color:var(--accent)}
#keys p,#keys small{display:block;margin-top:8px}
#code{display:block;background:white;color:var(--ink);padding:10px;overflow-wrap:anywhere;font:600 15px/1.6 monospace;user-select:all;margin:8px 0;border-radius:8px}
#removeMethods{display:flex;gap:12px;flex-wrap:wrap}
#keys button{font-size:13px}
#seal{margin-top:10px;color:var(--accent)}
.actions{margin-top:16px;flex-wrap:wrap;gap:8px}
.actions button{flex:auto}
#history{margin-top:22px}
#remembered{margin-top:16px;display:grid;gap:8px}
#warning:not(:empty){margin-top:10px;padding:10px 12px;border-radius:10px;background:#fff5e8;color:#804710}
.missing{color:#93451f}
.destination{margin-top:16px;border-block:1px solid var(--line);padding:12px 0;display:grid;gap:10px}
.destination .row{gap:8px}
.destination a{font-weight:600;overflow-wrap:anywhere}
.destination button{flex-shrink:0}
.destination small{display:block;font-size:12px}
.destination form{margin:0;background:#f5f8f7;border-radius:10px;padding:12px}
.destination input{padding:7px 9px;margin-bottom:6px}
.destination .actions{margin-top:8px}
.destination .actions button{font-size:12px;padding:6px 9px}
#expanded{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}
summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--accent)}
#expanded small{margin:7px 0}
#pick{width:100%;font-size:13px;margin-bottom:10px;padding:7px}
#interval{width:72px;text-align:center;margin:0;padding:5px}
#rate{margin-left:auto;display:flex;align-items:center;gap:5px}
#auto{width:17px;height:17px;margin:0;accent-color:var(--accent)}
#autoNote{margin-top:3px}
#list{max-height:min(296px,42vh);overflow:auto;margin-top:9px}
.item{padding:12px 1px;border-top:1px solid var(--line)}
.item small{display:block;font-size:12px;margin-top:3px}
.item button{padding:6px 11px;font-size:13px}
.tag{background:#e6f3ee;color:#11644d;border-radius:5px;padding:2px 6px;font-size:11px;margin-left:7px}
#choice{padding:15px 0 0;border-top:1px solid var(--line);margin-top:16px}
#choice p{margin-top:6px}
footer{padding:12px 24px;background:#f7f9f8;border-top:1px solid var(--line);flex-wrap:wrap}
a{color:var(--accent);font-size:13px}
@media(max-width:420px){main,header,footer{padding:16px}.actions button{padding:9px 11px}button{min-height:38px}.item{gap:6px}}
</style>
<button id="open" class="primary" part="trigger">${cloud}<span id="label">Drive sync</span></button>
<dialog id="dialog" aria-labelledby="title">
<header><span class="icon">${cloud}</span><div><h2 id="title">Google Drive sync</h2><small id="app"></small></div><button id="close" aria-label="Close dialog">×</button></header>
<main>
<div class="row"><span id="status" role="status"></span><button id="settings" class="link">Client settings</button></div>
<form id="setup" hidden>
<label for="client">Google OAuth Web client ID</label>
<input autocomplete="off" id="client" placeholder="…apps.googleusercontent.com" required pattern="[A-Za-z0-9.\\-]+\\.apps\\.googleusercontent\\.com">
<p>Use the public ID for this site. Keep your client secret private.</p>
<div class="actions"><button id="save">Save client ID</button><button type="button" id="cancel">Cancel</button></div>
</form>
<section id="secure" hidden>
<h3>Encrypted backups</h3>
<p>Use an existing unlock method, or choose one for a new library. Save a recovery code after your first backup.</p>
<form id="unlock">
<label for="phrase">Backup passphrase</label>
<input id="phrase" type="password" required minlength="12" autocomplete="off" placeholder="At least 12 characters">
<label for="repeat">Confirm passphrase</label>
<input id="repeat" type="password" required minlength="12" autocomplete="off">
<button class="primary">Use passphrase</button>
</form>
<details><summary>Use a passkey instead</summary>
<p>Requires a PRF-capable passkey. Use the original passkey to restore. A new one cannot recover existing backups.</p>
<button id="passkey">Use existing passkey</button>
<button id="enroll">Create a new backup passkey</button>
</details>
<details><summary>Use a recovery code</summary>
<form id="recover">
<label for="recoveryInput">Saved recovery code</label>
<input id="recoveryInput" type="password" required autocomplete="off" placeholder="DSR1-…">
<button>Use recovery code</button>
</form></details>
</section>
<div class="row" id="seal" hidden><small>Encrypted backups · Key in memory</small><button class="link" id="lock">Lock</button></div>
<div id="signedout">
<div id="remembered" hidden><strong id="savedName"></strong><small id="savedScope"></small>
<button id="resume" class="primary">Reconnect and sync</button>
<button id="forget" class="link">Forget saved connection</button></div>
<p style="margin-top:16px">Keep a copy in your own Drive. Connecting checks for existing backups before you choose what to sync.</p>
<button class="primary" id="connect">Connect Google Drive</button>
</div>
<div id="signedin" hidden>
<div class="destination">
<small id="account" hidden></small>
<div class="row"><div><small id="access"></small><a id="folder" target="_blank" rel="noopener noreferrer"></a></div><button class="link" id="change">Change folder</button></div>
<form id="destination" hidden>
<button type="button" id="pick" hidden>Choose a folder in Google Drive</button>
<label for="folderId">Shared AppSync folder link or ID</label>
<input id="folderId" required autocomplete="off" placeholder="https://drive.google.com/drive/folders/…">
<small>Use a trusted folder with an existing backup. Switching loads history only. Sync uses the same local data.</small>
<div class="actions"><button class="primary">Open folder</button><button id="personal" type="button">Use My Drive</button></div>
<button id="replaceFolder" type="button" class="link" hidden>Create a new personal backup folder</button>
<details id="expanded" hidden>
<summary>Shared folder missing? Request more access</summary>
<small>First check the account above can open this folder in Drive. Google’s extra permissions cover <strong>all files in Drive</strong>. The app uses this session for the linked backup only.</small>
<small>Read access lets the app view and download all Drive files. Full access also allows editing and deleting files. Use full access only for two-way sync with a trusted app.</small>
<div class="actions"><button id="readGrant" type="button">Allow Drive read access</button><button id="writeGrant" type="button">Allow full Drive access</button></div>
</details>
</form>
<div><div class="row"><input id="auto" type="checkbox"><label for="auto">Auto-sync</label><label id="rate">Every <input type="number" id="interval" min="5" max="300" step="1" required value="15" aria-label="Sync interval in minutes"> min</label></div>
<small id="autoNote" role="status"></small></div>
</div>
<details id="keys" hidden>
<summary>Manage backup keys</summary>
<p id="methods" role="status"></p>
<div id="manage" hidden>
<small>Changes apply to this library on every device. Someone with an old manifest and key may still decrypt backups.</small>
<details id="editPhrase"><summary id="phraseAction">Add passphrase</summary>
<form id="updatePhrase">
<label for="newPhrase">New passphrase</label>
<input id="newPhrase" type="password" required minlength="12" autocomplete="off" placeholder="At least 12 characters">
<label for="confirmPhrase">Confirm new passphrase</label>
<input id="confirmPhrase" type="password" required minlength="12" autocomplete="off">
<button class="primary">Save passphrase</button>
</form></details>
<button id="newPasskey">Add passkey</button>
<button id="generate">Create recovery code</button>
<form id="activate" hidden>
<strong>Save this code offline</strong>
<small>Anyone with this code and the backup files can read your data. Keep it separate from Drive. Activation replaces any previous code.</small>
<code id="code"></code>
<label for="confirmCode">Re-enter the saved code</label>
<input id="confirmCode" type="password" required autocomplete="off">
<button class="primary">Activate recovery code</button>
<button type="button" id="cancelCode">Cancel</button>
</form>
<div id="removeMethods"></div>
</div>
</details>
<div class="actions"><button class="primary" id="sync">Sync now</button><button id="backup">Back up</button><button id="restore">Restore</button></div>
<p id="warning" role="status"></p>
</div>
<p id="message" aria-live="polite"></p>
<div id="choice" hidden><h3 id="question"></h3><p id="detail"></p><div class="actions" id="options"></div></div>
<section id="history" hidden><div class="row"><h3>Version history</h3><button id="refresh" class="link">Refresh</button></div><div id="list"></div></section>
</main>
<footer><a target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/clients" id="help">Google Cloud clients ↗</a><button id="disconnect" class="link" hidden>Disconnect</button><small id="privacy">Tokens stay in memory</small></footer>
</dialog>`;
