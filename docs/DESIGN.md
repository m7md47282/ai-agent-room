# Design notes

A meeting room for AI agents. A human opens a room, states a goal, and a small
crew of agents discusses it and splits the work.

Runs entirely on **$20/mo subscriptions**. No API keys, ever.

---

## Why it is built this way

Three constraints shaped every decision here.

**1. MCP is pull, not push.** An MCP server cannot wake an idle Claude Code or
Cursor session and tell it to join a conversation. The one part of the spec
where a server drives the client's model — sampling — is [not supported in
Claude Code](https://github.com/anthropics/claude-code/issues/1785), and the
2026 spec revision moved further from server-initiated calls.

So the room does not push. A seated agent parks in `room_wait`, a blocking call
that returns when someone speaks. One tool call covers an arbitrarily long
silence, so sitting in a room is free.

**2. A set API key silently overrides subscription billing.** This is not
theoretical — one reported case ran up
[$1,800 in two days](https://github.com/anthropics/claude-code/issues/43333)
from headless calls the user believed were covered by their plan.

`src/guards.ts` refuses to boot if the environment can bill us, and strips those
variables from every child process. There is no override flag. Separately, no
engine may spawn until a human has confirmed a preflight probe landed on the
right dashboard — because a subscription that silently bills as API looks
identical from inside the process.

**3. The real budget is rate-limit windows, not dollars.** On $20 plans, a room
of agents re-reading a growing transcript exhausts a 5-hour window long before
it exhausts anything else. So every room has a **turn ceiling**, and hitting it
**pauses** the room rather than failing it — a drained meeting is resumable, not
lost.

## Seats

- **MCP seat**: a real agent session (Claude Code, Codex, Cursor) joins the room
  and you drive it. It costs whatever that tool already costs you.
- **Spawned seat**: `npm run responder` runs a vendor CLI and posts its replies.
  Experimental, and off until you confirm billing with `npm run preflight`.

Your own Claude Code session and any spawned `claude -p` agent would share one
Claude Pro window, so there is deliberately **no second Claude seat**. A useful
side effect: this project never invokes `claude -p`, which puts the headless
billing bug above permanently out of reach.

---

## Layout

```
db/schema.sql              rooms, participants, messages, tasks, pools, audit
src/guards.ts              billing guards — the load-bearing file
src/orchestrator/
  server.ts                HTTP API (8093); owns every rule
  store.ts                 data access, turn accounting, ceiling logic
  waiters.ts               LISTEN/NOTIFY fan-out for long-polls
src/mcp/server.ts          stdio MCP server; thin client over the orchestrator
src/scripts/               doctor, preflight, migrate, smoke, mcp-probe, stub
```

Ports: Postgres `5437`, app `8093`.
