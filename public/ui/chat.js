/* The chat page: room list, conversation, details. */

import { $, api, closeRoomFlow, deleteRoomFlow, editRoomDialog, h, hydrateIcons, icon, leaveRoomFlow, me, newRoomDialog, openMenu, presenceOf, roomPath, seatDialog, session, store, theme, toast } from "./core.js";
import { ChatPane } from "./chat-pane.js";
import { accountMenu, afterNewRoom, agentsDialog, invitePeopleDialog, roomAccessDialog } from "./account.js";
import { Details, inviteDialog, newTaskDialog } from "./details.js";
import { avatar, lookFor } from "./look.js";

const app = $("app");
const PHONE = matchMedia("(max-width: 760px)");
let rooms = [];
let looks = { characters: [], seat_characters: [] };
let engines = {};

const lookOf = (name, engine) => lookFor(name, engine ?? engines[name], looks);
const current = () => rooms.find((r) => r.slug === pane.slug);

/* ----------------------------------------------------------- conversation */

const pane = new ChatPane($("chat"), {
  lookOf,
  onStatus(status) {
    for (const p of status.participants) engines[p.name] = p.engine;
    $("title").textContent = status.room.title;
    $("titleBtn").hidden = false;
    document.title = `${status.room.title} · Agent Room`;
    paintFaces(status.participants);
    details.setStatus(status);
  },
  onMessages(seq) {
    store.set(`read:${pane.slug}`, seq);
    details.refresh();
    loadRooms();
  },
  onConnection(state) { $("offline").hidden = state !== "down"; },
  onMissing(slug) {
    toast(`There is no room called "${slug}".`, "bad");
    pane.close();
    loadRooms().then(openFirst);
  },
  onNewTask: async () => { if (await newTaskDialog(pane.slug)) { toast("Task added"); showDetails(true, "tasks"); } },
  onInvite: () => inviteDialog(pane.room),
  emptyState() {
    const hour = new Date().getHours();
    const part = hour < 5 ? "Hello" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const name = me.name[0].toUpperCase() + me.name.slice(1);
    return [
      h("h1", {}, `${part}, ${name}`),
      h("p", { dir: "auto" }, pane.room?.goal || "Say what you want done, or bring in an agent to help."),
      pane.room?.status !== "closed" && h("div", { class: "row wrap" },
        h("button", { class: "btn", type: "button", onclick: () => inviteDialog(pane.room) }, icon("robot", 17), session ? "Bring an agent" : "Invite an agent"),
        h("button", { class: "btn", type: "button", onclick: () => edit(pane.room) }, icon("edit", 17), pane.room?.goal ? "Edit the goal" : "Set a goal")),
    ].filter(Boolean);
  },
});

function paintFaces(people) {
  const order = { online: 0, away: 1, offline: 2 };
  const sorted = people.map((p) => ({ ...p, presence: presenceOf(p.last_seen_at) })).sort((a, b) => order[a.presence] - order[b.presence]);
  $("faces").replaceChildren(...sorted.slice(0, 4).map((p) => {
    const el = avatar(lookOf(p.name), 26, p.name);
    if (p.presence !== "online") el.firstElementChild.classList.add("away");
    return el;
  }));
}

async function openRoom(slug, { push = true } = {}) {
  setNav(false);
  if (slug === pane.slug) return;
  store.set("room", slug);
  if (push) history.pushState({}, "", `/?room=${encodeURIComponent(slug)}`);
  $("officeLink").href = `/world?room=${encodeURIComponent(slug)}`;
  const opening = pane.open(slug);
  paintRooms();
  await opening;
  if (!PHONE.matches) pane.input.focus();
}

function openFirst() {
  const wanted = new URLSearchParams(location.search).get("room") || store.get("room");
  const room = rooms.find((r) => r.slug === wanted) ?? rooms.find((r) => r.status !== "closed") ?? rooms[0];
  if (room) return openRoom(room.slug, { push: false });
  // A brand-new server has no rooms at all.
  $("titleBtn").hidden = true;
  $("chat").classList.add("fresh");
  pane.empty.hidden = false;
  pane.input.placeholder = "Create a room to start";
  pane.input.disabled = true;
  pane.empty.replaceChildren(h("h1", {}, "Open your first room"),
    h("p", {}, "A room is where you and your agents talk and get one thing done."),
    h("button", { class: "btn primary", type: "button", onclick: createRoom }, "New room"));
}

/* -------------------------------------------------------------- room list */

async function loadRooms() {
  try {
    rooms = (await api("/rooms")).rooms;
    paintRooms();
  } catch { /* the conversation shows connection problems */ }
}

const unread = (r) => r.slug !== pane.slug && r.last_seq > Number(store.get(`read:${r.slug}`, 0));

function paintRooms() {
  const live = rooms.filter((r) => r.status !== "closed"), closed = rooms.filter((r) => r.status === "closed");
  const group = (title, list) => list.length ? [h("h2", {}, title), ...list.map(roomRow)] : [];
  // Keep the keyboard where it was; this list repaints on every message.
  const focused = document.activeElement?.closest?.(".room-link")?.dataset.slug;
  $("rooms").replaceChildren(...group("Rooms", live), ...group("Ended", closed));
  if (focused) $("rooms").querySelector(`[data-slug="${CSS.escape(focused)}"] button`)?.focus({ preventScroll: true });
}

function roomRow(r) {
  const more = h("button", { class: "icon-btn", type: "button", "aria-label": `Options for ${r.title}` }, icon("dots", 18));
  more.addEventListener("click", () => roomMenu(more, r));
  return h("div", { class: `room-link ${r.slug === pane.slug ? "active" : ""} ${unread(r) ? "unread" : ""}`, "data-slug": r.slug },
    h("button", { type: "button", dir: "auto", title: r.goal || r.title, "aria-current": r.slug === pane.slug ? "page" : null, onclick: () => openRoom(r.slug) }, r.title),
    r.visibility === "closed" && h("span", { class: "locked", title: "Closed room: invited people only" }, icon("lock", 15)),
    r.status === "paused" && h("span", { class: "tag" }, "Paused"),
    unread(r) && h("span", { class: "badge", title: "New messages" }), more);
}

function roomMenu(anchor, r) {
  const seated = r.slug === pane.slug && pane.seats.some((s) => s.name === me.name);
  openMenu(anchor, [
    { label: "Edit name and goal", icon: "edit", action: () => edit(r) },
    session && { label: "Who can enter", icon: "key", action: () => change(() => roomAccessDialog(r)) },
    { label: session ? "Bring an agent" : "Invite an agent", icon: "robot", action: () => change(() => inviteDialog(r)), disabled: r.status === "closed" },
    { label: "See it in the office", icon: "office", action: () => { location.href = `/world?room=${encodeURIComponent(r.slug)}`; }, disabled: r.status === "closed" },
    seated && { label: "Leave room", icon: "door", action: () => change(() => leaveRoomFlow(r)) },
    "-",
    r.status === "closed"
      ? { label: "Reopen room", icon: "lock", action: () => change(() => api(roomPath(r.slug), { method: "PATCH", body: { reopen: true } })) }
      : { label: "End room", icon: "lock", disabled: session && !r.can_manage, action: () => change(() => closeRoomFlow(r)) },
    { label: "Delete room", icon: "trash", danger: true, disabled: r.slug === "main" || (session && !r.can_manage), action: () => change(async () => {
      if (await deleteRoomFlow(r) && r.slug === pane.slug) { pane.close(); store.set("room", ""); history.replaceState({}, "", "/"); await loadRooms(); openFirst(); }
    }) },
  ]);
}

const edit = (r) => change(() => editRoomDialog(r));

async function change(fn) {
  try {
    await fn();
    await Promise.all([loadRooms(), pane.refreshStatus()]);
    pane.slug && pane.paintEmpty();
  } catch (err) { toast(err.message, "bad"); }
}

async function createRoom() {
  setNav(false);
  const slug = await newRoomDialog();
  if (!slug) return;
  await loadRooms();
  await openRoom(slug);
  await change(() => afterNewRoom(rooms.find((r) => r.slug === slug)));
}

/* ------------------------------------------------------------------ panels */

const details = new Details($("details"), {
  lookOf,
  extend: () => pane.extend(),
  onClose: () => showDetails(false),
  onChange: () => { pane.refreshStatus(); loadRooms(); },
});

function showDetails(open, tab) {
  $("details").classList.toggle("open", open);
  app.classList.toggle("details-open", open);
  $("detailsBtn").setAttribute("aria-expanded", String(open));
  if (open) details.show(tab ?? details.tab);
  if (!PHONE.matches) store.set("details", open ? "1" : "");
}

function setNav(open) {
  if (PHONE.matches) app.classList.toggle("nav-open", open);
}

$("showSide").onclick = () => {
  if (PHONE.matches) return setNav(true);
  setSide(true);
};
$("hideSide").onclick = () => setSide(false);
function setSide(open) {
  app.classList.toggle("side-closed", !open);
  $("showSide").hidden = open && !PHONE.matches;
  store.set("side", open ? "" : "closed");
}
function fitSide() { $("showSide").hidden = !PHONE.matches && !app.classList.contains("side-closed"); }
PHONE.addEventListener("change", () => { app.classList.remove("nav-open"); fitSide(); });

$("scrim").onclick = () => { setNav(false); if (PHONE.matches) showDetails(false); };
$("detailsBtn").onclick = () => showDetails(!$("details").classList.contains("open"));
$("faces").onclick = () => showDetails(true, "people");
$("newRoom").onclick = createRoom;
$("titleBtn").onclick = () => { const r = current(); if (r) roomMenu($("titleBtn"), r); };
$("invitePeople").hidden = !session?.company?.owner;
$("invitePeople").onclick = () => invitePeopleDialog();
$("agentsBtn").hidden = !session;
$("agentsBtn").onclick = () => agentsDialog();
$("meBtn").onclick = () => (session ? accountMenu($("meBtn")) : seatDialog());

function paintMe() {
  $("meBtn").replaceChildren(avatar(lookOf(me.name), 30), h("span", { class: "who" }, h("span", { dir: "ltr" }, me.name), session && h("small", { dir: "auto" }, session.company.name)));
}
function paintTheme() {
  const names = { auto: "Theme: same as device", light: "Theme: light", dark: "Theme: dark" };
  $("themeBtn").replaceChildren(icon({ auto: "auto", light: "sun", dark: "moon" }[theme.choice]));
  $("themeBtn").title = names[theme.choice];
  $("themeBtn").setAttribute("aria-label", names[theme.choice]);
}
$("themeBtn").onclick = () => theme.next();
addEventListener("theme-change", paintTheme);
addEventListener("seat-change", paintMe);

/* Swipe from the left edge opens the room list; swiping the page left closes it. */
let swipe = null;
app.addEventListener("touchstart", (e) => {
  if (!PHONE.matches || e.touches.length !== 1 || app.classList.contains("details-open")) return;
  const { clientX: x, clientY: y } = e.touches[0];
  const open = app.classList.contains("nav-open");
  if (!open && x > 28) return;
  swipe = { x, y, open, dx: 0, on: false };
}, { passive: true });
app.addEventListener("touchmove", (e) => {
  if (!swipe) return;
  const { clientX: x, clientY: y } = e.touches[0];
  swipe.dx = x - swipe.x;
  if (!swipe.on) {
    if (Math.abs(y - swipe.y) > 12) { swipe = null; return; }
    if (Math.abs(swipe.dx) < 8) return;
    swipe.on = true;
    app.classList.add("dragging");
  }
  const width = Math.min(innerWidth * 0.84, 340);
  document.querySelector(".main").style.transform = `translateX(${Math.max(0, Math.min(width, (swipe.open ? width : 0) + swipe.dx))}px)`;
}, { passive: true });
const endSwipe = () => {
  if (!swipe) return;
  const { on, dx, open } = swipe;
  swipe = null;
  if (!on) return;
  app.classList.remove("dragging");
  document.querySelector(".main").style.transform = "";
  setNav(open ? dx > -60 : dx > 60);
};
app.addEventListener("touchend", endSwipe);
app.addEventListener("touchcancel", endSwipe);

addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.querySelector("dialog[open], .menu")) return;
  if (app.classList.contains("nav-open")) setNav(false);
  else if ($("details").classList.contains("open") && matchMedia("(max-width: 1080px)").matches) showDetails(false);
});
addEventListener("popstate", () => {
  const slug = new URLSearchParams(location.search).get("room");
  if (slug && slug !== pane.slug) openRoom(slug, { push: false });
});

/* -------------------------------------------------------------------- start */

hydrateIcons();
theme.apply();
if (store.get("side") === "closed") app.classList.add("side-closed");
fitSide();
paintMe();

async function loadLooks() {
  try {
    const [c, s] = await Promise.all([api("/characters?looks=1"), api("/seat-characters")]);
    looks = { ...c, ...s };
    paintMe();
  } catch { /* faces fall back to the look picked from the name */ }
}

await Promise.all([loadLooks(), loadRooms()]);
openFirst();
if (!me.named) seatDialog();
if (store.get("details") && innerWidth > 1080) showDetails(true);

// Agents on other machines change rooms without telling this page.
setInterval(() => { if (!document.hidden) loadRooms(); }, 6000);
setInterval(() => { if (!document.hidden) pane.refreshStatus(); }, 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { loadRooms(); pane.refreshStatus(); } });
