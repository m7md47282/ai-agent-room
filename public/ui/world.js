/* The office: one company floor where people and AI agents work together.
 * Every open room is a meeting room. People sit in the room they are talking in,
 * go to a desk when they take a task, meet in a project room when they share
 * one, and wait in the break area when they are away. */

import * as THREE from "three";
import { MapControls } from "/ui/vendor/MapControls.js";
import { $, agoText, api, closeRoomFlow, deleteRoomFlow, editRoomDialog, ENGINES, fill, h, hydrateIcons, icon, joinRoom, leaveRoomFlow, me, newRoomDialog, openDialog, openMenu, presenceOf, roomPath, session, store, syncClock, theme, toast } from "./core.js";
import { ChatPane } from "./chat-pane.js";
import { inviteDialog, newTaskDialog } from "./details.js";
import { OBJECTS } from "./credits.js";
import { afterNewRoom, roomAccessDialog } from "./account.js";
import { avatar, lookFor, PEOPLE } from "./look.js";
import { Figure } from "./figure.js";
import * as F from "./furniture.js";
import { contactShadows, studioLight, tune } from "./studio.js";

const PHONE = matchMedia("(max-width: 760px)");
const STILL = matchMedia("(prefers-reduced-motion: reduce)");
const stage = $("stage"), canvas = $("scene");

/* The loader in world.html stays until the first picture is drawn. */
let arrived = 0.06;
THREE.DefaultLoadingManager.onProgress = (_, done, total) => {
  // More files turn up along the way; the bar only moves forward.
  arrived = Math.max(arrived, 0.06 + 0.94 * (done / total));
  $("openingBar").style.setProperty("--part", arrived);
};
function opened() {
  THREE.DefaultLoadingManager.onProgress = undefined;
  $("world").classList.remove("opening");
  $("opening").classList.add("done");
  setTimeout(() => $("opening").remove(), 400);
}

let world = { rooms: [], characters: [], seat_characters: [], seat_scales: [] };

/* ------------------------------------------------------------------ scene */

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
} catch {
  $("stageNote").hidden = false;
  $("stageNote").replaceChildren(h("h1", {}, "The office needs 3D graphics"), h("p", {}, "This browser has them turned off. The chat has everything else."), h("a", { class: "btn primary", href: "/" }, "Go to the chat"));
  opened();
  throw new Error("WebGL is not available");
}
tune(renderer);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(26, 1, 1, 300);
const controls = new MapControls(camera, canvas);
Object.assign(controls, {
  enableDamping: true, dampingFactor: 0.12, zoomToCursor: true,
  minPolarAngle: 0.45, maxPolarAngle: 1.2, minAzimuthAngle: -0.25, maxAzimuthAngle: 0.95, minDistance: 9,
});
scene.environment = studioLight(renderer);
// Phones get the same scene without the extra shading pass, to save battery.
let shading = PHONE.matches ? null : contactShadows(renderer, scene, camera);
let sharpness = Math.min(2, Math.max(devicePixelRatio, PHONE.matches ? 1 : 1.5));
const VIEW = new THREE.Vector3(0.16, 0.6, 0.9).normalize();

const sky = new THREE.HemisphereLight();
const sun = new THREE.DirectionalLight();
sun.castShadow = true;
sun.shadow.mapSize.setScalar(PHONE.matches ? 2048 : 4096);
sun.shadow.radius = 3;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sky, sun, sun.target);

const office = new THREE.Group();   // rebuilt when rooms or tasks change
const people = new THREE.Group();
scene.add(office, people);
const lampLights = [];

function light() {
  const dark = theme.dark;
  sky.color.set(dark ? "#8ea2d8" : "#ffffff");
  sky.groundColor.set(dark ? "#3a3f55" : "#d9dde6");
  sky.intensity = dark ? 0.55 : 0.45;
  scene.environmentIntensity = dark ? 0.32 : 0.5;
  sun.color.set(dark ? "#a9b8ee" : "#fff4e2");
  sun.intensity = dark ? 0.9 : 1.75;
  F.glow.emissiveIntensity = dark ? 1.5 : 0.25;
  F.lightScreens(dark ? 0.95 : 0.55);
  for (const l of lampLights) l.visible = dark;
}

/* ----------------------------------------------------------------- layout */

const ROOM = { w: 7, d: 5.4 }, HALL = 2, SPINE = 2, WALL = 0.12;
const POD = { seats: 3, pitch: 1.62, w: 5.7, d: 4.1 };
const RECEPTION = 4.4, BREAK = 4.7, FRONT = 6.4;
let plan = null;

const BUSY = new Set(["claimed", "in_progress", "review"]);
const isBusy = (task) => task.assignees.length > 0 && BUSY.has(task.status);

/** Seats around a table: the side facing the camera first, then ends, then the near side. */
function tableSeats(cx, cz, n) {
  const spots = [[-0.62, -1.02, 0], [0.62, -1.02, 0], [2.0, 0, -Math.PI / 2], [-2.0, 0, Math.PI / 2], [-0.62, 1.02, Math.PI], [0.62, 1.02, Math.PI]];
  // A big meeting: latecomers stand behind.
  for (let i = 0; spots.length < n; i++) spots.push([-2.6 + (i % 6) * 1.04, 1.9 + Math.floor(i / 6) * 0.5, Math.PI, true]);
  return spots.map(([x, z, turn, stands]) => ({ x: cx + x, z: cz + z, turn, sits: !stands }));
}

/* A name can hold seats in several rooms. It stands in the one it used last. */
function homeOf(name) {
  let best = null, at = -Infinity;
  for (const { room, participants } of world.rooms) {
    const p = participants.find((x) => x.name === name);
    const seen = p ? new Date(p.last_seen_at).getTime() : NaN;
    if (seen > at) { at = seen; best = { slug: room.slug, person: p }; }
  }
  return best;
}

function makePlan() {
  const names = [...new Set(world.rooms.flatMap((r) => r.participants.map((p) => p.name)))].sort();
  const home = new Map(names.map((n) => [n, homeOf(n)]));
  const taskOf = new Map(), shared = [];
  for (const { room, tasks } of world.rooms) {
    for (const task of tasks.filter(isBusy)) {
      const team = task.assignees.filter((n) => !taskOf.has(n));
      for (const n of team) taskOf.set(n, { task, room });
      if (team.length > 1) shared.push({ task, room, team });
    }
  }

  const cells = [
    ...world.rooms.map(({ room, items }) => ({ kind: "room", key: room.slug, slug: room.slug, title: room.title, room, items: items ?? [] })),
    ...shared.map(({ task, room, team }) => ({ kind: "project", key: task.id, slug: room.slug, title: task.title, team, items: [] })),
  ];
  const wide = innerWidth > innerHeight;
  const cols = wide ? Math.max(2, Math.min(4, Math.ceil(Math.sqrt(cells.length * 1.4)))) : cells.length > 4 ? 2 : 1;
  const rows = Math.max(1, Math.ceil(cells.length / cols));
  const width = SPINE + cols * ROOM.w;
  const front = rows * (ROOM.d + HALL), mainHall = front - HALL / 2;
  const V = (x, z) => new THREE.Vector3(x, 0, z);

  // Whoever has been quiet for a while takes a break, unless they hold a task.
  const resting = names.filter((n) => !taskOf.has(n) && presenceOf(home.get(n).person.last_seen_at) === "offline");
  const seats = new Map();
  const slot = (i) => ({ x: SPINE + (i % cols) * ROOM.w + ROOM.w / 2, z: Math.floor(i / cols) * (ROOM.d + HALL) + ROOM.d / 2 });
  cells.forEach((cell, i) => {
    Object.assign(cell, slot(i));
    const doorX = cell.x - ROOM.w / 2 + 1.05, hall = cell.z + ROOM.d / 2 + HALL / 2;
    const area = { key: cell.key, kind: cell.kind, hall, exit: [V(doorX, hall - HALL / 2 - 1), V(doorX, hall)] };
    const here = cell.kind === "project" ? cell.team : names.filter((n) => !taskOf.has(n) && !resting.includes(n) && home.get(n).slug === cell.slug);
    cell.people = here.length;
    cell.chairs = tableSeats(cell.x, cell.z + 0.3, here.length);
    here.forEach((n, k) => seats.set(n, { ...cell.chairs[k], area, slug: cell.slug }));
  });
  const lounges = [];
  for (let i = cells.length; i < rows * cols; i++) lounges.push(slot(i));

  // On a narrow (phone) floor the front areas stack instead of sitting side by side.
  const stacked = cols === 1;
  const work = stacked ? { x0: SPINE, x1: width } : { x0: SPINE + RECEPTION, x1: width - BREAK };
  const solo = names.filter((n) => taskOf.has(n) && !seats.has(n));
  const across = Math.max(1, Math.floor((work.x1 - work.x0 + 0.5) / POD.w));
  const podRows = Math.max(1, Math.ceil(solo.length / (across * POD.seats * 2)));
  const gap = (work.x1 - work.x0 - across * POD.seats * POD.pitch) / (across + 1), aisle = work.x0 + Math.min(0.2, gap / 2);
  const desks = [], pods = [];
  for (let p = 0; p < across * podRows; p++) {
    const x0 = work.x0 + gap + (p % across) * (POD.seats * POD.pitch + gap), z0 = front + Math.floor(p / across) * POD.d + 0.75;
    pods.push({ x: x0 + (POD.seats * POD.pitch) / 2, z: z0 + 1.09 });
    for (const back of [false, true]) for (let k = 0; k < POD.seats; k++) {
      const z = back ? z0 + 2.18 : z0, behind = back ? z + 0.85 : z - 0.85;
      desks.push({ k, x: x0 + (k + 0.5) * POD.pitch, z, back, exit: [V(x0 + (k + 0.5) * POD.pitch, behind), V(aisle, behind), V(aisle, mainHall)] });
    }
  }
  // Fill the side that faces the camera first.
  [...desks].sort((a, b) => a.back - b.back || a.k % 2 - b.k % 2).slice(0, solo.length).forEach((d, i) => {
    const n = solo[i];
    d.name = n;
    seats.set(n, { x: d.x, z: d.z, turn: d.back ? Math.PI : 0, sits: true, typing: true, slug: taskOf.get(n).room.slug, task: taskOf.get(n).task, area: { key: `desk${d.x},${d.z}`, kind: "desk", hall: mainHall, exit: d.exit } });
  });

  const loungeTop = stacked ? front + podRows * POD.d + 0.4 : front;
  const depth = Math.max(loungeTop + FRONT, front + podRows * POD.d + 0.3);
  const split = SPINE + (width - SPINE) * 0.48;
  const reception = { kind: "zone", key: "reception", title: "Reception", x0: SPINE, x1: stacked ? split : SPINE + RECEPTION, z0: loungeTop };
  const rest = { kind: "zone", key: "break", title: "Break area", x0: stacked ? split : width - BREAK, x1: width, z0: loungeTop };
  const desksZone = { kind: "zone", key: "desks", title: "Workspace", x0: work.x0, x1: work.x1, z0: front };

  const cx = (rest.x0 + rest.x1) / 2, rz = rest.z0;
  rest.x = cx;
  const spots = [[-0.37, 4.62, 0], [0.37, 4.62, 0], [0, 1.72, 0], [-0.9, 2.55, Math.PI / 2], [0.9, 2.55, -Math.PI / 2]];
  for (let i = 0; spots.length < resting.length; i++) spots.push([-1.6 + (i % 5) * 0.8, 3.6 + Math.floor(i / 5) * 0.4, 0, true]);
  resting.forEach((n, i) => {
    const [x, z, turn, stands] = spots[i], side = V(rest.x0 + 0.1, rz + z);
    const exit = stacked ? [side, V(rest.x0 + 0.1, rz), V(SPINE / 2, rz), V(SPINE / 2, mainHall)] : [side, V(rest.x0 + 0.1, mainHall)];
    seats.set(n, { x: cx + x, z: rz + z, turn, sits: !stands, coffee: true, slug: home.get(n).slug, area: { key: `break${i}`, kind: "break", hall: mainHall, exit } });
  });

  const entrance = { key: "entrance", hall: mainHall, exit: [V(SPINE / 2, depth), V(SPINE / 2, mainHall)] };
  return { cells, lounges, desks, pods, zones: [reception, desksZone, rest], reception, rest, desksZone, entrance, width, depth, front, seats, home, names };
}

/** Walk through doors and along the halls instead of through walls. */
function route(from, to, at, midWalk) {
  const end = new THREE.Vector3(to.x, 0, to.z);
  if (from.key === to.area.key) return [end];
  const out = [...from.exit];
  if (Math.abs(from.hall - to.area.hall) > 0.1) out.push(new THREE.Vector3(SPINE / 2, 0, from.hall), new THREE.Vector3(SPINE / 2, 0, to.area.hall));
  out.push(...[...to.area.exit].reverse(), end);
  // Someone re-routed mid-walk shouldn't double back to a door already passed.
  if (midWalk) while (out.length > 2 && at.distanceTo(out[1]) < out[0].distanceTo(out[1])) out.shift();
  return out.map((p) => p.clone());
}

/* --------------------------------------------------------------- building */

const floors = [];   // meshes that say which room was clicked
let itemMeshes = new Map();
let builtKey = "";

function freeOffice() {
  office.traverse((o) => {
    // Shared shapes and colors stay; only what was made for this office goes.
    if (o.userData.own) o.geometry.dispose();
    if (o.userData.ownMaterial) { o.material.map?.dispose(); o.material.dispose(); }
  });
  office.clear();
  floors.length = 0;
  lampLights.length = 0;
  itemMeshes = new Map();
}

const OUTER = "#eef3fa", TRIM = "#8ea3c4";

function build() {
  freeOffice();
  const { width, depth, front } = plan;
  const fixed = new THREE.Group(), loose = new THREE.Group();
  const add = (piece, x, y, z, turn) => fixed.add(F.at(piece, x, y, z, turn));

  // The building: slab, wooden floor, and the two outer walls the camera looks into.
  fixed.add(F.box(width + 0.7, 0.45, depth + 0.7, "#b9c6da", width / 2, -0.245, depth / 2), F.floor("wood", width, depth, width / 2, 0, depth / 2));
  fixed.add(F.wall(width + 0.3, 2.05, 0.16, OUTER, width / 2, 1.0, -0.08), F.box(width + 0.4, 0.07, 0.24, TRIM, width / 2, 2.05, -0.08));
  fixed.add(F.wall(0.16, 2.05, depth, OUTER, -0.08, 1.0, depth / 2), F.box(0.24, 0.07, depth + 0.1, TRIM, -0.08, 2.05, depth / 2));
  for (let z = 2.2, i = 0; z < depth - 1.2; z += 3.3, i++) {
    add(F.window_(), 0.03, 1.15, z, Math.PI / 2);
    if (z + 1.65 < depth - 1.6) add(F.wallPicture(i), 0.03, 1.15, z + 1.65, Math.PI / 2);
  }
  add(F.thing("fire-extinguisher"), 0.16, 0.35, depth - 1.15, Math.PI / 2);
  add(F.thing("clock"), 0.05, 1.35, depth - 0.75, Math.PI / 2);
  fixed.add(F.box(width - SPINE, 0.08, 0.1, TRIM, (width + SPINE) / 2, 0.04, depth - 0.03, { cast: false }));

  plan.cells.forEach((cell, i) => meetingRoom(cell, i, fixed, loose));
  plan.lounges.forEach(({ x, z }, i) => lounge(x, z, add, i));
  workspace(add);
  frontDesk(add);
  breakArea(add);

  add(F.mat_(1.5, 0.9), SPINE / 2, 0, depth - 0.6);
  for (let z = 0.5; z < front - 3; z += ROOM.d + HALL) add(F.plant(), 0.45, 0, z);

  office.add(F.bake(fixed), loose);

  // Aim the sun's shadow at exactly this office.
  sun.position.set(width / 2 + 6, 20, depth / 2 + 10);
  sun.target.position.set(width / 2, 0, depth / 2);
  const reach = Math.hypot(width, depth) / 2 + 1.5;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 70 });
  sun.shadow.camera.updateProjectionMatrix();
  light();
}

function bulb(x, z) {
  // Real lights are costly, so only the first few places get one at night.
  if (lampLights.length >= 7) return;
  const light = new THREE.PointLight("#ffc27d", 13, 8.5, 1.7);
  light.position.set(x, 2.3, z);
  lampLights.push(light);
  office.add(light);
}

/** A glass meeting room: carpet, long table, wall screen, and a door to the hall. */
function meetingRoom(cell, index, fixed, loose) {
  const { x, z } = cell, w = ROOM.w, d = ROOM.d, project = cell.kind === "project";
  const back = z - d / 2, left = x - w / 2, right = x + w / 2, front = z + d / 2;
  const add = (piece, px, py, pz, turn) => fixed.add(F.at(piece, px, py, pz, turn));
  fixed.add(F.floor("carpet", w - 0.1, d, x, 0.012, z));
  const target = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ visible: false }));
  target.rotation.x = -Math.PI / 2;
  target.position.set(x, 0.05, z);
  Object.assign(target.userData, { slug: cell.slug, own: true, ownMaterial: true });
  floors.push(target);
  loose.add(target);

  // Later rows need their own back wall; the first one has the building's.
  if (back > 0.1) fixed.add(F.wall(w, 1.75, WALL, OUTER, x, 0.875, back), F.box(w, 0.06, WALL * 1.6, TRIM, x, 1.77, back));
  fixed.add(F.box(w - 0.1, 0.5, 0.03, project ? "#f0c869" : "#9db6da", x, 0.25, back + 0.08, { cast: false }));

  const pane = (len, px, pz, turn) => {
    const g = F.group(F.box(len, 1.45, 0.035, F.glass, 0, 0.76, 0, { cast: false, receive: false }), F.box(len, 0.05, 0.07, "#44587f", 0, 1.5, 0), F.box(len, 0.06, 0.07, "#44587f", 0, 0.03, 0));
    // A frosted stripe, so nobody walks into the glass.
    g.add(F.box(len, 0.1, 0.04, F.mat("#ffffff", { transparent: true, opacity: 0.4, depthWrite: false }), 0, 0.92, 0, { cast: false, receive: false }));
    add(g, px, 0, pz, turn);
  };
  const post = (px, pz) => fixed.add(F.box(0.07, 1.54, 0.07, "#44587f", px, 0.77, pz));
  pane(d, left, z, Math.PI / 2);
  if (Math.abs(right - plan.width) < 0.1 || index === plan.cells.length - 1) { pane(d, right, z, Math.PI / 2); post(right, front); }
  pane(0.5, left + 0.25, front);
  pane(w - 1.6, left + 1.6 + (w - 1.6) / 2, front);
  for (const px of [left, left + 0.5, left + 1.6, left + 1.6 + (w - 1.6) / 2]) post(px, front);
  add(F.door(), left + 1.05, 0, front - 0.02);

  add(F.meetingTable(), x, 0.012, z + 0.3);
  for (const s of cell.chairs.filter((c) => c.sits)) add(F.chair(project && "#c4933a"), s.x, 0.012, s.z, s.turn);
  add(F.wallScreen(), x, 1.2, back + 0.12);
  if (project) add(F.wallBoard(), x + 2.25, 1.2, back + 0.13);
  else add(F.window_(), x + 2.2, 1.2, back + 0.05);
  add(F.window_(), x - 2.2, 1.2, back + 0.05);
  add(F.lamp(), left + 0.45, 0.012, back + 0.5);
  add(F.plant(index), right - 0.5, 0.012, front - 0.5);
  bulb(x, z - 0.6);

  for (const item of cell.items) {
    const m = F.piece(item);
    m.position.copy(itemSpot(cell, item));
    m.userData.item = item.id;
    itemMeshes.set(item.id, m);
    loose.add(m);
  }
}

/** An empty meeting-room slot becomes a quiet corner, or somewhere to play. */
function lounge(x, z, add, i) {
  const back = z - ROOM.d / 2;
  if (i % 2) {
    add(F.thing("table-tennis"), x - 0.7, 0, z - 0.2);
    add(F.thing("beanbag"), x + 2.1, 0, z + 0.7, -0.8);
    add(F.thing("beanbag", { Bean_Bag: "#4d6a9e" }), x + 2.3, 0, z - 0.6, -1.6);
    add(F.thing("vending-machine"), x - 2.6, 0, back + 0.6);
  } else {
    add(F.thing("rug"), x, 0.01, z + 0.1);
    add(F.sofa(), x, 0, z - 0.95);
    add(F.lowTable(), x, 0, z + 0.15);
    add(F.armchair("#c79a45"), x + 1.95, 0, z + 0.1, -Math.PI / 2);
    add(F.thing("beanbag"), x - 1.9, 0, z + 0.3, 1.2);
    add(F.shelf(), x - 2.3, 0, back + 0.35);
    add(F.thing("vending-machine"), x - 0.9, 0, back + 0.55);
  }
  if (back < 0.1) add(F.window_(), x + 1.6, 1.2, back + 0.05);
  add(F.lamp(), x + 2.9, 0, back + 0.5);
  add(F.plant(i + 1), x - 2.9, 0, z + 1.6);
  bulb(x, z);
}

function workspace(add) {
  for (const { x, z } of plan.pods) {
    add(F.divider(POD.seats * POD.pitch), x, 0, z);
    bulb(x, z);
  }
  plan.desks.forEach((d, i) => {
    add(F.desk(Boolean(d.name), i), d.x, 0, d.z + (d.back ? -0.64 : 0.64), d.back ? Math.PI : 0);
    add(F.chair(), d.x, 0, d.z, d.back ? Math.PI : 0);
  });
  const { x0, x1, z0 } = plan.desksZone, end = plan.depth;
  if (end - z0 < 7 && x1 - x0 > 4) {
    add(F.plant(), x0 + 0.5, 0, end - 0.6);
    add(F.water(), x1 - 0.35, 0, z0 + 0.3, -0.3);
    const mid = (x0 + x1) / 2;
    add(F.thing("printer"), mid - 1.35, 0, end - 1.0);
    for (const dx of [-0.45, 0.12, 0.69]) add(F.thing("file-cabinet"), mid + dx, 0, end - 1.0);
    if (x1 - x0 > 5) add(F.thing("bins"), mid + 1.6, 0, end - 1.0);
  }
}

function frontDesk(add) {
  const { x0, x1, z0 } = plan.reception, w = Math.min(3.6, x1 - x0 - 0.3), x = (x0 + x1) / 2;
  add(F.reception(w), x, 0, z0 + 0.5);
  add(F.sofa(), x + 0.1, 0, z0 + 4.2);
  add(F.lowTable(), x + 0.1, 0, z0 + 5.15);
  add(F.plant(), x - w / 2 + 0.1, 0, z0 + 5.5);
}

function breakArea(add) {
  const { x0, x1, z0, x } = plan.rest, w = x1 - x0;
  add(F.group(F.floor("tile", w, FRONT, 0, 0.01, 0)), x, 0, z0 + FRONT / 2);
  add(F.kitchen(Math.min(4, w - 0.2)), x, 0, z0 + 0.42);
  add(F.roundTable(), x, 0, z0 + 2.55);
  for (const [dx, dz, turn] of [[0, -0.83, 0], [-0.9, 0, Math.PI / 2], [0.9, 0, -Math.PI / 2]]) add(F.chair("#c79a45"), x + dx, 0, z0 + 2.55 + dz, turn);
  const rug = F.rug("#8fa9d4");
  rug.scale.set(1.5, 1, 0.95);
  add(rug, x, 0, z0 + 5.1);
  add(F.sofa(), x, 0, z0 + 4.55);
  add(F.lowTable(), x, 0, z0 + 5.55);
  if (w > 4) add(F.plant(), x1 - 0.5, 0, z0 + 5.6);
  bulb(x, z0 + 3);
}
const itemSpot = (cell, item) =>
  new THREE.Vector3(cell.x + (Number(item.x) - 0.5) * ROOM.w, 0.05, cell.z + (Number(item.y) - 0.5) * ROOM.d);

/* ----------------------------------------------------------------- people */

const actors = new Map();
const lookOf = (name, engine) => lookFor(name, engine ?? plan?.home.get(name)?.person.engine, world);
const scaleOf = (name) => Number(world.seat_scales?.find((s) => s.seat_name === name)?.scale) || 1;
let firstLoad = true;

function seatPeople() {
  for (const name of plan.names) {
    const seat = plan.seats.get(name);
    let a = actors.get(name);
    if (!a) {
      const figure = new Figure(name);
      a = { name, figure, seat: null, path: [], tag: h("div", { class: "name-tag", dir: "ltr" }, name, ENGINES[plan.home.get(name).person.engine] && h("small", {}, "AI")), speech: null, speechUntil: 0 };
      // Anyone who arrives later walks in from the front of the hall.
      const door = firstLoad || STILL.matches ? seat : plan.entrance.exit[0];
      figure.root.position.set(door.x, 0, door.z);
      figure.root.rotation.y = seat.turn;
      if (door !== seat) a.path = route(plan.entrance, seat, figure.root.position);
      people.add(figure.root);
      $("labels").append(a.tag);
      actors.set(name, a);
    } else if (a.seat && (a.seat.x !== seat.x || a.seat.z !== seat.z)) {
      if (STILL.matches || a.moved) figureTo(a, seat);
      else a.path = route(a.seat.area, seat, a.figure.root.position, a.path.length > 0);
    }
    a.seat = seat;
    a.moved = false;
    a.figure.wear(lookOf(name));
    a.figure.root.scale.setScalar(scaleOf(name));
    a.presence = presenceOf(plan.home.get(name).person.last_seen_at);
    a.tag.className = `name-tag ${seat.task || seat.area.kind === "project" ? "busy" : a.presence}`;
  }
  for (const [name, a] of actors) {
    if (plan.seats.has(name)) continue;
    people.remove(a.figure.root);
    a.figure.strip();
    a.tag.remove();
    a.speech?.remove();
    actors.delete(name);
  }
  firstLoad = false;
}

function figureTo(a, seat) {
  a.path = [];
  a.figure.root.position.set(seat.x, 0, seat.z);
  a.figure.root.rotation.y = seat.turn;
}

function say(name, text) {
  const a = actors.get(name);
  if (!a) return;
  a.speech?.remove();
  // Plain words only: a bubble is a glimpse, the chat has the full message.
  const plain = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();
  a.speech = h("div", { class: "speech", dir: "auto" }, h("span", {}, plain.slice(0, 220)));
  a.speechUntil = performance.now() + Math.min(12000, 4500 + plain.length * 45);
  $("labels").append(a.speech);
}

const turnTo = (from, to, amount) => {
  const gap = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + gap * amount;
};

/** Move one person along. Returns true while they are walking. */
function step(a, now, dt) {
  const { root, pose } = a.figure;
  const next = a.path[0];
  if (next) {
    const dx = next.x - root.position.x, dz = next.z - root.position.z, dist = Math.hypot(dx, dz);
    const stride = 2.3 * dt;
    if (dist <= stride) { root.position.set(next.x, 0, next.z); a.path.shift(); }
    else {
      root.position.x += (dx / dist) * stride;
      root.position.z += (dz / dist) * stride;
      root.rotation.y = turnTo(root.rotation.y, Math.atan2(dx, dz), 1 - Math.exp(-dt * 12));
    }
  } else {
    root.rotation.y = turnTo(root.rotation.y, a.seat.turn, STILL.matches ? 1 : 1 - Math.exp(-dt * 9));
  }
  const walking = a.path.length > 0;
  Object.assign(pose, {
    walking, sitting: !walking && a.seat.sits, typing: !walking && Boolean(a.seat.typing),
    talking: !walking && now < a.speechUntil, coffee: Boolean(a.seat.coffee),
  });
  a.figure.animate(now, dt, STILL.matches);
  if (a.speech && now > a.speechUntil) { a.speech.remove(); a.speech = null; }
  return walking || Boolean(a.speech);
}

/* ----------------------------------------------------------------- labels */

const roomTags = new Map();
/** On a narrow floor the desks sit above the reception, so their name goes beside them. */
const zoneTag = ({ key, x0, x1 }) => (key === "desks" && plan.rest.z0 > plan.front
  ? new THREE.Vector3(x0 + 1, 0.02, (plan.front + plan.rest.z0) / 2)
  : new THREE.Vector3((x0 + x1) / 2, 0.02, plan.depth - 0.2));
function tagRooms() {
  const wanted = new Set();
  const spots = [...plan.cells, ...plan.zones];
  for (const cell of spots) {
    wanted.add(cell.key);
    let tag = roomTags.get(cell.key);
    if (!tag) {
      tag = { el: h(cell.kind === "zone" ? "div" : "button", { class: `room-tag ${cell.kind === "zone" ? "plain" : ""}` }) };
      tag.el.addEventListener("click", () => tag.cell.slug && openRoom(tag.cell.slug));
      $("labels").prepend(tag.el);
      roomTags.set(cell.key, tag);
    }
    tag.cell = cell;
    fill(tag.el, cell.room?.visibility === "closed" && icon("lock", 14), h("span", { dir: "auto" }, cell.title), cell.people > 0 && h("small", {}, String(cell.people)), cell.room?.status === "paused" && h("small", {}, "paused"));
    tag.at = cell.kind === "zone" ? zoneTag(cell) : new THREE.Vector3(cell.x, 2.25, cell.z - ROOM.d / 2);
  }
  for (const [key, tag] of roomTags) if (!wanted.has(key)) { tag.el.remove(); roomTags.delete(key); }
  markOpen();
}

const spot = new THREE.Vector3();
function pin(el, x, y, z, anchor) {
  spot.set(x, y, z).project(camera);
  const px = (spot.x * 0.5 + 0.5) * stage.clientWidth, py = (-spot.y * 0.5 + 0.5) * stage.clientHeight;
  el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, ${anchor})`;
}

function pinLabels() {
  for (const { el, at } of roomTags.values()) pin(el, at.x, at.y, at.z, "-50%");
  for (const a of actors.values()) {
    const { x, z } = a.figure.root.position, s = scaleOf(a.name);
    pin(a.tag, x, (a.figure.pose.sitting ? 1.46 : 1.24) * s, z, "-100%");
    a.tag.style.visibility = a.speech ? "hidden" : "";
    if (a.speech) pin(a.speech, x, (a.figure.pose.sitting ? 1.46 : 1.24) * s, z, "calc(-100% - 6px)");
  }
}

/* ----------------------------------------------------------------- camera */

let flight = null;
/** How far back the camera must stand to see a w × d piece of floor and its walls. */
function fitDistance(w, d, dir) {
  const back = dir.clone().normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize(), up = back.clone().cross(right);
  const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanX = tanY * camera.aspect;
  // Leave room for the buttons around the edges.
  const px = stage.clientWidth, py = stage.clientHeight, padX = 1 - (PHONE.matches ? 20 : 90) / px, padY = 1 - Math.min(150, py * 0.3) / py;
  let distance = 0;
  for (const x of [-w / 2, w / 2]) for (const y of [0, 2]) for (const z of [-d / 2, d / 2]) {
    const p = new THREE.Vector3(x, y, z), near = p.dot(back);
    distance = Math.max(distance, near + Math.abs(p.dot(right)) / (tanX * padX), near + Math.abs(p.dot(up)) / (tanY * padY));
  }
  return distance;
}

const tall = () => innerHeight > innerWidth;
const viewDir = () => (tall() ? new THREE.Vector3(0.1, 0.95, 0.85) : VIEW).clone().normalize();

function fly(target, distance, { instant = false, dir = camera.position.clone().sub(controls.target).normalize() } = {}) {
  const to = { target, position: target.clone().addScaledVector(dir, distance) };
  if (instant || STILL.matches) { controls.target.copy(to.target); camera.position.copy(to.position); controls.update(); return; }
  flight = { from: { target: controls.target.clone(), position: camera.position.clone() }, to, at: performance.now() };
}

function showAll(instant) {
  if (!plan) return;
  const dir = viewDir(), distance = fitDistance(plan.width + 1.4, plan.depth + 1.4, dir);
  controls.maxDistance = distance * 1.35;
  camera.far = distance * 3 + 60;
  camera.updateProjectionMatrix();
  fly(new THREE.Vector3(plan.width / 2, 0, plan.depth / 2), distance, { instant, dir });
}

function showRoom(slug) {
  const cell = plan?.cells.find((c) => c.slug === slug && c.kind === "room");
  if (!cell) return;
  const dir = viewDir();
  fly(new THREE.Vector3(cell.x, 0, cell.z), Math.max(controls.minDistance, fitDistance(ROOM.w + 0.8, ROOM.d + 0.8, dir)), { dir });
}

function zoomBy(factor) {
  const offset = camera.position.clone().sub(controls.target);
  fly(controls.target.clone(), THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance));
}

controls.addEventListener("start", () => { flight = null; });

function resize() {
  const { clientWidth: w, clientHeight: height } = stage;
  if (!w || !height) return;
  renderer.setPixelRatio(sharpness);
  renderer.setSize(w, height, false);
  shading?.resize(w, height, sharpness);
  camera.aspect = w / height;
  camera.updateProjectionMatrix();
}
new ResizeObserver(() => { resize(); draw(); }).observe(stage);

/* ------------------------------------------------------------------- loop */

function draw() {
  if (shading) shading.render();
  else renderer.render(scene, camera);
  if (plan) pinLabels();
}

/** On a slow computer, give up polish before smoothness. */
let slow = 0;
function keepUp(gap) {
  if (document.hidden || gap > 400) return;
  slow = Math.max(0, slow + (gap > 55 ? 1 : -0.5));
  if (slow < 45) return;
  slow = 0;
  if (shading) { shading.dispose(); shading = null; } else if (sharpness > 1) sharpness = 1;
  resize();
}

let lastFrame = performance.now(), lastDraw = 0, moving = false;
function loop(now) {
  requestAnimationFrame(loop);
  // Breathing doesn't need 60 frames a second; walking and flying do.
  if (!moving && !flight && !dragging && now - lastDraw < 32) return;
  keepUp(now - lastFrame);
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = lastDraw = now;
  moving = false;
  for (const a of actors.values()) moving = step(a, now, dt) || moving;

  if (flight) {
    const t = Math.min(1, (now - flight.at) / 700), e = 1 - (1 - t) ** 3;
    controls.target.lerpVectors(flight.from.target, flight.to.target, e);
    camera.position.lerpVectors(flight.from.position, flight.to.position, e);
    if (t === 1) flight = null;
  }
  if (controls.update()) moving = true;
  if (plan && !flight) {
    // Keep the office in reach however far someone drags.
    const { target } = controls, x = THREE.MathUtils.clamp(target.x, 0, plan.width), z = THREE.MathUtils.clamp(target.z, 0, plan.depth + 6);
    camera.position.x += x - target.x;
    camera.position.z += z - target.z;
    target.set(x, 0, z);
  }
  draw();
}

/* ------------------------------------------------------------------- data */

const lastSaid = new Map();

async function refresh() {
  let data;
  try {
    data = await api("/world/snapshot");
  } catch (err) {
    if (firstLoad) note("Can't reach the office", err.message);
    return;
  }
  syncClock(data.now);
  // A change made here a moment ago may not be in this answer yet.
  if (dragging) return;
  world = data;
  apply();
  for (const { room, lastMessage: m } of world.rooms) {
    const before = lastSaid.get(room.slug);
    const stamp = m ? m.created_at + m.author : "";
    lastSaid.set(room.slug, stamp);
    if (before !== undefined && before !== stamp && m?.kind === "say") say(m.author, m.body || "Sent a picture");
  }
}

function apply() {
  $("stageNote").hidden = world.rooms.length > 0;
  if (!world.rooms.length) note("No open rooms", "Open a room and it appears here as a real place.", true);
  const oldSpot = plan && { width: plan.width, depth: plan.depth };
  const oldCells = plan && plan.cells.map((c) => c.key + c.x + c.z).join();
  plan = makePlan();
  // Rebuild only when something you can see has changed.
  const key = JSON.stringify([plan.width, plan.depth, plan.desks.map((d) => [d.x, d.z, Boolean(d.name)]), plan.cells.map((c) => [c.key, c.x, c.z, c.chairs.length, c.items.map((i) => [i.id, i.kind, i.x, i.y, i.w, i.rotation, i.asset_url?.length])])]);
  if (key !== builtKey) { builtKey = key; build(); }
  // If the building itself was rearranged, people come along instead of walking through it.
  if (oldCells && oldCells !== plan.cells.map((c) => c.key + c.x + c.z).join()) for (const a of actors.values()) a.moved = true;
  seatPeople();
  tagRooms();
  if (!oldSpot) showAll(true);
  else if (oldSpot.width !== plan.width || oldSpot.depth !== plan.depth) panel.hidden ? showAll() : showRoom(pane.slug);
  if (!panel.hidden) paintPanel();
}

function note(title, text, canCreate) {
  $("stageNote").hidden = false;
  fill($("stageNote"), h("h1", {}, title), h("p", {}, text), canCreate && h("button", { class: "btn primary", type: "button", onclick: createRoom }, "New room"));
}

/* ------------------------------------------------------------- chat panel */

const panel = $("panel");
let agent = null;   // set when a person was clicked rather than a room

const pane = new ChatPane($("chat"), {
  lookOf,
  onMessages: (seq) => { store.set(`read:${pane.slug}`, seq); refresh(); },
  onMissing: () => { closePanel(); refresh(); },
  onConnection: (state) => { if (state === "down") toast("Can't reach the server. Trying again…", "bad"); },
  onNewTask: async () => { if (await newTaskDialog(pane.slug)) toast("Task added"); },
  onInvite: () => inviteDialog(pane.room),
  emptyState: () => [h("h1", {}, "Nothing said yet"), h("p", { dir: "auto" }, pane.room?.goal || "Say hello, or invite an agent.")],
});

function openRoom(slug, person = null) {
  agent = person;
  panel.hidden = false;
  $("world").classList.add("chatting");
  store.set("room", slug);
  $("backBtn").href = `/?room=${encodeURIComponent(slug)}`;
  pane.open(slug);
  paintPanel();
  markOpen();
  requestAnimationFrame(() => { resize(); showRoom(slug); });
}

function closePanel() {
  if (panel.hidden) return;
  pane.close();
  panel.hidden = true;
  $("world").classList.remove("chatting");
  agent = null;
  markOpen();
  requestAnimationFrame(() => { resize(); showAll(); });
}

function markOpen() {
  for (const { el, cell } of roomTags.values()) el.classList.toggle("on", !panel.hidden && cell.slug === pane.slug && cell.kind === "room");
}

let panelKey = "";
function paintPanel() {
  const entry = world.rooms.find((r) => r.room.slug === pane.slug);
  if (!entry) return closePanel();
  const { room, participants } = entry;
  const person = agent && participants.find((p) => p.name === agent);
  const task = person && plan.seats.get(agent)?.task;
  const sub = person
    ? [ENGINES[person.engine] ?? person.role, task ? `working on ${task.title}` : presenceOf(person.last_seen_at) === "online" ? "here now" : agoText(person.last_seen_at)].filter(Boolean).join(" · ")
    : `${participants.length} ${participants.length === 1 ? "person" : "people"}${room.goal ? ` · ${room.goal}` : ""}`;
  // Repainting under someone's finger would swallow the tap.
  const key = JSON.stringify([room.slug, room.title, sub, agent, person && lookOf(agent)]);
  if (key === panelKey) return;
  panelKey = key;
  const more = h("button", { class: "icon-btn", type: "button", "aria-label": "Room options" }, icon("dots"));
  more.addEventListener("click", () => roomMenu(more, room, participants));
  fill($("panelHead"),
    person && avatar(lookOf(agent), 36),
    h("div", {}, h("h2", { dir: "auto" }, person ? agent : room.title), h("small", { dir: "auto", title: sub }, sub)),
    person && h("button", { class: "icon-btn", type: "button", "aria-label": `Mention ${agent}`, title: "Mention", onclick: () => pane.insert(`@${agent} `) }, icon("at")),
    person && h("button", { class: "icon-btn", type: "button", "aria-label": "Change character", title: "Change character", onclick: () => lookDialog(agent) }, icon("person")),
    more,
    h("button", { class: "icon-btn", type: "button", "aria-label": "Close chat", onclick: closePanel }, icon("close")));
}

function roomMenu(anchor, room, participants) {
  const inside = participants.some((p) => p.name === me.name);
  const act = (fn) => async () => { try { await fn(); await refresh(); } catch (err) { toast(err.message, "bad"); } };
  openMenu(anchor, [
    { label: "Open in full chat", icon: "chat", action: () => { location.href = `/?room=${encodeURIComponent(room.slug)}`; } },
    inside ? { label: "Leave room", icon: "door", action: act(() => leaveRoomFlow(room)) } : { label: "Join room", icon: "door", action: act(() => joinRoom(room.slug)) },
    session && { label: "Who can enter", icon: "key", action: act(() => roomAccessDialog(room)) },
    { label: session ? "Bring an agent" : "Invite an agent", icon: "robot", action: act(() => inviteDialog(room)) },
    { label: "Edit name and goal", icon: "edit", action: act(() => editRoomDialog(room)) },
    "-",
    { label: "End room", icon: "lock", disabled: session && !room.can_manage, action: act(() => closeRoomFlow(room)) },
    { label: "Delete room", icon: "trash", danger: true, disabled: room.slug === "main" || (session && !room.can_manage), action: act(() => deleteRoomFlow(room)) },
  ]);
}

async function createRoom() {
  const slug = await newRoomDialog();
  if (!slug) return;
  await refresh();
  openRoom(slug);
  const made = world.rooms.find((r) => r.room.slug === slug)?.room;
  if (made) await afterNewRoom(made).then(refresh, (err) => toast(err.message, "bad"));
}

/* --------------------------------------------------------------- pointing */

const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
function aim(e) {
  const r = canvas.getBoundingClientRect();
  mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
}
const personAt = () => ray.intersectObjects([...actors.values()].map((a) => a.figure.hit))[0]?.object.userData.agent;
const roomAt = () => ray.intersectObjects(floors)[0]?.object.userData.slug;
function itemAt() {
  let o = ray.intersectObjects([...itemMeshes.values()], true)[0]?.object;
  while (o && !o.userData.item) o = o.parent;
  return o?.userData.item;
}

let press = null, dragging = null;
canvas.addEventListener("pointerdown", (e) => {
  press = { x: e.clientX, y: e.clientY };
  if (!decorating) return;
  aim(e);
  const id = !placing && itemAt();
  if (!id) return;
  select(id);
  const mesh = itemMeshes.get(id), hit = ray.ray.intersectPlane(ground, new THREE.Vector3());
  dragging = { id, mesh, offset: hit.sub(mesh.position).setY(0), changed: false };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
}, true);

canvas.addEventListener("pointermove", (e) => {
  if (dragging) {
    aim(e);
    const hit = ray.ray.intersectPlane(ground, new THREE.Vector3());
    if (!hit) return;
    const { item, cell } = findItem(dragging.id);
    Object.assign(item, normalSpot(cell, hit.sub(dragging.offset)));
    dragging.mesh.position.copy(itemSpot(cell, item));
    dragging.changed = true;
    return;
  }
  if (e.pointerType === "mouse" && !e.buttons) {
    aim(e);
    canvas.classList.toggle("point", Boolean(decorating ? placing ? roomAt() : itemAt() : personAt() ?? roomAt()));
  }
  canvas.classList.toggle("busy", e.buttons > 0);
});

async function drop() {
  if (!dragging) return;
  const { id, changed } = dragging;
  dragging = null;
  controls.enabled = true;
  if (changed) { const { item } = findItem(id); await saveItem(id, { x: item.x, y: item.y }); }
}
canvas.addEventListener("pointercancel", drop);
canvas.addEventListener("pointerup", (e) => {
  canvas.classList.remove("busy");
  const still = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6;
  press = null;
  if (dragging) return drop();
  if (!still) return;
  aim(e);
  if (decorating) return placing ? putDown() : select(null);
  const person = personAt();
  if (person) return openRoom(plan.seats.get(person).slug, person);
  const slug = roomAt();
  if (slug) return openRoom(slug);
  closePanel();
});

/* ------------------------------------------------------------- decorating */

let decorating = false, placing = null, selected = null;
const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.7, 48), new THREE.MeshBasicMaterial({ color: "#3f74d1", transparent: true, depthTest: false }));
ring.rotation.x = -Math.PI / 2;
ring.visible = false;
ring.renderOrder = 5;
scene.add(ring);

function findItem(id) {
  for (const cell of plan.cells) {
    const item = cell.items.find((i) => i.id === id);
    if (item) return { item, cell };
  }
  return {};
}
const normalSpot = (cell, p) => ({
  x: THREE.MathUtils.clamp((p.x - cell.x) / ROOM.w + 0.5, 0.05, 0.95),
  y: THREE.MathUtils.clamp((p.z - cell.z) / ROOM.d + 0.5, 0.08, 0.92),
});

function select(id) {
  selected = id;
  if (id) placing = null;
  paintDecor();
}

function paintDecor() {
  const box = $("decor");
  box.hidden = !decorating;
  const mesh = selected && itemMeshes.get(selected);
  ring.visible = Boolean(mesh);
  if (mesh) {
    ring.position.copy(mesh.position).setY(0.09);
    mesh.add(ring);
    ring.position.set(0, 0.04, 0);
  }
  if (!decorating) return;
  if (mesh) {
    const { item } = findItem(selected);
    const change = (label, ico, body) => h("button", { class: "btn small", type: "button", onclick: () => saveItem(selected, body(item)) }, icon(ico, 16), label);
    fill(box, h("p", {}, `${item.label}: drag it to move it.`), h("div", { class: "items" },
      change("Turn", "rotate", (i) => ({ rotation: ((Number(i.rotation) || 0) + 45) % 360 })),
      change("Bigger", "plus", (i) => ({ w: i.w * 1.2, h: i.h * 1.2 })),
      change("Smaller", "minus", (i) => ({ w: i.w / 1.2, h: i.h / 1.2 })),
      h("button", { class: "btn small", type: "button", onclick: removeItem }, icon("trash", 16), "Remove"),
      h("button", { class: "btn small", type: "button", onclick: () => select(null) }, "Back")));
    return;
  }
  fill(box, h("p", {}, placing ? `Tap a room to put the ${placing.label.toLowerCase()} there.` : "Pick something to add, or tap a piece you added to change it."),
    h("div", { class: "items" }, Object.entries(F.PIECES).map(([kind, def]) =>
      h("button", { class: "btn small", type: "button", "aria-pressed": String(placing?.kind === kind), onclick: () => pick(kind, def) }, def.label)),
    h("button", { class: "btn small primary", type: "button", onclick: () => setDecorating(false) }, "Done")));
}

function pick(kind, def) {
  if (kind !== "image") { placing = { kind, label: def.label, w: def.size, h: def.size }; return paintDecor(); }
  const file = h("input", { type: "file", accept: "image/*" });
  file.addEventListener("change", async () => {
    if (!file.files[0]) return;
    placing = { kind, label: "Picture", w: def.size, h: def.size, asset_url: await smallImage(file.files[0]) };
    paintDecor();
  });
  file.click();
}

/** Pictures travel with every office update, so keep them small. */
async function smallImage(file) {
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
  const c = h("canvas", { width: Math.round(bitmap.width * k), height: Math.round(bitmap.height * k) });
  c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
  return c.toDataURL("image/webp", 0.85);
}

async function putDown() {
  const slug = roomAt(), cell = plan.cells.find((c) => c.kind === "room" && c.slug === slug);
  const hit = ray.ray.intersectPlane(ground, new THREE.Vector3());
  if (!cell || !hit) return;
  // A tap inside a project room lands in that project's chat room instead.
  const inside = Math.abs(hit.x - cell.x) <= ROOM.w / 2 && Math.abs(hit.z - cell.z) <= ROOM.d / 2;
  if (!inside) return toast("Project rooms can't be decorated");
  try {
    const { item } = await api(roomPath(slug, "/items"), { method: "POST", body: { ...placing, ...normalSpot(cell, hit) } });
    placing = null;
    world.rooms.find((r) => r.room.slug === slug).items.push(item);
    apply();
    select(item.id);
  } catch (err) { toast(err.message, "bad"); }
}

async function saveItem(id, change) {
  const { item, cell } = findItem(id);
  if (!item) return;
  Object.assign(item, change);
  apply();
  paintDecor();
  try {
    await api(roomPath(cell.slug, `/items/${id}`), { method: "PATCH", body: change });
  } catch (err) { toast(err.message, "bad"); refresh(); }
}

async function removeItem() {
  const { cell } = findItem(selected), id = selected;
  try {
    await api(roomPath(cell.slug, `/items/${id}`), { method: "DELETE" });
    const entry = world.rooms.find((r) => r.room.slug === cell.slug);
    entry.items = entry.items.filter((i) => i.id !== id);
    scene.add(ring);
    apply();
    select(null);
  } catch (err) { toast(err.message, "bad"); }
}

function setDecorating(on) {
  decorating = on;
  placing = selected = null;
  $("decorate").setAttribute("aria-pressed", String(on));
  $("world").classList.toggle("decorating", on);
  if (on && PHONE.matches) closePanel();
  paintDecor();
}

/* ------------------------------------------------------------- characters */

async function lookDialog(startWith) {
  let preview;
  const saved = await openDialog((close) => {
    let seat = startWith, look, size;
    const view = h("canvas", { width: 190, height: 270, "aria-label": "Preview" });
    const opts = h("div", { class: "look-opts" }), seats = h("div", { class: "seat-pick" });
    const names = [...new Set([me.name, startWith, ...(plan?.names ?? [])])];
    preview = previewFigure(view);

    const chips = (label, value, all, onPick) => h("div", {}, h("span", {}, label), h("div", { class: "seg" }, (Array.isArray(all) ? all : Object.entries(all)).map(([id, text]) =>
      h("button", { type: "button", "aria-pressed": String(String(value) === id), onclick: () => onPick(id) }, text))));
    const paint = () => {
      preview.show(look, size);
      fill(opts,
        h("div", {}, h("span", {}, "Choose a character"), h("div", { class: "cast" }, Object.entries(PEOPLE).map(([who, title]) =>
          h("button", { type: "button", "aria-pressed": String(look.who === who), onclick: () => { look = { who }; paint(); } }, avatar({ who }, 54), h("small", {}, title))))),
        chips("Size", size, [["0.85", "Small"], ["1", "Normal"], ["1.15", "Tall"]], (v) => { size = Number(v); paint(); }));
    };
    const load = (name) => {
      seat = name;
      look = lookOf(name);
      size = scaleOf(name);
      fill(seats, names.map((n) => h("button", { type: "button", "aria-pressed": String(n === seat), onclick: () => load(n) }, avatar(lookOf(n), 26), n === me.name ? `${n} (you)` : n)));
      paint();
    };
    const save = h("button", { class: "btn primary", type: "button" }, "Save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try { await saveLook(seat, look, size); close(true); } catch (err) { toast(err.message, "bad"); save.disabled = false; }
    });
    load(startWith);
    return [h("h2", {}, "Characters"), seats, h("div", { class: "look" }, view, opts),
      h("div", { class: "row end stuck" }, h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"), save)];
  }, "wide look-sheet");
  preview.stop();
  if (saved) refresh();
}

function creditsDialog() {
  const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
  const by = link("https://creativecommons.org/licenses/by/3.0/", "CC BY 3.0"), zero = link("https://creativecommons.org/publicdomain/zero/1.0/", "CC0");
  return openDialog((close) => [
    h("h2", {}, "Credits"),
    h("p", { class: "muted" }, "The characters are by ", link("https://kenney.nl/assets/mini-characters", "Kenney"), ", with rounder edges. The wood, wall and carpet surfaces are from ", link("https://polyhaven.com", "Poly Haven"), ". Both are ", zero, "."),
    h("p", { class: "muted" }, "The office objects are from ", link("https://poly.pizza", "poly.pizza"), ", with some sizes and colors changed:"),
    h("ul", { class: "credits" }, OBJECTS.map(([label, title, maker, id, license]) => h("li", {}, h("span", {}, label), h("span", {}, link(`https://poly.pizza/m/${id}`, title), ` by ${maker}, `, (license === "BY" ? by : zero).cloneNode(true))))),
    h("div", { class: "row end stuck" }, h("button", { class: "btn primary", type: "button", onclick: () => close() }, "Close")),
  ], "wide");
}

/** Saves over the seat's own character and keeps everything else about it. */
async function saveLook(seat, look, size) {
  const name = world.seat_characters.find((s) => s.seat_name === seat)?.character_name ?? seat;
  // The office only receives looks, so read the full record before saving over it.
  const old = (await api("/characters")).characters.find((c) => c.name === name);
  await api("/characters", { method: "POST", body: {
    name, display_name: old?.display_name ?? name, engine: old?.engine ?? null, role: old?.role ?? "", personality: old?.personality ?? "",
    avatar_url: old?.avatar_url ?? null, assets: { ...old?.assets, look },
  } });
  if (size !== scaleOf(seat)) await api("/seat-scales", { method: "POST", body: { seat_name: seat, scale: size } });
}

function previewFigure(view) {
  const r = new THREE.WebGLRenderer({ canvas: view, antialias: true, alpha: true });
  r.setPixelRatio(2);
  tune(r);
  const s = new THREE.Scene(), c = new THREE.PerspectiveCamera(24, 1, 0.1, 20), f = new Figure("preview");
  s.environment = studioLight(r);
  s.environmentIntensity = 0.75;
  const key = new THREE.DirectionalLight("#fff3e0", 2.4), rim = new THREE.DirectionalLight("#bcd4ff", 2.2);
  key.position.set(1.8, 3, 3.4);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(1024);
  key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -1, right: 1, top: 1.8, bottom: -0.3 });
  rim.position.set(-2.5, 2.2, -2.5);
  s.add(rim, key, f.root);
  c.position.set(0, 0.95, 3.4);
  c.lookAt(0, 0.56, 0);
  let on = true, last = performance.now(), turn = 0.35, held = null;
  view.addEventListener("pointerdown", (e) => { held = e.clientX; view.setPointerCapture(e.pointerId); });
  view.addEventListener("pointermove", (e) => { if (held !== null) { turn += (e.clientX - held) * 0.012; held = e.clientX; } });
  view.addEventListener("pointerup", () => { held = null; });
  const frame = (now) => {
    if (!on) return;
    requestAnimationFrame(frame);
    const { clientWidth: w, clientHeight: height } = view;
    if (!w || !f.look) return;
    const size = r.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== height) { r.setSize(w, height, false); c.aspect = w / height; c.updateProjectionMatrix(); }
    f.root.rotation.y = turn;
    f.animate(now, Math.min(0.05, (now - last) / 1000), STILL.matches);
    last = now;
    r.render(s, c);
  };
  requestAnimationFrame(frame);
  return { show: (look, size) => { f.wear(look); f.root.scale.setScalar(size); }, stop: () => { on = false; f.strip(); r.dispose(); r.forceContextLoss(); } };
}

/* ------------------------------------------------------------------ start */

function paintTheme() {
  const names = { auto: "Theme: same as device", light: "Theme: light", dark: "Theme: dark" };
  $("themeBtn").replaceChildren(icon({ auto: "auto", light: "sun", dark: "moon" }[theme.choice]));
  $("themeBtn").setAttribute("aria-label", names[theme.choice]);
  $("themeBtn").title = names[theme.choice];
  light();
}

hydrateIcons();
addEventListener("theme-change", paintTheme);
theme.apply();
$("themeBtn").onclick = () => theme.next();
$("newRoom").onclick = createRoom;
$("decorate").onclick = () => setDecorating(!decorating);
$("myLook").onclick = () => lookDialog(me.name);
$("credits").onclick = creditsDialog;
$("zoomIn").onclick = () => zoomBy(0.75);
$("zoomOut").onclick = () => zoomBy(1.33);
$("zoomAll").onclick = () => showAll();
addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open], .menu")) return;
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (e.key === "Escape") return decorating ? (selected || placing ? select(placing = null) : setDecorating(false)) : closePanel();
  if (!typing && decorating && selected && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); removeItem(); }
});

resize();
await F.ready;
await refresh();
requestAnimationFrame((now) => { loop(now); requestAnimationFrame(opened); });
const asked = new URLSearchParams(location.search).get("room");
$("backBtn").href = store.get("room") ? `/?room=${encodeURIComponent(store.get("room"))}` : "/";
if (asked && !PHONE.matches && world.rooms.some((r) => r.room.slug === asked)) openRoom(asked);
setInterval(() => { if (!document.hidden) refresh(); }, 4000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
