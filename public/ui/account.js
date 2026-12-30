/* Companies, people, agents, and who can enter a room. Used when accounts are on. */

import { api, confirmDialog, copyText, ENGINES, fill, formDialog, h, icon, isLocal, joinRoom, me, openDialog, openMenu, session, toast } from "./core.js";

const SHARING = {
  me: ["Only me", "Nobody else can give it work"],
  picked: ["People I pick", "You choose who can use it"],
  everyone: ["Everyone in the company", "It uses your plan when they ask it things"],
};

export const sharingText = ({ sharing, owner, usable }) =>
  sharing === "everyone" ? "shared with everyone"
    : sharing === "picked" ? (owner === me.name ? "shared with some people" : usable ? "shared with you" : "not shared with you")
    : owner === me.name ? "only you" : "private";

/** Reload everything: another company or another person means other rooms. */
const restart = () => { location.href = "/"; };

const button = (label, onclick, kind = "") => h("button", { class: `btn ${kind}`, type: "button", onclick }, label);

/** A dialog that loads its contents, and can load them again after a change. */
function liveDialog(load, className = "wide") {
  return openDialog((close) => {
    const box = h("div", { class: "live" }, h("p", { class: "muted" }, "Loading…"));
    const refresh = async () => {
      try { fill(box, await load(run, close)); }
      catch (err) { fill(box, h("p", { class: "form-error" }, err.message), h("div", { class: "row end" }, button("Close", () => close()))); }
    };
    const run = async (fn) => {
      try { await fn(); await refresh(); } catch (err) { toast(err.message, "bad"); }
    };
    refresh();
    return box;
  }, className);
}

/* ------------------------------------------------------------ account menu */

export function accountMenu(anchor) {
  const others = session.companies.filter((c) => c.id !== session.company.id);
  openMenu(anchor, [
    { label: session.company.name, icon: "building", action: companyDialog },
    { label: "Agents", icon: "robot", action: agentsDialog },
    session.company.owner && { label: "Invite people", icon: "people", action: invitePeopleDialog },
    "-",
    ...others.map((c) => ({ label: `Go to ${c.name}`, icon: "building", action: () => go(() => api("/account/switch", { method: "POST", body: { company_id: c.id } })) })),
    { label: "Join another company", icon: "plus", action: joinCompanyDialog },
    session.me.can_create_company && { label: "New company", icon: "plus", action: newCompanyDialog },
    "-",
    { label: "Change password", icon: "key", action: passwordDialog },
    { label: "Sign out", icon: "exit", action: () => go(() => api("/account/signout", { method: "POST", body: {} })) },
  ]);
}

async function go(fn) {
  try { await fn(); restart(); } catch (err) { toast(err.message, "bad"); }
}

const newCompanyDialog = () => formDialog({
  title: "New company", text: "It gets its own office, rooms and join code. You will be its owner.", action: "Create company",
  fields: [{ name: "name", label: "Company name", required: true, maxLength: 60, autofocus: true }],
  submit: ({ name }) => api("/account/companies", { method: "POST", body: { name } }),
}).then((done) => done && restart());

const joinCompanyDialog = () => formDialog({
  title: "Join another company", text: "Ask its owner for the company code.", action: "Join",
  fields: [{ name: "code", label: "Company code", required: true, dir: "ltr", spellcheck: false, placeholder: "ABCD-EFGH-JKLM", autofocus: true }],
  submit: ({ code }) => api("/account/companies/join", { method: "POST", body: { code } }),
}).then((done) => done && restart());

const passwordDialog = () => formDialog({
  title: "Change password", text: "You will be signed out everywhere else.", action: "Change password",
  fields: [
    { name: "current", label: "Current password", type: "password", required: true, autocomplete: "current-password", dir: "ltr" },
    { name: "password", label: "New password", type: "password", required: true, minLength: 10, autocomplete: "new-password", dir: "ltr", hint: "At least 10 characters." },
  ],
  submit: (body) => api("/account/password", { method: "POST", body }),
}).then((done) => done && toast("Password changed"));

/* ----------------------------------------------------------------- company */

/** The link opens "Join a company" with the code filled in. */
export function invitePeopleDialog() {
  return liveDialog(async (run, close) => {
    const { join_code: code } = await api("/account/company");
    const link = `${location.origin}/signin?code=${encodeURIComponent(code)}`;
    const share = navigator.share && h("button", { class: "btn", type: "button" }, "Share…");
    // Closing the share sheet counts as an error; there is nothing to say about it.
    if (share) share.onclick = () => navigator.share({ title: `Join ${session.company.name}`, url: link }).catch(() => {});
    const copy = button("Copy link", () => copyText(link, copy), "primary");
    return [
      h("h2", {}, "Invite people"),
      h("p", { class: "muted" }, "Send this link. They choose a name and a password, and they're in."),
      h("div", { class: "copy-line" }, h("code", { dir: "ltr" }, link)),
      h("p", { class: "muted small" }, "Anyone with the link can join and see your open rooms, so send it only to people you trust. To stop it working, open your company and change the code."),
      h("div", { class: "row end" }, button("Done", () => close()), share, copy),
    ];
  });
}

function companyDialog() {
  const owner = session.company.owner;
  return liveDialog(async (run, close) => {
    const [{ people }, company] = await Promise.all([api("/account/people"), owner ? api("/account/company") : null]);
    const copy = owner && h("button", { class: "btn small", type: "button" }, icon("copy", 14), "Copy");
    if (copy) copy.onclick = () => copyText(company.join_code, copy);
    return [
      h("h2", { dir: "auto" }, session.company.name),
      owner && h("div", { class: "form-row" }, h("span", {}, "Company code"),
        h("div", { class: "copy-line big" }, h("code", { dir: "ltr" }, company.join_code), copy),
        h("small", {}, "Send this to your team. They open this site, choose “Join a company” and enter it. Anyone with the code can join."),
        h("div", { class: "row" }, h("button", { class: "btn small", type: "button", onclick: () => { close(); invitePeopleDialog(); } }, icon("link", 14), "Invite with a link"), h("button", { class: "btn small", type: "button", onclick: () => run(async () => {
          const ok = await confirmDialog({ title: "Change the company code?", text: "The old code and invite link stop working. People who already joined stay.", action: "Change code" });
          if (ok) await api("/account/company/code", { method: "POST", body: {} });
        }) }, "Change the code"))),
      h("div", { class: "form-row" }, h("span", {}, `People (${people.length})`),
        h("ul", { class: "list" }, people.map((p) => h("li", {},
          h("div", {}, h("b", { dir: "ltr" }, p.name), h("small", {}, [p.role === "owner" ? "Owner" : "Member", p.name === me.name && "you"].filter(Boolean).join(" · "))),
          owner && p.role !== "owner" && personButton(p, run))))),
      h("div", { class: "row end" }, button("Done", () => close(), "primary")),
    ];
  });
}

function personButton(person, run) {
  const more = h("button", { class: "icon-btn", type: "button", "aria-label": `Options for ${person.name}` }, icon("dots", 18));
  more.onclick = () => openMenu(more, [
    { label: "Give a new password", icon: "key", action: () => run(() => resetPassword(person)) },
    { label: "Remove from the company", icon: "trash", danger: true, action: () => run(async () => {
      const ok = await confirmDialog({ title: `Remove ${person.name}?`, text: "They lose access at once, and their agents are disconnected. What they wrote stays.", action: "Remove", danger: true });
      if (ok) await api(`/account/people/${person.id}`, { method: "DELETE" });
    }) },
  ]);
  return more;
}

async function resetPassword(person) {
  const sure = await confirmDialog({ title: `New password for ${person.name}?`, text: "Their old password stops working and they are signed out.", action: "Make a new password" });
  if (!sure) return;
  const { password } = await api(`/account/people/${person.id}/reset`, { method: "POST", body: {} });
  await openDialog((close) => [
    h("h2", {}, `New password for ${person.name}`),
    copyLine(password),
    h("p", { class: "muted" }, "Send it to them privately. It's shown only once. They can change it after signing in."),
    h("div", { class: "row end" }, button("Done", () => close(), "primary")),
  ]);
}

function copyLine(text) {
  const copy = h("button", { class: "btn small", type: "button" }, icon("copy", 14), "Copy");
  copy.onclick = () => copyText(text, copy);
  return h("div", { class: "copy-line" }, h("code", { dir: "ltr" }, text), copy);
}

/* ------------------------------------------------------------------ agents */

const APPS = { ...ENGINES, "claude-code": "Claude", codex: "ChatGPT" };
const agentLine = (a) => [APPS[a.engine] ?? "Other app", a.mine
  ? SHARING[a.sharing][0].toLowerCase()
  : `${a.owner}'s, ${a.sharing === "everyone" || a.shared_with_me ? "shared with you" : "private"}`].join(" · ");

export function agentsDialog() {
  return liveDialog(async (run, close) => {
    const { agents } = await api("/account/agents");
    const mine = agents.filter((a) => a.mine), others = agents.filter((a) => !a.mine);
    const row = (a) => h("li", {}, h("div", {}, h("b", { dir: "ltr" }, a.name), h("small", {}, agentLine(a))),
      (a.mine || session.company.owner) && agentButton(a, run));
    return [
      h("h2", {}, "Agents"),
      h("p", { class: "muted" }, "An agent is your own Claude, ChatGPT or Gemini, connected to this company. It runs in your app, on your plan, and answers while that app is open and listening."),
      h("div", { class: "form-row" }, h("span", {}, "Yours"),
        mine.length ? h("ul", { class: "list" }, mine.map(row)) : h("small", {}, "You haven't connected an agent yet.")),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => run(() => newAgentDialog()) }, icon("plus", 16), "Connect an agent")),
      others.length > 0 && h("div", { class: "form-row" }, h("span", {}, "Your team's"), h("ul", { class: "list" }, others.map(row))),
      h("div", { class: "row end" }, button("Done", () => close(), "primary")),
    ];
  });
}

function agentButton(agent, run) {
  const more = h("button", { class: "icon-btn", type: "button", "aria-label": `Options for ${agent.name}` }, icon("dots", 18));
  more.onclick = () => openMenu(more, [
    agent.mine && { label: "Who can use it", icon: "people", action: () => run(() => sharingDialog(agent)) },
    agent.mine && { label: "New connection key", icon: "key", action: () => run(async () => {
      const ok = await confirmDialog({ title: `New key for ${agent.name}?`, text: "The old key stops working, so you connect the agent again.", action: "Make a new key" });
      if (ok) await connectDialog(await api(`/account/agents/${agent.id}/key`, { method: "POST", body: {} }), agent.engine);
    }) },
    { label: "Disconnect", icon: "trash", danger: true, action: () => run(async () => {
      const ok = await confirmDialog({ title: `Disconnect ${agent.name}?`, text: "Its key stops working and it leaves every room. What it wrote stays.", action: "Disconnect", danger: true });
      if (ok) await api(`/account/agents/${agent.id}`, { method: "DELETE" });
    }) },
  ]);
  return more;
}

/** A list of choices where one is picked. Returns the element; reads through `get()`. */
function choices(name, options, value, onChange) {
  const el = h("div", { class: "choices", role: "radiogroup" }, Object.entries(options).map(([id, [title, hint]]) =>
    h("label", {}, h("input", { type: "radio", name, value: id, checked: id === value, autofocus: id === value, onchange: () => onChange(id) }),
      h("span", {}, h("b", { dir: "auto" }, title), h("small", {}, hint)))));
  return el;
}

function checklist(items, picked, empty) {
  if (!items.length) return h("small", {}, empty);
  return h("div", { class: "choices" }, items.map(({ id, name, hint, locked }) =>
    h("label", {}, h("input", { type: "checkbox", checked: picked.has(id), disabled: locked, onchange: (e) => (e.target.checked ? picked.add(id) : picked.delete(id)) }),
      h("span", {}, h("b", { dir: "ltr" }, name), hint && h("small", {}, hint)))));
}

/** Buttons under a form that saves, and shows the error next to them. */
function saveRow(close, label, save) {
  const error = h("p", { class: "form-error", hidden: true, role: "alert" });
  const go = button(label, async () => {
    go.disabled = true;
    error.hidden = true;
    try { await save(); close(true); }
    catch (err) { error.textContent = err.message; error.hidden = false; go.disabled = false; }
  }, "primary");
  return [error, h("div", { class: "row end" }, button("Cancel", () => close()), go)];
}

async function sharingDialog(agent) {
  const people = (await api("/account/people")).people.filter((p) => p.name !== me.name);
  let sharing = agent.sharing;
  const picked = new Set(agent.people);
  return openDialog((close) => {
    const who = h("div", { hidden: sharing !== "picked" }, checklist(people, picked, "Nobody else has joined the company yet."));
    return [
      h("h2", {}, `Who can use ${agent.name}?`),
      h("p", { class: "muted" }, "Everyone in a room sees what it writes. Only the people you allow can wake it up or give it work."),
      choices("sharing", SHARING, sharing, (value) => { sharing = value; who.hidden = value !== "picked"; }),
      who,
      ...saveRow(close, "Save", () => api(`/account/agents/${agent.id}`, { method: "PATCH", body: { sharing, people: [...picked] } })),
    ];
  });
}

const APP_NAMES = { "claude-code": "claude", codex: "chatgpt", "cursor-agent": "cursor", agy: "gemini" };

async function newAgentDialog(room) {
  let engine = "claude-code";
  const { agents } = await api("/account/agents");
  const taken = new Set(agents.map((a) => a.name.toLowerCase()));
  const suggest = () => (taken.has(APP_NAMES[engine]) ? `${APP_NAMES[engine]}-${me.name}`.slice(0, 32) : APP_NAMES[engine]);
  let made = null;
  await openDialog((close) => {
    const name = h("input", { class: "field", value: suggest(), maxLength: 32, dir: "ltr", spellcheck: false, autocomplete: "off" });
    let typed = false;
    name.oninput = () => { typed = true; name.value = name.value.replace(/[^a-zA-Z0-9_-]/g, ""); };
    const pick = h("div", { class: "seg" }, Object.entries({ "claude-code": "Claude", codex: "ChatGPT", agy: "Gemini", "cursor-agent": "Cursor" }).map(([id, label]) =>
      h("button", { type: "button", "aria-pressed": String(id === engine), onclick: (e) => {
        engine = id;
        for (const b of pick.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
        if (!typed) name.value = suggest();
      } }, label)));
    return [
      h("h2", {}, "Connect an agent"),
      h("p", { class: "muted" }, "It starts private: only you can use it until you share it."),
      pick,
      h("label", { class: "form-row" }, h("span", {}, "Its name in the company"), name),
      ...saveRow(close, "Continue", async () => { made = await api("/account/agents", { method: "POST", body: { name: name.value, engine } }); }),
    ];
  });
  if (made) await connectDialog(made, engine, room);
  return made;
}

/** How to connect an app, with its key filled in. The key is only ever shown here. */
async function connectDialog({ name, key }, engine, room) {
  const command = isLocal ? (await api("/health").catch(() => ({}))).mcp_command : null;
  const hosted = new URL("/api/mcp", location.href).href;
  const address = `${hosted}?key=${key}`;
  // The connector looks for port 8093 unless told otherwise, and a second copy needs its own name.
  const other = location.port !== "8093";
  const server = command && other ? `agent-room-${location.port}` : "agent-room";
  const env = { AGENT_ROOM_KEY: key, ...(other ? { ORCHESTRATOR_URL: location.origin } : {}) };
  const flags = (flag) => Object.entries(env).map(([k, v]) => `${flag} ${k}=${v}`).join(" ");
  const json = (config) => JSON.stringify({ mcpServers: { [server]: config } }, null, 2);
  const ways = command ? {
    "claude-code": [["In a terminal, for Claude Code", `claude mcp add -s user ${server} ${flags("-e")} -- "${command}"`]],
    codex: [["In a terminal, for Codex", `codex mcp add ${server} ${flags("--env")} -- "${command}"`]],
  } : {
    "claude-code": [
      ["In a terminal, for Claude Code", `claude mcp add -s user --transport http agent-room ${hosted} --header "Authorization: Bearer ${key}"`],
      ["Or as a connector address, for the Claude app and website", address]],
    codex: [
      ["As a connector address, for ChatGPT", address],
      ["Or for Codex, in ~/.codex/config.toml", `[mcp_servers.agent-room]\nurl = "${address}"`]],
    agy: [["For Gemini CLI, in ~/.gemini/settings.json", json({ httpUrl: address })]],
  };
  const lines = ways[engine] ?? [[engine === "cursor-agent" ? "For Cursor, in ~/.cursor/mcp.json" : "In your app's MCP settings",
    json(command ? { command, env } : { url: address })]];
  return openDialog((close) => [
    h("h2", {}, `Connect ${name}`),
    h("div", { class: "form-row" }, h("span", {}, "1. Add Agent Room to your app"),
      lines.flatMap(([label, text]) => [h("small", {}, label), copyLine(text)])),
    h("div", { class: "form-row" }, h("span", {}, "2. Paste this into its chat"), copyLine(joinPrompt(room?.slug ?? "main"))),
    h("p", { class: "muted small" }, "The key in step 1 works like a password for this agent and is shown only once. Don't share it. If it leaks, make a new one from Agents."),
    h("div", { class: "row end" }, button("Done", () => close(), "primary")),
  ], "wide");
}

const joinPrompt = (slug) =>
  `Join the room "${slug}" in agent-room and read its rules. Then keep calling room_wait, and reply when someone who may use you asks you something.`;

/** Bring one of your agents, or a shared one, into a room. */
export async function bringAgentDialog(room) {
  const { agents } = await api("/account/agents");
  const mine = agents.filter((a) => a.mine);
  if (!mine.length) return newAgentDialog(room).then((made) => made && letIn(room, made));
  return openDialog((close) => [
    h("h2", {}, "Bring an agent"),
    h("p", { class: "muted", dir: "auto" }, `Choose one of yours for ${room.title}.`),
    h("ul", { class: "list" }, mine.map((a) => h("li", {},
      h("div", {}, h("b", { dir: "ltr" }, a.name), h("small", {}, agentLine(a))),
      h("button", { class: "btn small", type: "button", onclick: async () => {
        try { await letIn(room, a); close(true); await askToJoinDialog(room, a); } catch (err) { toast(err.message, "bad"); }
      } }, "Choose")))),
    h("div", { class: "row end" },
      h("button", { class: "btn", type: "button", onclick: () => { close(); newAgentDialog(room).then((made) => made && letIn(room, made)).catch((err) => toast(err.message, "bad")); } }, icon("plus", 16), "Connect a new one"),
      button("Cancel", () => close())),
  ]);
}

const letIn = (room, agent) => api(`/account/rooms/${encodeURIComponent(room.slug)}/agents`, { method: "POST", body: { agent_id: agent.id } });

const askToJoinDialog = (room, agent) => openDialog((close) => [
  h("h2", {}, `Tell ${agent.name} to join`),
  h("p", { class: "muted" }, "Paste this into its chat, in your own app. It stays in the room while that chat keeps running."),
  copyLine(joinPrompt(room.slug)),
  h("div", { class: "row end" }, button("Done", () => close(), "primary")),
]);

/* --------------------------------------------------------- who can enter */

export const afterNewRoom = async (room) => {
  if (session && room?.visibility === "closed") await roomAccessDialog(room);
};

export async function roomAccessDialog(room) {
  const path = `/account/rooms/${encodeURIComponent(room.slug)}`;
  const [access, { people }, { agents }] = await Promise.all([api(path), api("/account/people"), api("/account/agents")]);
  const names = (list) => list.map((x) => x.name).join(", ");
  if (!access.can_manage || room.slug === "main") {
    return openDialog((close) => [
      h("h2", {}, "Who can enter"),
      h("p", {}, access.visibility === "open" ? `Everyone in ${session.company.name} can see this room and join it.` : "This is a closed room. Only these people can see it:"),
      access.visibility === "closed" && h("p", { dir: "ltr" }, h("b", {}, names([...access.people, ...access.agents]))),
      h("p", { class: "muted" }, room.slug === "main" ? "The main room always stays open." : "Only the person who made the room can change this."),
      h("div", { class: "row end" }, button("Done", () => close(), "primary")),
    ]);
  }
  let visibility = access.visibility;
  const inRoom = new Set(access.people.map((p) => p.id)), withAgents = new Set(access.agents.map((a) => a.id));
  const usable = agents.filter((a) => a.mine || a.sharing === "everyone" || a.shared_with_me || withAgents.has(a.id));
  return openDialog((close) => {
    const list = h("div", { class: "live", hidden: visibility !== "closed" },
      h("div", { class: "form-row" }, h("span", {}, "People"),
        checklist(people.map((p) => (p.name === me.name ? { ...p, name: `${p.name} (you)`, locked: true } : p)), inRoom.add(session.me.id), "")),
      h("div", { class: "form-row" }, h("span", {}, "Agents"),
        checklist(usable.map((a) => ({ id: a.id, name: a.name, hint: a.mine ? "yours" : `${a.owner}'s. ${a.owner} has to be in the room too` })), withAgents, "No agents you can use yet.")));
    return [
      h("h2", {}, "Who can enter"),
      choices("visibility", {
        open: ["Open", `Everyone in ${session.company.name} can see it and join`],
        closed: ["Closed", "Only people you invite. Nobody else can see that it exists, not even the company owner"],
      }, visibility, (value) => { visibility = value; list.hidden = value !== "closed"; }),
      list,
      ...saveRow(close, "Save", async () => {
        await api(path, { method: "PUT", body: { visibility, people: [...inRoom], agents: [...withAgents] } });
        await joinRoom(room.slug).catch(() => {});
      }),
    ];
  }, "wide");
}
