/* The conversation: transcript, live updates and composer.
 * Used full-page in the chat and as the side panel in the office. */

import { api, asMe, clockText, copyText, dayText, h, icon, isLocal, me, openMenu, roomPath, seatDialog, session, store, syncClock, toast } from "./core.js";
import { markdown } from "./markdown.js";
import { avatar } from "./look.js";
import { MAX_PICTURES, picturesIn, preparePicture } from "./pictures.js";

const PAGE = 100;
const GROUP_MS = 5 * 60_000;
const COARSE = matchMedia("(pointer: coarse)");

function mentionNote(seat) {
  if (seat.everyone) return "everyone in this room";
  if (!seat.agent) return seat.role;
  return seat.agent.usable === false ? `only for ${seat.agent.owner}` : `${seat.agent.owner}'s agent`;
}

export class ChatPane {
  /**
   * @param {HTMLElement} root
   * @param {{lookOf:(name:string)=>object, onStatus?:Function, onMessages?:Function, onConnection?:Function, emptyState?:Function, onNewTask?:Function}} hooks
   */
  constructor(root, hooks) {
    this.root = root;
    this.hooks = hooks;
    this.slug = null;
    this.gen = 0;
    this.seats = [];
    this.room = null;
    this.pictures = [];
    this.build();
    addEventListener("seat-change", () => { this.paintSeat(); if (this.slug) this.open(this.slug, true); });
  }

  build() {
    this.older = h("button", { class: "btn small older", type: "button", hidden: true, onclick: () => this.loadOlder() }, "Show earlier messages");
    this.list = h("div", { class: "messages", role: "log", "aria-live": "polite" });
    this.empty = h("div", { class: "empty", hidden: true });
    this.scroller = h("div", { class: "scroller", onscroll: () => this.onScroll() }, h("div", { class: "column" }, this.older, this.empty, this.list));
    this.jump = h("button", { class: "jump", type: "button", hidden: true, "aria-label": "Go to the newest message", onclick: () => this.toBottom(true) }, icon("down", 18));

    this.input = h("textarea", {
      class: "composer-text", rows: 1, dir: "auto", autocomplete: "off", "aria-label": "Message",
      oninput: () => this.onInput(), onkeydown: (e) => this.onKey(e), onblur: () => setTimeout(() => this.closeMentions(), 150),
    });
    this.sendBtn = h("button", { class: "send", type: "submit", disabled: true, "aria-label": "Send message" }, icon("send", 18));
    this.seatBtn = h("button", { class: "seat-btn", type: "button", title: session ? "You" : "Change your name", disabled: Boolean(session), onclick: () => seatDialog() });
    this.plusBtn = h("button", { class: "icon-btn outline", type: "button", "aria-label": "Add", onclick: () => this.plusMenu() }, icon("plus", 18));
    this.mentionBox = h("div", { class: "mentions", role: "listbox", hidden: true });
    this.filePick = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: () => { this.addPictures([...this.filePick.files]); this.filePick.value = ""; } });
    this.tray = h("div", { class: "tray", hidden: true });
    this.notice = h("div", { class: "notice", hidden: true });
    this.form = h("form", { class: "composer", onsubmit: (e) => { e.preventDefault(); this.send(); } },
      this.mentionBox, this.filePick, this.tray, this.input,
      h("div", { class: "composer-row" }, this.plusBtn, h("span", { class: "grow" }), this.seatBtn, this.sendBtn));
    // Tapping anywhere on the card starts typing, as in any chat app.
    this.form.addEventListener("pointerdown", (e) => {
      if (e.target === this.form || e.target.classList.contains("composer-row") || e.target.classList.contains("grow")) {
        e.preventDefault();
        this.input.focus();
      }
    });
    this.input.addEventListener("paste", (e) => {
      const files = picturesIn(e.clipboardData);
      // Copied text can bring a picture of itself along. Then the text is what was meant.
      if (files.length && !e.clipboardData.getData("text/plain")) { e.preventDefault(); this.addPictures(files); }
    });
    this.root.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); this.form.classList.add("dropping"); } });
    this.root.addEventListener("dragleave", (e) => { if (!this.root.contains(e.relatedTarget)) this.form.classList.remove("dropping"); });
    this.root.addEventListener("drop", (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      this.form.classList.remove("dropping");
      this.addPictures(picturesIn(e.dataTransfer));
    });
    this.dock = h("div", { class: "dock" }, this.jump, h("div", { class: "column" }, this.notice, this.form));
    this.root.classList.add("chat-pane");
    this.root.replaceChildren(this.scroller, this.dock);
    this.paintSeat();
  }

  paintSeat() {
    this.seatBtn.replaceChildren(h("span", { dir: "ltr" }, me.name), ...(session ? [] : [icon("chevron", 14)]));
  }

  /* --------------------------------------------------------------- opening */

  async open(slug, keepPlace = false) {
    if (slug === this.slug && !keepPlace) return;
    this.saveDraft();
    this.stop();
    if (slug !== this.slug) this.setPictures([]);
    const gen = ++this.gen;
    this.abort = new AbortController();
    this.slug = slug;
    this.room = null;
    this.seats = [];
    this.cursor = 0;
    this.firstSeq = 0;
    this.shown = new Map();
    this.last = null;
    this.list.replaceChildren();
    this.empty.hidden = true;
    this.older.hidden = true;
    this.root.classList.add("loading");
    this.restoreDraft();

    try {
      const signal = this.abort.signal;
      const [status, page] = await Promise.all([
        api(roomPath(slug, "/status"), { signal }),
        api(roomPath(slug, `/messages?after=0&limit=${PAGE}&tail=1`), { signal }),
      ]);
      if (gen !== this.gen) return;
      this.applyStatus(status);
      for (const m of page.messages) this.append(m);
      this.firstSeq = Number(page.messages[0]?.seq ?? 1);
      this.cursor = page.latest_seq;
      this.older.hidden = this.firstSeq <= 1;
      this.paintEmpty();
      this.connection("live");
      this.hooks.onMessages?.(this.cursor);
    } catch (err) {
      if (gen !== this.gen || err.name === "AbortError") return;
      this.connection("down", err);
      if (err.code === "room_not_found") return this.hooks.onMissing?.(slug);
    } finally {
      if (gen === this.gen) this.root.classList.remove("loading");
    }
    this.toBottom();
    this.listen(gen);
    if (!isLocal) this.catchUpLoop(gen);
  }

  stop() {
    this.gen++;
    this.abort?.abort();
    this.closeMentions();
  }

  close() {
    this.saveDraft();
    this.stop();
    this.slug = null;
  }

  /* One blocking request at a time. A new open() bumps `gen` and aborts the old
     request, so two rooms can never write into the same transcript. */
  async listen(gen) {
    while (gen === this.gen) {
      try {
        const res = await api(roomPath(this.slug, `/wait?after=${this.cursor}&timeout=30`), { signal: this.abort.signal });
        if (gen !== this.gen) return;
        this.receive(res);
        this.connection("live");
      } catch (err) {
        if (gen !== this.gen || err.name === "AbortError") return;
        if (err.code === "room_not_found") return this.hooks.onMissing?.(this.slug);
        this.connection("down", err);
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  }

  /* Hosted only: the sender and the waiting request can land on different server
     instances, and then the wait never wakes. A cheap read catches up. */
  async catchUpLoop(gen) {
    while (gen === this.gen) {
      await new Promise((r) => setTimeout(r, 4000));
      if (gen !== this.gen) return;
      if (!document.hidden) await this.catchUp();
    }
  }

  async catchUp() {
    const gen = this.gen;
    try {
      const res = await api(roomPath(this.slug, `/messages?after=${this.cursor}`), { signal: this.abort.signal });
      if (gen === this.gen) this.receive(res);
    } catch { /* listen() reports the connection */ }
  }

  receive({ messages, latest_seq }) {
    if (!messages.length) return;
    const stick = this.nearBottom();
    let fresh = false;
    for (const m of messages) fresh = this.append(m) || fresh;
    this.cursor = Math.max(this.cursor, latest_seq);
    if (!fresh) return;
    this.paintEmpty();
    if (stick) this.toBottom(true);
    else this.jump.classList.add("new");
    this.hooks.onMessages?.(this.cursor);
    this.refreshStatus();
  }

  async refreshStatus() {
    if (!this.slug) return;
    const gen = this.gen;
    try {
      const status = await api(roomPath(this.slug, "/status"), { signal: this.abort.signal });
      if (gen === this.gen) this.applyStatus(status);
    } catch { /* listen() reports the connection */ }
  }

  applyStatus(status) {
    syncClock(status.now);
    this.room = status.room;
    this.seats = status.participants;
    const { status: state, title, turns_used, turn_ceiling } = status.room;
    const closed = state === "closed";
    this.input.disabled = closed;
    this.input.placeholder = closed ? "This room is closed" : COARSE.matches ? `Message ${title}` : `Message ${title}. Type @ to mention someone`;
    this.form.classList.toggle("disabled", closed);
    this.notice.hidden = state === "open";
    if (closed) {
      this.notice.replaceChildren(h("span", {}, "This room is closed. You can still read it."),
        h("button", { class: "btn small", type: "button", onclick: () => this.act(() => api(roomPath(this.slug), { method: "PATCH", body: { reopen: true } })) }, "Reopen"));
    } else if (state === "paused") {
      this.notice.replaceChildren(h("span", {}, `Agents are paused: they used ${turns_used} of ${turn_ceiling} turns. You can still write.`),
        h("button", { class: "btn small", type: "button", onclick: () => this.extend() }, "Add 20 turns"));
    }
    this.syncSend();
    this.hooks.onStatus?.(status);
  }

  extend() {
    return this.act(() => api(roomPath(this.slug, "/extend"), { method: "POST", body: { additional_turns: 20 } }));
  }

  async act(fn) {
    try {
      await fn();
      await this.refreshStatus();
    } catch (err) { toast(err.message, "bad"); }
  }

  connection(state, err) {
    if (state === this.connState) return;
    this.connState = state;
    this.root.classList.toggle("offline", state === "down");
    this.hooks.onConnection?.(state, err);
  }

  /* ------------------------------------------------------------ transcript */

  async loadOlder() {
    const gen = this.gen;
    this.older.disabled = true;
    try {
      // Seqs in a room have no gaps, so the page before `firstSeq` is known.
      const after = Math.max(0, this.firstSeq - 1 - PAGE);
      const { messages } = await api(roomPath(this.slug, `/messages?after=${after}&limit=${this.firstSeq - 1 - after}`));
      if (gen !== this.gen) return;
      const height = this.scroller.scrollHeight;
      const keep = [...this.list.childNodes];
      const lastBefore = this.last;
      this.list.replaceChildren();
      this.last = null;
      for (const m of messages) this.append(m);
      this.list.append(...keep);
      this.last = lastBefore;
      this.firstSeq = after + 1;
      this.older.hidden = after === 0;
      this.scroller.scrollTop += this.scroller.scrollHeight - height;
    } catch (err) {
      toast(err.message, "bad");
    } finally {
      this.older.disabled = false;
    }
  }

  /** Add one message. Returns false when it is already on screen. */
  append(m) {
    const seq = Number(m.seq);
    if (this.shown.has(seq)) return false;
    this.shown.set(seq, m);
    this.pending?.get(seq)?.remove();
    this.pending?.delete(seq);

    const day = new Date(m.created_at).toDateString();
    if (this.last && this.last.day !== day) this.list.append(h("div", { class: "day" }, dayText(m.created_at)));

    if (m.kind !== "say") {
      this.list.append(h("div", { class: "event", dir: "auto", title: clockText(m.created_at) }, m.body));
      this.last = { day };
      return true;
    }

    const mine = m.author === me.name;
    const at = new Date(m.created_at).getTime();
    const grouped = this.last?.author === m.author && at - this.last.at < GROUP_MS;
    this.list.append(this.messageEl(m, mine, grouped));
    this.last = { author: m.author, at, day };
    return true;
  }

  messageEl(m, mine, grouped) {
    const mentions = [...(m.meta?.mentions ?? []), ...(m.meta?.all ? ["all"] : [])];
    const body = h("div", { class: "body", dir: "auto" });
    body.append(markdown(m.body, mentions));
    const pictures = (m.meta?.images ?? []).map(({ id, src }) => {
      const url = src ?? roomPath(this.slug, `/images/${encodeURIComponent(id)}`);
      const img = h("img", { src: url, alt: `Picture from ${m.author}`, loading: "lazy", onerror: () => img.replaceWith(h("span", { class: "broken" }, "Couldn't load this picture")) });
      return src ? h("span", {}, img) : h("a", { href: url, target: "_blank", rel: "noopener", title: "Open the picture" }, img);
    });
    const copy = h("button", { class: "icon-btn tiny", type: "button", title: "Copy", "aria-label": "Copy message", "data-icon-only": "1" }, icon("copy", 16));
    copy.dataset.iconOnly = "1";
    copy.addEventListener("click", () => copyText(m.body, copy));
    return h("article", { class: `msg ${mine ? "mine" : "theirs"} ${grouped ? "grouped" : ""}` },
      !mine && !grouped && h("header", {}, avatar(this.hooks.lookOf(m.author), 26), h("b", { dir: "ltr" }, m.author)),
      pictures.length > 0 && h("div", { class: "pictures" }, pictures),
      m.body && body,
      h("footer", {}, m.body && copy, h("time", {}, clockText(m.created_at))));
  }

  paintEmpty() {
    const talked = [...this.shown.values()].some((m) => m.kind === "say");
    this.empty.hidden = talked;
    this.root.classList.toggle("fresh", !talked);
    if (!talked && this.hooks.emptyState) this.empty.replaceChildren(...this.hooks.emptyState(this));
  }

  nearBottom() {
    const s = this.scroller;
    return s.scrollHeight - s.scrollTop - s.clientHeight < 120;
  }

  toBottom(smooth = false) {
    this.jump.classList.remove("new");
    const go = () => this.scroller.scrollTo({ top: this.scroller.scrollHeight, behavior: smooth ? "smooth" : "instant" });
    // Two frames: the rows just added have no height until they are laid out.
    requestAnimationFrame(() => requestAnimationFrame(go));
  }

  onScroll() {
    this.jump.hidden = this.nearBottom();
    if (this.jump.hidden) this.jump.classList.remove("new");
  }

  /* -------------------------------------------------------------- composer */

  saveDraft() { if (this.slug) store.set(`draft:${this.slug}`, this.input.value); }
  restoreDraft() {
    this.input.value = store.get(`draft:${this.slug}`, "");
    this.grow();
    this.syncSend();
  }

  grow() {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, innerHeight * 0.4)}px`;
  }

  syncSend() {
    const nothing = !this.input.value.trim() && !this.pictures.length;
    this.sendBtn.disabled = nothing || this.room?.status === "closed";
  }

  async addPictures(files) {
    const slug = this.slug;
    if (!slug || !files.length || this.room?.status === "closed") return;
    const space = MAX_PICTURES - this.pictures.length;
    if (files.length > space) toast(`Up to ${MAX_PICTURES} pictures in one message.`, "bad");
    for (const file of files.slice(0, Math.max(0, space))) {
      try {
        const picture = await preparePicture(file);
        if (slug !== this.slug) return;
        this.setPictures([...this.pictures, picture].slice(0, MAX_PICTURES));
      } catch (err) {
        toast(err.message, "bad");
      }
    }
    this.input.focus();
  }

  setPictures(pictures) {
    this.pictures = pictures;
    this.tray.hidden = !pictures.length;
    this.tray.replaceChildren(...pictures.map((src, i) => h("div", { class: "thumb" }, h("img", { src, alt: `Picture ${i + 1} to send` }),
      h("button", { type: "button", "aria-label": `Remove picture ${i + 1}`, onclick: () => this.setPictures(this.pictures.filter((_, k) => k !== i)) }, icon("close", 13)))));
    this.syncSend();
  }

  onInput() {
    this.grow();
    this.syncSend();
    this.findMention();
  }

  onKey(e) {
    if (e.isComposing) return;
    if (!this.mentionBox.hidden) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move) { e.preventDefault(); this.mentionAt = (this.mentionAt + move + this.matches.length) % this.matches.length; return this.paintMentions(); }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); return this.pickMention(this.matches[this.mentionAt]); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return this.closeMentions(); }
    }
    // On a phone keyboard, return is a new line and the button sends.
    if (e.key === "Enter" && !e.shiftKey && !COARSE.matches) { e.preventDefault(); this.send(); }
  }

  async send() {
    const body = this.input.value.trim();
    const images = this.pictures;
    if ((!body && !images.length) || !this.slug || this.sendBtn.disabled) return;
    const slug = this.slug;
    this.setPictures([]);
    this.input.value = "";
    store.set(`draft:${slug}`, "");
    this.grow();
    this.syncSend();

    // Shown at once, then replaced by the real one.
    const ghost = this.messageEl({ body, author: me.name, created_at: new Date().toISOString(), meta: { images: images.map((src) => ({ src })) } }, true, false);
    ghost.classList.add("sending");
    this.list.append(ghost);
    this.empty.hidden = true;
    this.root.classList.remove("fresh");
    this.toBottom(true);

    try {
      const { seq, not_shared: notShared = [] } = await asMe(slug, (author) =>
        api(roomPath(slug, "/say"), { method: "POST", body: { author, body, images, counts_toward_ceiling: false } }));
      if (notShared.length) {
        const whose = notShared.map((n) => { const a = this.seats.find((s) => s.name === n)?.agent; return `${n} belongs to ${a?.owner ?? "someone else"}, who hasn't shared it with you`; });
        toast(`${whose.join(". ")}. It won't answer.`, "bad");
      }
      if (slug !== this.slug) return;
      if (this.shown.has(seq)) return ghost.remove();
      (this.pending ??= new Map()).set(seq, ghost);
      this.catchUp();
    } catch (err) {
      ghost.remove();
      toast(`Not sent: ${err.message}`, "bad");
      if (slug !== this.slug) return store.set(`draft:${slug}`, body);
      this.input.value = this.input.value ? `${body}\n${this.input.value}` : body;
      this.setPictures([...images, ...this.pictures].slice(0, MAX_PICTURES));
      this.grow();
      this.syncSend();
      this.paintEmpty();
    }
  }

  plusMenu() {
    openMenu(this.plusBtn, [
      { label: "Add a picture", icon: "picture", action: () => this.filePick.click() },
      { label: "Mention someone", icon: "at", action: () => this.insert("@"), disabled: this.seats.length < 2 },
      this.hooks.onNewTask && { label: "New task", icon: "tasks", action: () => this.hooks.onNewTask() },
      this.hooks.onInvite && { label: session ? "Bring an agent" : "Invite an agent", icon: "robot", action: () => this.hooks.onInvite() },
    ]);
  }

  insert(text) {
    const i = this.input, at = i.selectionStart ?? i.value.length;
    const lead = at && !/\s/.test(i.value[at - 1]) ? " " : "";
    i.focus();
    i.setRangeText(lead + text, at, i.selectionEnd ?? at, "end");
    this.onInput();
  }

  /* -------------------------------------------------------------- mentions */

  findMention() {
    const at = this.input.selectionStart ?? 0;
    const hit = this.input.value.slice(0, at).match(/(?:^|[^\w@])@([a-zA-Z0-9_-]*)$/);
    if (!hit) return this.closeMentions();
    const q = hit[1].toLowerCase();
    const others = this.seats.filter((s) => s.name !== me.name);
    const everyone = others.length > 1 && !others.some((s) => s.name.toLowerCase() === "all") ? [{ name: "all", everyone: true }] : [];
    this.matches = [...everyone, ...others].filter((s) => s.name.toLowerCase().startsWith(q)).slice(0, 8);
    if (!this.matches.length) return this.closeMentions();
    this.mentionStart = at - hit[1].length - 1;
    this.mentionAt = 0;
    this.paintMentions();
  }

  paintMentions() {
    this.mentionBox.replaceChildren(...this.matches.map((s, i) => h("button", {
      type: "button", role: "option", tabIndex: -1, "aria-selected": String(i === this.mentionAt),
      onpointerdown: (e) => { e.preventDefault(); this.pickMention(s); },
    }, s.everyone ? h("span", { class: "at-all" }, icon("people", 16)) : avatar(this.hooks.lookOf(s.name), 24),
      h("b", { dir: "ltr" }, s.name), h("small", {}, mentionNote(s)))));
    this.mentionBox.hidden = false;
  }

  pickMention(seat) {
    const at = this.input.selectionStart ?? this.input.value.length;
    const space = /^\s/.test(this.input.value.slice(at)) ? "" : " ";
    this.input.setRangeText(`@${seat.name}${space}`, this.mentionStart, at, "end");
    this.closeMentions();
    this.input.focus();
    this.syncSend();
  }

  closeMentions() { this.mentionBox.hidden = true; }
}
