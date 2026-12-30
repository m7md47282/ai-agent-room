/**
 * Mention parsing tests. Pure function, no DB needed.
 *
 * The edge cases matter more than the happy path here: a false positive means
 * a seat gets woken for a message that was never addressed to it, and a false
 * negative means a directed task is silently ignored.
 */

import { callsEveryone, parseMentions } from "../orchestrator/store.js";

const SEATS = ["claude", "codex", "cursor", "sam"];

const CASES: Array<[string, string[]]> = [
  ["@codex do the thing", ["codex"]],
  ["@CODEX case insensitive", ["codex"]],
  ["@claude and @codex both", ["claude", "codex"]],
  ["no mentions here", []],
  ["email me@example.com is not a mention", []],
  ["@nobody is not a seat", []],
  ["@codex @codex deduped", ["codex"]],
  ["mid-word a@codex should not match", []],
  ["punctuation: @codex, ok?", ["codex"]],
  ["@codex.", ["codex"]],
  ["(@claude)", ["claude"]],
  ["start of line\n@cursor on a new line", ["cursor"]],
  ["@@codex double at", []],
  ["", []],
  ["@sam the chair", ["sam"]],
];

const EVERYONE: Array<[string, string[], boolean]> = [
  ["@all good morning", SEATS, true],
  ["hello @ALL.", SEATS, true],
  ["mail me@all.com", SEATS, false],
  ["@allison is not everyone", SEATS, false],
  ["all of you", SEATS, false],
  ["@all is a seat here", [...SEATS, "all"], false],
];

let failures = 0;

for (const [body, seats, want] of EVERYONE) {
  const ok = callsEveryone(body, seats) === want;
  if (!ok) failures += 1;
  console.log(`${ok ? "\x1b[32m  PASS\x1b[0m" : "\x1b[31m  FAIL\x1b[0m"}  ${JSON.stringify(body)} calls everyone: ${want}`);
}

for (const [body, want] of CASES) {
  const got = parseMentions(body, SEATS).sort();
  const ok = JSON.stringify(got) === JSON.stringify([...want].sort());
  if (!ok) failures += 1;
  console.log(
    `${ok ? "\x1b[32m  PASS\x1b[0m" : "\x1b[31m  FAIL\x1b[0m"}  ${JSON.stringify(body)} -> ` +
      `${JSON.stringify(got)}${ok ? "" : `  expected ${JSON.stringify(want)}`}`,
  );
}

console.log(
  failures === 0
    ? `\n\x1b[32mmention parsing: all ${CASES.length + EVERYONE.length} cases passed\x1b[0m\n`
    : `\n\x1b[31mmention parsing: ${failures} failed\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);
