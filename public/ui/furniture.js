/* The company's furniture. Every piece is a Group standing on y=0, front to +z.
 * Most are ready-made objects (props.js); walls, glass and the sign are built here.
 * `bake` melts a finished office into a few meshes so it stays cheap to draw. */

import * as THREE from "three";
import { RoundedBoxGeometry } from "/ui/vendor/RoundedBoxGeometry.js";
import { bake, glow, mat, OAK, prop, ready, STEEL, surfaces } from "./props.js";

export { bake, glow, mat, ready };

const geos = new Map();
const cached = (key, make) => { if (!geos.has(key)) geos.set(key, make()); return geos.get(key); };
const smooth = (w, h, d) => cached(`b${w},${h},${d}`, () => new RoundedBoxGeometry(w, h, d, 3, Math.min(0.045, Math.min(w, h, d) * 0.35)));
const tube = (r1, r2, height) => cached(`c${r1},${r2},${height}`, () => new THREE.CylinderGeometry(r1, r2, height, 36));
const sphere = cached("s", () => new THREE.SphereGeometry(1, 28, 20));

export function place(geometry, material, x, y, z, { cast = true, receive = true, turn } = {}) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  if (turn) m.rotation.set(...turn);
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}
const asMat = (c) => (typeof c === "string" ? mat(c) : c);
export const box = (w, h, d, color, x, y, z, o) => place(smooth(w, h, d), asMat(color), x, y, z, o);
const cyl = (r1, r2, height, color, x, y, z, o) => place(tube(r1, r2, height), asMat(color), x, y, z, o);
const blob = (color, x, y, z, sx, sy = sx, sz = sx) => {
  const m = place(sphere, asMat(color), x, y, z);
  m.scale.set(sx, sy, sz);
  return m;
};
export const group = (...parts) => { const g = new THREE.Group(); g.add(...parts); return g; };
export const at = (g, x, y, z, turn = 0) => { g.position.set(x, y, z); g.rotation.y = turn; return g; };
const FLAT = { cast: false };

const OAK_DARK = mat("#9c7350", { roughness: 0.5 }), CHARCOAL = "#2c323d", WHITE = "#f6f8fb", NAVY = "#2a4478";
export const glass = mat("#cfe3f2", { transparent: true, opacity: 0.2, roughness: 0.1, depthWrite: false });

/* ----------------------------------------------------------- drawn surfaces */

function drawn(key, w, height, paint, { repeat, lit } = {}) {
  return cached(`t${key}`, () => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = height;
    paint(c.getContext("2d"), w, height);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    if (repeat) map.wrapS = map.wrapT = THREE.RepeatWrapping;
    return new THREE.MeshStandardMaterial(lit ? { map, emissive: "#ffffff", emissiveMap: map, emissiveIntensity: 0.5, roughness: 0.35 } : { map, roughness: key === "wood" ? 0.5 : key === "tile" ? 0.32 : 0.95 });
  });
}

/** Screens glow, more so at night. */
const lines = ["#7fb4ff", "#ffd479", "#8fe0b0", "#c9b6ff", "#dfe7f5"];
const SCREENS = {
  code: () => drawn("code", 256, 160, (g, w, height) => {
    g.fillStyle = "#16213a"; g.fillRect(0, 0, w, height);
    g.fillStyle = "#101929"; g.fillRect(0, 0, 40, height);
    for (let i = 0; i < 11; i++) {
      let x = 52 + [0, 14, 28, 28, 14, 0, 14, 28, 42, 14, 0][i];
      for (let k = 0; k < 3; k++) { const len = 18 + ((i * 31 + k * 47) % 42); g.fillStyle = lines[(i + k * 2) % 5]; g.fillRect(x, 13 + i * 13, len, 5); x += len + 7; }
    }
  }, { lit: true }),
  chat: () => drawn("chat", 256, 160, (g, w, height) => {
    g.fillStyle = "#f3f7ff"; g.fillRect(0, 0, w, height);
    g.fillStyle = "#dfe8f8"; g.fillRect(0, 0, 58, height);
    for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? "#2a4478" : "#c8d6ef"; g.beginPath(); g.roundRect(i % 2 ? 130 : 72, 14 + i * 34, 108, 24, 9); g.fill(); }
  }, { lit: true }),
  chart: () => drawn("chart", 384, 216, (g, w, height) => {
    g.fillStyle = "#13203b"; g.fillRect(0, 0, w, height);
    g.fillStyle = "#e9f0fd"; g.fillRect(24, 22, 130, 12);
    g.fillStyle = "#5c7099"; g.fillRect(24, 42, 80, 7);
    [54, 80, 66, 104, 92, 124].forEach((b, i) => { g.fillStyle = i === 5 ? "#8fb2f2" : "#3c5c98"; g.beginPath(); g.roundRect(26 + i * 34, 194 - b, 22, b, 4); g.fill(); });
    g.strokeStyle = "#ffd479"; g.lineWidth = 5; g.lineJoin = "round"; g.beginPath(); [150, 128, 136, 96, 104, 62].forEach((y, i) => g.lineTo(250 + i * 22, y)); g.stroke();
  }, { lit: true }),
};
export function lightScreens(strength) { for (const make of Object.values(SCREENS)) make().emissiveIntensity = strength; }
const screen = (kind, w, height, x, y, z, turn = [0, 0, 0]) =>
  place(cached(`p${w},${height}`, () => new THREE.PlaneGeometry(w, height)), SCREENS[kind](), x, y, z, { cast: false, receive: false, turn });

const FLOORS = {
  wood: () => cached("wood", () => {
    const m = new THREE.MeshStandardMaterial({ map: surfaces.wood, normalMap: surfaces["wood-bumps"], roughnessMap: surfaces["wood-shine"] });
    m.color.setRGB(1.45, 1.4, 1.34);   // a lighter oak than the photo
    return m;
  }),
  carpet: () => drawn("carpet", 256, 256, (g) => {
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 3 ? "#8fa3c2" : "#879cbd"; g.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128);
      g.strokeStyle = "rgba(255, 255, 255, .12)"; g.lineWidth = 2;
      for (let k = 8; k < 128; k += 12) { g.beginPath(); if (i % 3) { g.moveTo((i % 2) * 128 + k, (i >> 1) * 128); g.lineTo((i % 2) * 128 + k, (i >> 1) * 128 + 128); } else { g.moveTo((i % 2) * 128, (i >> 1) * 128 + k); g.lineTo((i % 2) * 128 + 128, (i >> 1) * 128 + k); } g.stroke(); }
    }
  }, { repeat: true }),
  tile: () => drawn("tile", 256, 256, (g) => {
    for (let i = 0; i < 4; i++) { g.fillStyle = i % 3 ? "#eef2f7" : "#dbe4ef"; g.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128); }
    g.strokeStyle = "#c6d1df"; g.lineWidth = 3; g.strokeRect(0, 0, 128, 128); g.strokeRect(128, 128, 128, 128); g.strokeRect(0, 0, 256, 256);
  }, { repeat: true }),
};
const plaster = (color) => cached(`w${color}`, () => new THREE.MeshStandardMaterial({ color, roughness: 0.92, normalMap: surfaces["wall-bumps"], normalScale: new THREE.Vector2(0.55, 0.55) }));
/** A painted wall. The plaster grain keeps its size however long the wall is. */
export function wall(w, height, d, color, x, y, z) {
  const geometry = new THREE.BoxGeometry(w, height, d), { uv, normal } = geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    const across = Math.abs(normal.getX(i)) > 0.5 ? d : w, up = Math.abs(normal.getY(i)) > 0.5 ? d : height;
    uv.setXY(i, (uv.getX(i) * across) / 2.4, (uv.getY(i) * up) / 2.4);
  }
  const m = place(geometry, plaster(color), x, y, z);
  m.userData.own = true;
  return m;
}
/** A patterned floor, true to scale whatever its size. */
export function floor(kind, w, d, x, y, z) {
  const geometry = new THREE.PlaneGeometry(w, d), uv = geometry.attributes.uv, tile = { wood: 3.4, carpet: 1.4, tile: 1.3 }[kind];
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * d) / tile);
  const material = FLOORS[kind]();
  if (kind === "carpet" && !material.normalMap) material.normalMap = surfaces["carpet-bumps"] ?? null;
  const m = place(geometry, material, x, y, z, { cast: false, turn: [-Math.PI / 2, 0, 0] });
  m.userData.own = true;
  return m;
}

/* ------------------------------------------------------------ office pieces */

export const chair = (color) => prop("office-chair", color ? { Chair: color } : {});

/** Open MacBook. The screen faces -z, towards whoever sits behind the desk. */
export const laptop = (kind = "code") => at(group(prop("macbook"), screen(kind, 0.42, 0.285, 0, 0.158, -0.15)), 0, 0, 0, Math.PI);
const monitor = (kind) => at(group(prop("big-screen"), screen(kind, 0.55, 0.31, 0, 0.36, 0.055, [-0.182, 0, 0])), 0, 0, 0, Math.PI);
const mug = (color) => prop("mug", color ? { Mat: color } : {});
const cup = () => prop("coffee-cup"), papers = () => prop("papers"), deskPlant = () => prop("potted-plant");

/** One place in a row of desks. The person sits at -z. `i` varies what is on it. */
export function desk(busy, i = 0) {
  const top = 0.743, put = (piece, x, z, turn) => g.add(group(at(piece, x, top, z, turn)));
  const g = group(prop("desk"));
  put(group(laptop(busy ? "code" : "chat")), -0.04, -0.04);
  put(group(monitor(i % 2 ? "chart" : "code")), 0.5, 0.17, -0.42);
  if (i % 2) { put(prop("keyboard"), 0.52, -0.16, Math.PI - 0.3); put(prop("mouse"), 0.3, -0.24); } else put(prop("notebook"), 0.5, -0.16, 0.25);
  put([mug, cup, () => mug(WHITE)][i % 3](), -0.4, 0.04, 1.2);
  [() => put(prop("desk-lamp"), -0.62, 0.2, 0.6), () => { put(prop("phone"), -0.6, 0.16, Math.PI); }, () => put(deskPlant(), -0.6, 0.2)][i % 3]();
  put(i % 4 === 1 ? prop("sticky-notes") : papers(), -0.6, -0.16, 0.2);
  if (i % 3 === 2) put(prop("pens"), -0.38, 0.26, 0.7);
  return g;
}
/** The soft panel between two facing rows of desks. */
export const divider = (w) => group(box(w, 0.36, 0.045, "#7f97bf", 0, 0.92, 0), box(w, 0.025, 0.055, OAK_DARK, 0, 1.105, 0));

/** A long meeting table, with what the last meeting left behind. */
export function meetingTable() {
  const g = group(prop("meeting-table")), put = (piece, x, z, turn) => g.add(group(at(piece, x, 0.742, z, turn)));
  put(group(laptop("chat")), -0.62, -0.27);
  put(papers(), 0.62, -0.3, 0.1); put(papers(), -0.5, 0.3, 0.3);
  put(mug(), -1.05, -0.2, 0.6); put(cup(), 1.0, 0.16); put(prop("sticky-notes"), 0.35, 0.3, 0.4); put(prop("phone"), 0.05, 0.02);
  return g;
}

export const wallScreen = () => group(prop("tv"), screen("chart", 1.78, 1.0, 0, 0.03, 0.095));
export const window_ = () => prop("window");
export const door = () => {
  // The leaf turns on its hinges and stands open into the room.
  const hinge = group(at(prop("door-leaf"), -0.5, 0, 0));
  return group(prop("door"), at(hinge, 0.5, 0, 0, -1.4));
};
export const wallBoard = () => group(prop("whiteboard"), at(notes(), 0, 0, 0.03));
export const board = () => group(at(wallBoard(), 0, 1.2, 0), ...[-0.7, 0.7].flatMap((x) => [box(0.04, 1.6, 0.04, STEEL, x, 0.82, -0.05), box(0.05, 0.04, 0.5, STEEL, x, 0.03, 0)]));
/** What someone wrote on the whiteboard. */
const notes = () => group(box(0.5, 0.035, 0.008, NAVY, -0.38, 0.32, 0, FLAT), box(0.72, 0.018, 0.008, "#8492a8", -0.27, 0.2, 0, FLAT), box(0.6, 0.018, 0.008, "#8492a8", -0.33, 0.12, 0, FLAT),
  box(0.3, 0.2, 0.008, "#cfe0fb", -0.5, -0.16, 0, FLAT), box(0.3, 0.2, 0.008, "#cfe0fb", -0.05, -0.16, 0, FLAT), box(0.15, 0.016, 0.008, NAVY, -0.275, -0.16, 0, FLAT),
  box(0.17, 0.17, 0.01, "#ffd97a", 0.4, 0.3, 0, FLAT), box(0.17, 0.17, 0.01, "#a9dcbd", 0.6, 0.22, 0, FLAT), box(0.17, 0.17, 0.01, "#ffb9a8", 0.44, 0.02, 0, FLAT));
export const wallPicture = (i = 0) => prop(["picture", "picture-2", "picture-3"][i % 3]);
export const thing = (name, colors) => prop(name, colors);

/** The front desk, with the company's name on the wall behind it. */
export function reception(w) {
  const sign = drawn("sign", 1024, 420, (g, cw, ch) => {
    g.fillStyle = "#24407a"; g.fillRect(0, 0, cw, ch);
    g.fillStyle = "#ffffff";
    g.beginPath(); g.moveTo(130, 290); g.lineTo(130, 190); g.arc(195, 190, 65, Math.PI, 0); g.lineTo(260, 290); g.fill();
    g.fillStyle = "#24407a"; for (const x of [172, 218]) { g.beginPath(); g.arc(x, 200, 13, 0, 7); g.fill(); }
    g.fillStyle = "#ffffff"; g.font = "500 122px 'New York', Georgia, serif"; g.textBaseline = "middle"; g.fillText("Agent Room", 310, 218);
  });
  const g = group(box(w, 1.75, 0.12, "#24407a", 0, 0.875, 0), place(cached(`sg${w}`, () => new THREE.PlaneGeometry(w * 0.94, w * 0.94 * 0.41)), sign, 0, 1.12, 0.066, FLAT));
  const desk = prop("reception-desk");
  desk.scale.x = (w * 0.84) / 3;
  g.add(at(desk, 0, 0, 1.25), box(w * 0.78, 0.05, 0.03, glow, 0, 0.12, 1.6, FLAT));
  const put = (piece, x, z, turn) => g.add(group(at(piece, x, 0.962, z, turn)));
  put(group(monitor("chat")), w * 0.18, 1.2); put(deskPlant(), -w * 0.33, 1.28); put(papers(), -w * 0.06, 1.3, 0.2); put(prop("phone"), -w * 0.18, 1.2, Math.PI);
  g.add(at(chair(), w * 0.1, 0, 0.55));
  return g;
}

/** Kitchen: a tall fridge, a sink, cupboards above and below, and coffee. */
export function kitchen(w) {
  const unit = 0.62, start = -w / 2 + 0.98, n = Math.floor((w - 0.98) / unit), top = 0.89;
  const g = group(wall(w, 1.75, 0.1, "#c4d2e8", 0, 0.875, -0.33), at(prop("fridge"), -w / 2 + 0.48, 0, 0.02));
  for (let i = 0; i < n; i++) {
    const x = start + (i + 0.5) * unit;
    g.add(at(prop(i === n - 1 ? "kitchen-sink" : "kitchen-cabinet"), x, 0, 0), at(prop("kitchen-upper"), x, 1.2, -0.14));
  }
  g.add(box((n - 1) * unit, 0.05, 0.6, "#dfe6ee", start + ((n - 1) * unit) / 2, 0.865, 0));
  g.add(at(prop("coffee-machine"), start + 0.32, top, -0.02), at(mug(), start + 0.68, top, 0.1, 0.8), at(mug(WHITE), start + 0.82, top, -0.02, 2), at(cup(), start + 0.95, top, 0.12));
  return g;
}

export const roundTable = () => group(prop("round-table"), at(cup(), -0.24, 0.72, 0.12), at(deskPlant(), 0.08, 0.72, -0.08));
export const lowTable = () => group(prop("coffee-table"), at(papers(), 0.22, 0.36, 0.02, 0.4), at(mug(), -0.26, 0.36, 0.05, 1));
export const mat_ = (w, d) => group(box(w, 0.02, d, "#33466b", 0, 0.012, 0, FLAT), box(w - 0.14, 0.006, d - 0.14, "#435a87", 0, 0.024, 0, FLAT));
export const water = () => prop("water-cooler");

/* --- things people can add when decorating --- */

export const plant = (i = 0) => prop(["tall-plant", "big-plant", "white-pot", "leafy-plant"][i % 4]);
export const lamp = () => prop("floor-lamp");
export const rug = (color) => prop("round-rug", color ? { carpet: color } : {});
const sideTable = () => {
  const table = prop("round-table");
  table.scale.set(0.66, 0.74, 0.66);
  return group(table, at(deskPlant(), 0.08, 0.53, -0.04), at(mug(), -0.16, 0.53, 0.1));
};
export const sofa = (color) => prop("sofa", color ? { Couch_Blue: color } : {});
export const armchair = (color) => prop("armchair", color ? { Couch_Blue: color } : {});
export function shelf() {
  const g = group(box(0.05, 1.5, 0.34, OAK_DARK, -0.6, 0.75, 0), box(0.05, 1.5, 0.34, OAK_DARK, 0.6, 0.75, 0), box(1.2, 1.46, 0.02, OAK, 0, 0.75, -0.16));
  const books = ["#2a4478", "#6f9fd0", "#d9a441", "#5f9468", "#8a6fae", WHITE];
  for (let row = 0; row < 3; row++) {
    const y = 0.08 + row * 0.46;
    g.add(box(1.18, 0.04, 0.33, OAK, 0, y, 0));
    let x = -0.52;
    for (let i = 0; i < 8 - row * 2; i++) {
      const height = 0.24 + ((i * 7 + row * 3) % 4) * 0.028, thick = 0.055 + ((i * 5 + row) % 3) * 0.015;
      g.add(box(thick, height, 0.22, books[(i + row * 2) % 6], x + thick / 2, y + 0.02 + height / 2, 0.01, { turn: [0, 0, i === 7 - row * 2 ? -0.12 : 0] }));
      x += thick + 0.012;
    }
  }
  g.add(box(1.24, 0.04, 0.36, OAK_DARK, 0, 1.5, 0), at(deskPlant(), 0.34, 1.02, 0.02), box(0.24, 0.18, 0.2, "#8ea9d6", 0.36, 0.65, 0.02), at(deskPlant(), -0.35, 1.52, 0));
  return g;
}
const coffee = () => group(at(prop("kitchen-cabinet"), -0.31, 0, 0), at(prop("kitchen-cabinet"), 0.31, 0, 0), box(1.28, 0.05, 0.6, "#dfe6ee", 0, 0.865, 0),
  at(prop("coffee-machine"), -0.3, 0.89, -0.02), at(mug(), 0.12, 0.89, 0.08), at(cup(), 0.28, 0.89, 0.02), at(mug(WHITE), 0.42, 0.89, 0.1));

/** A framed picture on a stand. */
function picture(url) {
  const g = group(box(1, 1, 0.05, OAK_DARK, 0, 1, 0), box(0.05, 1.5, 0.05, OAK_DARK, -0.35, 0.72, -0.06), box(0.05, 1.5, 0.05, OAK_DARK, 0.35, 0.72, -0.06));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
  face.position.set(0, 1, 0.03);
  face.userData.own = face.userData.ownMaterial = true;
  g.add(face);
  new THREE.TextureLoader().load(url, (texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    face.material.map = texture;
    face.material.needsUpdate = true;
    // Match the frame to the picture's shape, keeping the longer side.
    const ratio = texture.image.width / texture.image.height;
    const [sx, sy] = ratio > 1 ? [1, 1 / ratio] : [ratio, 1];
    face.scale.set(sx, sy, 1);
    g.children[0].scale.set(sx * 0.9 + 0.1, sy * 0.9 + 0.1, 1);
  });
  return g;
}

/* `size` is the saved width that means "normal size", so pieces placed in the
   old flat office keep their proportions. */
export const PIECES = {
  plant: { label: "Plant", size: 42, make: () => plant() },
  lamp: { label: "Lamp", size: 40, make: lamp },
  rug: { label: "Rug", size: 116, make: () => rug() },
  table: { label: "Side table", size: 78, make: sideTable },
  sofa: { label: "Sofa", size: 120, make: () => sofa() },
  armchair: { label: "Armchair", size: 90, make: () => armchair() },
  beanbag: { label: "Beanbag", size: 80, make: () => prop("beanbag") },
  tennis: { label: "Table tennis", size: 150, make: () => prop("table-tennis") },
  vending: { label: "Vending machine", size: 70, make: () => prop("vending-machine") },
  cabinet: { label: "File cabinet", size: 60, make: () => prop("file-cabinet") },
  shelf: { label: "Bookshelf", size: 90, make: shelf },
  coffee: { label: "Coffee bar", size: 80, make: coffee },
  board: { label: "Whiteboard", size: 100, make: board },
  image: { label: "Picture", size: 64, make: (item) => picture(item.asset_url) },
};

export function piece(item) {
  const def = item.asset_url ? PIECES.image : PIECES[item.kind] ?? PIECES.plant;
  const g = def.make(item);
  g.scale.setScalar(Math.max(0.4, Math.min(3, (Number(item.w) || def.size) / def.size)));
  g.rotation.y = -((Number(item.rotation) || 0) * Math.PI) / 180;
  return g;
}

