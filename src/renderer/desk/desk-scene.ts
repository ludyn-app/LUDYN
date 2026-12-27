// @ts-nocheck
// My Desk in 3D (desk-stage.tsx): the desk, its trays, the piles and the things on it, built here from plain shapes
// and drawn with the three.js the office already uses. Only the furniture is 3D: the paper being read is the real
// document, in HTML over the picture, so that it stays sharp and every button on it works. It is drawn again only
// when something changed: a pile, the size, the look, or the pointer moving over the desk. Type checking is off as in
// office/office-scene.ts: three.js ships no types.

import * as THREE from 'three';
import { pause, warm } from '../office/warm.ts';

export type DeskPlace = 'papers' | 'notes' | 'done' | 'phone';

const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The same shape a little larger, seen from inside: the ink line round everything. */
function shell(geometry, width) {
  const grown = geometry.clone();
  const at = grown.attributes.position, normal = grown.attributes.normal, sums = new Map();
  const key = (i) => `${at.getX(i).toFixed(3)},${at.getY(i).toFixed(3)},${at.getZ(i).toFixed(3)}`;
  for (let i = 0; i < at.count; i++) {
    const sum = sums.get(key(i)) ?? new THREE.Vector3();
    sums.set(key(i), sum.add(new THREE.Vector3(normal.getX(i), normal.getY(i), normal.getZ(i))));
  }
  const keys = Array.from({ length: at.count }, (_, i) => key(i));
  for (let i = 0; i < at.count; i++) {
    const out = sums.get(keys[i]).clone().normalize().multiplyScalar(width);
    at.setXYZ(i, at.getX(i) + out.x, at.getY(i) + out.y, at.getZ(i) + out.z);
  }
  return grown;
}

const aim = new THREE.Vector3(0, 0, -1.5);
const eye = () => new THREE.PerspectiveCamera(30, 1, 0.1, 80);
/** Points the camera at the desk for a picture of this size; returns where the desk's far edge is, in pixels from the top. */
function face(camera, w, h) {
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  camera.position.set(0, 13, 15.4);
  camera.lookAt(aim);
  camera.updateMatrixWorld();
  return ((1 - new THREE.Vector3(0, 0.2, -4.85).project(camera).y) / 2) * h;
}
/** The same before there is a desk, so that what stands on that edge does not jump when it comes. */
export const edgeOf = (w, h) => face(eye(), Math.max(1, w), Math.max(1, h));

export function mountDesk(host, { still = false, onPick, canPick, onHover = undefined, onMoved, onEdge }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return null; // no 3D on this machine: the page has a plain desk of its own behind it
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = eye();
  const lean = { x: 0, y: 0, toX: 0, toY: 0 };
  const counts = { papers: 0, notes: 0, done: 0, calling: false };
  // open: drawn from then on. The first picture is got ready in short parts (office/warm.ts), behind the papers.
  let groups = {}, half = 6, frame = 0, gone = false, open = false;

  const steps = new THREE.DataTexture(new Uint8Array([150, 205, 255].flatMap((v) => [v, v, v, 255])), 3, 1);
  steps.minFilter = steps.magFilter = THREE.NearestFilter;
  steps.needsUpdate = true;

  function build(first = false) {
    if (!open && !first) return;
    scene.traverse((one) => (one.geometry?.dispose(), one.material?.dispose?.()));
    scene.clear();
    const dark = document.documentElement.dataset.theme === 'dark';
    const c = (name) => new THREE.Color(token(name));
    const ink = new THREE.Color('#0d0c0b'), gold = c('--gold'), mint = c('--mint'), coral = c('--coral'), red = c('--vermilion'), petrol = new THREE.Color('#183b3e'), ivory = new THREE.Color('#fbf6ec');
    const mix = (a, b, part) => a.clone().lerp(b, part);
    const wood = mix(gold, coral, 0.35).lerp(ink, dark ? 0.5 : 0.12);
    const sheet = dark ? mix(ivory, petrol, 0.16) : ivory;
    const lineMaterial = new THREE.MeshBasicMaterial({ color: ink, side: THREE.BackSide });
    const paint = (color) => new THREE.MeshToonMaterial({ color, gradientMap: steps });
    const solid = (parent, geometry, color, [x, y, z] = [0, 0, 0], line = 0.035) => {
      const one = new THREE.Mesh(geometry, paint(color));
      one.position.set(x, y, z);
      one.castShadow = one.receiveShadow = true;
      if (line) one.add(new THREE.Mesh(shell(geometry, line), lineMaterial));
      parent.add(one);
      return one;
    };
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const tube = (top, bottom, h, open = false) => new THREE.CylinderGeometry(top, bottom, h, 28, 1, open);
    const group = (name, pick) => {
      const one = new THREE.Group();
      one.userData.pick = pick;
      scene.add(one);
      groups[name] = one;
      return one;
    };
    groups = {};

    scene.add(new THREE.HemisphereLight(0xffffff, wood, dark ? 0.75 : 1.5));
    const sun = new THREE.DirectionalLight(dark ? gold : 0xffffff, dark ? 1.1 : 2.1);
    sun.position.set(-7, 11, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 9, bottom: -9, near: 1, far: 34 });
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.03;
    scene.add(sun);

    // the desk: a board with planks, a front edge and a mat
    const desk = group('desk');
    solid(desk, box(44, 0.5, 9.6), wood, [0, -0.25, 0.3], 0.05);
    for (const z of [-2.9, -1.1, 0.8, 2.6]) {
      const gap = new THREE.Mesh(new THREE.PlaneGeometry(44, 0.045), new THREE.MeshBasicMaterial({ color: mix(wood, ink, 0.45) }));
      gap.rotation.x = -Math.PI / 2;
      gap.position.set(0, 0.004, z);
      desk.add(gap);
    }
    // the sill of the glass wall behind it
    solid(desk, box(44, 0.34, 0.5), mix(wood, ink, 0.28), [0, 0.12, -4.62], 0.05);
    const mat = group('mat');
    solid(mat, box(7.4, 0.06, 5.4), mix(petrol, ink, dark ? 0.25 : 0), [0, 0.03, 0.4]);

    // a tray: a floor and three walls, open to the front
    const tray = (name, color) => {
      const one = group(name, name);
      solid(one, box(2.5, 0.1, 3.1), color, [0, 0.05, 0]);
      solid(one, box(0.1, 0.62, 3.1), color, [-1.25, 0.31, 0]);
      solid(one, box(0.1, 0.62, 3.1), color, [1.25, 0.31, 0]);
      solid(one, box(2.6, 0.62, 0.1), color, [0, 0.31, -1.55]);
      return one;
    };
    const stack = (parent, n, w, d, colors, from, wobble) => {
      for (let i = 0; i < n; i++) {
        const turn = Math.sin(i * 12.9898 + 4) * 43758.5453, part = turn - Math.floor(turn);
        const one = solid(parent, box(w, 0.05, d), colors[i % colors.length], [(part - 0.5) * wobble, from + i * 0.075, (part * 7 % 1 - 0.5) * wobble], 0.018);
        one.rotation.y = (part - 0.5) * wobble * 1.1;
      }
      parent.userData.top = from + n * 0.075;
    };
    stack(tray('papers', red), Math.min(16, counts.papers), 2, 2.6, [sheet, sheet, mix(sheet, gold, 0.35)], 0.14, 0.22);
    stack(tray('done', mint), Math.min(16, counts.done), 2, 2.6, [sheet, mix(sheet, mint, 0.3)], 0.14, 0.22);
    const notes = group('notes', 'notes');
    stack(notes, Math.min(18, counts.notes), 1.35, 1.35, [gold, mint, coral, mix(gold, ivory, 0.5)], 0.03, 0.3);

    // a lamp: foot, two arms, a shade over the mat
    const lamp = group('lamp');
    solid(lamp, tube(0.62, 0.7, 0.16), petrol, [0, 0.08, 0]);
    const arm = solid(lamp, tube(0.07, 0.07, 2.2), gold, [0.35, 1.15, 0]);
    arm.rotation.z = -0.32;
    const upper = solid(lamp, tube(0.07, 0.07, 1.5), gold, [1.3, 2.35, 0.1]);
    upper.rotation.z = -1.25;
    const shade = new THREE.Group();
    shade.position.set(2.05, 2.45, 0.2);
    shade.rotation.z = 0.35;
    lamp.add(shade);
    solid(shade, tube(0.2, 0.78, 0.8), red);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 14), new THREE.MeshBasicMaterial({ color: dark ? mix(gold, ivory, 0.5) : ivory }));
    bulb.position.y = -0.36;
    shade.add(bulb);
    if (dark) {
      const glow = new THREE.SpotLight(gold, 90, 16, 0.85, 0.7, 1.6);
      glow.position.set(2.1, 2.2, 0.3);
      glow.target.position.set(4.6, 0, 1.6);
      lamp.add(glow, glow.target);
    }

    // a mug, a pen pot, and the stamp beside the tray for finished papers
    const mug = group('mug');
    solid(mug, tube(0.46, 0.42, 0.95), mint, [0, 0.48, 0]);
    solid(mug, tube(0.38, 0.38, 0.02), mix(wood, ink, 0.6), [0, 0.95, 0], 0);
    solid(mug, new THREE.TorusGeometry(0.27, 0.08, 10, 22), mint, [0.52, 0.5, 0]);
    const pot = group('pot');
    solid(pot, tube(0.46, 0.46, 1), petrol, [0, 0.5, 0]);
    [[red, -0.16, 0.16, 0.1], [gold, 0.14, -0.12, -0.1], [ivory, 0.02, -0.02, 0.22]].forEach(([color, x, lean1, lean2]) => {
      const pen = solid(pot, tube(0.07, 0.07, 1.5), color, [x, 1.2, 0], 0.025);
      pen.rotation.set(lean2, 0, lean1);
    });
    const stamp = group('stamp');
    solid(stamp, box(0.8, 0.22, 0.8), gold, [0, 0.11, 0]);
    solid(stamp, tube(0.15, 0.22, 0.6), red, [0, 0.5, 0]);
    solid(stamp, new THREE.SphereGeometry(0.27, 20, 14), red, [0, 0.9, 0]);

    // the telephone: a wedge with a dial and two cradles; in a call the handset lies beside it
    const phone = group('phone', 'phone');
    const body = new THREE.ExtrudeGeometry(new THREE.Shape([[0.82, 0], [0.82, 0.3], [-0.12, 0.84], [-0.74, 0.84], [-0.82, 0]].map(([x, y]) => new THREE.Vector2(x, y))), { depth: 1.7, bevelEnabled: false });
    body.translate(0, 0, -0.85);
    body.rotateY(-Math.PI / 2);
    solid(phone, body, red);
    const face = new THREE.Group();
    face.position.set(0, 0.6, 0.36);
    face.rotation.x = Math.atan2(0.54, 0.94);
    phone.add(face);
    solid(face, tube(0.46, 0.46, 0.08), ivory, [0, 0.03, 0], 0.025);
    solid(face, tube(0.17, 0.17, 0.1), gold, [0, 0.05, 0], 0.02);
    for (let i = 0; i < 10; i++) {
      const turn = (i / 12) * Math.PI * 2 - 0.4;
      const hole = new THREE.Mesh(tube(0.06, 0.06, 0.02), new THREE.MeshBasicMaterial({ color: ink }));
      hole.position.set(Math.sin(turn) * 0.315, 0.075, -Math.cos(turn) * 0.315);
      face.add(hole);
    }
    for (const x of [-0.42, 0.42]) solid(phone, box(0.18, 0.2, 0.42), mix(red, ink, 0.25), [x, 0.93, -0.44], 0.025);
    const handset = new THREE.Group();
    solid(handset, box(1.5, 0.2, 0.3), mix(red, ink, 0.12), [0, 0.14, 0]);
    for (const x of [-0.78, 0.78]) solid(handset, tube(0.27, 0.33, 0.3), mix(red, ink, 0.12), [x, 0, 0]);
    if (counts.calling) {
      handset.position.set(0.1, 0.2, 1.4);
      handset.rotation.set(0.25, 0.35, 0);
      const ring = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.36, 48), new THREE.MeshBasicMaterial({ color: gold, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      phone.add(ring);
    } else handset.position.set(0, 1.16, -0.44);
    phone.add(handset);
    phone.userData.top = 1.4;

    place();
  }

  /** The trays stand at the sides whatever the window's width is; on a narrow one they move in behind the paper. */
  function place() {
    const to = (name, x, z, turn = 0) => {
      groups[name]?.position.set(x, 0, z);
      if (groups[name]) groups[name].rotation.y = turn;
    };
    const side = Math.max(2.6, half - 2.5);
    to('papers', -side, 0.9, 0.12);
    to('notes', -side - 0.1, -2.7, 0.2);
    to('done', side, 0.9, -0.12);
    to('lamp', -side + 1.9, -3.3);
    to('mug', side - 2.1, -2.9, -0.5);
    to('pot', side + 0.5, -2.9);
    to('stamp', side - 1.95, 1.9, 0.3);
    to('phone', -side + 2.6, 1.9, 0.3);
  }

  function size() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h);
    onEdge?.(face(camera, w, h));
    half = camera.position.distanceTo(aim) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
    place();
    draw();
  }

  function draw() {
    if (gone || frame || !open) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      lean.x += (lean.toX - lean.x) * 0.14;
      lean.y += (lean.toY - lean.y) * 0.14;
      camera.position.set(lean.x, 13 - lean.y, 15.4 + lean.y * 0.4);
      camera.lookAt(aim);
      renderer.render(scene, camera);
      onMoved?.();
      if (Math.abs(lean.toX - lean.x) + Math.abs(lean.toY - lean.y) > 0.004) draw();
    });
  }

  /** Where a pile's top is, in pixels of the picture; null before the desk is there. */
  function at(name) {
    const one = groups[name];
    if (!one || !open) return null;
    camera.updateMatrixWorld();
    const point = one.localToWorld(new THREE.Vector3(0, (one.userData.top ?? 0.3) + 0.1, 0)).project(camera);
    return { x: ((point.x + 1) / 2) * host.clientWidth, y: ((1 - point.y) / 2) * host.clientHeight };
  }

  const ray = new THREE.Raycaster();
  const under = (event) => {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2), camera);
    scene.updateMatrixWorld(); // a pile made since the last picture counts too
    for (const hit of ray.intersectObjects(scene.children, true)) {
      let one = hit.object;
      while (one && !one.userData.pick) one = one.parent;
      if (one) return one.userData.pick;
    }
    return null;
  };
  const move = (event) => {
    if (event.target === renderer.domElement) {
      const over = under(event);
      renderer.domElement.style.cursor = over && over !== 'done' && canPick?.(over) !== false ? 'pointer' : '';
      onHover?.(over);
    }
    if (still) return;
    lean.toX = (event.clientX / window.innerWidth - 0.5) * 1.1;
    lean.toY = (event.clientY / window.innerHeight - 0.5) * 0.7;
    draw();
  };
  const press = (event) => {
    const over = under(event);
    if (over) onPick?.(over);
  };
  window.addEventListener('pointermove', move, { passive: true });
  renderer.domElement.addEventListener('click', press);
  const sized = new ResizeObserver(size);
  sized.observe(host);
  const look = new MutationObserver(() => (build(), draw()));
  look.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  size();
  const ready = (async () => {
    await pause();
    if (gone) return;
    const made = JSON.stringify([counts, document.documentElement.dataset.theme]);
    build(true);
    // The material three.js draws the shadows with is its own; this one asks for the same shader.
    await warm(renderer, [{ scene, camera, instead: new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }) }, { scene, camera }], [], () => gone);
    if (gone) return;
    open = true;
    if (made !== JSON.stringify([counts, document.documentElement.dataset.theme])) build();
    draw();
  })();

  return {
    /** When the desk is there, or given up. */
    ready,
    at,
    set(next) {
      if (Object.keys(next).every((key) => counts[key] === next[key])) return;
      Object.assign(counts, next);
      build();
      draw();
    },
    unmount() {
      gone = true;
      cancelAnimationFrame(frame);
      sized.disconnect();
      look.disconnect();
      window.removeEventListener('pointermove', move);
      scene.traverse((one) => (one.geometry?.dispose(), one.material?.dispose?.()));
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
