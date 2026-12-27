// @ts-nocheck
// Draws a GLB that waits to be accepted (the preview). Type checking is off for the reason given in
// office/office-scene.ts: three.js ships no types. ModelPreview.tsx is the one place that uses it.
//
// The file comes from an outside program, so nothing it points to is loaded: only what is inside it (data: and blob:).
// It is drawn when something changes, never in a loop.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export interface ModelView {
  triangles: number;
  /** The view as it is now, with `label` written into it. */
  picture(label: string): Promise<Blob>;
  dispose(): void;
}

const PICTURE = { width: 960, height: 720, band: 48 };

function load(bytes: ArrayBuffer): Promise<{ scene: object }> {
  const manager = new THREE.LoadingManager();
  // An address outside the file becomes an empty one, which fails like a missing picture.
  manager.setURLModifier((url: string) => (/^(data|blob):/i.test(url) ? url : 'data:,'));
  const loader = new GLTFLoader(manager);
  // Pictures inside go through <img>, which the page's policy allows; the loader's own choice would fetch them.
  loader.register((parser) => {
    parser.textureLoader = new THREE.TextureLoader(manager);
    return { name: 'LUDYN_pictures' };
  });
  return new Promise((resolve, reject) => loader.parse(bytes, '', resolve, reject));
}

/** Throws when the model cannot be drawn (a compressed kind, a broken file, no WebGL). */
export async function mountModel(host: HTMLElement, bytes: ArrayBuffer): Promise<ModelView> {
  const { scene: model } = await load(bytes);
  const box = new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) throw new Error('There is nothing to draw in this model.');
  let triangles = 0;
  model.traverse((one) => {
    if (one.isMesh) triangles += Math.floor((one.geometry.index ? one.geometry.index.count : (one.geometry.attributes.position?.count ?? 0)) / 3) * (one.count ?? 1);
  });

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  // The room below is bright; at full exposure a model's own colours look bleached.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.7;
  const scene = new THREE.Scene();
  const light = new THREE.PMREMGenerator(renderer);
  const room = light.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = room.texture;
  scene.add(model);

  // From the front, a little from the side and above, with the whole model in view.
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-6);
  const camera = new THREE.PerspectiveCamera(35, 4 / 3, radius / 100, radius * 100);
  camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar((radius / Math.sin((35 * Math.PI) / 360)) * 1.1));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.minDistance = radius * 0.5;
  controls.maxDistance = radius * 20;

  const draw = () => renderer.render(scene, camera);
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = host;
    if (width === 0 || height === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  };
  controls.addEventListener('change', draw);
  controls.update();
  host.append(renderer.domElement);
  const resized = new ResizeObserver(fit);
  resized.observe(host);
  fit();

  return {
    triangles,
    picture(label) {
      const canvas = document.createElement('canvas');
      canvas.width = PICTURE.width;
      canvas.height = PICTURE.height;
      const paper = canvas.getContext('2d');
      const style = getComputedStyle(host);
      paper.fillStyle = style.backgroundColor;
      paper.fillRect(0, 0, canvas.width, canvas.height);
      renderer.setPixelRatio(1);
      renderer.setSize(PICTURE.width, PICTURE.height - PICTURE.band, false);
      camera.aspect = PICTURE.width / (PICTURE.height - PICTURE.band);
      camera.updateProjectionMatrix();
      draw();
      paper.drawImage(renderer.domElement, 0, 0);
      fit();
      // Who drew it stays with the picture, wherever it is shown later.
      paper.fillStyle = style.color;
      paper.font = `20px ${style.fontFamily}`;
      paper.textBaseline = 'middle';
      paper.fillText(label, 16, PICTURE.height - PICTURE.band / 2, PICTURE.width - 32);
      return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be made.'))), 'image/png'));
    },
    dispose() {
      resized.disconnect();
      controls.dispose();
      model.traverse((one) => {
        if (!one.isMesh) return;
        one.geometry.dispose();
        for (const material of [one.material].flat()) {
          for (const value of Object.values(material)) if (value?.isTexture) value.dispose();
          material.dispose();
        }
      });
      room.dispose();
      light.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
