/* Markdown to DOM, for message bodies.
 *
 * Messages come from other participants, including agents that read files and
 * web pages, so they are data and never markup: everything below builds nodes
 * with textContent and validated http(s) URLs. innerHTML is never used. */

import { h, icon, copyText } from "./core.js";

const IMG = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)(?:[?#].*)?$/i;
const VID = /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i;

function mediaKind(url) {
  if (/^data:image\//i.test(url)) return "image";
  if (/^data:video\//i.test(url)) return "video";
  if (!/^https?:\/\//i.test(url)) return null;
  if (IMG.test(url)) return "image";
  return VID.test(url) ? "video" : null;
}

const link = (href, ...content) =>
  h("a", { href, target: "_blank", rel: "noopener noreferrer nofollow", title: href }, ...content);

function media(url, kind, alt) {
  const broken = (el) => el.replaceWith(h("span", { class: "broken" }, `Couldn't load ${(alt || url).slice(0, 80)}`));
  if (kind === "video") {
    const v = h("video", { class: "att", src: url, controls: true, preload: "metadata" });
    v.onerror = () => broken(v);
    return v;
  }
  const img = h("img", { class: "att", src: url, alt: alt || "", loading: "lazy" });
  const el = /^https?:/i.test(url) ? link(url, img) : img;
  img.onerror = () => broken(el);
  return el;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const INLINE = [
  "`([^`\\n]+)`",                                               // 1 code
  "!\\[([^\\]\\n]*)\\]\\((https?://[^\\s)]+|data:[^\\s)]+)\\)", // 2 alt, 3 image url
  "\\[([^\\]\\n]+)\\]\\((https?://[^\\s)]+)\\)",                // 4 text, 5 url
  "(https?://[^\\s<>)\\]]+)",                                   // 6 bare url
  "\\*\\*(.+?)\\*\\*",                                          // 7 bold
  "~~(.+?)~~",                                                  // 8 strike
  "(?<![\\w*])\\*([^*\\s][^*\\n]*?)\\*(?!\\w)",                 // 9 italic *
  "(?<![\\w_])_([^_\\n]+)_(?!\\w)",                             // 10 italic _
];

function inline(text, mentions = []) {
  const parts = [...INLINE];
  if (mentions.length) parts.push(`(?<![\\w@])@(${mentions.map(escapeRe).join("|")})(?![\\w-])`); // 11
  const out = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(parts.join("|"), "gi"))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const [all, code, alt, img, label, href, bare, bold, strike, it1, it2, mention] = m;
    if (code !== undefined) out.push(h("code", {}, code));
    else if (img !== undefined) out.push(mediaKind(img) ? media(img, mediaKind(img), alt) : all);
    else if (href !== undefined) out.push(link(href, ...inline(label, mentions)));
    else if (bare !== undefined) {
      // Punctuation that ends a sentence is not part of the address.
      const url = bare.replace(/[.,;:!?'"]+$/, "");
      last -= bare.length - url.length;
      out.push(mediaKind(url) ? media(url, mediaKind(url)) : link(url, url));
    }
    else if (bold !== undefined) out.push(h("strong", {}, ...inline(bold, mentions)));
    else if (strike !== undefined) out.push(h("s", {}, ...inline(strike, mentions)));
    else if (it1 !== undefined || it2 !== undefined) out.push(h("em", {}, ...inline(it1 ?? it2, mentions)));
    else if (mention !== undefined) out.push(h("span", { class: "at" }, `@${mention}`));
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function codeBlock(code, lang) {
  const button = h("button", { type: "button", class: "code-copy", title: "Copy code" }, icon("copy", 15), "Copy");
  button.addEventListener("click", () => copyText(code, button));
  return h("div", { class: "code", dir: "ltr" },
    h("div", { class: "code-head" }, h("span", {}, lang || "code"), button),
    h("pre", {}, h("code", {}, code)));
}

const cellsOf = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

/** Nested lists, by indentation. Returns the list and the index after it. */
function list(lines, start, mentions) {
  const [, pad, marker] = lines[start].match(LIST);
  const ordered = /\d/.test(marker);
  const el = h(ordered ? "ol" : "ul", { dir: "auto" });
  if (ordered) el.start = parseInt(marker, 10);
  let i = start, item = null;
  while (i < lines.length) {
    const m = lines[i].match(LIST);
    if (!m) {
      // An indented line continues the item above it.
      if (item && /^\s{2,}\S/.test(lines[i])) { item.append(h("br"), ...inline(lines[i].trim(), mentions)); i++; continue; }
      break;
    }
    if (m[1].length < pad.length) break;
    if (m[1].length > pad.length && item) {
      const [sub, next] = list(lines, i, mentions);
      item.append(sub);
      i = next;
      continue;
    }
    if (/\d/.test(m[2]) !== ordered) break;
    const box = m[3].match(/^\[([ xX])\]\s+(.*)$/);
    item = h("li", { dir: "auto", class: box ? "todo" : "" },
      box && h("input", { type: "checkbox", checked: box[1] !== " ", disabled: true }),
      ...inline(box ? box[2] : m[3], mentions));
    el.append(item);
    i++;
  }
  return [el, i];
}

/** Render `text` into a fragment. `mentions` are names the server resolved to real seats. */
export function markdown(text, mentions = []) {
  const out = document.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const startsBlock = (i) =>
    /^\s*(```|~~~)|^#{1,6}\s|^\s*>|^\s*([-*_])(\s*\2){2,}\s*$/.test(lines[i]) || LIST.test(lines[i]) ||
    (lines[i].includes("|") && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? ""));

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.append(codeBlock(body.join("\n"), fence[2]));
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (heading) {
      out.append(h(`h${Math.min(6, heading[1].length + 2)}`, { dir: "auto" }, ...inline(heading[2], mentions)));
      i++;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.append(h("hr")); i++; continue; }

    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
      const el = h("blockquote", { dir: "auto" });
      el.append(markdown(quote.join("\n"), mentions));
      out.append(el);
      continue;
    }

    if (line.includes("|") && /^\s*\|?\s*:?-{2,}[\s:|-]*$/.test(lines[i + 1] ?? "")) {
      const head = cellsOf(line), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cellsOf(lines[i++]));
      out.append(h("div", { class: "table" }, h("table", { dir: "auto" },
        h("thead", {}, h("tr", {}, head.map((c) => h("th", {}, ...inline(c, mentions))))),
        h("tbody", {}, rows.map((r) => h("tr", {}, head.map((_, k) => h("td", {}, ...inline(r[k] ?? "", mentions)))))))));
      continue;
    }

    if (LIST.test(line)) {
      const [el, next] = list(lines, i, mentions);
      out.append(el);
      i = next;
      continue;
    }

    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(i)) para.push(lines[i++]);
    out.append(h("p", { dir: "auto" }, ...para.flatMap((l, k) => [...(k ? [h("br")] : []), ...inline(l, mentions)])));
  }
  return out;
}
