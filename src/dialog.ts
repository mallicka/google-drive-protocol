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
.actions{margin-top:16px;flex-wrap:wrap;gap:8px}
.actions button{flex:auto}
#history{margin-top:22px}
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
<div id="signedout">
<p style="margin-top:16px">Keep a copy in your own Drive. Connecting checks for existing backups before you choose what to sync.</p>
<button class="primary" id="connect">Connect Google Drive</button>
</div>
<div id="signedin" hidden>
<div class="actions"><button class="primary" id="sync">Sync now</button><button id="backup">Back up</button><button id="restore">Restore</button></div>
</div>
<p id="message" aria-live="polite"></p>
<div id="choice" hidden><h3 id="question"></h3><p id="detail"></p><div class="actions" id="options"></div></div>
<section id="history" hidden><div class="row"><h3>Version history</h3><button id="refresh" class="link">Refresh</button></div><div id="list"></div></section>
</main>
<footer><a target="_blank" rel="noopener noreferrer" href="https://console.cloud.google.com/auth/clients" id="help">Google Cloud clients ↗</a><button id="disconnect" class="link" hidden>Disconnect</button><small id="privacy">Tokens stay in memory</small></footer>
</dialog>`;
