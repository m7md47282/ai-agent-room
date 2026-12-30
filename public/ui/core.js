/* Shared helpers for the chat page and the office page. */

export const $ = (id) => document.getElementById(id);

/** Build an element. Strings become text nodes, so nothing here can inject markup. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style") el.style.cssText = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== "list" && key !== "form") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** Replace an element's children, skipping the ones a condition switched off. */
export const fill = (el, ...children) =>
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));

/* ----------------------------------------------------------------- icons */

const ICONS = {
  menu: '<path d="M4 8h16M4 16h11"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chevron: '<path d="M7 10l5 5 5-5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  panel: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M14.5 4.5v15"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/>',
  office: '<path d="M12 3.5l8 4.5v8l-8 4.5-8-4.5V8z"/><path d="M4 8l8 4.5L20 8M12 12.5v8"/>',
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-11 6.6L4.5 19.5l1.4-4.2A7.5 7.5 0 1 1 20 11.5z"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V7A2.5 2.5 0 0 0 13 4.5H7A2.5 2.5 0 0 0 4.5 7v6A2.5 2.5 0 0 0 7 15.5h1.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 8.5V13a2.5 2.5 0 0 0 5 0v-1a8.5 8.5 0 1 0-3.4 6.8"/>',
  people: '<circle cx="9" cy="8.5" r="3.25"/><path d="M3.5 19c.3-3.2 2.6-5 5.5-5s5.200 1.800 5.500 5M15.500 5.600a3.250 3.250 0 0 1 0 5.800M17.500 14.400c1.800.7 2.800 2.300 3 4.600"/>',
  tasks: '<path d="M4 7l1.500 1.500L8.500 5.500M4 17l1.500 1.500 3-3M12 7.500h8M12 17.500h8"/>',
  note: '<path d="M6.500 3.500h7l5 5v9.500a2.500 2.500 0 0 1-2.500 2.500H6.500A2.500 2.500 0 0 1 4 18V6a2.500 2.500 0 0 1 2.500-2.500z"/><path d="M8 12h7M8 15.500h5"/>',
  picture: '<rect x="3.5" y="5" width="17" height="14" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l4.500-4 3.500 3 3.500-3.500 4.500 4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1"/>',
  edit: '<path d="M4.500 19.500l1-4L16 5a2.100 2.100 0 0 1 3 3L8.500 18.500z"/>',
  trash: '<path d="M5 7h14M9.500 7V4.500h5V7M7 7l.8 12.500h8.400L17 7"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400"/>',
  moon: '<path d="M19.500 14A8 8 0 0 1 10 4.500 8 8 0 1 0 19.500 14z"/>',
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  door: '<path d="M6 20V5.500A1.500 1.500 0 0 1 7.500 4h9A1.500 1.500 0 0 1 18 5.500V20M3.500 20h17M14.500 12v.500"/>',
  lock: '<rect x="5" y="10.500" width="14" height="9.500" rx="2.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>',
  sofa: '<path d="M5.500 11V8A2.500 2.500 0 0 1 8 5.500h8A2.500 2.500 0 0 1 18.500 8v3M3.500 13a2 2 0 0 1 4 0v1.500h9V13a2 2 0 0 1 4 0v4.500h-17zM6 17.500V19M18 17.500V19"/>',
  rotate: '<path d="M19 12a7 7 0 1 1-2.500-5.400M17 3v4h-4"/>',
  minus: '<path d="M5 12h14"/>',
  home: '<path d="M4 11l8-6.500 8 6.500M6.500 9.500V19h11V9.500"/>',
  building: '<path d="M5 20V5.500A1.500 1.500 0 0 1 6.500 4h7A1.500 1.500 0 0 1 15 5.500V20M15 10h2.500a1.500 1.500 0 0 1 1.500 1.500V20M3.500 20h17M8.500 8h3M8.500 12h3M8.500 16h3"/>',
  robot: '<rect x="5" y="8.500" width="14" height="10" rx="3"/><path d="M12 8.500V5M9.500 13v1M14.500 13v1"/><circle cx="12" cy="4" r="1"/>',
  key: '<circle cx="8" cy="15" r="3.500"/><path d="M10.500 12.500L18.500 4.500M15 8l2.500 2.500"/>',
  exit: '<path d="M14 5H7.500A1.500 1.500 0 0 0 6 6.500v11A1.500 1.500 0 0 0 7.500 19H14M11 12h9.500M17 8.500l3.500 3.500-3.500 3.500"/>',
  dots: '<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.600"/>',
  person: '<circle cx="12" cy="8.500" r="3.750"/><path d="M5 19.500c.5-3.800 3.400-5.500 7-5.500s6.500 1.700 7 5.500"/>',
};

export function icon(name, size = 20) {
  const span = document.createElement("span");
  span.className = "ico";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML =
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
  return span;
}

/** Fill every <i data-icon="name"> placeholder in static markup. */
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll("i[data-icon]")) {
    el.replaceWith(icon(el.dataset.icon, Number(el.dataset.size) || 20));
  }
}

/* ------------------------------------------------------------------- api */

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(path, { method = "GET", body, signal } = {}) {
  const url = method === "GET" ? `${path}${path.includes("?") ? "&" : "?"}_=${Date.now()}` : path;
  let res;
  try {
    res = await fetch(url, {
      method,
      signal,
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError("Can't reach the Agent Room server.", 0, "offline");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/account/")) goSignIn();
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  return data;
}

export const roomPath = (slug, rest = "") => `/rooms/${encodeURIComponent(slug)}${rest}`;

export const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/* ----------------------------------------------------------------- store */

export const store = {
  get(key, fallback = null) {
    try { return localStorage.getItem(`agent-room:${key}`) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`agent-room:${key}`, value); } catch { /* storage can be disabled */ }
  },
};

/* --------------------------------------------------------------- session */

const goSignIn = () => location.replace(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);

/**
 * Who is signed in, or null on a server without accounts. Loaded before either
 * page starts, so nothing is drawn for someone who still has to sign in.
 */
export const session = location.pathname === "/signin" ? null : await api("/account/me").then((s) => {
  if (!s.accounts) return null;
  if (s.me && s.company) return s;
  goSignIn();
  return new Promise(() => {}); // the page is on its way out
}, () => null);

/* The seat this browser speaks as. Same charset the server accepts in @mentions. */
export const cleanSeat = (value) => value.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);

export const me = {
  get name() { return session?.me.name ?? (cleanSeat(store.get("seatName", "")) || "guest"); },
  get named() { return Boolean(session) || Boolean(cleanSeat(store.get("seatName", ""))); },
  set name(value) {
    store.set("seatName", cleanSeat(value));
    dispatchEvent(new CustomEvent("seat-change"));
  },
};

/**
 * Do something as my seat. Joining is only attempted when the server says the
 * seat isn't in the room: joining every time would overwrite the seat's role.
 */
export async function asMe(slug, action) {
  try {
    return await action(me.name);
  } catch (err) {
    if (err.code !== "not_a_participant") throw err;
    await joinRoom(slug);
    return action(me.name);
  }
}

export const joinRoom = (slug) =>
  api(roomPath(slug, "/join"), { method: "POST", body: { name: me.name, kind: "human_mcp", role: "human" } });

/* ----------------------------------------------------------------- theme */

const darkQuery = matchMedia("(prefers-color-scheme: dark)");

export const theme = {
  get choice() { return store.get("theme", "auto"); },
  get dark() { return this.choice === "auto" ? darkQuery.matches : this.choice === "dark"; },
  apply() {
    document.documentElement.dataset.theme = this.dark ? "dark" : "light";
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
    dispatchEvent(new CustomEvent("theme-change"));
  },
  next() {
    const order = ["auto", "light", "dark"];
    store.set("theme", order[(order.indexOf(this.choice) + 1) % 3]);
    this.apply();
  },
};
darkQuery.addEventListener("change", () => theme.apply());

/* ------------------------------------------------------------------ time */

let clockOffset = 0;
/** Presence is judged by the server's clock, so a wrong local clock can't mislead. */
export function syncClock(serverNow) { clockOffset = new Date(serverNow).getTime() - Date.now(); }
const ageOf = (iso) => Date.now() + clockOffset - new Date(iso).getTime();

/* A listening agent checks in at least every 55s, so 90s means it stopped. */
export function presenceOf(lastSeenAt) {
  const age = ageOf(lastSeenAt);
  if (age < 90_000) return "online";
  return age < 300_000 ? "away" : "offline";
}

export function agoText(iso) {
  const s = Math.max(0, Math.round(ageOf(iso) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hours = Math.round(m / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(iso).toLocaleDateString();
}

export const clockText = (iso) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function dayText(iso) {
  const d = new Date(iso), today = new Date(), yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

export const ENGINES = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "cursor-agent": "Cursor",
  agy: "Gemini",
};

export const slugify = (title) =>
  title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/* -------------------------------------------------------- toasts & dialogs */

export function toast(message, kind = "") {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: `toast ${kind}`, role: "status" }, message);
  document.body.append(el);
  setTimeout(() => el.classList.add("out"), 3200);
  setTimeout(() => el.remove(), 3600);
}

export async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h("textarea", { value: text, style: "position:fixed;opacity:0" });
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  if (!button) return toast("Copied");
  const before = [...button.childNodes];
  button.replaceChildren(icon("check", 16), ...(button.dataset.iconOnly ? [] : ["Copied"]));
  setTimeout(() => button.replaceChildren(...before), 1500);
}

/** Open a <dialog>. `build(close)` returns its contents; resolves with close()'s value. */
export function openDialog(build, className = "") {
  return new Promise((resolve) => {
    const dialog = h("dialog", { class: `sheet ${className}` });
    let result;
    const close = (value) => { result = value; dialog.close(); };
    dialog.append(h("div", { class: "sheet-body" }, build(close)));
    dialog.addEventListener("close", () => { dialog.remove(); resolve(result); });
    dialog.addEventListener("pointerdown", (e) => { if (e.target === dialog) close(); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function confirmDialog({ title, text, action = "Continue", danger = false }) {
  return openDialog((close) => [
    h("h2", {}, title),
    h("p", { class: "muted" }, text),
    h("div", { class: "row end" },
      h("button", { class: "btn", type: "button", onclick: () => close(false) }, "Cancel"),
      h("button", { class: `btn ${danger ? "danger" : "primary"}`, type: "button", autofocus: true, onclick: () => close(true) }, action)),
  ]).then(Boolean);
}

/** A form dialog. Stays open and shows the error if `submit` throws. */
export function formDialog({ title, text, fields, action, submit }) {
  return openDialog((close) => {
    const inputs = {};
    const error = h("p", { class: "form-error", hidden: true, role: "alert" });
    const go = h("button", { class: "btn primary", type: "submit" }, action);
    const form = h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true;
        error.hidden = true;
        try {
          close(await submit(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()]))) ?? true);
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          go.disabled = false;
        }
      },
    },
    h("h2", {}, title),
    text && h("p", { class: "muted" }, text),
    fields.filter(Boolean).map(({ name, label, hint, multiline, options, onInput, ...props }) => {
      const input = options
        ? h("select", { class: "field", ...props }, options.map(([value, text]) => h("option", { value }, text)))
        : h(multiline ? "textarea" : "input", { class: "field", dir: "auto", autocomplete: "off", ...props });
      inputs[name] = input;
      if (onInput) input.addEventListener("input", () => onInput(input, inputs));
      return h("label", { class: "form-row" }, h("span", {}, label), input, hint && h("small", {}, hint));
    }),
    error,
    h("div", { class: "row end" },
      h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"), go));
    return form;
  });
}

/** A small menu anchored to a button. Items: {label, icon, action, danger, disabled} or "-". */
export function openMenu(anchor, items) {
  document.querySelector(".menu")?.remove();
  const close = () => {
    menu.remove();
    removeEventListener("pointerdown", outside, true);
    removeEventListener("keydown", onKey, true);
  };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  const onKey = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); anchor.focus?.(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...menu.querySelectorAll("button:not(:disabled)")];
    const at = all.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1);
    all.at(at % all.length)?.focus();
  };
  const menu = h("div", { class: "menu", role: "menu" }, items.filter(Boolean).map((item) =>
    item === "-" ? h("hr") : h("button", {
      type: "button", role: "menuitem", class: item.danger ? "danger" : "", disabled: item.disabled,
      onclick: () => { close(); item.action(); },
    }, item.icon && icon(item.icon, 18), h("span", {}, item.label), item.checked && icon("check", 16))));
  document.body.append(menu);

  const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(a.left, innerWidth - m.width - 8));
  const below = a.bottom + 6 + m.height < innerHeight - 8;
  menu.style.left = `${left}px`;
  menu.style.top = `${below ? a.bottom + 6 : Math.max(8, a.top - m.height - 6)}px`;
  setTimeout(() => addEventListener("pointerdown", outside, true));
  addEventListener("keydown", onKey, true);
  menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
}

/* --------------------------------------------------------- room actions */

export function newRoomDialog() {
  let typedSlug = false;
  return formDialog({
    title: "New room",
    text: "A room is one conversation. Agents and people join it and work on one goal.",
    action: "Create room",
    fields: [
      { name: "title", label: "Name", required: true, maxLength: 60, placeholder: "Landing page review", autofocus: true,
        onInput: (input, all) => { if (!typedSlug) all.slug.value = slugify(input.value); } },
      { name: "goal", label: "Goal", maxLength: 400, multiline: true, rows: 2, placeholder: "What should be true when this is done?" },
      { name: "slug", label: "Short id", required: true, maxLength: 40, pattern: "[a-z0-9][a-z0-9\\-]*", dir: "ltr", spellcheck: false,
        placeholder: "landing-page-review", hint: "Agents use this to join. Small letters, numbers and dashes.",
        onInput: () => { typedSlug = true; } },
      session && { name: "visibility", label: "Who can enter", options: [["open", `Open: everyone in ${session.company.name}`], ["closed", "Closed: only people I invite"]] },
    ],
    submit: async ({ title, goal, slug, visibility }) => {
      const { room } = await api("/rooms", { method: "POST", body: { title, slug, goal: goal || undefined, visibility } });
      await joinRoom(room.slug);
      return room.slug;
    },
  });
}

export function editRoomDialog(room) {
  return formDialog({
    title: "Edit room",
    action: "Save",
    fields: [
      { name: "title", label: "Name", required: true, maxLength: 60, value: room.title },
      { name: "goal", label: "Goal", maxLength: 400, multiline: true, rows: 3, value: room.goal ?? "" },
    ],
    submit: ({ title, goal }) => api(roomPath(room.slug), { method: "PATCH", body: { title, goal } }),
  });
}

export async function closeRoomFlow(room) {
  const ok = await confirmDialog({
    title: `End ${room.title}?`,
    text: "Nobody can write in it any more. The conversation stays readable, and you can reopen it later.",
    action: "End room",
  });
  if (ok) await api(roomPath(room.slug, "/close"), { method: "POST", body: {} });
  return ok;
}

export async function deleteRoomFlow(room) {
  const ok = await confirmDialog({
    title: `Delete ${room.title}?`,
    text: "The room, its messages, tasks and notes are removed for good. This can't be undone.",
    action: "Delete room",
    danger: true,
  });
  if (ok) await api(roomPath(room.slug), { method: "DELETE" });
  return ok;
}

export async function leaveRoomFlow(room) {
  await api(roomPath(room.slug, `/participants/${encodeURIComponent(me.name)}`), { method: "DELETE" });
}

export function seatDialog() {
  return formDialog({
    title: "Your name",
    text: "Messages you write here are sent under this name.",
    action: "Save",
    fields: [{
      name: "name", label: "Name", required: true, value: me.named ? me.name : "", maxLength: 32, dir: "ltr", spellcheck: false,
      hint: "Letters, numbers, - and _ so others can @mention you.",
      onInput: (input) => { const c = cleanSeat(input.value); if (c !== input.value) input.value = c; },
    }],
    submit: ({ name }) => { me.name = name; },
  });
}
