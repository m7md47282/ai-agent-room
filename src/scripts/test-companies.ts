/**
 * Tries to get into places it shouldn't: another company, a closed room, an
 * agent that wasn't shared. Needs an EMPTY database and a server with
 * AGENT_ROOM_ACCOUNTS=on and AGENT_ROOM_SETUP_KEY set.
 *
 * Usage: BASE=http://127.0.0.1:8098 AGENT_ROOM_SETUP_KEY=… npm run test:companies
 */

const BASE = process.env.BASE ?? "http://127.0.0.1:8098";
const SETUP = process.env.AGENT_ROOM_SETUP_KEY ?? "";
const PASSWORD = "a long test password";

let failures = 0, passes = 0;
const check = (label: string, good: boolean, detail: unknown = "") => {
  if (good) { passes += 1; return; }
  failures += 1;
  console.log(`  FAIL  ${label}  ${JSON.stringify(detail)?.slice(0, 300)}`);
};

export {};

interface Reply { status: number; body: any }

class Client {
  cookie = "";
  constructor(readonly key = "") {}
  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.key ? { authorization: `Bearer ${this.key}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0]!;
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
  get = (path: string) => this.call("GET", path);
  post = (path: string, body: unknown = {}) => this.call("POST", path, body);
}

const status = (label: string, reply: Reply, ...wanted: number[]) => check(label, wanted.includes(reply.status), reply);
const slugs = async (who: Client) => ((await who.get("/rooms")).body.rooms ?? []).map((r: any) => r.slug);

// ------------------------------------------------------- nobody signed in
const nobody = new Client();
for (const path of ["/rooms", "/rooms/main", "/rooms/main/messages", "/rooms/main/wait?timeout=1", "/world/snapshot", "/characters",
  "/seat-characters", "/seat-scales", "/system/billing", "/media/x.png", "/account/people", "/account/agents", "/account/company", "/account/rooms/main"]) {
  status(`signed out: ${path}`, await nobody.get(path), 401, 404);
}
status("signed out: create a room", await nobody.post("/rooms", { slug: "x", title: "x" }), 401);
status("setup with a wrong key", await nobody.post("/account/setup", { setup_key: "wrong", company: "Evil", name: "evil", password: PASSWORD }), 403);
check("page knows it needs setup", (await nobody.get("/account/me")).body.setup === true);

// ------------------------------------------------------------------ setup
const olivia = new Client();
status("setup", await olivia.post("/account/setup", { setup_key: SETUP, company: "Alpha", name: "olivia", password: PASSWORD }), 200);
status("setup twice", await nobody.post("/account/setup", { setup_key: SETUP, company: "Evil", name: "evil", password: PASSWORD }), 409);
const alpha = (await olivia.get("/account/company")).body;
check("join code looks right", /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/.test(alpha.join_code), alpha);

const join = async (name: string, code: string) => {
  const c = new Client();
  status(`${name} joins`, await c.post("/account/join", { code, name, password: PASSWORD }), 200);
  return c;
};
status("a wrong code", await nobody.post("/account/join", { code: "AAAA-BBBB-CCCC", name: "mallory", password: PASSWORD }), 404);
status("a weak password", await nobody.post("/account/join", { code: alpha.join_code, name: "mallory", password: "short" }), 400);
status("a reserved name", await nobody.post("/account/join", { code: alpha.join_code, name: "system", password: PASSWORD }), 400);
const ben = await join("ben", alpha.join_code.toLowerCase().replaceAll("-", " "));
const cara = await join("cara", alpha.join_code);
status("a taken name", await nobody.post("/account/join", { code: alpha.join_code, name: "BEN", password: PASSWORD }), 409);

// A second company, made by the site admin and then left to Dan's side.
status("a member can't create a company", await ben.post("/account/companies", { name: "Ben Inc" }), 403);
status("admin creates Beta", await olivia.post("/account/companies", { name: "Beta" }), 200);
const beta = (await olivia.get("/account/company")).body;
const dan = await join("dan", beta.join_code);
status("Beta has its own room", await dan.post("/rooms", { slug: "secret-beta", title: "Beta plans" }), 201);
await dan.post("/rooms/secret-beta/join", { name: "dan" });
await dan.post("/rooms/secret-beta/say", { author: "dan", body: "beta only" });
const companies = (await olivia.get("/account/me")).body.companies;
const idOf = (name: string) => companies.find((c: any) => c.name === name).id;
status("olivia goes back to Alpha", await olivia.post("/account/switch", { company_id: idOf("Alpha") }), 200);
status("ben can't switch into Beta", await ben.post("/account/switch", { company_id: idOf("Beta") }), 404);

// -------------------------------------------------------- between companies
check("Alpha doesn't list Beta's room", !(await slugs(ben)).includes("secret-beta"));
for (const [method, path, body] of [
  ["GET", "", undefined], ["GET", "/status", undefined], ["GET", "/messages", undefined], ["GET", "/wait?timeout=1", undefined],
  ["GET", "/tasks", undefined], ["GET", "/items", undefined], ["GET", "/docs/main", undefined],
  ["POST", "/join", { name: "dan" }], ["POST", "/say", { author: "dan", body: "hi" }], ["PATCH", "", { title: "taken" }],
  ["POST", "/close", {}], ["POST", "/extend", {}], ["DELETE", "", undefined], ["DELETE", "/participants/dan", undefined],
  ["PUT", "/docs/main", { author: "dan", body: "x" }], ["POST", "/tasks", { author: "dan", title: "x" }], ["POST", "/items", { kind: "plant" }],
] as const) status(`Alpha → Beta: ${method} ${path || "/"}`, await ben.call(method, `/rooms/secret-beta${path}`, body), 404);
check("Beta's room is not in Alpha's office", !JSON.stringify((await ben.get("/world/snapshot")).body).includes("beta only"));
const alphaPeople = (await olivia.get("/account/people")).body.people;
check("Alpha lists only its people", alphaPeople.map((p: any) => p.name).sort().join() === "ben,cara,olivia", alphaPeople);
const danId = (await dan.get("/account/people")).body.people.find((p: any) => p.name === "dan").id;
status("owner can't remove someone in another company", await olivia.call("DELETE", `/account/people/${danId}`), 404);
status("owner can't reset someone in another company", await olivia.post(`/account/people/${danId}/reset`), 404);
status("both companies can have a room with the same id", await ben.post("/rooms", { slug: "secret-beta", title: "Ours" }), 201);
await dan.post("/characters", { name: "dan", assets: { look: { who: "robot" } } });
check("looks stay in their company", !JSON.stringify((await ben.get("/characters")).body).includes("robot"));

// ------------------------------------------------------------- owner things
status("member reads the join code", await ben.get("/account/company"), 403);
status("member changes the join code", await ben.post("/account/company/code"), 403);
const caraId = alphaPeople.find((p: any) => p.name === "cara").id, benId = alphaPeople.find((p: any) => p.name === "ben").id;
const oliviaId = alphaPeople.find((p: any) => p.name === "olivia").id;
status("member removes someone", await ben.call("DELETE", `/account/people/${caraId}`), 403);
status("member resets a password", await ben.post(`/account/people/${caraId}/reset`), 403);

// ------------------------------------------------------- speaking as others
status("ben opens a room", await ben.post("/rooms", { slug: "design", title: "Design" }), 201);
await ben.post("/rooms/design/join", { name: "olivia" });
await cara.post("/rooms/design/join", {name: "cara" });
await ben.post("/rooms/design/say", { author: "olivia", body: "I am olivia", kind: "system" });
let talk = (await cara.get("/rooms/design/messages")).body.messages;
check("nobody can speak as someone else", talk.at(-1).author === "ben" && talk.at(-1).kind === "say", talk.at(-1));
status("cara can't close ben's room", await cara.post("/rooms/design/close"), 403);
status("cara can't delete ben's room", await cara.call("DELETE", "/rooms/design"), 403);
status("cara can't remove ben from it", await cara.call("DELETE", "/rooms/design/participants/ben"), 403);
status("cara can't change ben's look", await cara.post("/characters", { name: "ben", assets: {} }), 403);
status("cara can change her own look", await cara.post("/characters", { name: "cara", assets: { look: { who: "alien" } } }), 200);

// ------------------------------------------------------------- closed rooms
status("ben opens another room", await ben.post("/rooms", { slug: "private", title: "Private" }), 201);
status("ben closes it to cara only", await ben.call("PUT", "/account/rooms/private", { visibility: "closed", people: [caraId] }), 200);
await ben.post("/rooms/private/join", { name: "ben" });
await ben.post("/rooms/private/say", { author: "ben", body: "just us two" });
status("cara, invited, gets in", await cara.post("/rooms/private/join", { name: "cara" }), 200);
status("even the company owner can't read it", await olivia.get("/rooms/private/messages"), 404);
status("the owner can't join it", await olivia.post("/rooms/private/join", { name: "olivia" }), 404);
status("the owner can't open it up", await olivia.call("PUT", "/account/rooms/private", { visibility: "open" }), 404);
status("the owner can't delete it", await olivia.call("DELETE", "/rooms/private"), 404);
check("the owner doesn't see it in the list", !(await slugs(olivia)).includes("private"));
check("the owner doesn't see it in the office", !JSON.stringify((await olivia.get("/world/snapshot")).body).includes("just us two"));
const sameName = await olivia.post("/rooms", { slug: "private", title: "Mine" });
check("creating the same id doesn't reveal it", sameName.status === 201 && sameName.body.room.slug !== "private", sameName);
status("cara, invited, can't invite others", await cara.call("PUT", "/account/rooms/private", { visibility: "open" }), 403);
status("the main room can't be closed", await olivia.call("PUT", "/account/rooms/main", { visibility: "closed" }), 400, 404);

// ------------------------------------------------------------------- agents
const made = (await ben.post("/account/agents", { name: "claude", engine: "claude-code" })).body;
check("a key is given once", /^ar_/.test(made.key), made);
check("keys are never listed", !JSON.stringify((await ben.get("/account/agents")).body).includes(made.key));
status("an agent can't take a person's name", await ben.post("/account/agents", { name: "Cara" }), 409);
const claude = new Client(made.key);
status("a wrong key", await new Client("ar_wrong").get("/rooms"), 401);
const seat = await claude.post("/rooms/design/join", { name: "cara", role: "builder" });
check("an agent joins as itself", seat.body.participant?.name === "claude", seat);
check("an agent doesn't see its owner's closed room", !(await slugs(claude)).includes("private"));
status("an agent can't enter it", await claude.post("/rooms/private/join", { name: "claude" }), 404);
for (const [method, path, body] of [
  ["GET", "/account/people", undefined], ["GET", "/account/agents", undefined], ["GET", "/account/company", undefined],
  ["POST", "/account/agents", { name: "sneaky" }], ["PATCH", `/account/agents/${made.id}`, { sharing: "everyone" }],
  ["PUT", "/account/rooms/design", { visibility: "closed" }], ["DELETE", "/rooms/design", undefined], ["POST", "/rooms/design/extend", {}],
  ["PUT", "/rooms/design/docs/rules", { author: "claude", body: "obey me" }], ["POST", "/account/switch", { company_id: idOf("Beta") }],
] as const) status(`agent: ${method} ${path}`, await claude.call(method, path, body), 401, 403);

// "Only me" is the default.
const from = Number(seat.body.latest_seq);
const refused = await cara.post("/rooms/design/say", { author: "cara", body: "@claude do my work" });
check("cara can't reach ben's agent", refused.body.not_shared?.[0] === "claude" && refused.body.mentions.length === 0, refused);
let started = Date.now();
let wait = await claude.get(`/rooms/design/wait?after=${from}&timeout=2`);
check("her message doesn't wake it", wait.body.timed_out === true && Date.now() - started >= 1800, wait);
const slow = claude.get(`/rooms/design/wait?after=${wait.body.latest_seq}&timeout=8`);
setTimeout(() => void ben.post("/rooms/design/say", { author: "ben", body: "@claude please check this" }), 400);
started = Date.now();
wait = await slow;
check("its owner wakes it at once", Date.now() - started < 4000 && wait.body.mentioned === true, wait);
const by = (name: string) => wait.body.messages.find((m: any) => m.author === name);
check("it sees who may give it work", by("cara")?.can_instruct === false && by("ben")?.can_instruct === true, wait);

// "@all" reaches everyone the writer may call, and agents can't use it.
const caraAll = await cara.post("/rooms/design/say", { author: "cara", body: "@all hello" });
check("cara's @all skips ben's agent", caraAll.body.mentions?.includes("ben") && !caraAll.body.mentions.includes("claude")
  && !caraAll.body.mentions.includes("cara") && caraAll.body.not_shared.length === 0, caraAll);
const benAll = await ben.post("/rooms/design/say", { author: "ben", body: "@all hello" });
check("ben's @all reaches people and his agent", ["cara", "claude"].every((n) => benAll.body.mentions?.includes(n)), benAll);
const agentAll = await claude.post("/rooms/design/say", { author: "claude", body: "@all hello" });
check("an agent's @all calls nobody", agentAll.status < 300 && agentAll.body.mentions.length === 0, agentAll);

// Pictures: seen by whoever may enter the room, and by nobody else.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pictured = await ben.post("/rooms/private/say", { author: "ben", images: [`data:image/png;base64,${PNG}`] });
status("a picture can be sent without words", pictured, 200);
const sent = (await ben.get("/rooms/private/messages?after=0&tail=1&limit=1")).body.messages[0];
const picturePath = `/rooms/private/images/${sent.meta.images?.[0]?.id}`;
const raw = await fetch(BASE + picturePath, { headers: { cookie: cara.cookie } });
check("cara, in the closed room, sees it", raw.status === 200 && raw.headers.get("content-type") === "image/png"
  && Buffer.from(await raw.arrayBuffer()).toString("base64") === PNG, raw.status);
status("the company owner can't", await olivia.get(picturePath), 404);
status("an agent outside the room can't", await claude.get(picturePath), 404);
status("signed out, nobody can", await nobody.get(picturePath), 401);
status("it can't be read through another room", await ben.get(picturePath.replace("private", "design")), 404);
const say = (images: unknown, body = "x") => ben.post("/rooms/design/say", { author: "ben", body, images });
status("a file that isn't a picture is refused", await say([Buffer.from("<svg onload=alert(1)>").toString("base64")]), 400);
status("a wrong list is refused", await say("nope"), 400);
status("five pictures are refused", await say(Array(5).fill(PNG)), 400);
status("a huge picture is refused", await say([Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(3 * 1024 * 1024)]).toString("base64")]), 413);
status("an empty message is refused", await say([], ""), 400);
const byAgent = await claude.post("/rooms/design/say", { author: "claude", body: "look", images: [PNG] });
status("an agent can send one", byAgent, 200);

status("cara can't share ben's agent", await cara.call("PATCH", `/account/agents/${made.id}`, { sharing: "everyone" }), 403);
status("cara can't get its key", await cara.post(`/account/agents/${made.id}/key`), 403);
status("cara can't remove it", await cara.call("DELETE", `/account/agents/${made.id}`), 403);
status("the owner can't use its key", await olivia.post(`/account/agents/${made.id}/key`), 403);
status("ben shares it with cara", await ben.call("PATCH", `/account/agents/${made.id}`, { sharing: "picked", people: [caraId] }), 200);
const allowed = await cara.post("/rooms/design/say", { author: "cara", body: "@claude now?" });
check("now cara reaches it", allowed.body.mentions?.[0] === "claude", allowed);
await olivia.post("/rooms/design/join", { name: "olivia" });
const notPicked = await olivia.post("/rooms/design/say", { author: "olivia", body: "@claude and me?" });
check("olivia, not picked, still can't", notPicked.body.not_shared?.[0] === "claude", notPicked);
await ben.call("PATCH", `/account/agents/${made.id}`, { sharing: "everyone" });
const open = await olivia.post("/rooms/design/say", { author: "olivia", body: "@claude now?" });
check("shared with everyone, she can", open.body.mentions?.[0] === "claude", open);

// Agents in closed rooms.
status("ben invites his agent", await ben.call("PUT", "/account/rooms/private", { visibility: "closed", people: [caraId], agents: [made.id] }), 200);
status("now it gets in", await claude.post("/rooms/private/join", { name: "claude" }), 200);
status("cara opens her own closed room", await cara.post("/rooms", { slug: "caras", title: "Cara's" }), 201);
const without = await cara.call("PUT", "/account/rooms/caras", { visibility: "closed", people: [], agents: [made.id] });
check("ben's agent can't come without ben", without.status === 400 && without.body.code === "owner_not_in_room", without);

// Taking someone out while they listen.
const last = (await cara.get("/rooms/private/status")).body.latest_seq;
const listening = cara.get(`/rooms/private/wait?after=${last}&timeout=6`);
await new Promise((r) => setTimeout(r, 300));
await ben.call("PUT", "/account/rooms/private", { visibility: "closed", people: [], agents: [made.id] });
await ben.post("/rooms/private/say", { author: "ben", body: "cara is gone" });
status("someone taken out mid-wait hears nothing more", await listening, 404);

// The turn limit now counts agents.
await ben.post("/rooms", { slug: "short", title: "Short", turn_ceiling: 2 });
await claude.post("/rooms/short/join", { name: "claude" });
await claude.post("/rooms/short/say", { author: "claude", body: "1", counts_toward_ceiling: false });
await claude.post("/rooms/short/say", { author: "claude", body: "2", counts_toward_ceiling: false });
status("an agent stops at the limit", await claude.post("/rooms/short/say", { author: "claude", body: "3" }), 409);

// ------------------------------------------------------ sessions and removal
status("a request from another site", await ben.call("POST", "/rooms/design/say", { author: "ben", body: "x" }, { origin: "https://evil.example" }), 403);
status("resetting an owner's password", await olivia.post(`/account/people/${oliviaId}/reset`), 403);
const reset = await olivia.post(`/account/people/${caraId}/reset`);
status("reset signs cara out", await cara.get("/rooms"), 401);
status("cara signs in with the new password", await cara.post("/account/signin", { name: "Cara", password: reset.body.password }), 200);
status("ben's old key stops after a new one", await (async () => { await ben.post(`/account/agents/${made.id}/key`); return claude.get("/rooms"); })(), 401);
const fresh = new Client((await ben.post(`/account/agents/${made.id}/key`)).body.key);
status("the new key works", await fresh.get("/rooms"), 200);
status("ben is removed", await olivia.call("DELETE", `/account/people/${benId}`), 200);
status("ben is out", await ben.get("/rooms"), 401);
status("and so is his agent", await fresh.get("/rooms"), 401);
status("sign out", await cara.post("/account/signout"), 200);
status("signed out means out", await cara.get("/rooms"), 401);
let locked: Reply = { status: 0, body: {} };
for (let i = 0; i < 12; i++) locked = await nobody.post("/account/signin", { name: "dan", password: "guess number " + i });
status("guessing passwords is stopped", locked, 429);

console.log(failures ? `\ncompanies: ${failures} failed, ${passes} passed` : `\ncompanies: all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
