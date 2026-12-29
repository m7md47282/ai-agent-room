/* Light and picture quality for the 3D views: soft reflections from a made-up
 * photo studio, and contact shadows where things touch. */

import * as THREE from "three";
import { EffectComposer } from "/ui/vendor/EffectComposer.js";
import { RenderPass } from "/ui/vendor/RenderPass.js";
import { GTAOPass } from "/ui/vendor/GTAOPass.js";
import { OutputPass } from "/ui/vendor/OutputPass.js";

/** Softboxes around a pale room, baked into the reflections of every material. */
export function studioLight(renderer) {
  const room = new THREE.Scene(), box = new THREE.BoxGeometry(), made = [box];
  const panel = (color, strength, position, scale) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide });
    made.push(m);
    const mesh = new THREE.Mesh(box, m);
    mesh.position.set(...position);
    mesh.scale.set(...scale);
    room.add(mesh);
  };
  panel("#a9b4c6", 0.75, [0, 0, 0], [20, 12, 20]);
  panel("#ffffff", 9, [0, 5.8, 0], [7, 0.1, 5]);
  panel("#fff1dc", 7, [9.8, 1.5, 3], [0.1, 5, 6]);
  panel("#dbe8ff", 5, [-9.8, 1, 0], [0.1, 6, 7]);
  panel("#ffffff", 4, [0, 1.5, 9.8], [8, 4, 0.1]);
  panel("#8a7a68", 0.6, [0, -5.9, 0], [18, 0.1, 18]);
  const maker = new THREE.PMREMGenerator(renderer), { texture } = maker.fromScene(room, 0.03);
  maker.dispose();
  for (const m of made) m.dispose();
  return texture;
}

export function tune(renderer) {
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
}

/** Draws with contact shadows. Returns { render, resize }. */
export function contactShadows(renderer, scene, camera) {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target), ao = new GTAOPass(scene, camera, 4, 4);
  ao.updateGtaoMaterial({ radius: 0.42, distanceExponent: 1.4, thickness: 1.2, distanceFallOff: 1, scale: 1.25, samples: 16, screenSpaceRadius: false });
  ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, radiusExponent: 1.4, rings: 2, samples: 16 });
  ao.blendIntensity = 0.95;
  // Glass shouldn't hide the contact shadows of what stands behind it.
  ao._overrideVisibility = function () {
    this.scene.traverse((o) => {
      if (o.isMesh && o.visible && o.material.transparent) { o.visible = false; this._visibilityCache.push(o); }
    });
  };
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(ao);
  composer.addPass(new OutputPass());
  return {
    render: () => composer.render(),
    resize: (w, h, ratio) => { composer.setPixelRatio(ratio); composer.setSize(w, h); },
    dispose: () => { composer.dispose(); ao.dispose(); target.dispose(); },
  };
}
