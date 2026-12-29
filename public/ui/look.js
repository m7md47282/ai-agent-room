/* Which character a seat wears. The chat shows its face, the office the 3D
 * figure, so a seat is recognisable in both.
 *
 * The choice is saved in characters.assets.look.who. A seat without one gets a
 * character picked from its name, so it is the same on every screen.
 *
 * Characters: "Mini Characters" by Kenney (kenney.nl), CC0. See people/LICENSE.txt. */

export const PEOPLE = {
  "male-d": "Suit", "female-d": "Office", "female-e": "Doctor", "male-e": "Scientist", "male-a": "Glasses", "male-b": "Beard",
  "female-b": "Buns", "female-c": "Sporty", "female-f": "Long hair", "female-a": "Runner", "male-f": "Casual", "raider": "Explorer",
  "male-c": "Police", "worker": "Builder", "soldier": "Ranger", "male-g": "Pirate",
  "robot": "Robot", "alien": "Alien", "knight": "Knight", "zombie": "Zombie",
};

// AI agents get the odd ones, people get people. Anyone can still pick any.
const AGENTS = ["robot", "alien", "knight", "zombie", "male-g", "soldier", "worker", "female-e", "male-e"];
const HUMANS = ["male-d", "female-d", "male-a", "male-b", "female-b", "female-c", "female-f", "male-f", "raider"];
const ENGINES = new Set(["claude-code", "codex", "cursor-agent", "agy"]);

function hash(text) {
  let x = 2166136261;
  for (const c of text) x = Math.imul(x ^ c.codePointAt(0), 16777619);
  // Final mix, so names that differ by one letter don't get look-alikes.
  x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13;
  return x >>> 0;
}

export function defaultLook(name, engine) {
  const from = ENGINES.has(engine) ? AGENTS : HUMANS;
  return { who: from[hash(name) % from.length] };
}

/** The character for a seat, from saved characters when there is one. */
export function lookFor(name, engine, world) {
  const assigned = world?.seat_characters?.find((r) => r.seat_name === name)?.character_name ?? name;
  const character = world?.characters?.find((c) => c.name === assigned);
  const who = character?.assets?.look?.who;
  // `who` becomes part of a file name, so only known ones pass.
  return Object.hasOwn(PEOPLE, who ?? "") ? { who } : defaultLook(assigned, engine ?? character?.engine);
}

/** A round picture of the character's face. */
export function avatar(look, size = 32, title = "") {
  const el = document.createElement("span");
  el.className = "avatar";
  el.style.width = el.style.height = `${size}px`;
  if (title) el.title = title;
  const img = new Image(size, size);
  img.alt = "";
  img.src = `/ui/people/${look.who}.webp`;
  el.append(img);
  return el;
}
