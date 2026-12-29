/* A person in the office: one of the "Mini Characters" by Kenney (CC0),
 * moved by turning its six joints. The poses follow the ones Kenney ships
 * with the set, eased so sitting down and standing up are smooth. The files in
 * people/ are his, with rounder and finer surfaces. */
import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { clone } from "./vendor/SkeletonUtils.js";

const SIZE = 1.55;        // the files are 0.7 tall; this fits the chairs, desks and doors
const loader = new GLTFLoader();
const files = new Map();
let paint = null;         // every file uses the same colour sheet

function load(who) {
  if (!files.has(who)) {
    const file = loader.loadAsync(`/ui/people/${who}.glb`).then(({ scene }) => {
      scene.traverse((o) => {
        if (!o.isMesh) return;
        paint ??= new THREE.MeshPhysicalMaterial({
          map: o.material.map, roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.4,
          sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color("#ffffff"), side: THREE.DoubleSide,
        });
        o.material = paint;
        o.castShadow = o.receiveShadow = true;
        o.frustumCulled = false;
      });
      return scene;
    });
    file.catch(() => files.delete(who));   // try again next time
    files.set(who, file);
  }
  return files.get(who);
}

const hitShape = new THREE.CapsuleGeometry(0.3, 0.6, 4, 10), hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
const mugShape = new THREE.CylinderGeometry(0.026, 0.021, 0.052, 16), mugMaterial = new THREE.MeshStandardMaterial({ color: "#f7f9fd", roughness: 0.35 });
const JOINTS = ["root", "leg-left", "leg-right", "torso", "arm-left", "arm-right", "head"];

export class Figure {
  constructor(name) {
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.body.scale.setScalar(SIZE);
    this.root.add(this.body);
    this.hit = new THREE.Mesh(hitShape, hitMaterial);
    this.hit.position.y = 0.6;
    this.hit.userData.agent = name;
    this.root.add(this.hit);
    this.pose = { sitting: false, walking: false, typing: false, talking: false, coffee: false };
    this.seed = [...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 17;
    this.stride = 0;
    this.sit = 0;
    this.fresh = true;
  }

  async wear(look) {
    if (this.look?.who === look.who) return;
    this.look = look;
    let scene;
    try { scene = await load(look.who); } catch { this.look = null; return; }
    if (this.look !== look) return;        // changed again, or left, while loading
    this.clear();
    const model = clone(scene);
    this.joint = Object.fromEntries(JOINTS.map((n) => [n, model.getObjectByName(n)]));
    this.mug = new THREE.Mesh(mugShape, mugMaterial);
    this.mug.position.set(-0.27, 0.035, 0.03);
    this.mug.visible = false;
    this.joint["arm-right"].add(this.mug);
    this.body.add(model);
    this.fresh = true;
  }

  clear() {
    this.body.traverse((o) => o.isSkinnedMesh && o.skeleton.dispose());
    this.body.clear();
    this.joint = null;
  }

  strip() { this.look = null; this.clear(); }

  /** Ease every joint towards the current pose. */
  animate(now, dt, still = false) {
    if (!this.joint) return;
    const { sitting, walking, typing, talking, coffee } = this.pose, j = this.joint;
    const t = still ? 0 : now / 1000 + this.seed;
    const ease = still || this.fresh ? 1 : 1 - Math.exp(-dt * 11);
    this.fresh = false;
    if (walking) this.stride += dt * 11;
    const swing = walking ? Math.sin(this.stride) : 0;
    const to = (joint, x, y = 0, z = 0) => {
      joint.rotation.x += (x - joint.rotation.x) * ease;
      joint.rotation.y += (y - joint.rotation.y) * ease;
      joint.rotation.z += (z - joint.rotation.z) * ease;
    };

    to(j["leg-left"], sitting ? -1.31 : -swing * 0.94);
    to(j["leg-right"], sitting ? -1.31 : swing * 0.94);

    // Arms point sideways in the file: z lowers them, y brings them forward.
    const hang = 0.68 + Math.sin(t * 2.2) * 0.08;
    let left = [0, swing * 0.75, -hang + Math.abs(swing) * 0.4], right = [0, swing * 0.75, hang - Math.abs(swing) * 0.4];
    if (typing) {
      left = [0, -1.12, Math.sin(t * 14) * 0.13 - 0.06];
      right = [0, 1.12, Math.sin(t * 14 + 2) * 0.13 + 0.06];
    }
    if (coffee) right = [0, 1.05, Math.sin(t * 0.5) > 0.55 ? -0.55 : 0.1];
    if (talking) {
      right = [0, 0.75 + Math.sin(t * 4) * 0.25, -0.35 + Math.sin(t * 6.3) * 0.35];
      if (!typing) left = [0, -0.5 + Math.sin(t * 3.4) * 0.2, -0.25];
    }
    to(j["arm-left"], ...left);
    to(j["arm-right"], ...right);
    this.mug.visible = coffee && !walking;

    to(j.torso, talking ? Math.sin(t * 5) * 0.06 : Math.sin(t * 2.2) * 0.035, swing * -0.24);
    const glance = typing || walking ? swing * 0.16 : Math.sin(t * 0.5) * 0.34;
    to(j.head, talking ? Math.sin(t * 7) * 0.16 : typing ? 0.1 + Math.sin(t * 1.3) * 0.04 : 0, glance, talking ? Math.sin(t * 3.1) * 0.08 : 0);

    this.sit += ((sitting ? 1 : 0) - this.sit) * ease;
    j.root.position.y = this.sit * 0.165 + (walking ? Math.abs(swing) * 0.05 : 0);
  }
}
