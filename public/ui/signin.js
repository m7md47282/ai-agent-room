/* Sign in, join a company with its code, or set the site up the first time. */

import { $, api, fill, h, theme } from "./core.js";

const params = new URLSearchParams(location.search);
// Only paths on this site: a link must not be able to send someone elsewhere.
const wanted = params.get("next") ?? "/";
const target = new URL(wanted, location.origin);
const next = target.origin === location.origin && target.pathname !== "/signin" ? target.pathname + target.search : "/";

const NAME = { name: "name", label: "Your name", required: true, minLength: 2, maxLength: 32, pattern: "[a-zA-Z0-9_\\-]+", dir: "ltr", spellcheck: false, autocapitalize: "none", autocomplete: "username" };
const NEW_NAME = { ...NAME, hint: "English letters, numbers, - and _. Your team sees it and types @ with it." };
const CODE = { name: "code", label: "Company code", required: true, dir: "ltr", spellcheck: false, autocapitalize: "characters", autocomplete: "off", placeholder: "ABCD-EFGH-JKLM", value: params.get("code") ?? "", hint: "Ask the company owner for it." };
const PASSWORD = { name: "password", label: "Password", type: "password", required: true, dir: "ltr", autocomplete: "current-password" };
const NEW_PASSWORD = { ...PASSWORD, minLength: 10, autocomplete: "new-password", hint: "At least 10 characters." };

const FORMS = {
  signin: { title: "Sign in", action: "Sign in", fields: [NAME, PASSWORD] },
  join: { title: "Join a company", action: "Join", fields: [CODE, NEW_NAME, NEW_PASSWORD] },
  setup: { title: "Set up your site", text: "This makes your account and your first company.", action: "Create company", fields: [
    { name: "setup_key", label: "Setup key", type: "password", required: true, dir: "ltr", autocomplete: "off", hint: "The AGENT_ROOM_SETUP_KEY you set on the server." },
    { name: "company", label: "Company name", required: true, maxLength: 60, dir: "auto" }, NEW_NAME, NEW_PASSWORD] },
  "companies/join": { title: "Join a company", text: "You're already signed in, so the code is enough.", action: "Join", fields: [CODE] },
};

function show(kind) {
  const { title, text, action, fields } = FORMS[kind];
  const inputs = fields.map(({ label, hint, ...props }) => ({ input: h("input", { class: "field", ...props }), label, hint }));
  const error = h("p", { class: "form-error", role: "alert", hidden: true });
  const go = h("button", { class: "btn primary", type: "submit" }, action);
  const tab = (id, label) => h("button", { type: "button", "aria-pressed": String(id === kind), onclick: () => show(id) }, label);
  fill($("form"), h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = true;
      error.hidden = true;
      try {
        await api(`/account/${kind}`, { method: "POST", body: Object.fromEntries(inputs.map(({ input }) => [input.name, input.value])) });
        location.replace(next);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        go.disabled = false;
      }
    },
  },
  (kind === "signin" || kind === "join") && h("div", { class: "seg" }, tab("signin", "Sign in"), tab("join", "Join a company")),
  h("h1", {}, title),
  text && h("p", { class: "muted" }, text),
  inputs.map(({ input, label, hint }) => h("label", { class: "form-row" }, h("span", {}, label), input, hint && h("small", {}, hint))),
  error, go,
  kind === "signin" && h("p", { class: "muted small" }, "Forgot your password? The company owner can give you a new one.")));
  inputs.find(({ input }) => !input.value)?.input.focus();
}

theme.apply();
try {
  const state = await api("/account/me");
  if (!state.accounts || (state.me && state.company && !params.has("code"))) location.replace(next);
  else show(state.me ? "companies/join" : state.setup ? "setup" : params.has("code") ? "join" : "signin");
} catch (err) {
  fill($("form"), h("p", { class: "form-error" }, err.message));
}
