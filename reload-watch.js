// ── "Reload your page" — a way to reset every open admin / call-center tab after a deploy ──────────────────
// There is no server to push to and the site is static files, so an open tab keeps running the code it loaded
// until someone reloads it. This lets an admin ask every open tab to do that.
//
// How it works, with NO extra Firestore reads or listeners: both pages already watch config/lead_automation
// (admin + agent readable, admin writable). Settings → "Ask all open pages to reload" writes
// { reloadAt: <ms>, reloadBy: <id of the page that asked> } into that document. Each page calls reloadWatch(cfg)
// from its existing settings listener:
//   • the FIRST snapshot is only remembered (a page that just loaded is already current);
//   • a LATER snapshot whose reloadAt differs → show a banner with a 60 s countdown, then reload.
// No clock comparison on purpose — a page whose clock is wrong could otherwise reload in a loop.
//
// The banner (not a silent reload) because an agent may be mid-edit; it offers "Reload now" and "Not yet"
// (asks again in 10 minutes). It never auto-reloads while the red quota banner is showing: with the quota used up
// saves are queued only in memory, and a reload would throw them away — the person has to decide.
//
// Only tabs that already have this file react. Tabs opened before it shipped can't be reached; they need one
// manual reload, after which every later deploy can reset them.

const PAGE_ID = Math.random().toString(36).slice(2, 10);
const COUNTDOWN_S = 60, SNOOZE_MS = 10 * 60 * 1000;
let seenFirst = false, baseline = null, timer = null;

// What the Settings button writes (merged into config/lead_automation).
export function newReloadRequest() { return { reloadAt: Date.now(), reloadBy: PAGE_ID }; }

// Call with the lead_automation document's data (or null) on every snapshot.
export function reloadWatch(cfg) {
  const v = cfg && cfg.reloadAt != null ? cfg.reloadAt : null;
  if(!seenFirst) { seenFirst = true; baseline = v; return; }
  if(v === baseline) return;
  baseline = v;
  if(v == null || (cfg && cfg.reloadBy === PAGE_ID)) return; // cleared, or this very page asked
  showBanner();
}

function removeBanner() {
  clearInterval(timer); timer = null;
  const b = document.getElementById('reload-banner'); if(b) b.remove();
}
function showBanner() {
  if(!document.body || document.getElementById('reload-banner')) return;
  clearInterval(timer); // never two countdowns, whatever happened to an earlier banner
  let left = COUNTDOWN_S;
  const d = document.createElement('div');
  d.id = 'reload-banner';
  d.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:99998;background:#00539B;color:#fff;padding:12px 18px;border-radius:12px;font:600 13px/1.5 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.3);display:flex;align-items:center;gap:12px;flex-wrap:wrap;max-width:92vw';
  d.innerHTML = '<span id="reload-msg"></span><button id="reload-now" style="background:#C8A96E;color:#1a1a1a;border:0;border-radius:8px;padding:6px 12px;font-weight:700;cursor:pointer">Reload now</button><button id="reload-later" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5);border-radius:8px;padding:6px 12px;cursor:pointer">Not yet</button>';
  document.body.appendChild(d);
  const msg = d.querySelector('#reload-msg');
  const paint = () => {
    if(document.getElementById('quota-banner')) { msg.textContent = '🔄 An update is available. Reload when you have finished — saves are not going through right now, so the page will not reload by itself.'; return; }
    msg.textContent = `🔄 An update is available — this page reloads in ${left} s. Finish what you are doing, or press Reload now.`;
  };
  paint();
  d.querySelector('#reload-now').onclick = () => location.reload();
  d.querySelector('#reload-later').onclick = () => { removeBanner(); setTimeout(showBanner, SNOOZE_MS); };
  timer = setInterval(() => {
    if(document.getElementById('quota-banner')) { paint(); return; } // never auto-reload with unsaved queued writes
    left--;
    if(left <= 0) { clearInterval(timer); timer = null; location.reload(); return; }
    paint();
  }, 1000);
}
