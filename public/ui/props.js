/* Ready-made office objects (public/ui/office, makers in credits.js). Each one
 * is turned to face +z, scaled to fit the office, and put on y=0. */

import * as THREE from "three";
import { GLTFLoader } from "/ui/vendor/GLTFLoader.js";

const mats = new Map();
export function mat(color, options = {}) {
  const key = color + JSON.stringify(options);
  if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.82, ...options }));
  return mats.get(key);
}

export const OAK = mat("#d9b384", { roughness: 0.48 }), STEEL = mat("#8791a0", { metalness: 0.75, roughness: 0.34 });
export const glow = mat("#ffe2a8", { emissive: "#ffc66b", emissiveIntensity: 0.25 });
const SKY = mat("#bfe0f5", { emissive: "#a9d4f2", emissiveIntensity: 0.18, roughness: 0.2 });
const WHITE = "#f6f8fb", BLUE = "#4d6a9e";

/* w, h, d: the size wanted. One number keeps the shape, more of them stretch it.
 * middle: hangs on a wall, so it is centered instead of standing.
 * only / not: which named part of the file to use. */
const LEFT = -Math.PI / 2, BACK = Math.PI;
const DEFS = {
  "macbook": { w: 0.46, colors: { mat15: "#c9d0da" } },
  "office-chair": { h: 0.98 },
  "desk": { w: 1.56, h: 0.743, d: 0.78, turn: BACK, colors: { _5_Drawer: STEEL, _5_Drawer_1: OAK } },
  "big-screen": { w: 0.6, turn: LEFT },
  "keyboard": { w: 0.36 },
  "mouse": { d: 0.1, turn: BACK },
  "desk-lamp": { h: 0.4, colors: { White: glow } },
  "phone": { w: 0.24 },
  "pens": { h: 0.17 },
  "notebook": { w: 0.17 },
  "coffee-cup": { h: 0.13 },
  "mug": { h: 0.1 },
  "meeting-table": { w: 3.2, h: 0.74, d: 1.26, colors: { Organic_Ta: STEEL, Organic_Ta_1: "#2c323d", Organic_Ta_2: OAK } },
  "tv": { w: 1.9, middle: true },
  "whiteboard": { w: 1.56, middle: true, colors: { F44336: STEEL } },
  "papers": { w: 0.3 },
  "sticky-notes": { w: 0.13 },
  "floor-lamp": { h: 1.62, colors: { Light: glow, Grey: "#39414f" } },
  "reception-desk": { w: 3, h: 0.96, d: 0.7, colors: { "03___Default": OAK, _crayfishdiffuse: WHITE, "02___Default": STEEL } },
  "sofa": { w: 1.95, colors: { Couch_Blue: BLUE } },
  "armchair": { w: 1.16, colors: { Couch_Blue: BLUE } },
  "coffee-table": { w: 1.05, h: 0.36, d: 0.56 },
  "round-table": { w: 1.12, h: 0.72, d: 1.12, colors: { restaurant: OAK } },
  "fridge": { h: 1.62, turn: BACK },
  "kitchen-cabinet": { w: 0.62, h: 0.84, d: 0.56, turn: BACK, colors: { wood: OAK, woodDark: "#c39a69" } },
  "kitchen-upper": { file: "kitchen-cabinet", w: 0.62, h: 0.5, d: 0.28, turn: BACK, colors: { wood: OAK, woodDark: "#c39a69" } },
  "kitchen-sink": { w: 0.62, h: 0.97, d: 0.6, turn: BACK, colors: { wood: OAK, woodDark: "#c39a69", metal: "#dfe6ee" } },
  "coffee-machine": { h: 0.42, turn: LEFT },
  "water-cooler": { h: 1.35, turn: LEFT },
  "vending-machine": { h: 1.72, colors: { F44336: "#2f5296", "78909C": "#8fb0e6" } },
  "table-tennis": { w: 2.3, h: 0.72, d: 1.45 },
  "beanbag": { w: 0.85, colors: { Bean_Bag: "#d9a441" } },
  "big-plant": { h: 0.82 },
  "leafy-plant": { h: 0.8, colors: { F8BBD0: WHITE } },
  "white-pot": { h: 1.05 },
  "tall-plant": { h: 1.4, colors: { PlantFlowerPot4: "#4f8a52", VaseFlowerPot4: "#5b6577" } },
  "potted-plant": { h: 0.2 },
  "window": { w: 1.6, h: 1.16, d: 0.1, middle: true, colors: { White: WHITE, Glass: SKY } },
  "door": { w: 1.12, h: 1.56, d: 0.16, not: /^door$/, colors: { carpetWhite: WHITE } },
  "door-leaf": { file: "door", w: 1.12, h: 1.56, d: 0.16, only: /^door$/, colors: { metalDark: "#35507f", glass: mat("#dbe9f7", { roughness: 0.15 }) } },
  "picture": { h: 0.95, turn: BACK, middle: true },
  "picture-2": { h: 0.95, turn: BACK, middle: true },
  "picture-3": { h: 0.95, turn: BACK, middle: true },
  "clock": { h: 0.5, turn: LEFT, middle: true },
  "rug": { w: 2.9 },
  "round-rug": { w: 2, h: 0.02, d: 2, colors: { carpet: "#8fa9d4", carpetDarker: "#e8eef8" } },
  "printer": { h: 1.12 },
  "file-cabinet": { h: 1.12, turn: LEFT, colors: { Metal_1: "#7f90ab", Metal_Handle: "#e3e9f2" } },
  "bins": { w: 1.0, turn: BACK },
  "fire-extinguisher": { h: 0.5 },
};

const shapes = new Map();   // name -> [{ part, material, geometry }]
const isGlass = (m) => m.transparent;

/** Give a loaded part everything `bake` needs. */
function complete(geometry) {
  let g = geometry;
  if (!g.attributes.normal) { g = g.index ? g.toNonIndexed() : g; g.computeVertexNormals(); }
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  return g;
}

const own = new Map();
function materialFor(source, color) {
  if (color) return typeof color === "string" ? mat(color, { roughness: 0.62 }) : color;
  if (!source.map) return mat(`#${source.color.getHexString()}`, source.transparent ? { transparent: true, opacity: source.opacity, roughness: 0.15, depthWrite: false } : { roughness: 0.62 });
  if (!own.has(source.uuid)) own.set(source.uuid, new THREE.MeshStandardMaterial({ map: source.map, roughness: 0.62 }));
  return own.get(source.uuid);
}

function shape(def, scene) {
  const holder = new THREE.Group(), inner = new THREE.Group();
  inner.add(scene);
  inner.rotation.y = def.turn ?? 0;
  holder.add(inner);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder, true), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const same = def.w ? def.w / size.x : def.h ? def.h / size.y : def.d / size.z;
  const s = new THREE.Vector3(def.w ? def.w / size.x : same, def.h ? def.h / size.y : same, def.d ? def.d / size.z : same);
  holder.scale.copy(s);
  holder.position.set(-c.x * s.x, -(def.middle ? c.y : box.min.y) * s.y, -c.z * s.z);
  // A named part is either one mesh or a group of them.
  const within = (m, name) => { for (let o = m; o && o !== inner; o = o.parent) if (name.test(o.name)) return true; return false; };
  scene.traverse((m) => {
    if (!m.isMesh) return;
    m.visible = !(def.only && !within(m, def.only)) && !(def.not && within(m, def.not));
    if (m.visible) m.geometry = complete(m.geometry);
  });
  return bake(holder, (m) => m.visible).children.map((m) => ({ part: m.material.name, material: materialFor(m.material, def.colors?.[m.material.name]), geometry: m.geometry }));
}

/** Resolves once every object is here. One that fails to load is left out. */
export const surfaces = {};
export const ready = (async () => {
  const gltf = new GLTFLoader(), images = new THREE.TextureLoader(), files = new Map();
  const file = (name) => files.get(name) ?? files.set(name, gltf.loadAsync(`/ui/office/${name}.glb`)).get(name);
  const missing = (name) => (err) => console.warn(`Office object "${name}" is missing`, err);
  await Promise.all([
    ...Object.entries(DEFS).map(async ([name, def]) => { shapes.set(name, shape(def, (await file(def.file ?? name)).scene.clone(true))); }).map((p, i) => p.catch(missing(Object.keys(DEFS)[i]))),
    ...["wood", "wood-bumps", "wood-shine", "wall-bumps", "carpet-bumps"].map((name) => images.loadAsync(`/ui/office/${name}.webp`).then((t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      if (name === "wood") t.colorSpace = THREE.SRGBColorSpace;
      surfaces[name] = t;
    }, missing(name))),
    images.loadAsync("/ui/logo.webp").then((t) => { surfaces.logo = t; }, missing("logo")),
  ]);
})();

/** One object. `colors` repaints parts by name. */
export function prop(name, colors = {}) {
  const g = new THREE.Group();
  for (const { part, material, geometry } of shapes.get(name) ?? []) {
    const m = new THREE.Mesh(geometry, colors[part] ? materialFor(null, colors[part]) : material);
    m.castShadow = !isGlass(m.material);
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

/** Melt a group into one mesh per material: thousands of parts, a few draws. */
export function bake(source, wanted = () => true) {
  source.updateMatrixWorld(true);
  const batches = new Map();
  source.traverse((m) => {
    if (!m.isMesh || !wanted(m)) return;
    const key = `${m.material.uuid}${m.castShadow}${m.receiveShadow}`;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(m);
  });
  const out = new THREE.Group(), v = new THREE.Vector3(), normal = new THREE.Matrix3();
  for (const meshes of batches.values()) {
    const total = meshes.reduce((n, m) => n + m.geometry.attributes.position.count, 0);
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2), index = [];
    let o = 0;
    for (const m of meshes) {
      const { position, normal: n, uv: t } = m.geometry.attributes, idx = m.geometry.index;
      normal.getNormalMatrix(m.matrixWorld);
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(m.matrixWorld).toArray(pos, (o + i) * 3);
        v.fromBufferAttribute(n, i).applyNormalMatrix(normal).toArray(nor, (o + i) * 3);
        uv[(o + i) * 2] = t.getX(i);
        uv[(o + i) * 2 + 1] = t.getY(i);
      }
      const count = idx ? idx.count : position.count, corner = (i) => o + (idx ? idx.getX(i) : i);
      // Mirrored parts would otherwise be inside out.
      const [b, c] = m.matrixWorld.determinant() < 0 ? [2, 1] : [1, 2];
      for (let i = 0; i < count; i += 3) index.push(corner(i), corner(i + b), corner(i + c));
      o += position.count;
      if (m.userData.own) m.geometry.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setIndex(index);
    const mesh = new THREE.Mesh(g, meshes[0].material);
    mesh.castShadow = meshes[0].castShadow;
    mesh.receiveShadow = meshes[0].receiveShadow;
    mesh.userData.own = true;
    out.add(mesh);
  }
  return out;
}
