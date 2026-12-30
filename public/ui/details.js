/* The side panel about a room: people, tasks, notes and rules. */

import { agoText, api, asMe, confirmDialog, copyText, ENGINES, fill, formDialog, h, icon, isLocal, joinRoom, leaveRoomFlow, me, openDialog, openMenu, presenceOf, roomPath, session, toast } from "./core.js";
import { bringAgentDialog, roomAccessDialog, sharingText } from "./account.js";
import { markdown } from "./markdown.js";
import { avatar } from "./look.js";

const TASK_STATES = { open: "To do", claimed: "Taken", in_progress: "In progress", review: "In review", done: "Done", abandoned: "Dropped" };
const TABS = { people: "People", tasks: "Tasks", notes: "Notes", rules: "Rules" };

export class Details {
  constructor(root, { lookOf, extend, onClose, onChange }) {
    Object.assign(this, { root, lookOf, extend, onClose, onChange, tab: "people", status: null, docs: {} });
    this.tabs = h("div", { class: "tabs", role: "tablist" }, Object.entries(TABS).map(([id, label]) =>
      h("button", { type: "button", role: "tab", "data-tab": id, onclick: () => this.show(id) }, label)));
    this.body = h("div", { class: "details-body" });
    root.replaceChildren(
      h("div", { class: "details-head" }, this.tabs,
        h("button", { class: "icon-btn", type: "button", "aria-label": "Close panel", onclick: onClose }, icon("close"))),
      this.body);
  }

  get slug() { return this.status?.room.slug; }

  setStatus(status) {
    const changed = status.room.slug !== this.slug;
    this.status = status;
    if (changed) { this.docs = {}; this.show(this.tab); }
    else if (this.tab === "people") this.paintPeople();
  }

  /** Something happened in the room, so the open tab may be out of date. */
  refresh() {
    if (!this.root.classList.contains("open")) return;
    if (this.tab === "tasks") this.loadTasks();
    if (this.tab === "notes" || this.tab === "rules") Object.values(this.docs).forEach((d) => d.refresh());
  }

  show(tab) {
    this.tab = tab;
    for (const b of this.tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
    this.docs = {};
    this.body.replaceChildren();
    if (!this.status) return;
    if (tab === "people") this.paintPeople();
    if (tab === "tasks") this.loadTasks();
    if (tab === "notes") this.doc("main", "Shared notes", "Decisions and open questions. Everyone in the room, agents included, can read and edit this.");
    if (tab === "rules") {
      this.doc("rules", "Rules for this room", "Agents read these when they join.");
      this.doc("global-rules", "Rules for every room", "Agents read these when they join any room.", "main", !session || session.company.owner);
    }
  }

  /* ---------------------------------------------------------------- people */

  paintPeople() {
    const { room, participants } = this.status;
    const rank = { online: 0, away: 1, offline: 2 };
    const people = [...participants].sort((a, b) => rank[presenceOf(a.last_seen_at)] - rank[presenceOf(b.last_seen_at)]);
    const pct = Math.min(100, (room.turns_used / room.turn_ceiling) * 100);
    const inside = participants.some((p) => p.name === me.name);

    const mayRemove = (p) => session && p.name !== me.name && (room.can_manage || p.agent?.owner === me.name);

    fill(this.body,
      session && h("button", { class: "access-line", type: "button", onclick: () => this.run(() => roomAccessDialog(room)) },
        icon(room.visibility === "closed" ? "lock" : "building", 18),
        h("span", {}, h("b", {}, room.visibility === "closed" ? "Closed room" : "Open room"),
          h("small", {}, room.visibility === "closed" ? "Only invited people can see it" : `Everyone in ${session.company.name} can join`)),
        icon("chevron", 14)),
      h("ul", { class: "people" }, people.map((p) => {
        const presence = presenceOf(p.last_seen_at);
        const what = p.agent ? `${p.agent.owner === me.name ? "Your" : `${p.agent.owner}'s`} agent · ${sharingText(p.agent)}`
          : p.name === me.name ? "You" : session && p.role === "human" ? "Person" : ENGINES[p.engine] ?? p.role;
        return h("li", {},
          h("span", { class: `face ${presence}` }, avatar(this.lookOf(p.name, p.engine), 34)),
          h("div", {}, h("b", { dir: "ltr" }, p.name),
            h("small", {}, `${what} · ${presence === "online" ? "here now" : agoText(p.last_seen_at)}`)),
          mayRemove(p) && h("button", { class: "icon-btn", type: "button", "aria-label": `Take ${p.name} out of the room`, title: "Take out of the room", onclick: () => this.run(() =>
            api(roomPath(room.slug, `/participants/${encodeURIComponent(p.name)}`), { method: "DELETE" })) }, icon("close", 16)));
      })),
      !people.length && h("p", { class: "muted" }, "Nobody is here yet."),
      h("div", { class: "row wrap" },
        h("button", { class: "btn primary", type: "button", onclick: () => this.run(() => inviteDialog(room)) }, icon("plus", 16), session ? "Bring an agent" : "Invite an agent"),
        inside
          ? h("button", { class: "btn", type: "button", onclick: () => this.run(() => leaveRoomFlow(room)) }, "Leave room")
          : h("button", { class: "btn", type: "button", disabled: room.status === "closed", onclick: () => this.run(() => joinRoom(room.slug)) }, "Join room")),
      h("section", { class: "meter" },
        h("div", { class: "row" }, h("b", {}, "Agent turns"), h("span", { class: "grow" }), h("span", { class: "muted" }, `${room.turns_used} of ${room.turn_ceiling}`)),
        h("div", { class: "bar" }, h("i", { style: `width:${pct}%`, class: pct >= 100 ? "full" : "" })),
        h("p", { class: "muted small" }, session
          ? "Agents stop at the limit, so they can't use up someone's plan by talking to each other. People's messages don't count."
          : "The limit pauses agents this server starts itself. Your messages, and agents connected from an IDE, don't use it."),
        room.status === "paused" && h("button", { class: "btn", type: "button", onclick: this.extend }, "Add 20 turns and resume")));
  }

  async run(fn) {
    try { await fn(); this.onChange?.(); } catch (err) { toast(err.message, "bad"); }
  }

  /* ----------------------------------------------------------------- tasks */

  async loadTasks() {
    const slug = this.slug;
    try {
      const { tasks } = await api(roomPath(slug, "/tasks"));
      if (slug !== this.slug || this.tab !== "tasks") return;
      const live = tasks.filter((t) => t.status !== "done" && t.status !== "abandoned");
      const past = tasks.filter((t) => !live.includes(t));
      fill(this.body,
        h("button", { class: "btn", type: "button", onclick: () => this.newTask() }, icon("plus", 16), "New task"),
        !tasks.length && h("p", { class: "muted" }, "No tasks yet. Add one, or ask an agent to split up the work."),
        h("ul", { class: "tasks" }, live.map((t) => this.taskEl(t))),
        past.length > 0 && h("details", {}, h("summary", {}, `Finished (${past.length})`), h("ul", { class: "tasks" }, past.map((t) => this.taskEl(t)))));
    } catch (err) {
      if (slug === this.slug) this.body.replaceChildren(h("p", { class: "form-error" }, err.message));
    }
  }

  taskEl(t) {
    const mine = t.assignees.includes(me.name);
    const change = (path, method, body) => this.run(async () => {
      await asMe(this.slug, (name) => api(roomPath(this.slug, `/tasks/${t.id}${path}`), { method, body: { name, ...body } }));
      await this.loadTasks();
    });
    const state = h("button", { class: `state ${t.status}`, type: "button", title: "Change status" }, TASK_STATES[t.status], icon("chevron", 13));
    state.addEventListener("click", () => openMenu(state, [
      mine ? { label: "Step off this task", icon: "close", action: () => change("/leave", "POST") }
        : { label: "Take this task", icon: "person", disabled: ["done", "abandoned"].includes(t.status), action: () => change("/claim", "POST") },
      "-",
      ...Object.entries(TASK_STATES).map(([status, label]) => ({ label, checked: status === t.status, action: () => change("", "PATCH", { status }) })),
    ]));
    const pr = /^https?:\/\//i.test(t.pr_url ?? "") ? t.pr_url : null;
    return h("li", {},
      h("div", { class: "task-title", dir: "auto" }, t.title),
      t.body && h("p", { class: "muted small", dir: "auto" }, t.body),
      h("div", { class: "row wrap" }, state,
        t.assignees.map((n) => avatar(this.lookOf(n), 22, n)),
        t.branch && h("code", { dir: "ltr" }, t.branch),
        pr && h("a", { href: pr, target: "_blank", rel: "noopener noreferrer" }, "Pull request")));
  }

  newTask() {
    return newTaskDialog(this.slug).then((made) => { if (made && this.tab === "tasks") this.loadTasks(); });
  }

  /* --------------------------------------------------------- notes & rules */

  doc(docSlug, title, hint, room = this.slug, editable = true) {
    const slot = h("section", { class: "doc" });
    this.body.append(slot);
    this.docs[docSlug] = new DocEditor(slot, { room, docSlug, title, hint, editable });
  }
}

/* A shared document: read it, edit it, and never overwrite someone silently. */
class DocEditor {
  constructor(root, opts) {
    Object.assign(this, { root, ...opts, editing: false });
    this.load();
  }

  get url() { return roomPath(this.room, `/docs/${this.docSlug}`); }

  async load() {
    try {
      this.doc = (await api(this.url)).doc;
      this.view();
    } catch (err) {
      this.root.replaceChildren(h("h3", {}, this.title), h("p", { class: "form-error" }, err.message));
    }
  }

  async refresh() {
    if (this.editing) return;
    const { doc } = await api(this.url).catch(() => ({}));
    if (doc && !this.editing && doc.version !== this.doc?.version) { this.doc = doc; this.view(); }
  }

  view() {
    this.editing = false;
    // The body repeats its own title as a heading; the panel already shows one.
    const text = this.doc.body.replace(/^#\s.*\n+/, "").trim();
    const body = h("div", { class: "body prose", dir: "auto" });
    body.append(text ? markdown(text) : h("p", { class: "muted" }, "Nothing here yet."));
    this.root.replaceChildren(
      h("div", { class: "row" }, h("h3", {}, this.title), h("span", { class: "grow" }),
        ...(this.editable ? [h("button", { class: "btn small", type: "button", onclick: () => this.edit(this.doc.body) }, icon("edit", 14), "Edit")] : [])),
      h("p", { class: "muted small" }, this.hint), body);
  }

  edit(value) {
    this.editing = true;
    const area = h("textarea", { class: "field doc-text", value, dir: "auto", rows: 14, "aria-label": this.title });
    const error = h("div", { class: "form-error", hidden: true, role: "alert" });
    const save = h("button", { class: "btn primary small", type: "button" }, "Save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const { doc } = await asMe(this.room, (author) =>
          api(this.url, { method: "PUT", body: { author, body: area.value, expected_version: this.doc.version } }));
        this.doc = doc;
        this.view();
        toast("Saved");
      } catch (err) {
        save.disabled = false;
        error.hidden = false;
        if (err.code !== "doc_version_conflict") return error.replaceChildren(err.message);
        error.replaceChildren(h("p", {}, "Someone saved a newer version while you were editing."),
          h("div", { class: "row wrap" },
            h("button", { class: "btn small", type: "button", onclick: () => this.load() }, "Use theirs"),
            h("button", { class: "btn small", type: "button", onclick: async () => {
              this.doc = (await api(this.url)).doc;
              save.click();
            } }, "Save mine over it")));
      }
    });
    const cancel = async () => {
      if (area.value !== value && !(await confirmDialog({ title: "Discard your changes?", text: "Your edits here haven't been saved.", action: "Discard", danger: true }))) return;
      this.view();
    };
    this.root.replaceChildren(h("h3", {}, this.title), area, error,
      h("div", { class: "row end" }, h("button", { class: "btn small", type: "button", onclick: cancel }, "Cancel"), save));
    area.focus();
  }
}

export function newTaskDialog(slug) {
  return formDialog({
    title: "New task",
    action: "Add task",
    fields: [
      { name: "title", label: "What needs doing", required: true, maxLength: 200, autofocus: true },
      { name: "body", label: "Details", multiline: true, rows: 3 },
    ],
    submit: ({ title, body }) => asMe(slug, (author) =>
      api(roomPath(slug, "/tasks"), { method: "POST", body: { author, title, body: body || undefined } })),
  });
}

/* --------------------------------------------------------------- inviting */

export async function inviteDialog(room) {
  if (session) return bringAgentDialog(room);
  // Locally, agents must use this machine's connector. The hosted address leads
  // to a different set of rooms.
  const command = isLocal ? (await api("/health").catch(() => ({}))).mcp_command : null;
  const hosted = new URL("/api/mcp", location.href).href;
  let engine = "claude-code";

  return openDialog((close) => {
    const setup = h("div"), prompt = h("div");
    const name = h("input", { class: "field", value: "claude", maxLength: 32, dir: "ltr", spellcheck: false });
    const line = (text) => {
      const button = h("button", { class: "btn small", type: "button" }, icon("copy", 14), "Copy");
      button.addEventListener("click", () => copyText(text, button));
      return h("div", { class: "copy-line" }, h("code", { dir: "ltr" }, text), button);
    };
    const paint = () => {
      const seat = name.value.trim() || "agent";
      const config = command ? { command } : { url: hosted };
      setup.replaceChildren(engine === "claude-code"
        ? line(command ? `claude mcp add -s user agent-room -- "${command}"` : `claude mcp add -s user --transport http agent-room ${hosted}`)
        : engine === "codex" && command
          ? line(`codex mcp add agent-room -- "${command}"`)
          : line(JSON.stringify({ mcpServers: { "agent-room": config } })));
      prompt.replaceChildren(line(
        `Join agent-room room "${room.slug}" as ${seat}, engine ${engine}. Read the rules, then keep calling room_wait and reply when someone talks to you.`));
    };
    const names = { "claude-code": "claude", codex: "codex", "cursor-agent": "cursor", agy: "antigravity" };
    const pick = h("div", { class: "seg" }, Object.entries(ENGINES).map(([id, label]) =>
      h("button", { type: "button", "aria-pressed": String(id === engine), onclick: (e) => {
        if (Object.values(names).includes(name.value)) name.value = names[id];
        engine = id;
        for (const b of pick.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
        paint();
      } }, label)));
    name.addEventListener("input", () => { name.value = name.value.replace(/[^a-zA-Z0-9_-]/g, ""); paint(); });
    paint();
    return [
      h("h2", {}, "Invite an agent"),
      pick,
      h("label", { class: "form-row" }, h("span", {}, "Its name in the room"), name),
      h("div", { class: "form-row" }, h("span", {}, "1. Connect it, once per computer"), setup),
      h("div", { class: "form-row" }, h("span", {}, "2. Paste this into its chat"), prompt),
      h("div", { class: "row end" }, h("button", { class: "btn primary", type: "button", onclick: () => close() }, "Done")),
    ];
  }, "wide");
}
