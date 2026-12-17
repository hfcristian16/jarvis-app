"use strict";
const $ = (id) => document.getElementById(id);
const KEY = "jarvis-key", OUTBOX = "jarvis-outbox";
const pictures = new Map();   // issue number -> blob address, only while the app is open
let items = [], etag = "", lastShown = "", flushing = false;

const key = () => localStorage.getItem(KEY) || "";
const outbox = () => { try { return JSON.parse(localStorage.getItem(OUTBOX)) || []; } catch { return []; } };
const saveOutbox = (o) => localStorage.setItem(OUTBOX, JSON.stringify(o));

async function gh(method, path, body, headers = {}) {
  return fetch(`${STORE.api}/repos/${STORE.owner}/${STORE.repo}${path}`, {
    method, cache: "no-store", body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${key()}`, Accept: "application/vnd.github+json", ...headers },
  });
}

// An issue's body is {"v":1,"task","status","result"}; jarvis/phoneapp.py on the PC writes the status and result.
function parse(issue) {
  try {
    const d = JSON.parse(issue.body);
    if (d.v === 1) return { n: issue.number, at: issue.created_at, open: issue.state === "open", ...d };
  } catch {}
  return null;
}

function setStatus(t) { if ($("status").textContent !== t) $("status").textContent = t; }

async function refresh() {
  if (!key()) return;
  try {
    const r = await gh("GET", "/issues?state=all&per_page=40&sort=created&direction=desc", null, etag ? { "If-None-Match": etag } : {});
    if (r.status === 401 || r.status === 404) { setStatus("The key doesn't work any more"); return openSetup("GitHub refused the key. Make a new one and paste it here."); }
    if (r.status !== 304) {
      if (!r.ok) throw new Error(r.status);
      etag = r.headers.get("etag") || "";
      items = (await r.json()).map(parse).filter(Boolean).reverse();
    }
    const busy = items.some((i) => i.status === "working"), waiting = items.filter((i) => i.open && i.status === "waiting").length;
    setStatus(busy ? "Working on it" : waiting ? `${waiting} waiting for your PC` : "Ready");
    await flush();
  } catch { setStatus(navigator.onLine ? "Can't reach GitHub, trying again" : "Offline. Tasks are sent when you're back online"); }
  render();
}

// Tasks are kept on the phone until GitHub has accepted them, so nothing is lost without a connection.
async function flush() {
  if (flushing || !key()) return;
  flushing = true;
  try {
    for (let o = outbox(); o.length; o = outbox()) {
      const r = await gh("POST", "/issues", { title: o[0].task.replace(/\s+/g, " ").slice(0, 80), body: JSON.stringify({ v: 1, task: o[0].task, status: "waiting" }) });
      if (!r.ok) throw new Error(r.status);
      const added = parse(await r.json());
      if (added && !items.some((i) => i.n === added.n)) items.push(added);
      saveOutbox(outbox().slice(1)); etag = "";
    }
  } finally { flushing = false; }
}

async function cancel(i) {
  const r = await gh("GET", `/issues/${i.n}`).catch(() => null);   // it may have started in the meantime
  const now = r?.ok ? parse(await r.json()) : null;
  if (now?.open && now.status === "waiting")
    await gh("PATCH", `/issues/${i.n}`, { state: "closed", body: JSON.stringify({ v: 1, task: i.task, status: "cancelled" }) }).catch(() => {});
  etag = ""; refresh();
}

async function pictureParts(n) {
  const r = await gh("GET", `/issues/${n}/comments?per_page=100`);
  if (!r.ok) throw new Error(r.status);
  return (await r.json()).map((c) => ({ id: c.id, m: /^img:(\d+)\/(\d+):([A-Za-z0-9+/=]+)$/.exec(c.body || "") })).filter((c) => c.m).sort((a, b) => a.m[1] - b.m[1]);
}
async function showPicture(i, box) {
  try {
    if (!pictures.has(i.n)) {
      const parts = await pictureParts(i.n);
      if (parts.length !== i.image) throw new Error("incomplete");
      const bytes = Uint8Array.from(atob(parts.map((p) => p.m[3]).join("")), (c) => c.charCodeAt(0));
      pictures.set(i.n, URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" })));
    }
    const img = el("img"); img.src = pictures.get(i.n); img.alt = "Screenshot of your PC";
    const open = el("button", "shot"); open.setAttribute("aria-label", "Enlarge screenshot"); open.append(img);
    open.onclick = () => { $("big").src = img.src; $("viewer").showModal(); };
    const del = el("button", "", "Delete picture"); del.onclick = () => { del.disabled = true; deletePicture(i); };
    const meta = el("div", "meta left"); meta.append(del); box.replaceChildren(open, meta);
  } catch { const b = el("button", "", "Load picture again"); b.onclick = () => showPicture(i, box); box.replaceChildren(b); }
}
async function deletePicture(i) {
  try {
    for (const p of await pictureParts(i.n)) { const r = await gh("DELETE", `/issues/comments/${p.id}`); if (!r.ok) throw new Error(r.status); }
    await gh("PATCH", `/issues/${i.n}`, { body: JSON.stringify({ v: 1, task: i.task, status: i.status, result: i.result, image: 0 }) });
    if (pictures.has(i.n)) { URL.revokeObjectURL(pictures.get(i.n)); pictures.delete(i.n); }
  } catch { setStatus("The picture could not be deleted"); lastShown = ""; }
  etag = ""; refresh();
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

function render() {
  const all = [...items, ...outbox().map((o) => ({ ...o, status: "sending" }))];
  const sig = JSON.stringify(all);
  if (sig === lastShown) return;
  const list = $("list"), atEnd = !lastShown || list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  lastShown = sig; list.replaceChildren();
  if (!all.length) list.append(el("p", "empty", "Send a task, even when your PC is off. Jarvis does it as soon as it's running."));
  for (const i of all) {
    const box = el("div", "item"); box.append(el("div", "task", i.task));
    const label = { waiting: "Waiting for your PC", working: "Working on it", sending: "Sending", cancelled: "Cancelled" }[i.status];
    if (label) {
      const meta = el("div", "meta", label);
      if (i.status === "waiting") { const b = el("button", "", "Cancel"); b.onclick = () => { b.disabled = true; cancel(i); }; meta.append(b); }
      box.append(meta);
    }
    if (i.result) {
      const res = el("div", "result" + (i.status === "warn" ? " warn" : ""));
      for (const line of i.result.split("\n")) line.startsWith("-# ") ? res.append(el("small", "", line.slice(3))) : res.append(line.replace(/\*\*/g, "") + "\n");
      box.append(res);
      if (i.image) { const pic = el("div", "picture", "Loading picture"); box.append(pic); showPicture(i, pic); }
    }
    list.append(box);
  }
  if (atEnd) list.scrollTop = list.scrollHeight;
}

function openSetup(msg = "") {
  const loggedIn = !!key() && !msg;
  $("setup-title").textContent = loggedIn ? `Logged in as ${STORE.owner}` : "Log in to Jarvis";
  $("login").hidden = $("connect").hidden = loggedIn; $("close").hidden = $("forget").hidden = !loggedIn;
  $("setup-error").textContent = msg; $("key").value = "";
  document.body.classList.toggle("locked", !loggedIn);
  if (!$("setup").open) $("setup").showModal();
}
$("repo").textContent = STORE.repo;
$("make").href = `https://github.com/settings/personal-access-tokens/new?name=Jarvis+phone&description=Jarvis+phone+app&target_name=${STORE.owner}&issues=write`;
$("menu").onclick = () => openSetup();
$("setup").onclose = () => { if (document.body.classList.contains("locked")) $("setup").showModal(); };   // Esc or Back: no way past the login
$("close").onclick = () => $("setup").close();
$("forget").onclick = () => { localStorage.removeItem(KEY); localStorage.removeItem(OUTBOX); for (const u of pictures.values()) URL.revokeObjectURL(u); pictures.clear(); items = []; etag = ""; render(); openSetup("Logged out. If you no longer need the key, delete it on GitHub too."); };
$("connect").onclick = async () => {
  const old = key(), k = $("key").value.trim();
  if (!k) return ($("setup-error").textContent = "Paste the key first.");
  localStorage.setItem(KEY, k); $("connect").disabled = true;
  try {
    const me = await fetch(`${STORE.api}/user`, { cache: "no-store", headers: { Authorization: `Bearer ${k}` } });
    if (me.status === 401) throw new Error("GitHub doesn't accept this key.");
    if (!me.ok || (await me.json()).login.toLowerCase() !== STORE.owner.toLowerCase()) throw new Error("Only the owner of this Jarvis can log in.");
    const r = await gh("GET", "/issues?per_page=1");
    if (!r.ok) throw new Error(`The key is yours, but it can't open ${STORE.repo}. Check steps 2 and 3.`);
    $("setup").close(); document.body.classList.remove("locked"); etag = ""; refresh();
  } catch (e) { old ? localStorage.setItem(KEY, old) : localStorage.removeItem(KEY); $("setup-error").textContent = e instanceof TypeError ? "Can't reach GitHub. Check your connection." : e.message; }
  $("connect").disabled = false;
};
$("viewer").onclick = () => $("viewer").close();
const grow = () => { const t = $("text"); t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; };
$("text").oninput = grow;
$("compose").onsubmit = (e) => {
  e.preventDefault();
  const task = $("text").value.trim();
  if (!task) return;
  if (!key()) return openSetup();
  saveOutbox([...outbox(), { task }]); $("text").value = ""; grow(); render(); $("list").scrollTop = $("list").scrollHeight; refresh();
};
setInterval(() => { if (!document.hidden) refresh(); }, 5000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
addEventListener("online", refresh);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
key() ? document.body.classList.remove("locked") : openSetup();
render(); refresh();
