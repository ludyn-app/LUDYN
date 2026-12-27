// @ts-nocheck
// The 3D office: the scene, the characters and their motion, their shaders and the pixel pipeline, with three.js from
// the local package:
//   - one fixed look, with no settings of its own;
//   - who sits where, how each situation is acted out and the three wall boards come from office-model.ts;
//   - it draws into any element (the crew page's office, the desk pet), not into the whole page;
//   - it redraws only while someone moves, at a low rate, and not at all when nobody does.
// Type checking is off for this file: three.js ships no types (adding @types/three is a separate package to approve)
// and the shader-heavy code was written untyped. OfficeView.tsx is the one place that uses it.
//
// The colours in here are the scene's art (pixel textures, light, the palette of the pixel look), like the pixels of a
// picture in assets/; the boards and name tags drawn in HTML take their colours from tokens.css (office.css).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
// The models and the faces come inline: the page's content security policy lets it fetch only from the local service, so
// a file cannot be fetched from the page's own origin.
import wujingGlb from '@assets/office/wujing.glb?inline';
import wuliGlb from '@assets/office/wuli.glb?inline';
import wujingFacesUrl from '@assets/office/wujing_faces.png?inline';
import wuliFacesUrl from '@assets/office/wuli_faces.png?inline';
import wuliMaskUrl from '@assets/office/wuli_mask.png?inline';
import { actOf } from '../office-model.ts';
import { t } from '../i18n.ts';
import { CLI_WORD } from '../cli-marks.ts';
import { cliLogoUrl } from '../CliLogo.tsx';
import { CLI_NAME } from '../ui.tsx';
import { arrange, fits, footprint, isFlat, MOST_DESKS, ROOMS, slotsOf, spot, walkOf, within } from './office-plan.ts';
import { pause, warm } from './warm.ts';

/** Redraws per second while someone moves (a low rate, measured). */
export const MOVING_FPS = 15;

export function mountOffice(host, opts = {}) {
  THREE.ColorManagement.enabled = false;
  const PET = !!opts.pet;
  // Still: the system asks for reduced motion, or LUDYN's own motion setting is off (opts.still).
  const reduced = !!opts.still || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; (parent || host).appendChild(e); return e; };
  host.classList.add('office3d');
  const stageEl = el('div', 'office3d__stage');
  const boardsEl = el('div', 'office3d__boards');
  const tagsEl = el('div', 'office3d__tags');
  const cctvEl = el('div', 'office3d__cctv'); cctvEl.hidden = true;
  const ccTop = el('div', 'office3d__cctv-top', cctvEl);
  const ccRec = el('span', 'office3d__cctv-rec', ccTop); ccRec.textContent = '● REC';
  const ccName = el('span', 'office3d__cctv-name', ccTop);
  const ccTime = el('span', 'office3d__cctv-time', ccTop);
  const cw = () => Math.max(1, host.clientWidth), ch = () => Math.max(1, host.clientHeight);

  let PPM = 32;
  const R = new THREE.WebGLRenderer({ antialias: false, alpha: PET, premultipliedAlpha: false }); R.setPixelRatio(1); R.outputColorSpace = THREE.LinearSRGBColorSpace;
  stageEl.appendChild(R.domElement);
  // Behind My Desk's glass (opts.glass): seen from high above, filling the pane; no boards, no name tags, no input.
  const GLASS = !!opts.glass;
  // The old "clean" preset; the gear's panel (office-look.ts) changes it through setLook.
  const S = { view: 'iso', pixOn: true, pix: 1.5, zoom: 3, yaw: Math.PI / 4, yawTarget: Math.PI / 4, target: new THREE.Vector3(0, 1.0, 0), snap: true, dither: false, xray: true, bloom: true, dust: true, charHull: true, camPixOn: false, camPix: 3 };

  // How many lamps, footprints on the floor and people the shaders take (the largest room, with a few lamps of its own).
  const LAMPS = MOST_DESKS + 4, RECTS = 40;

  /* ---------- PS1 material: per-vertex light, nearest texels, Bayer dither fade ---------- */
  const LU = { uSun: { value: new THREE.Vector3(-0.55, 0.75, 0.35).normalize() }, uSunC: { value: new THREE.Color(0.72, 0.66, 0.56) },
    uSkyC: { value: new THREE.Color(0.5, 0.52, 0.62) }, uGndC: { value: new THREE.Color(0.32, 0.27, 0.26) },
    uPLp: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3(0, -99, 0)) }, uPLc: { value: Array.from({ length: LAMPS }, () => new THREE.Color(0, 0, 0)) },
    uSnap: { value: 0 }, uGrid: { value: new THREE.Vector2(320, 240) } };
  const BAYER = `float bayer(vec2 fc){ ivec2 p = ivec2(mod(fc, 4.)); int i = p.x + p.y * 4;
    float m[16]; m[0]=0.;m[1]=8.;m[2]=2.;m[3]=10.;m[4]=12.;m[5]=4.;m[6]=14.;m[7]=6.;m[8]=3.;m[9]=11.;m[10]=1.;m[11]=9.;m[12]=15.;m[13]=7.;m[14]=13.;m[15]=5.;
    for (int k = 0; k < 16; k++) if (k == i) return (m[k] + 0.5) / 16.; return 0.5; }`;
  Object.assign(LU, { uMode: { value: 1 }, uProxyAmt: { value: 1 }, uNStr: { value: 0.7 }, uNOn: { value: 0 }, uNFloor: { value: 1 }, uNLum: { value: 0 }, uTDither: { value: 1 }, uTDChar: { value: 1 },
    uDebug: { value: 0 }, uCamDir: { value: new THREE.Vector3(0, 1, 0) }, uShadowOn: { value: 1 }, tShadow: { value: null }, uShadowMat: { value: new THREE.Matrix4() },
    uRoom: { value: new THREE.Vector2(5, 4) }, uAOOn: { value: 1 }, uAORect: { value: Array.from({ length: RECTS }, () => new THREE.Vector4()) }, uAOCirc: { value: Array.from({ length: MOST_DESKS }, () => new THREE.Vector3(0, 0, -1)) }, uBgDim: { value: 0.2 }, uRing: { value: 1 }, uDiff: { value: 0.35 }, uBounce: { value: 1 }, uBounceC: { value: new THREE.Color(0.42, 0.34, 0.46) } });
  function makeNormalFromHeight(w, h, hf, flipY, k = 1.5) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); const d = x.createImageData(w, h);
    const H = (cx, cy) => hf((cx + w) % w, (cy + h) % h);
    for (let cy = 0; cy < h; cy++) for (let cx = 0; cx < w; cx++) { const dx = (H(cx + 1, cy) - H(cx - 1, cy)) * k, dr = (H(cx, cy + 1) - H(cx, cy - 1)) * k;
      const nx = -dx, ny = flipY ? dr : -dr, l = Math.hypot(nx, ny, 1), o = (cy * w + cx) * 4;
      d.data[o] = (nx / l * .5 + .5) * 255; d.data[o + 1] = (ny / l * .5 + .5) * 255; d.data[o + 2] = (1 / l * .5 + .5) * 255; d.data[o + 3] = 255; }
    x.putImageData(d, 0, 0); const tx = new THREE.CanvasTexture(c); tx.flipY = flipY; tx.magFilter = tx.minFilter = THREE.NearestFilter; tx.generateMipmaps = false; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; return tx; }
  // The same pixels are worked out once: the desks share their pictures. willReadFrequently here and below: kept where the
  // page can read it, so that reading it back does not wait for the graphics card.
  const normals = new Map();
  function makeNormalTex(img, res, flipY) { const key = `${res} ${flipY}`, of = normals.get(img) ?? normals.set(img, new Map()).get(img); if (!of.has(key)) of.set(key, normalTexOf(img, res, flipY)); return of.get(key); }
  function normalTexOf(img, res, flipY, k = 4) {
    const c = document.createElement('canvas'); c.width = c.height = res; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, res, res);
    const d = x.getImageData(0, 0, res, res); const hgt = new Float32Array(res * res);
    for (let i = 0; i < res * res; i++) hgt[i] = (d.data[i * 4] * 0.3 + d.data[i * 4 + 1] * 0.59 + d.data[i * 4 + 2] * 0.11) / 255;
    const H = (cx, cy) => hgt[((cy + res) % res) * res + (cx + res) % res];
    for (let cy = 0; cy < res; cy++) for (let cx = 0; cx < res; cx++) {
      const dx = (H(cx + 1, cy) - H(cx - 1, cy)) * k, dr = (H(cx, cy + 1) - H(cx, cy - 1)) * k;
      const ny = flipY ? dr : -dr;
      const nx = -dx, nz = 1; const l = Math.hypot(nx, ny, nz); const o = (cy * res + cx) * 4;
      d.data[o] = (nx / l * 0.5 + 0.5) * 255; d.data[o + 1] = (ny / l * 0.5 + 0.5) * 255; d.data[o + 2] = (nz / l * 0.5 + 0.5) * 255; d.data[o + 3] = 255; }
    x.putImageData(d, 0, 0); const tx = new THREE.CanvasTexture(c); tx.flipY = flipY; tx.magFilter = tx.minFilter = THREE.NearestFilter; tx.generateMipmaps = false; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; return tx; }
  function ps1Mat({ map = null, color = [1, 1, 1], emis = 0, nrm = undefined, rim = 0, nkind = 1, floor = 0 } = {}) {
    if (nrm === undefined) nrm = map && map.userData.canvas ? makeNormalTex(map.userData.canvas, map.userData.canvas.width, map.flipY) : null;
    return new THREE.ShaderMaterial({
      uniforms: { ...LU, tMap: { value: map }, uHasMap: { value: map ? 1 : 0 }, uColor: { value: new THREE.Color(...color) }, uEmis: { value: emis }, uFade: { value: 1 },
        uRep: { value: map ? map.repeat : new THREE.Vector2(1, 1) }, tNrm: { value: nrm }, uHasNrm: { value: nrm ? 1 : 0 }, uHasProxy: { value: 0 }, uRim: { value: rim }, uNKind: { value: nkind }, uIsFloor: { value: floor } },
      vertexShader: `uniform float uSnap, uHasProxy; uniform vec2 uGrid, uRep; uniform vec3 uSun, uSunC, uSkyC, uGndC; uniform vec3 uPLp[${LAMPS}]; uniform vec3 uPLc[${LAMPS}];
        attribute vec3 pnormal;
        varying vec2 vUv; varying vec3 vLit, vN, vPN, vWp;
        #include <common>
        #include <skinning_pars_vertex>
        void main(){
          #include <beginnormal_vertex>
          #include <skinbase_vertex>
          #include <skinnormal_vertex>
          #include <begin_vertex>
          #include <skinning_vertex>
          vec4 wp = modelMatrix * vec4(transformed, 1.); vec3 n = normalize(mat3(modelMatrix) * objectNormal);
          vec3 L = uSkyC * (0.5 + 0.5 * n.y) + uGndC * (0.5 - 0.5 * n.y) + uSunC * max(dot(n, uSun), 0.);
          for (int i = 0; i < ${LAMPS}; i++) { if (uPLp[i].y < -9.) continue; vec3 d = uPLp[i] - wp.xyz; float r2 = dot(d, d); L += uPLc[i] * max(dot(n, d * inversesqrt(r2)), 0.) / (1. + r2 * 0.5); }
          vec3 pn = pnormal;
          #ifdef USE_SKINNING
            pn = (skinMatrix * vec4(pn, 0.)).xyz;
          #endif
          vLit = L; vUv = uv * uRep; vN = n; vPN = uHasProxy > 0.5 ? normalize(mat3(modelMatrix) * pn) : n; vWp = wp.xyz;
          vec4 cp = projectionMatrix * viewMatrix * wp;
          if (uSnap > 0.5) { vec2 nd = cp.xy / cp.w; nd = floor(nd * uGrid * 0.5 + 0.5) / (uGrid * 0.5); cp.xy = nd * cp.w; }
          gl_Position = cp; }`,
      fragmentShader: `uniform sampler2D tMap, tNrm, tShadow; uniform float uHasMap, uEmis, uFade, uMode, uProxyAmt, uNStr, uNOn, uNFloor, uNLum, uNKind, uTDither, uTDChar, uDebug, uHasNrm, uHasProxy, uRim;
        uniform vec2 uRoom; uniform float uShadowOn, uAOOn, uIsFloor, uBgDim, uRing, uDiff, uBounce; uniform vec3 uBounceC; uniform mat4 uShadowMat; uniform vec4 uAORect[${RECTS}]; uniform vec3 uAOCirc[${MOST_DESKS}];
        uniform vec3 uColor, uSun, uSunC, uSkyC, uGndC, uCamDir; uniform vec3 uPLp[${LAMPS}]; uniform vec3 uPLc[${LAMPS}];
        varying vec2 vUv; varying vec3 vLit, vN, vPN, vWp; ${BAYER}
        vec3 perturb(vec3 N, vec3 p, vec2 uv, vec3 tn){ vec3 dp1 = dFdx(p), dp2 = dFdy(p); vec2 du1 = dFdx(uv), du2 = dFdy(uv);
          vec3 a = cross(dp2, N), b = cross(N, dp1); vec3 T = a * du1.x + b * du2.x, B = a * du1.y + b * du2.y;
          float m = max(dot(T, T), dot(B, B)); if (m < 1e-12) return N; float s = inversesqrt(m); return normalize(T * s * tn.x + B * s * tn.y + N * tn.z); }
        float band(float x, float th){ return step(0. + th, x) * 0.55 + step(0.5 + th, x) * 0.45; }
        void main(){ vec4 t = uHasMap > 0.5 ? texture2D(tMap, vUv) : vec4(1.); if (t.a < 0.5) discard;
          if (uFade < 0.999 && uFade < bayer(gl_FragCoord.xy)) discard;
          vec3 b = t.rgb * uColor, c;
          if (uMode < 0.5) c = b * vLit;
          else {
            vec3 N0 = normalize(vN); if (!gl_FrontFacing) N0 = -N0;
            vec3 N = normalize(mix(N0, normalize(vPN), uProxyAmt * uHasProxy));
            bool useN = uHasNrm > 0.5 && ((uHasProxy > 0.5 && uNOn > 0.5) || (uNKind < 1.5 && uHasProxy < 0.5 && uNLum > 0.5) || (uNKind > 1.5 && uNFloor > 0.5));
            if (useN) { vec3 tn = texture2D(tNrm, vUv).xyz * 2. - 1.; tn.xy *= uNStr; N = perturb(N, vWp, vUv, normalize(tn)); }
            float th = (uTDither > 0.5 && (uTDChar < 0.5 || uHasProxy > 0.5)) ? (bayer(gl_FragCoord.xy) - 0.5) * 0.24 : 0.;
            float sh = 1.;
            if (uShadowOn > 0.5) { vec4 sp = uShadowMat * vec4(vWp + N0 * 0.03, 1.); vec3 q = sp.xyz / sp.w * 0.5 + 0.5;
              if (q.x > 0. && q.x < 1. && q.y > 0. && q.y < 1.) sh = q.z - 0.002 > texture2D(tShadow, q.xy).r ? 0. : 1.; }
            float nl = dot(N, uSun);
            vec3 amb = mix(mix(uGndC, uSkyC, step(-0.25 + th, N.y)), mix(uGndC, uSkyC, N.y * 0.5 + 0.5), uDiff);
            vec3 L = amb + uSunC * mix(band(nl, th), max(nl, 0.) * 1.05, uDiff) * 1.15 * sh;
            for (int i = 0; i < ${LAMPS}; i++) { if (uPLp[i].y < -9.) continue; vec3 d = uPLp[i] - vWp; float r2 = dot(d, d); float pl = dot(N, d * inversesqrt(r2)); L += uPLc[i] * mix(band(pl, th), max(pl, 0.), uDiff) / (1. + r2 * 0.5); }
            if (uBounce > 0.5 && uIsFloor < 0.5) L += uBounceC * uSunC * clamp(0.55 - 0.45 * N.y, 0., 1.) * 0.55 * (0.4 + 0.6 * sh);
            c = b * L;
            if (uIsFloor > 0.5 && uAOOn > 0.5) {
              float lv = 0.; vec2 p = vWp.xz;
              for (int i = 0; i < ${RECTS}; i++) { vec4 r = uAORect[i]; if (r.z <= 0.) continue; vec2 d = abs(p - r.xy) - r.zw; float dist = length(max(d, 0.)) + min(max(d.x, d.y), 0.);
                lv = max(lv, dist < 0.04 ? 2. : dist < 0.2 ? 1. : 0.); }
              for (int i = 0; i < ${MOST_DESKS}; i++) { vec3 ci = uAOCirc[i]; if (ci.z <= 0.) continue; float dist = length(p - ci.xy) - ci.z; lv = max(lv, dist < 0. ? 2. : dist < 0.12 ? 1. : 0.); }
              float wall = min(uRoom.x - abs(p.x), uRoom.y - abs(p.y)); lv = max(lv, wall < 0.12 ? 1. : 0.);
              c *= 1. - 0.17 * lv; }
            if (uHasProxy > 0.5 && uRing > 0.5 && vWp.y > 1.38) {
              vec3 Np = normalize(vPN); if (abs(Np.y - 0.6) < 0.07 && dot(Np, uCamDir) > 0.15 && dot(Np, uSun) > -0.3) c = c * 1.3 + 0.08; }
            if (uRim > 0.5) { float rim = step(0.66 + th, 1. - max(dot(N, uCamDir), 0.)) * step(-0.35, dot(N, uSun)); c += b * rim * 0.35 + rim * 0.05; }
            if (uHasProxy < 0.5 && uEmis < 0.3) { float l = dot(c, vec3(.299, .587, .114)); c = mix(c, vec3(l), uBgDim * 0.55); c = mix(c, vec3(0.33, 0.3, 0.38), uBgDim * 0.18); }
            if (uDebug > 0.5) c = N * 0.5 + 0.5;
          }
          gl_FragColor = vec4(c + b * uEmis, uEmis > 0.3 ? 1. : 0.); }`,
      side: THREE.DoubleSide
    });
  }

  /* ---------- pixel textures (32 texels a metre, as big as a screen pixel) ---------- */
  function pix(w, h, draw, rep = [1, 1]) { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); draw(x, w, h);
    const tx = new THREE.CanvasTexture(c); tx.magFilter = tx.minFilter = THREE.NearestFilter; tx.generateMipmaps = false; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(...rep); tx.userData.canvas = c; return tx; }
  let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const px = (x, c, X, Y, w = 1, h = 1) => { x.fillStyle = c; x.fillRect(X, Y, w, h); };
  const TX = {
    carpet: pix(32, 32, x => { px(x, '#5b4f6e', 0, 0, 32, 32); for (let i = 0; i < 90; i++) px(x, rnd() < .5 ? '#655879' : '#51465f', rnd() * 32 | 0, rnd() * 32 | 0); px(x, '#4a3f58', 0, 0, 32, 1); px(x, '#4a3f58', 0, 0, 1, 32); }),
    wood: pix(32, 32, x => { px(x, '#8a5b3c', 0, 0, 32, 32); for (let j = 0; j < 32; j += 8) { px(x, '#6f4630', 0, j, 32, 1); for (let i = 0; i < 6; i++) px(x, '#9a6a47', rnd() * 32 | 0, j + 2 + (rnd() * 5 | 0), 3 + (rnd() * 6 | 0), 1); } }),
    wall: pix(32, 32, x => { px(x, '#c9bba4', 0, 0, 32, 32); px(x, '#b8a98f', 0, 24, 32, 8); px(x, '#9e8f78', 0, 24, 32, 1); for (let i = 0; i < 30; i++) px(x, '#c1b39b', rnd() * 32 | 0, rnd() * 24 | 0); }),
    desk: pix(16, 16, x => { px(x, '#e4ddd0', 0, 0, 16, 16); px(x, '#cfc6b6', 0, 15, 16, 1); px(x, '#d8d0c2', 3, 4, 6, 1); }),
    dark: pix(8, 8, x => { px(x, '#2b2731', 0, 0, 8, 8); px(x, '#3a3542', 1, 1, 6, 1); }),
    tile: pix(32, 32, x => { px(x, '#b8a98f', 0, 0, 32, 32); px(x, '#c9bba4', 0, 0, 16, 16); px(x, '#c9bba4', 16, 16, 16, 16); for (let i = 0; i < 26; i++) px(x, '#9e8f78', rnd() * 32 | 0, rnd() * 32 | 0); for (const at of [0, 16]) { px(x, '#9e8f78', 0, at, 32, 1); px(x, '#9e8f78', at, 0, 1, 32); } }),
    green: pix(32, 32, x => { px(x, '#2f5a3a', 0, 0, 32, 32); for (let i = 0; i < 90; i++) px(x, rnd() < .5 ? '#356443' : '#294f33', rnd() * 32 | 0, rnd() * 32 | 0); px(x, '#274a31', 0, 0, 32, 1); px(x, '#274a31', 0, 0, 1, 32); }),
    navy: pix(32, 32, x => { px(x, '#2a3550', 0, 0, 32, 32); for (let i = 0; i < 90; i++) px(x, rnd() < .5 ? '#303c5a' : '#242e47', rnd() * 32 | 0, rnd() * 32 | 0); px(x, '#1f2a44', 0, 0, 32, 1); px(x, '#1f2a44', 0, 0, 1, 32); }),
    rug: pix(32, 24, x => { px(x, '#a8274f', 0, 0, 32, 24); px(x, '#f5cfae', 2, 2, 28, 20); px(x, '#a8274f', 3, 3, 26, 18); for (let i = 0; i < 4; i++) { px(x, '#f5b54a', 6 + i * 6, 11, 2, 2); px(x, '#f5cfae', 5 + i * 6, 8, 4, 1); px(x, '#f5cfae', 5 + i * 6, 15, 4, 1); } }),
    sky: pix(32, 32, x => { for (let j = 0; j < 32; j++) px(x, `hsl(${205 - j * .6},60%,${78 - j * .9}%)`, 0, j, 32, 1); px(x, '#ffffff', 6, 8, 8, 2); px(x, '#ffffff', 9, 6, 4, 2); px(x, '#ffffff', 20, 14, 7, 2); }),
    plant: pix(16, 24, x => { const g = ['#2f7a4a', '#3f9a5c', '#57b56f']; for (let i = 0; i < 46; i++) { const a = rnd() * Math.PI, r = rnd() * 7; px(x, g[rnd() * 3 | 0], 8 + Math.cos(a) * r * 1.1 | 0, 11 - Math.sin(a) * r | 0, 2, 2); }
      px(x, '#b8643c', 4, 15, 8, 8); px(x, '#9a4f2e', 4, 15, 8, 1); px(x, '#cf7a4c', 5, 17, 2, 5); })
  };
  // The walls: one drawing in four colours, and one of bricks.
  const wallOf = (top, low, line, speck) => pix(32, 32, x => { px(x, top, 0, 0, 32, 32); px(x, low, 0, 24, 32, 8); px(x, line, 0, 24, 32, 1); for (let i = 0; i < 30; i++) px(x, speck, rnd() * 32 | 0, rnd() * 24 | 0); });
  const WALLS = { sand: TX.wall, plum: wallOf('#6f6187', '#5b4f6e', '#4d3f5c', '#67597d'), teal: wallOf('#2f6f74', '#1b4d63', '#163f50', '#33787d'), white: wallOf('#e4ddd0', '#c9bba4', '#b8a98f', '#dcd4c5'),
    brick: pix(32, 32, x => { px(x, '#6f4630', 0, 0, 32, 32); for (let j = 0; j < 4; j++) for (let i = -1; i < 2; i++) { px(x, (i + j) % 3 ? '#8a5b3c' : '#9a6a47', i * 16 + (j % 2) * 8 + 1, j * 8 + 1, 14, 6); px(x, '#b07a52', i * 16 + (j % 2) * 8 + 1, j * 8 + 1, 14, 1); } }) };
  const FLOORS = { carpet: TX.carpet, wood: TX.wood, tile: TX.tile, green: TX.green, navy: TX.navy };
  const SOFAS = { plum: [0.55, 0.36, 0.6], teal: [0.2, 0.5, 0.55], red: [0.66, 0.2, 0.28], sand: [0.74, 0.64, 0.5] };
  const screenTex = () => pix(24, 16, x => px(x, '#0b1220', 0, 0, 24, 16));
  function drawScreen(tx, state, tt) { const x = tx.userData.canvas.getContext('2d'); px(x, '#0b1220', 0, 0, 24, 16);
    if (state === 'work') { for (let j = 0; j < 6; j++) { const w = 4 + ((Math.sin(j * 7.1 + tt * 3 + j) * 0.5 + 0.5) * 16 | 0); px(x, j % 3 ? '#7fe0a8' : '#5fb0ff', 2 + (j % 2) * 2, 2 + j * 2, Math.min(w, 20 - (j % 2) * 2), 1); } if ((tt * 2 | 0) % 2) px(x, '#f3ecdf', 3, 14, 2, 1); }
    else if (state === 'block') { px(x, '#3a0f16', 0, 0, 24, 16); px(x, '#ff5d6c', 10, 3, 4, 7); px(x, '#ff5d6c', 10, 11, 4, 2); }
    else if (state === 'wait') { px(x, '#2b2508', 0, 0, 24, 16); px(x, '#ffd34d', 4, 6, 16, 1); px(x, '#ffd34d', 4, 9, 10, 1); if ((tt * 1.5 | 0) % 2) px(x, '#ffd34d', 15, 9, 2, 1); }
    else { px(x, '#141a2a', 0, 0, 24, 16); px(x, '#2a3550', 9, 6, 6, 4); }
    tx.needsUpdate = true; }
  /* The sign over a head: busy "…", ask gold "!", done "✓", crash red "×". */
  const bubbleTex = (kind) => pix(16, 16, x => { const col = { crash: '#ff5d6c', ask: '#ffd34d', done: '#ffd34d', busy: '#7fe0a8' }[kind];
    px(x, '#1a1520', 1, 1, 14, 11); px(x, col, 2, 2, 12, 9); px(x, '#1a1520', 6, 12, 3, 2); px(x, col, 7, 11, 1, 2);
    const ink = '#1a1520';
    if (kind === 'ask') { px(x, ink, 7, 3, 2, 5); px(x, ink, 7, 9, 2, 1); }
    else if (kind === 'crash') { for (let i = 0; i < 6; i++) { px(x, ink, 5 + i, 3 + i, 1, 1); px(x, ink, 10 - i, 3 + i, 1, 1); } }
    else if (kind === 'done') { px(x, ink, 4, 6, 1, 1); px(x, ink, 5, 7, 1, 1); px(x, ink, 6, 8, 1, 1); for (let i = 0; i < 5; i++) px(x, ink, 7 + i, 7 - i, 1, 1); }
    else { px(x, ink, 4, 6, 2, 2); px(x, ink, 7, 6, 2, 2); px(x, ink, 10, 6, 2, 2); } });

  /* ---------- the room: built from a plan (office-plan.ts), and again when its size or what stands in it changes ---------- */
  const scene = new THREE.Scene();
  const WH = 2.8;
  // Behind the glass there are no walls in sight: an open floor that goes on.
  let RW = GLASS ? 44 : 10, RD = GLASS ? 44 : 8;
  let room = new THREE.Group();
  const walls = [], desks = [], plants = [], cctvs = [], BOARDS = [], pieces = [], sofaMats = [], lampMats = [];
  let floor = null, skyWin = null, plan = null, planKey = '', walk = null;
  const look0 = { floor: 'carpet', wall: 'sand', sofa: 'plum' };
  const add = (geo, mat, pos, rot = [0, 0, 0], parent = room) => { const m = new THREE.Mesh(geo, mat); m.position.set(...pos); m.rotation.set(...rot); parent.add(m); return m; };
  const floorN = makeNormalFromHeight(32, 32, (x, y) => (x === 0 || y === 0) ? 0 : 1, TX.carpet.flipY);
  const woodN = makeNormalFromHeight(32, 32, (x, y) => y % 8 === 0 ? 0 : 1, TX.wood.flipY);
  const wallDeco = (wi, geo, mat, x, y) => { const m = add(geo, mat, [x, y - WH / 2, 0.02], [0, 0, 0], walls[wi].g); walls[wi].mats.push(mat); return m; };
  /* Wall boards: the board is in the scene, its words are HTML laid over it, readable at any pixel size. */
  function wallBoard({ id, wall: wi, x, y, w, h }) { const boardMat = ps1Mat({ color: [0.12, 0.23, 0.23] }), frameMat = ps1Mat({ color: [0.16, 0.16, 0.16] }), g = new THREE.Group(); g.position.set(x, y - WH / 2, 0.03); walls[wi].g.add(g);
    add(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.03), frameMat, [0, 0, 0], [0, 0, 0], g); add(new THREE.PlaneGeometry(w, h), boardMat, [0, 0, 0.02], [0, 0, 0], g);
    walls[wi].mats.push(frameMat, boardMat);
    const e = el('div', 'office-board', boardsEl); e.dataset.slot = id; const pxPerM = 200; e.style.width = w * pxPerM + 'px'; e.style.height = h * pxPerM + 'px';
    BOARDS.push({ id, key: 'none', g, w, h, wi, el: e, pxPerM }); return e; }
  const deskMat = ps1Mat({ map: TX.desk }), darkMat = ps1Mat({ map: TX.dark }), woodMat = ps1Mat({ map: TX.wood, nrm: woodN, nkind: 2 });
  const TA_TX = {
    nodes: pix(32, 20, x => { px(x, '#141a22', 0, 0, 32, 20); [[2, 3, '#e45a3c'], [2, 12, '#5fb0ff'], [13, 7, '#f3eee4'], [24, 3, '#7fe0a8'], [24, 13, '#e45a3c']].forEach(([a, b, c]) => { px(x, '#2a2f3a', a, b, 7, 5); px(x, c, a, b, 7, 1); });
      px(x, '#8b8f8a', 9, 5, 4, 1); px(x, '#8b8f8a', 9, 14, 2, 1); px(x, '#8b8f8a', 11, 9, 1, 5); px(x, '#8b8f8a', 20, 9, 4, 1); px(x, '#8b8f8a', 21, 5, 3, 1); px(x, '#8b8f8a', 21, 14, 3, 1); px(x, '#8b8f8a', 21, 5, 1, 9); }),
    checker: pix(12, 8, x => { const c = ['#735244', '#c29682', '#627a9d', '#576c43', '#8580b1', '#67bdaa', '#d67e2c', '#505ba6', '#c15a63', '#5e3c6c', '#9dbc40', '#e0a32e', '#383d96', '#469449', '#af363c', '#e7c71f', '#bb5695', '#0885a1', '#f3f3f2', '#c8c8c8', '#a0a0a0', '#7a7a79', '#555555', '#343434'];
      px(x, '#1a1a1a', 0, 0, 12, 8); for (let i = 0; i < 24; i++) px(x, c[i], (i % 6) * 2, (i / 6 | 0) * 2, 2, 2); }),
    notes: pix(8, 8, x => { px(x, '#f3eee4', 0, 0, 8, 8); px(x, '#1f3a3a', 1, 1, 6, 1); px(x, '#e45a3c', 1, 3, 4, 1); px(x, '#2a2a2a', 1, 5, 5, 1); }),
    badge: pix(6, 9, x => { px(x, '#f3eee4', 0, 0, 6, 9); px(x, '#1f3a3a', 1, 1, 1, 4); px(x, '#1f3a3a', 2, 1, 1, 4); px(x, '#e45a3c', 3, 1, 1, 4); px(x, '#2a2a2a', 1, 6, 4, 1); }),
    tablet: pix(16, 10, x => { px(x, '#2a2a2a', 0, 0, 16, 10); px(x, '#3a3d42', 2, 1, 12, 8); px(x, '#e45a3c', 1, 1, 1, 1); }) };
  function deskProps(g) { const top = 0.77, M = (c, e = 0) => ps1Mat({ color: c, emis: e });
    add(new THREE.BoxGeometry(0.5, 0.32, 0.04), darkMat, [0.58, 1.04, -0.12], [0, -0.45, 0], g);
    add(new THREE.PlaneGeometry(0.46, 0.28), ps1Mat({ map: TA_TX.nodes, emis: 1.1 }), [0.58 + Math.sin(-0.45) * 0.022, 1.04, -0.12 + Math.cos(-0.45) * 0.022], [0, -0.45, 0], g);
    add(new THREE.BoxGeometry(0.05, 0.22, 0.05), darkMat, [0.6, 0.88, -0.14], [0, -0.45, 0], g);
    add(new THREE.BoxGeometry(0.3, 0.012, 0.2), ps1Mat({ map: TA_TX.tablet }), [-0.42, top + 0.006, 0.22], [0, 0.12, 0], g);
    add(new THREE.CylinderGeometry(0.006, 0.004, 0.15, 6), M([0.16, 0.16, 0.16]), [-0.33, top + 0.02, 0.24], [0, 0, Math.PI / 2 - 0.2], g);
    add(new THREE.BoxGeometry(0.24, 0.016, 0.06), darkMat, [-0.6, top + 0.008, -0.24], [0, 0.3, 0], g);
    add(new THREE.PlaneGeometry(0.22, 0.15), ps1Mat({ map: TA_TX.checker, emis: 0.25 }), [-0.6, top + 0.09, -0.24], [-0.15, 0.3, 0], g);
    add(new THREE.BoxGeometry(0.3, 0.025, 0.09), darkMat, [0.3, top + 0.012, 0.06], [0, 0, 0], g);
    [[0.21, [0.85, 0.87, 0.9], 0.35], [0.3, [0.55, 0.56, 0.54], 0], [0.39, [0.89, 0.35, 0.24], 0]].forEach(([sx, c, e]) => add(new THREE.SphereGeometry(0.04, 12, 10), M(c, e), [sx, top + 0.065, 0.06], [0, 0, 0], g));
    [[-0.75, [0.12, 0.23, 0.23]], [-0.7, [0.12, 0.23, 0.23]], [-0.65, [0.89, 0.35, 0.24]], [-0.6, [0.95, 0.93, 0.89]]].forEach(([bx, c]) => add(new THREE.BoxGeometry(0.045, 0.26, 0.19), M(c), [bx, top + 0.13, 0.02], [0, 0, 0], g));
    add(new THREE.BoxGeometry(0.012, 0.16, 0.14), darkMat, [-0.57, top + 0.08, 0.02], [0, 0, 0], g);
    add(new THREE.CylinderGeometry(0.05, 0.045, 0.12, 10), M([0.16, 0.16, 0.16]), [0.5, top + 0.06, 0.26], [0, 0, 0], g);
    add(new THREE.CylinderGeometry(0.051, 0.051, 0.02, 10), M([0.89, 0.35, 0.24]), [0.5, top + 0.08, 0.26], [0, 0, 0], g);
    add(new THREE.PlaneGeometry(0.06, 0.06), ps1Mat({ map: TA_TX.notes }), [0.25, 0.92, -0.153], [0, 0, 0.08], g);
    add(new THREE.PlaneGeometry(0.05, 0.075), ps1Mat({ map: TA_TX.badge }), [-0.33, 0.99, -0.152], [0, 0, -0.05], g);
    add(new THREE.BoxGeometry(0.3, 0.004, 0.03), M([0.95, 0.93, 0.89]), [0.05, top + 0.002, 0.36], [0, 0, 0], g); }
  // Dust in the window's light.
  const dustN = 48, dustBase = new Float32Array(dustN * 4), dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(dustN * 3), 3));
  for (let i = 0; i < dustN; i++) dustBase.set([rnd(), rnd(), rnd(), rnd() * 6.28], i * 4);
  const dust = new THREE.Points(dustGeo, new THREE.ShaderMaterial({ vertexShader: `void main(){ gl_PointSize = 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `void main(){ gl_FragColor = vec4(1., 0.94, 0.8, 1.); }` })); dust.frustumCulled = false; scene.add(dust); if (GLASS) S.dust = false;

  const shared = new Set([deskMat, darkMat, woodMat]);
  const kept = new Set([...Object.values(TX), ...Object.values(WALLS), ...Object.values(TA_TX), floorN, woodN]);
  function makeDesk(g, piece) {
    add(new THREE.BoxGeometry(1.6, 0.06, 0.8), deskMat, [0, 0.74, 0], [0, 0, 0], g);
    for (const [lx, lz] of [[-0.74, -0.34], [0.74, -0.34], [-0.74, 0.34], [0.74, 0.34]]) add(new THREE.BoxGeometry(0.05, 0.72, 0.05), darkMat, [lx, 0.36, lz], [0, 0, 0], g);
    add(new THREE.BoxGeometry(0.62, 0.4, 0.05), darkMat, [0, 1.06, -0.18], [0, 0, 0], g);
    const st = screenTex(); add(new THREE.PlaneGeometry(0.56, 0.34), ps1Mat({ map: st, emis: 1.1 }), [0, 1.06, -0.15], [0, 0, 0], g);
    add(new THREE.BoxGeometry(0.06, 0.2, 0.06), darkMat, [0, 0.84, -0.2], [0, 0, 0], g);
    const chair = new THREE.Group(); chair.position.set(0, 0, 0.65); g.add(chair);
    add(new THREE.BoxGeometry(0.5, 0.06, 0.5), darkMat, [0, 0.46, 0], [0, 0, 0], chair);
    add(new THREE.BoxGeometry(0.5, 0.5, 0.06), darkMat, [0, 0.72, 0.25], [0, 0, 0], chair);
    add(new THREE.BoxGeometry(0.06, 0.44, 0.06), darkMat, [0, 0.22, 0.65], [0, 0, 0], g);
    add(new THREE.BoxGeometry(0.4, 0.02, 0.14), darkMat, [0, 0.78, 0.31], [0, 0, 0], g);
    add(new THREE.BoxGeometry(0.1, 0.04, 0.045), darkMat, [0, 1.285, -0.18], [0, 0, 0], g);
    add(new THREE.BoxGeometry(0.024, 0.024, 0.01), ps1Mat({ color: [0.22, 0.32, 0.5], emis: 0.5 }), [0, 1.285, -0.155], [0, 0, 0], g);
    deskProps(g);
    desks.push({ g, st, chair, piece, turn: 0, seat: new THREE.Vector3(), shown: '' }); }
  const M3 = (c, e = 0) => ps1Mat({ color: c, emis: e });
  const MAKE = {
    desk: makeDesk,
    tea(g) { add(new THREE.BoxGeometry(1.6, 0.9, 0.6), woodMat, [0, 0.45, 0], [0, 0, 0], g); add(new THREE.BoxGeometry(0.4, 0.5, 0.35), darkMat, [-0.3, 1.15, 0], [0, 0, 0], g);
      add(new THREE.BoxGeometry(0.14, 0.06, 0.1), M3([1, 0.36, 0.42], 1.2), [-0.3, 1.2, 0.18], [0, 0, 0], g);
      [[0.15, [0.93, 0.9, 0.82]], [0.32, [0.31, 0.6, 0.66]], [0.5, [0.93, 0.9, 0.82]]].forEach(([x, c]) => add(new THREE.CylinderGeometry(0.045, 0.038, 0.1, 8), M3(c), [x, 0.95, 0.06], [0, 0, 0], g)); },
    sofa(g) { const seat = M3([1, 1, 1]), back = M3([1, 1, 1]); sofaMats.push([seat, 1], [back, 0.87]);
      add(new THREE.BoxGeometry(2.2, 0.42, 0.9), seat, [0, 0.21, -0.1], [0, 0, 0], g); add(new THREE.BoxGeometry(2.2, 0.5, 0.25), back, [0, 0.66, 0.4], [0, 0, 0], g);
      for (const x of [-1, 1]) add(new THREE.BoxGeometry(0.2, 0.24, 0.9), back, [x, 0.52, -0.1], [0, 0, 0], g); },
    table(g) { add(new THREE.BoxGeometry(1, 0.08, 0.6), woodMat, [0, 0.38, 0], [0, 0, 0], g); add(new THREE.BoxGeometry(0.84, 0.34, 0.44), woodMat, [0, 0.17, 0], [0, 0, 0], g);
      add(new THREE.BoxGeometry(0.24, 0.02, 0.17), M3([0.95, 0.93, 0.89]), [-0.2, 0.43, 0.05], [0, 0.4, 0], g); },
    plant(g) { add(new THREE.PlaneGeometry(0.75, 1.125), ps1Mat({ map: TX.plant }), [0, 0.56, 0], [0, 0, 0], g); plants.push(g); },
    shelf(g) { add(new THREE.BoxGeometry(1.4, 1.9, 0.04), woodMat, [0, 0.95, -0.15], [0, 0, 0], g);
      for (const x of [-0.68, 0.68]) add(new THREE.BoxGeometry(0.05, 1.9, 0.34), woodMat, [x, 0.95, 0], [0, 0, 0], g);
      for (let j = 0; j < 5; j++) add(new THREE.BoxGeometry(1.36, 0.04, 0.34), woodMat, [0, 0.04 + j * 0.46, 0], [0, 0, 0], g);
      const C = [[0.66, 0.15, 0.31], [0.17, 0.56, 0.66], [0.96, 0.71, 0.29], [0.25, 0.6, 0.36], [0.95, 0.93, 0.89], [0.36, 0.31, 0.43]].map(c => M3(c));
      for (let j = 0; j < 4; j++) { let x = -0.6, i = 0; while (x < (j === 2 ? 0.15 : 0.52)) { const w = 0.05 + ((i * 7 + j * 5) % 4) * 0.016, tall = 0.26 + ((i * 5 + j * 3) % 4) * 0.035; add(new THREE.BoxGeometry(w, tall, 0.22), C[(i * 2 + j) % 6], [x + w / 2, 0.06 + j * 0.46 + tall / 2, 0.02], [0, 0, 0], g); x += w + 0.012; i++; } }
      add(new THREE.SphereGeometry(0.11, 10, 8), C[1], [0.4, 1.13, 0.02], [0, 0, 0], g); },
    lamp(g) { add(new THREE.CylinderGeometry(0.17, 0.2, 0.05, 12), darkMat, [0, 0.025, 0], [0, 0, 0], g); add(new THREE.CylinderGeometry(0.022, 0.022, 1.4, 6), darkMat, [0, 0.72, 0], [0, 0, 0], g);
      const shade = M3([0.96, 0.8, 0.5], 0.2); lampMats.push(shade); add(new THREE.CylinderGeometry(0.15, 0.25, 0.32, 12), shade, [0, 1.5, 0], [0, 0, 0], g); },
    rug(g) { add(new THREE.PlaneGeometry(2.6, 1.8), ps1Mat({ map: TX.rug, floor: 1 }), [0, 0.012, 0], [-Math.PI / 2, 0, 0], g); },
    meet(g) { add(new THREE.BoxGeometry(2.1, 0.07, 1), woodMat, [0, 0.74, 0], [0, 0, 0], g); for (const x of [-0.7, 0.7]) add(new THREE.BoxGeometry(0.12, 0.72, 0.6), darkMat, [x, 0.36, 0], [0, 0, 0], g);
      const stool = M3([0.89, 0.35, 0.24]);
      for (const x of [-0.6, 0.6]) for (const z of [-0.72, 0.72]) { add(new THREE.CylinderGeometry(0.2, 0.2, 0.08, 10), stool, [x, 0.46, z], [0, 0, 0], g); add(new THREE.CylinderGeometry(0.03, 0.12, 0.42, 8), darkMat, [x, 0.21, z], [0, 0, 0], g); }
      add(new THREE.BoxGeometry(0.28, 0.02, 0.2), M3([0.95, 0.93, 0.89]), [-0.3, 0.785, 0.1], [0, 0.3, 0], g); add(new THREE.CylinderGeometry(0.045, 0.038, 0.1, 8), M3([0.17, 0.56, 0.66]), [0.35, 0.82, -0.1], [0, 0, 0], g); },
    cooler(g) { add(new THREE.BoxGeometry(0.34, 0.95, 0.34), M3([0.9, 0.87, 0.82]), [0, 0.475, 0], [0, 0, 0], g); add(new THREE.CylinderGeometry(0.14, 0.14, 0.4, 12), M3([0.37, 0.69, 1], 0.25), [0, 1.17, 0], [0, 0, 0], g);
      add(new THREE.BoxGeometry(0.2, 0.16, 0.03), darkMat, [0, 0.72, 0.17], [0, 0, 0], g); add(new THREE.BoxGeometry(0.04, 0.05, 0.05), M3([0.89, 0.35, 0.24]), [0.04, 0.83, 0.19], [0, 0, 0], g); },
  };
  function wipe(root) {
    root.traverse(o => { if (o.geometry) o.geometry.dispose(); const m = o.material; if (!m || shared.has(m) || !m.uniforms) return;
      for (const key of ['tMap', 'tNrm']) { const tx = m.uniforms[key] && m.uniforms[key].value; if (tx && !kept.has(tx)) tx.dispose(); } m.dispose(); }); }
  function buildRoom() {
    wipe(room); scene.remove(room); room = new THREE.Group(); scene.add(room);
    for (const B of BOARDS) B.el.remove(); for (const list of [walls, desks, plants, cctvs, BOARDS, pieces, sofaMats, lampMats]) list.length = 0;
    hoverBoard = null; selected = -1;
    floor = add(new THREE.PlaneGeometry(RW, RD, 20, 16), ps1Mat({ map: TX.carpet, nrm: floorN, nkind: 2, floor: 1 }), [0, 0, 0], [-Math.PI / 2, 0, 0]);
    LU.uRoom.value.set(GLASS ? 99 : RW / 2, GLASS ? 99 : RD / 2);
    for (const [w, pos, ry, nrm] of [[RW, [0, WH / 2, -RD / 2], 0, [0, 0, 1]], [RW, [0, WH / 2, RD / 2], Math.PI, [0, 0, -1]], [RD, [-RW / 2, WH / 2, 0], Math.PI / 2, [1, 0, 0]], [RD, [RW / 2, WH / 2, 0], -Math.PI / 2, [-1, 0, 0]]]) {
      const m = ps1Mat({ map: TX.wall, nrm: wallN(TX.wall) }); const g = new THREE.Group(); g.position.set(...pos); g.rotation.y = ry; g.visible = !GLASS; room.add(g);
      const sh = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(w, 0), new THREE.Vector2(w, WH), new THREE.Vector2(0, WH)]);
      if (ry === Math.PI / 2) sh.holes.push(new THREE.Path([new THREE.Vector2(w / 2 - 0.8, 0.95), new THREE.Vector2(w / 2 + 1.8, 0.95), new THREE.Vector2(w / 2 + 1.8, 2.35), new THREE.Vector2(w / 2 - 0.8, 2.35)]));
      add(new THREE.ShapeGeometry(sh), m, [-w / 2, -WH / 2, 0], [0, 0, 0], g); walls.push({ g, nrm: new THREE.Vector3(...nrm), mats: [m], paint: m, fade: 1 });
    }
    skyWin = wallDeco(2, new THREE.PlaneGeometry(2.6, 1.4), ps1Mat({ map: TX.sky, emis: 0.55 }), 0.5, 1.65); skyWin.position.z = -0.02;
    if (!GLASS) for (const slot of slotsOf(plan.size)) wallBoard(slot);
    for (const piece of plan.pieces) { const g = new THREE.Group(); room.add(g); MAKE[piece.kind](g, piece); g.traverse(o => { if (o.isMesh) o.userData.piece = piece.id; }); pieces.push({ piece, g }); }
    // Corner cameras: CAM 1, CAM 2, CAM 3 (the handover scene's own names).
    if (!GLASS) for (const [x, z] of [[-1, -1], [1, -1], [-1, 1]]) {
      const g = new THREE.Group(); g.position.set(x * (RW / 2 - 0.22), 2.55, z * (RD / 2 - 0.22)); room.add(g);
      add(new THREE.BoxGeometry(0.1, 0.1, 0.1), darkMat, [0, 0.12, 0], [0, 0, 0], g);
      const pivot = new THREE.Group(); g.add(pivot); const body = new THREE.Group(); body.rotation.x = 0.5; pivot.add(body);
      add(new THREE.BoxGeometry(0.16, 0.13, 0.32), ps1Mat({ color: [0.86, 0.85, 0.82] }), [0, 0, 0.12], [0, 0, 0], body);
      add(new THREE.BoxGeometry(0.2, 0.03, 0.36), darkMat, [0, 0.08, 0.13], [0, 0, 0], body);
      add(new THREE.CylinderGeometry(0.045, 0.045, 0.04, 8), ps1Mat({ color: [0.12, 0.16, 0.24], emis: 0.35 }), [0, 0, 0.29], [Math.PI / 2, 0, 0], body);
      const led = add(new THREE.BoxGeometry(0.02, 0.02, 0.02), ps1Mat({ color: [1, 0.25, 0.3], emis: 1.6 }), [0.05, 0.05, 0.28], [0, 0, 0], body);
      const base = Math.atan2(-g.position.x, -g.position.z);
      const cam = new THREE.PerspectiveCamera(70, 1.6, 0.1, 40); cam.layers.enableAll();
      g.traverse(o => { if (o.isMesh) o.userData.cctv = cctvs.length; });
      cctvs.push({ g, pivot, body, led, base, cam });
    }
    paintRoom(); placeAll(); }
  /** A wall's own relief, made once. */
  function wallN(tx) { if (!tx.userData.nrm) { tx.userData.nrm = makeNormalTex(tx.userData.canvas, 32, tx.flipY); kept.add(tx.userData.nrm); } return tx.userData.nrm; }
  /** The colours of the floor, the walls and the sofas. */
  function paintRoom() {
    if (!floor) return;
    const wood = look0.floor === 'wood', f = FLOORS[look0.floor] || TX.carpet, u = floor.material.uniforms; u.tMap.value = f; u.uRep.value = new THREE.Vector2(RW, RD); u.tNrm.value = wood ? woodN : floorN;
    const w = WALLS[look0.wall] || TX.wall; walls.forEach(one => { const p = one.paint.uniforms; p.tMap.value = w; p.tNrm.value = wallN(w); });
    const c = SOFAS[look0.sofa] || SOFAS.plum; sofaMats.forEach(([m, k]) => m.uniforms.uColor.value.setRGB(c[0] * k, c[1] * k, c[2] * k)); }
  /** Where a member on a break goes: the tea, the window, the sofas. */
  const stops = { tea: [], window: [], rest: [], face: null };
  /** Every piece where the plan has it. */
  function placeAll() {
    for (const { piece, g } of pieces) { g.position.set(piece.x, 0, piece.z); if (piece.kind !== 'plant') g.rotation.y = piece.turn * Math.PI / 2; }
    for (const d of desks) { const at = spot(d.piece, 0, 0.65); d.turn = d.piece.turn * Math.PI / 2; d.seat.set(at.x, 0, at.z); }
    const dark = LU.uAORect.value; dark.forEach(r => r.set(0, 0, 0, 0)); let n = 0;
    for (const { piece } of pieces) { if (isFlat(piece.kind) || piece.kind === 'plant' || n >= RECTS) continue;
      const r = piece.kind === 'desk' ? { x: piece.x, z: piece.z, w: piece.turn % 2 ? 0.4 : 0.8, d: piece.turn % 2 ? 0.8 : 0.4 } : footprint(piece); dark[n++].set(r.x, r.z, r.w, r.d); }
    walk = GLASS ? null : walkOf(plan.size, plan.pieces);
    if (walk) { const tea = plan.pieces.find(p => p.kind === 'tea'), before = tea ? spot(tea, -0.3, 0.85) : { x: 0, z: 0 }, rest = plan.pieces.find(p => p.kind === 'table' || p.kind === 'meet');
      stops.tea = walk.near(before.x, before.z, MOST_DESKS); stops.face = tea ? spot(tea, -0.3, 0) : null; stops.window = walk.near(-RW / 2 + 1, -0.5, MOST_DESKS); stops.rest = walk.near(rest ? rest.x : RW / 4, rest ? rest.z : RD / 4, MOST_DESKS); }
    agents.forEach(a => { a.path = null; });
    if (light) lamps(); }

  /* ---------- characters ---------- */
  const WAYPOINTS = [[3.0, -2.8], [1.3, -1.0], [1.3, 0.8], [4.0, 0.8], [4.0, -1.5]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  const agentRoot = new THREE.Group(); scene.add(agentRoot);
  /* Behind the glass the desks stand left and right of the paper that is held up in front, whatever the window's width; the
     member on a break walks past behind it. a: metres along the picture, b: towards the one who looks. */
  function placeGlass() {
    const ppm = ch() / opts.glass.metres, halfM = cw() / 2 / ppm, paper = Math.min(340, cw() / 2 - 16) / ppm, strip = Math.max(2.6, halfM - paper);
    const at = (v, a, b) => v.set((a + b) * Math.SQRT1_2, 0, (b - a) * Math.SQRT1_2);
    const near = Math.max(paper + strip * 0.3, halfM - strip * 0.68), far = Math.max(near + 1.75, paper + strip * 0.78);
    [[-far, 0.55], [-near, -0.75], [near, -0.75], [far, 0.55]].forEach(([a, b], i) => { const d = desks[i]; at(d.g.position, a, b); d.seat.set(d.g.position.x, 0, d.g.position.z + 0.65);
      LU.uAORect.value[i].set(d.g.position.x, d.g.position.z, 0.8, 0.4); });
    [[-near + 0.4, -2.5], [near, -2.6], [far + 0.6, -2.2], [near, -2.6], [-far, -2.3]].forEach(([a, b], i) => at(WAYPOINTS[i], a, b));
    [[-far - 1.5, -1.2], [far + 1.5, -1.2], [-paper, -1.9], [paper, -1.9]].forEach(([a, b], i) => { plants[i].position.copy(at(_place, a, b)); plants[i].position.y = 0; });
    if (light) lamps();
  }
  const _place = new THREE.Vector3();
  const blobMat = new THREE.ShaderMaterial({ uniforms: {}, vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `varying vec2 vUv; ${BAYER} void main(){ float d = length(vUv - .5) * 2.; if (d > 1. || bayer(gl_FragCoord.xy) > 0.55 * (1. - d * d)) discard; gl_FragColor = vec4(0.12, 0.09, 0.14, 0.); }` });
  const xrayMat = new THREE.ShaderMaterial({ depthFunc: THREE.GreaterDepth, depthWrite: false,
    vertexShader: `#include <common>
      #include <skinning_pars_vertex>
      void main(){
        #include <begin_vertex>
        #include <skinbase_vertex>
        #include <skinning_vertex>
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.); }`,
    uniforms: { uDot: { value: 0 } },
    fragmentShader: `uniform float uDot; ${BAYER} void main(){ if (uDot > 0.5 && bayer(gl_FragCoord.xy) > 0.5) discard; gl_FragColor = vec4(uDot > 0.5 ? vec3(0.96, 0.71, 0.29) : vec3(0.74, 0.55, 0.36), 0.); }` });
  const maskMat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, vertexShader: xrayMat.vertexShader, fragmentShader: `void main(){ gl_FragColor = vec4(1.); }` });
  const agents = [];
  let light = null, hoverBoard = null, selected = -1;

  function texTo256(tex) {
    const img = tex.image; const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, 256, 256); const tx = new THREE.CanvasTexture(c); tx.flipY = tex.flipY; tx.magFilter = tx.minFilter = THREE.NearestFilter; tx.generateMipmaps = false; return tx; }
  const PROXIES = [
    { a: [0, 0.915, 0], b: [0, 0.915, 0], r: 0.075 },
    { a: [0, 0.6, 0], b: [0, 0.78, 0], r: 0.095 },
    { a: [-0.06, 0.53, 0], b: [0.06, 0.53, 0], r: 0.07 },
    ...[1, -1].flatMap(s => [
      { a: [0.12 * s, 0.79, 0], b: [0.2 * s, 0.47, 0], r: 0.055 },
      { a: [0.21 * s, 0.43, 0], b: [0.21 * s, 0.43, 0], r: 0.03 },
      { a: [0.05 * s, 0.5, 0], b: [0.055 * s, 0.1, 0], r: 0.045 },
      { a: [0.055 * s, 0.04, -0.02], b: [0.055 * s, 0.04, 0.06], r: 0.04 }
    ])
  ].map(p => ({ a: new THREE.Vector3(...p.a), b: new THREE.Vector3(...p.b), r: p.r }));
  function addProxyNormals(root, box, h) {
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2, P = new THREE.Vector3(), Q = new THREE.Vector3(), AB = new THREE.Vector3(), N = new THREE.Vector3(), acc = new THREE.Vector3();
    root.traverse(o => { if (!o.isMesh) return; const pos = o.geometry.attributes.position, out = new Float32Array(pos.count * 3);
      const inv = new THREE.Matrix3().getNormalMatrix(o.matrixWorld).invert();
      for (let i = 0; i < pos.count; i++) {
        P.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld); P.set((P.x - cx) / h, (P.y - box.min.y) / h, (P.z - cz) / h);
        const ds = PROXIES.map(pr => { AB.subVectors(pr.b, pr.a); const L2 = AB.lengthSq(); const tt = L2 > 0 ? THREE.MathUtils.clamp(Q.subVectors(P, pr.a).dot(AB) / L2, 0, 1) : 0;
          Q.copy(pr.a).addScaledVector(AB, tt); N.subVectors(P, Q); const len = N.length(); return { d: len - pr.r, n: len > 1e-6 ? N.clone().divideScalar(len) : new THREE.Vector3(0, 1, 0) }; });
        const dmin = Math.min(...ds.map(x => x.d)); acc.set(0, 0, 0);
        for (const x of ds) acc.addScaledVector(x.n, Math.exp(-(x.d - dmin) / 0.012));
        acc.applyMatrix3(inv).normalize(); out.set([acc.x, acc.y, acc.z], i * 3); }
      o.geometry.setAttribute('pnormal', new THREE.BufferAttribute(out, 3)); });
  }
  function skinnedBox(root) {
    root.updateMatrixWorld(true); const out = new THREE.Box3(), b = new THREE.Box3();
    root.traverse(o => { if (!o.isMesh) return; if (o.isSkinnedMesh) { o.computeBoundingBox(); b.copy(o.boundingBox).applyMatrix4(o.matrixWorld); } else b.setFromObject(o); out.union(b); });
    return out; }
  const FACE = { normal: 0, blink: 1, focus: 2, trouble: 3, happy: 4 };
  const mkMU = () => ({ tFace: { value: null }, uFaceN: { value: 5 }, uIrisCol: { value: new THREE.Color(0.5, 0.6, 0.3) }, uSkinRef: { value: new THREE.Color(0.99, 0.79, 0.78) } });
  const MODELS = {
    wujing: { key: 'wujing', glb: wujingGlb, facesUrl: wujingFacesUrl, faces: null, mask: null, EYEP: [], fullTex: null, aimg0: null, mu: mkMU(), build: null },
    wuli: { key: 'wuli', glb: wuliGlb, facesUrl: wuliFacesUrl, maskUrl: wuliMaskUrl, faces: null, mask: null, EYEP: [], fullTex: null, aimg0: null, mu: mkMU(), build: null } };
  function setFace(a, idx) { const f = a.face, fi = a.M.faces; if (!f || f.cur === idx || !fi) return;
    f.x.imageSmoothingEnabled = true; f.x.imageSmoothingQuality = 'high'; f.x.drawImage(fi, idx * 512, 0, 512, 512, 0, 192, 64, 64); f.t.needsUpdate = true; f.cur = idx; eyesFor(a, idx); }
  function playClip(a, name, fade = 0.35) { if (a.clip === name || !a.acts[name]) return; const nx = a.acts[name]; nx.reset().setEffectiveWeight(1).fadeIn(fade).play();
    if (a.acts[a.clip]) { if (fade > 0) a.acts[a.clip].fadeOut(fade); else a.acts[a.clip].stop(); } a.clip = name; }

  /* ---------- character shader (painted NPR, leather, eyes) ---------- */
  const CU = {
    tMap: { value: null }, uL: { value: new THREE.Vector3(0, 1, 0) }, uLC: { value: new THREE.Color(1.0, 0.97, 0.92) },
    uSky: { value: new THREE.Color(0.62, 0.66, 0.85) }, uGnd: { value: new THREE.Color(0.42, 0.33, 0.36) }, uAmb: { value: 0.22 },
    uShade: { value: new THREE.Color(0.62, 0.56, 0.78) }, uSkinShade: { value: new THREE.Color(0.93, 0.62, 0.6) }, uSkinRef: { value: new THREE.Color(0.99, 0.79, 0.78) },
    uMode: { value: 1 }, uFlat: { value: 0 }, uFaceSh: { value: 0.75 }, uShadeAmt: { value: 1 }, uSoleOn: { value: 1 }, uSoleCol: { value: new THREE.Color(0.96, 0.42, 0.1) }, uLeather: { value: 0 }, uLRough: { value: 0.38 }, uLGrain: { value: 0.5 }, uEye0: { value: new THREE.Vector4(0, 0, 0.01, 0) }, uEye1: { value: new THREE.Vector4(0, 0, 0.01, 0) }, uIrisCol: { value: new THREE.Color(0.5, 0.6, 0.3) },
    tFace: { value: null }, tMask: { value: null }, uGlassM: { value: 0 }, uBlink: { value: 0 }, uFaceIdx: { value: -1 }, uFaceN: { value: 5 }, uEyeOpen: { value: 0 }, uEyeUnlit: { value: 1 }, uEyeIris: { value: 1 }, uEyeHi: { value: 1 }, uEyeThrough: { value: 0.5 }, uPaint: { value: 0 }, uStrokeS: { value: 28 }, uPBR: { value: 0 }, uMetal: { value: 0 }, uWarm: { value: 0 }, uTh: { value: 0.5 }, uSoft: { value: 0.02 }, uThree: { value: 0 }, uProxy: { value: 0.85 }, uSkin: { value: 1 },
    uShadowOn: { value: 1 }, tShadow: { value: null }, uShadowMat: { value: new THREE.Matrix4() },
    uHair: { value: 1 }, uSpec: { value: 1 }, uSnap: { value: 0 }, uAff: { value: 0 }, uLow: { value: new THREE.Vector2(320, 240) },
    uHullW: { value: 1.5 }, uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 } };
  Object.assign(CU, { tShadow: LU.tShadow, uShadowMat: LU.uShadowMat, uShadowOn: LU.uShadowOn, uSnap: LU.uSnap, uLow: LU.uGrid, uRes: LU.uGrid, uPLp: LU.uPLp, uPLc: LU.uPLc,
    uShBias: { value: 0.0015 }, uShOff: { value: 0.03 }, uRimF: { value: 1 } });
  CU.uHullW.value = 1; CU.uSpec.value = 0;
  const SKIN = `
    #ifdef USE_SKINNING
      mat4 sm = skinWeight.x * boneMatX + skinWeight.y * boneMatY + skinWeight.z * boneMatZ + skinWeight.w * boneMatW;
      sm = bindMatrixInverse * sm * bindMatrix;
    #else
      mat4 sm = mat4(1.);
    #endif`;
  const VHEAD = `#include <common>
  #include <skinning_pars_vertex>
  attribute vec3 pnormal; attribute vec3 snormal;
  uniform float uSnap, uHullW; uniform vec2 uLow, uRes;`;
  const toonV = VHEAD + `
  uniform float uShOff;
  uniform vec3 uL, uLC, uSky, uGnd; uniform float uAmb, uRestK; uniform mat4 uShadowMat;
  varying vec2 vUv; varying vec3 vAff; varying vec3 vN, vPN, vW; varying vec4 vSh; varying vec3 vGou; varying vec3 vRest; varying vec3 vBP, vBN;
  void main(){
    #include <skinbase_vertex>
    ${SKIN}
    vec4 p = sm * vec4(position, 1.); vec4 wp = modelMatrix * p;
    vN = normalize(mat3(modelMatrix) * (sm * vec4(normal, 0.)).xyz);
    vPN = normalize(mat3(modelMatrix) * (sm * vec4(pnormal, 0.)).xyz);
    #ifdef USE_SKINNING
      vBP = (bindMatrix * vec4(position, 1.)).xyz; vBN = mat3(bindMatrix) * normal;
    #else
      vBP = position; vBN = normal;
    #endif
    vRest = position * uRestK; vW = wp.xyz; vUv = uv; vSh = uShadowMat * vec4(wp.xyz + vN * uShOff, 1.);
    vGou = uLC * max(dot(vN, uL), 0.) + mix(uGnd, uSky, vN.y * .5 + .5) * 0.55;
    vec4 cp = projectionMatrix * viewMatrix * wp;
    #ifdef EYE_PASS
      vec4 vp = viewMatrix * wp; float dl = length(vp.xyz); vp.xyz *= max(dl - 0.04, 0.01) / dl;
      vec4 cq = projectionMatrix * vp; cp.z = cq.z / cq.w * cp.w;
    #endif
    if (uSnap > .5) { vec2 nd = cp.xy / cp.w; nd = floor(nd * uLow * .5 + .5) / (uLow * .5); cp.xy = nd * cp.w; }
    vAff = vec3(uv * cp.w, cp.w);
    gl_Position = cp; }`;
  const toonF = `
  uniform float uShBias, uRimF, uPale; uniform vec3 uPLp[${LAMPS}]; uniform vec3 uPLc[${LAMPS}];
  uniform sampler2D tMap, tShadow; uniform vec3 uL, uLC, uSky, uGnd, uShade, uSkinShade, uSkinRef, uTint; uniform float uPaint, uStrokeS, uPBR, uMetal, uWarm, uMat; uniform float uLeather, uLRough, uLGrain; uniform sampler2D tFace; uniform float uBlink, uFaceIdx, uFaceN; uniform vec4 uEye0, uEye1; uniform vec3 uIrisCol; uniform float uEyeOpen, uEyeUnlit, uEyeIris, uEyeHi, uEyeThrough; uniform float uFaceSh, uShadeAmt, uAmb, uMode, uFlat, uTh, uSoft, uThree, uProxy, uSkin, uShadowOn, uHair, uSpec, uAff, uIsHair, uIsHead, uTime;
  varying vec2 vUv; varying vec3 vAff; varying vec3 vN, vPN, vW; varying vec4 vSh; varying vec3 vGou; varying vec3 vRest; varying vec3 vBP, vBN;
  uniform vec2 uBeltY; uniform vec4 uSole; uniform float uSoleH, uIsBoot, uSoleOn; uniform vec3 uSoleCol;
  float h1(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(h1(i), h1(i + vec2(1., 0.)), f.x), mix(h1(i + vec2(0., 1.)), h1(i + vec2(1., 1.)), f.x), f.y); }
  float dab(float row, float x){ float cell = floor(x), fx = fract(x);
    return mix(h1(vec2(cell, row)), h1(vec2(cell + 1., row)), smoothstep(0.72, 1., fx)) - .5; }
  float brush(vec2 p){ p = mat2(0.42, -0.91, 0.91, 0.42) * p; float row = floor(p.y), fy = fract(p.y);
    float x = p.x * 0.28 + h1(vec2(row, 7.)) * 13.;
    float v = dab(row, x), vu = dab(row + 1., p.x * 0.28 + h1(vec2(row + 1., 7.)) * 13.);
    v = mix(v, vu, smoothstep(0.78, 1., fy) * 0.5);
    float bristle = h1(vec2(floor(fy * 7.), floor(x) + row * 31.)) - .5;
    return v + bristle * 0.18; }
  float strokes(vec3 p, vec3 n){ vec3 w = pow(abs(n), vec3(10.)); w /= dot(w, vec3(1.));
    return brush(p.zy) * w.x + brush(p.xz + 3.1) * w.y + brush(p.xy + 7.3) * w.z; }
  float eyeArea(vec2 p, float lid){ return step(abs(p.x), 2.1) * step(lid - 0.5, p.y) * step(p.y, 1.15); }
  float browArea(vec2 p, float lid){ return step(abs(p.x), 2.3) * step(lid - 2.1, p.y) * step(p.y, lid - 0.5); }
  vec3 irisColor(vec2 p, float lid, float de){
    float gy = clamp((p.y - lid) / (1. - lid), 0., 1.);
    vec3 ic = uIrisCol * mix(0.42, 1.35, gy);
    ic += uIrisCol * 0.45 * smoothstep(0.45, 0.85, de) * smoothstep(0.35, 0.95, p.y);
    ic *= 1. - smoothstep(0.78, 1., de) * 0.5;
    ic = mix(ic, uIrisCol * 0.16, 1. - smoothstep(0.3, 0.36, length(p * vec2(1.25, 0.8))));
    return mix(ic * 0.55, ic, smoothstep(lid, lid + 0.38, p.y)); }
  vec2 h2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
  float cell(vec2 p){ vec2 i = floor(p), f = fract(p); float d = 1.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), o = h2(i + g); d = min(d, length(g + o - f)); } return d; }
  float grain(vec3 p, vec3 n){ vec3 w = pow(abs(n), vec3(4.)); w /= dot(w, vec3(1.));
    float a = cell(p.zy) * w.x + cell(p.xz + 5.) * w.y + cell(p.xy + 9.) * w.z;
    return smoothstep(0.05, 0.7, a) + (vn(p.xy * 0.35) - .5) * 0.25; }
  vec3 envLeather(vec3 R, float rough){
    float e = R.y, w = 0.04 + rough * 0.4;
    vec3 col = mix(uGnd * 0.55, mix(uSky * 0.85, uSky * 1.2, smoothstep(0., 0.8, e)), smoothstep(-w, w, e));
    float az = dot(normalize(R.xz + 1e-5), normalize(uL.xz + 1e-5));
    float box = smoothstep(0.3 - w, 0.3 + w * 0.5, e) * smoothstep(0.65 + w, 0.65 - w * 0.5, e) * smoothstep(0.35 - w, 0.8, az);
    return col + uLC * box * mix(1.7, 0.45, rough); }
  float ggx(float NdH, float a2){ float d = NdH * NdH * (a2 - 1.) + 1.; return a2 / (3.14159 * d * d); }
  float segD(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)); }
  float soleMark(){ vec2 q = vec2(vBP.x - uSole.x, vBP.y - uSole.y); float hw = uSole.w, H = uSoleH;
    vec2 p1 = vec2(-0.62 * hw, 0.004 * H), p2 = vec2(-0.36 * hw, 0.028 * H), p3 = vec2(0.36 * hw, 0.028 * H), p4 = vec2(0.62 * hw, 0.004 * H);
    float d = min(segD(q, p1, p2), min(segD(q, p2, p3), segD(q, p3, p4))), t = 0.0055 * H, aa = fwidth(d);
    float front = smoothstep(0.35, 0.6, normalize(vBN).z) * step(uSole.z - 0.35 * hw, vBP.z);
    return (1. - smoothstep(t - aa, t + aa, d)) * front; }
  float shadowAt(){ vec3 s = vSh.xyz / vSh.w * .5 + .5; if (s.x < 0. || s.x > 1. || s.y < 0. || s.y > 1.) return 1.;
    float a = 0.; for (int i = 0; i < 9; i++) { vec2 o = vec2(float(i - (i / 3) * 3) - 1., float(i / 3) - 1.) * 1.25 / 1024.; a += s.z - uShBias > texture2D(tShadow, s.xy + o).r ? 0. : 1.; }
    return smoothstep(0.3, 0.7, a / 9.); }
  uniform sampler2D tMask; uniform float uGlassM;
  void main(){
    vec2 uv = uAff > .5 ? vAff.xy / vAff.z : vUv;
    if (uGlassM > .5 && texture2D(tMask, vUv).r < .5) discard;
    vec3 base = texture2D(tMap, uv).rgb * uTint;
    float sole = 0.;
    if (uIsBoot > .5 && uSoleOn > .5) { float sb = max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b));
      base = mix(base, vec3(0.13, 0.12, 0.13), smoothstep(0.12, 0.25, sb));
      sole = soleMark(); }
    if (uIsHead > .5 && uFaceIdx > -.5 && uv.x < 0.25 && uv.y > 0.75) {
      vec2 l = vec2(uv.x / 0.25, (uv.y - 0.75) / 0.25); base = texture2D(tFace, vec2((uFaceIdx + l.x) / uFaceN, l.y)).rgb; }
    else if (uIsHead > .5 && uBlink > .5 && uv.x < 0.25 && uv.y > 0.75) {
      vec2 l = vec2(uv.x / 0.25, (uv.y - 0.75) / 0.25); base = texture2D(tFace, vec2((1. + l.x) / uFaceN, l.y)).rgb; }
    vec3 V = normalize(cameraPosition - vW);
    vec3 N0 = normalize(vN), NP = normalize(vPN); if (!gl_FrontFacing) { N0 = -N0; NP = -NP; }
    if (uMode < .5) { gl_FragColor = vec4(uFlat > .5 ? base : base * vGou * 1.1, 1.); return; }
    vec3 N = normalize(mix(N0, NP, uProxy));
    float bl = dot(base, vec3(.333)), rl = dot(uSkinRef, vec3(.333));
    float skin = uSkin * (1. - smoothstep(0.06, 0.12, length(base / max(bl, 1e-3) - uSkinRef / rl))) * smoothstep(0.42, 0.58, bl / rl);
    float beltM = uMat == 6. ? step(uBeltY.x, vBP.y) * step(vBP.y, uBeltY.y) * (1. - smoothstep(0.1, 0.16, dot(base, vec3(.333)))) * (1. - smoothstep(0.03, 0.25, skin)) : 0.;
    float hl = dot(N, uL) * .5 + .5;
    float skinS = smoothstep(0.03, 0.25, skin);
    float isCloth = (uMat == 1. || uMat == 5.) ? 1. : uMat == 6. ? 1. - skinS : 0.;
    float isLeather = (uMat == 2.) ? 1. : uMat == 6. ? (1. - skinS) * 0.5 : 0.;
    float mPaint = isCloth + (uMat == 2. ? 0.7 * (1. - uLeather) : 0.) + (uMat == 3. ? 0.25 : 0.);
    float pa = uPaint * mPaint * (1. - skinS) * (1. - beltM * uLeather);
    float bn = pa > 0. ? strokes(vRest * uStrokeS, N0) : 0.;
    hl += bn * 0.5 * pa;
    float sh = uShadowOn > .5 ? mix(1., shadowAt(), uIsHead > .5 ? uFaceSh : 1.) : 1.;
    float lit = smoothstep(uTh - uSoft, uTh + uSoft, hl) * sh;
    float deep = uThree > .5 ? smoothstep(uTh - 0.22 - uSoft, uTh - 0.22 + uSoft, hl) : 1.;
    vec3 tint = mix(vec3(1.), mix(uShade, uSkinShade, skin), uShadeAmt);
    vec3 shadeC = base * tint * mix(tint, vec3(1.), deep);
    vec3 c = mix(shadeC, base * uLC, lit);
    if (pa > 0.) {
      float l2 = smoothstep(uTh + 0.2 - uSoft, uTh + 0.2 + uSoft, hl + bn * 0.15 * pa) * sh;
      c = mix(c, c * 1.13 + base * vec3(0.05, 0.04, 0.02), l2 * min(pa, 1.));
      float g = clamp(dot(N, uL) * .5 + .5 + bn * 0.55 * pa, 0., 1.), gq = floor(g * 4.) / 3.;
      c *= mix(vec3(1.), mix(vec3(0.7, 0.75, 0.9), vec3(1.22, 1.15, 1.02), gq), min(pa, 1.));
      c *= 1. + bn * vec3(0.36, 0.3, 0.26) * pa;
      float dk = 1. - smoothstep(0.08, 0.3, dot(base, vec3(.333)));
      c += max(bn, 0.) * dk * pa * (vec3(0.1, 0.1, 0.13) + uLC * 0.08 * lit);
      c += vec3(-0.012, 0.0, 0.02) * step(bn, -0.15) * pa * (1. - lit); }
    float wk = uWarm * (1. - skin * 0.5); c *= mix(mix(vec3(0.9, 0.95, 1.1), vec3(1.05, 1.0, 0.92), lit), vec3(1.), 1. - wk);
    c += base * mix(uGnd, uSky, N.y * .5 + .5) * uAmb;
    vec3 H = normalize(uL + V);
    if (uLeather > .5 && (uMat == 2. || beltM > .5)) {
      vec3 gp = vRest * 240.; float gr = grain(gp, N0);
      float px = length(fwidth(gp)), gFade = 1. - smoothstep(0.25, 0.7, px);
      vec3 dpx = dFdx(vW), dpy = dFdy(vW); float hx = dFdx(gr), hy = dFdy(gr);
      vec3 r1 = cross(dpy, N), r2 = cross(N, dpx); float det = dot(dpx, r1);
      vec3 NB = normalize(abs(det) * N - sign(det) * (hx * r1 + hy * r2) * 0.001 * uLGrain * gFade);
      float NdL = max(dot(NB, uL), 0.), NdV = max(dot(NB, V), 1e-3), NdH = max(dot(NB, H), 0.), VdH = max(dot(V, H), 0.);
      float litS = smoothstep(uTh - 0.3, uTh + 0.3, dot(NB, uL) * .5 + .5) * mix(1., sh, 0.85);
      vec3 dif = base * mix(mix(uShade, vec3(1.), 0.35) * 0.45, uLC, litS) + base * mix(uGnd, uSky, NB.y * .5 + .5) * uAmb;
      float rough = clamp(uLRough + (gr - .5) * 0.12 * gFade + (1. - gFade) * 0.06 * uLGrain, 0.08, 1.), a2 = pow(rough, 4.), k = (rough + 1.) * (rough + 1.) / 8.;
      float G = NdL / (NdL * (1. - k) + k) * NdV / (NdV * (1. - k) + k), F = 0.04 + 0.96 * pow(1. - VdH, 5.);
      float spec = ggx(NdH, a2) * G * F / (4. * NdV + 1e-3) * sh;
      float coat = ggx(NdH, pow(0.14, 4.)) * (0.04 + 0.96 * pow(1. - VdH, 5.)) * NdL * sh * 0.08;
      vec3 Rf = reflect(-V, NB); float Fe = 0.04 + 0.96 * pow(1. - NdV, 5.);
      vec3 env = envLeather(Rf, rough) * Fe * mix(1., 0.35, rough) * (0.55 + 0.45 * litS);
      float satB = max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b));
      c = mix(c, dif + uLC * (spec + coat) + env, 1. - smoothstep(0.12, 0.25, satB)); }
    if (uPBR > .5 && uIsHair < .5) {
      float NdL = max(dot(N0, uL), 0.), NdV = max(dot(N0, V), 1e-3), NdH = max(dot(N0, H), 0.);
      float rough = isLeather > .3 ? 0.34 : 0.8, a2 = pow(rough, 4.);
      float D = a2 / (3.14159 * pow(NdH * NdH * (a2 - 1.) + 1., 2.)), F = 0.04 + 0.96 * pow(1. - max(dot(V, H), 0.), 5.);
      float spec = D * F * NdL * sh;
      c += uLC * (smoothstep(0.32, 0.4, spec) * 0.38 + smoothstep(0.05, 0.3, spec) * 0.08) * isLeather * (1. - skin) * (1. - uLeather);
      float sheen = pow(1. - NdV, 2.5) * (0.35 + 0.65 * lit);
      c += (base * vec3(0.9, 1.0, 1.08) * 0.55 + 0.03) * sheen * isCloth * 0.7; }
    if (uMetal > .5) {
      float lum = dot(base, vec3(.333)), sat = max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b));
      float mm = (uMat == 2. || uMat == 6.) ? smoothstep(0.36, 0.5, lum) * (1. - smoothstep(0.06, 0.14, sat)) * (1. - skin) : 0.;
      if (mm > 0.) { vec3 Rf = reflect(-V, N); float e = Rf.y;
        float env = mix(0.18, 0.75, smoothstep(-0.05, 0.05, e)) + smoothstep(0.1, 0.14, e) * smoothstep(0.34, 0.3, e) * 0.6;
        env = floor(env * 3. + .5) / 3.;
        float hs = smoothstep(0.93, 0.95, max(dot(reflect(-uL, N), V), 0.)) * sh;
        vec3 mc = base * 0.35 + mix(vec3(0.85, 0.86, 0.95), base * 1.5, 0.3) * env * (0.55 + 0.45 * lit) + uLC * hs * 0.8;
        c = mix(c, mc, mm); } }
    if (uSpec > .5 && uIsHair < .5 && uPBR < .5) { float sp = pow(max(dot(N0, H), 0.), 60.); c += step(0.55, sp) * lit * (1. - skin) * 0.22 * (0.4 + dot(base, vec3(.33))); }
    if (uHair > .5 && uIsHair > .5) {
      vec3 T = normalize(vec3(0., 1., 0.) - NP * NP.y);
      float j = sin(uv.x * 95.) * .3 + sin(uv.x * 241. + 1.7) * .2;
      vec3 T1 = normalize(T + NP * (0.18 + j * 0.12)), T2 = normalize(T + NP * (-0.12 + j * 0.12));
      float s1 = pow(sqrt(max(0., 1. - pow(dot(T1, H), 2.))), 90.), s2 = pow(sqrt(max(0., 1. - pow(dot(T2, H), 2.))), 24.);
      float ring = smoothstep(0.55, 0.6, s1) * 0.55 + smoothstep(0.7, 0.74, s2) * 0.18;
      c += (base * 1.4 + vec3(0.18, 0.2, 0.32)) * ring * (0.35 + 0.65 * lit); }
    for (int i = 0; i < ${LAMPS}; i++) { if (uPLp[i].y < -9.) continue; vec3 d = uPLp[i] - vW; float r2 = dot(d, d); c += base * uPLc[i] * max(dot(N, d * inversesqrt(r2)), 0.) / (1. + r2 * 0.5); }
    if (uRimF > .5) { float rimv = step(0.66, 1. - max(dot(N, V), 0.)) * step(-0.35, dot(N, uL)) * sh; c += base * rimv * 0.35 + rimv * 0.05; }
    float eyeA = 0., browA = 0.;
    if (uIsHead > .5) {
      for (int k = 0; k < 2; k++) { vec4 e = k == 0 ? uEye0 : uEye1; vec2 p = (uv - e.xy) / e.z; float lid = e.w, de = length(p);
        float a = eyeArea(p, lid) * (1. - skin); eyeA = max(eyeA, a);
        browA = max(browA, browArea(p, lid) * (1. - smoothstep(0.2, 0.32, dot(base, vec3(.333)))));
        if (a > 0.) {
          if (uEyeUnlit > .5) c = base * (uLC * 0.92 + 0.08);
          if (uEyeIris > .5 && uEyeOpen * (1. - uBlink) > .5) { float im = (1. - smoothstep(0.95, 1.0, de)) * smoothstep(lid - 0.02, lid + 0.06, p.y) * smoothstep(0.1, 0.18, dot(base, vec3(.333)));
            c = mix(c, irisColor(p, lid, de) * (uEyeUnlit > .5 ? 1. : 0.6 + 0.4 * lit), im); }
          if (uEyeHi > .5 && uEyeOpen * (1. - uBlink) > .5) { float lx = clamp(uL.x, -1., 1.) * 0.18;
            float h1v = 1. - smoothstep(0.22, 0.27, length((p - vec2(-0.36 + lx, lid + 0.3)) * vec2(1., 1.25)));
            float h2v = 1. - smoothstep(0.1, 0.13, length(p - vec2(0.38 + lx, 0.62)));
            c = mix(c, vec3(1., 0.99, 0.97), max(h1v, h2v * 0.9) * step(lid, p.y)); } } } }
    c = mix(c, vec3(0.86, 0.84, 0.88), uPale * 0.38);   /* just arrived: a little faded */
    #ifdef EYE_PASS
      if (max(eyeA, browA) < .5) discard;
      gl_FragColor = vec4(c, uEyeThrough); return;
    #endif
    if (sole > 0.) c = mix(c, uSoleCol * mix(vec3(0.62, 0.55, 0.7), uLC, lit) + uSoleCol * 0.12, sole);
    gl_FragColor = vec4(c, 0.); }`;
  const glassF = `
  uniform sampler2D tMap, tMask; uniform vec3 uL, uLC; uniform float uLayer, uGlassOp;
  varying vec2 vUv; varying vec3 vN, vW, vRest;
  float h3(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  vec3 thinFilm(float cosV, float thick){ float n = 1.45; float sinT2 = (1. - cosV * cosV) / (n * n); float cosT = sqrt(max(1. - sinT2, 0.)); vec3 ph = 6.2832 * 2. * n * thick * cosT / vec3(650., 530., 450.); return 0.5 + 0.5 * cos(ph); }
  float vn3(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); float a = fract(sin(dot(i, vec2(12.9898, 78.233))) * 43758.5453), b = fract(sin(dot(i + vec2(1, 0), vec2(12.9898, 78.233))) * 43758.5453), c = fract(sin(dot(i + vec2(0, 1), vec2(12.9898, 78.233))) * 43758.5453), d = fract(sin(dot(i + vec2(1, 1), vec2(12.9898, 78.233))) * 43758.5453); return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
  void main(){
    if (texture2D(tMask, vUv).r > .5) discard;
    vec3 tex = texture2D(tMap, vUv).rgb; vec3 V = normalize(cameraPosition - vW);
    vec3 Nf = normalize(cross(dFdx(vW), dFdy(vW))); if (dot(Nf, V) < 0.) Nf = -Nf; vec3 Ns = normalize(vN); if (dot(Ns, V) < 0.) Ns = -Ns;
    float fid = h3(floor(vW * 38.)); vec3 Nc = normalize(mix(Ns, Nf, 0.75) + (vec3(h3(floor(vW * 38.) + 1.), h3(floor(vW * 38.) + 2.), h3(floor(vW * 38.) + 3.)) - .5) * 0.35);
    float NdV = max(dot(Nc, V), 0.), F = 0.04 + 0.96 * pow(1. - NdV, 4.); vec3 H = normalize(uL + V); float sp = pow(max(dot(Nc, H), 0.), 90.), spS = pow(max(dot(Ns, H), 0.), 24.);
    float crease = smoothstep(0.08, 0.22, dot(tex, vec3(.333)) - 0.72), tid = h3(floor(Nf * 60.) + 0.37), milk = smoothstep(0.6, 0.95, tid) * 0.16;
    float crs = clamp(1. - dot(Nf, Ns), 0., 1.); vec3 irid = thinFilm(NdV, 380. + 260. * vn3(vRest.xy * 9. + vRest.z * 4.) + 120. * fid);
    float iridW = clamp(smoothstep(0.01, 0.09, crs) * 0.9 + smoothstep(0.1, 0.7, spS) * 1.0 + step(0.55, sp) * 0.7 + smoothstep(0.55, 0.95, 1. - NdV) * 0.5, 0., 1.);
    vec3 c = vec3(0.86, 0.89, 0.93) * (0.86 + 0.14 * dot(tex, vec3(.333))); vec3 rb = (irid - dot(irid, vec3(.333))) * 2.2 + 0.15; c += rb * iridW * 0.55;
    float a = clamp(uGlassOp * 0.8 + F * 0.32 + crease * 0.3 + step(0.55, sp) * 0.45 + milk + (fid - .5) * 0.05, 0.03, 0.9) * uLayer;
    c = mix(c, vec3(1.), milk * 1.5) + uLC * (step(0.55, sp) * 1.1 + smoothstep(0.2, 0.9, spS) * 0.35) * mix(vec3(1.), irid * 1.3, 0.55) + vec3(0.95, 0.97, 1.) * crease * 0.25;
    gl_FragColor = vec4(c, a); }`;
  const hullV = VHEAD + `
  uniform float uWMul; varying vec2 vUv;
  void main(){
    #include <skinbase_vertex>
    ${SKIN}
    vec4 wp = modelMatrix * (sm * vec4(position, 1.)); vec3 n = normalize(mat3(modelMatrix) * (sm * vec4(snormal, 0.)).xyz);
    vec4 cp = projectionMatrix * viewMatrix * wp; vec2 nc = (projectionMatrix * viewMatrix * vec4(n, 0.)).xy;
    float l = length(nc); if (l > 1e-5) cp.xy += nc / l * (uHullW * uWMul * 2. / uRes) * cp.w;
    if (uSnap > .5) { vec2 nd = cp.xy / cp.w; nd = floor(nd * uLow * .5 + .5) / (uLow * .5); cp.xy = nd * cp.w; }
    vUv = uv; gl_Position = cp; }`;
  const hullF = `uniform sampler2D tMap, tMask; uniform float uLineC, uGlassM; varying vec2 vUv;
  void main(){ if (uGlassM > .5 && texture2D(tMask, vUv).r < .5) discard;
    vec3 b = texture2D(tMap, vUv).rgb; gl_FragColor = vec4(uLineC > .5 ? vec3(0.09, 0.06, 0.11) : b * vec3(0.32, 0.27, 0.38), 1.); }`;

  function smoothNormals(g) { const P = g.attributes.position, N = g.attributes.normal, map = new Map(), out = new Float32Array(P.count * 3);
    const key = i => `${P.getX(i).toFixed(4)},${P.getY(i).toFixed(4)},${P.getZ(i).toFixed(4)}`;
    for (let i = 0; i < P.count; i++) { const k = key(i); const a = map.get(k) || [0, 0, 0]; a[0] += N.getX(i); a[1] += N.getY(i); a[2] += N.getZ(i); map.set(k, a); }
    for (let i = 0; i < P.count; i++) { const a = map.get(key(i)), l = Math.hypot(...a) || 1; out.set([a[0] / l, a[1] / l, a[2] / l], i * 3); }
    return out; }
  function proxyNormals(mesh, sn, headC) { const g = mesh.geometry, P = g.attributes.position, J = g.attributes.skinIndex, Wt = g.attributes.skinWeight, sk = mesh.skeleton;
    const bindPos = sk.boneInverses.map(m => new THREE.Vector3().setFromMatrixPosition(m.clone().invert()));
    const child = sk.bones.map(b => { const c = b.children.find(x => x.isBone); return c ? sk.bones.indexOf(c) : -1; });
    const toMesh = new THREE.Matrix3().setFromMatrix4(mesh.bindMatrixInverse), out = new Float32Array(P.count * 3), p = new THREE.Vector3(), n = new THREE.Vector3(), a = new THREE.Vector3(), ab = new THREE.Vector3(), s = new THREE.Vector3();
    const nm = mesh.name.toLowerCase(), isHead = /head|hair|choker/.test(nm);
    for (let i = 0; i < P.count; i++) { p.fromBufferAttribute(P, i).applyMatrix4(mesh.bindMatrix);
      let bi = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = Wt.getComponent(i, k); if (w > bw) { bw = w; bi = J.getComponent(i, k); } }
      const name = sk.bones[bi].name; let amt = 0.75;
      if (isHead || /Head|Neck|Braid/.test(name)) { n.subVectors(p, headC); amt = /hair/.test(nm) ? 0.55 : /choker/.test(nm) ? 0.5 : 0.95; }
      else { const c = child[bi]; a.copy(bindPos[bi]);
        if (/Spine|Hips/.test(name)) { ab.set(0, 1, 0); }
        else if (c >= 0) ab.subVectors(bindPos[c], a); else ab.set(0, 0, 0);
        const L2 = ab.lengthSq(); if (L2 > 1e-8) { const tt = THREE.MathUtils.clamp(s.subVectors(p, a).dot(ab) / L2, -0.5, 1.5); s.copy(a).addScaledVector(ab, tt); n.subVectors(p, s); } else n.subVectors(p, a);
        if (/Spine|Hips/.test(name)) amt = 0.6; }
      n.applyMatrix3(toMesh).normalize(); const sx = sn[i * 3], sy = sn[i * 3 + 1], sz = sn[i * 3 + 2];
      n.set(sx + (n.x - sx) * amt, sy + (n.y - sy) * amt, sz + (n.z - sz) * amt).normalize(); out.set([n.x, n.y, n.z], i * 3); }
    return out; }
  function beltRange(o, { width: W0, height: H0 }, d) { const g = o.geometry, P = g.attributes.position, UV = g.attributes.uv, idx = g.index ? g.index.array : null;
    const ys = [], v = new THREE.Vector3(), q = new THREE.Vector3(), n = idx ? idx.length : P.count;
    for (let tri = 0; tri < n; tri += 3) { const ids = [0, 1, 2].map(j => idx ? idx[tri + j] : tri + j);
      for (const w of [[1 / 3, 1 / 3, 1 / 3], [.6, .2, .2], [.2, .6, .2], [.2, .2, .6]]) { let u = 0, vv = 0; v.set(0, 0, 0);
        ids.forEach((i, j) => { u += UV.getX(i) * w[j]; vv += UV.getY(i) * w[j]; v.addScaledVector(q.fromBufferAttribute(P, i).applyMatrix4(o.bindMatrix), w[j]); });
        const x = Math.min(W0 - 1, Math.floor(u * W0)), y = Math.min(H0 - 1, Math.floor(vv * H0)), k = (y * W0 + x) * 4, r = d[k] / 255, gg = d[k + 1] / 255, b = d[k + 2] / 255, l = (r + gg + b) / 3, sat = Math.max(r, gg, b) - Math.min(r, gg, b);
        if (l > 0.4 && l < 0.85 && sat < 0.08) ys.push(v.y); } }
    if (!ys.length) return new THREE.Vector2(1e9, -1e9); ys.sort((a, b) => a - b); const m = ys[ys.length >> 1], nearYs = ys.filter(y => Math.abs(y - m) < 0.12);
    return new THREE.Vector2(Math.min(...nearYs) - 0.05, Math.max(...nearYs) + 0.05); }
  function bootPts(o) { const P = o.geometry.attributes.position, v = new THREE.Vector3(), a = []; for (let i = 0; i < P.count; i++) a.push(v.fromBufferAttribute(P, i).applyMatrix4(o.bindMatrix).clone()); return a; }
  function soleH(o) { if (!/^boot/i.test(o.name)) return 1; const a = bootPts(o), ys = a.map(p => p.y); return Math.max(...ys) - Math.min(...ys); }
  function soleOf(o) { if (!/^boot/i.test(o.name)) return new THREE.Vector4(); const a = bootPts(o), ys = a.map(p => p.y), y0 = Math.min(...ys), H0 = Math.max(...ys) - y0;
    const low = a.filter(p => p.y < y0 + H0 * 0.06), z1 = Math.max(...low.map(p => p.z)), x0 = Math.min(...low.map(p => p.x)), x1 = Math.max(...low.map(p => p.x)), zs = low.map(p => p.z), dz = z1 - Math.min(...zs);
    const toe = low.filter(p => p.z > z1 - dz * 0.3), cx = toe.reduce((s, p) => s + p.x, 0) / toe.length;
    return new THREE.Vector4(cx, y0, z1, (x1 - x0) / 2); }
  function restK(o) { const g = o.geometry; g.computeBoundingBox(); const raw = g.boundingBox.getSize(new THREE.Vector3()).length();
    o.computeBoundingBox(); const sk = o.boundingBox.clone().applyMatrix4(o.matrixWorld).getSize(new THREE.Vector3()).length(); return raw > 1e-6 ? sk / raw : 1; }
  function chokerFit(o, km, cm = 2, deg = 8, hs = 0.7, rs = 1.08) { const P = o.geometry.attributes.position, B = o.bindMatrix, Bi = o.bindMatrix.clone().invert(), v = new THREE.Vector3(), c = new THREE.Vector3(), pts = [];
    for (let i = 0; i < P.count; i++) { v.set(P.getX(i), P.getY(i), P.getZ(i)).applyMatrix4(B); pts.push(v.clone()); c.add(v); } c.divideScalar(P.count);
    const ang = THREE.MathUtils.degToRad(deg), cs = Math.cos(ang), sn = Math.sin(ang), dM = new THREE.Vector3(0, 1, 0).applyMatrix3(new THREE.Matrix3().setFromMatrix4(Bi)).normalize().multiplyScalar(cm / 100 / km);
    pts.forEach((p, i) => { const y = (p.y - c.y) * hs, z = p.z - c.z, y2 = y * cs - z * sn, z2 = y * sn + z * cs; v.set(c.x + (p.x - c.x) * rs, c.y + y2, c.z + z2 * rs).applyMatrix4(Bi).add(dM); P.setXYZ(i, v.x, v.y, v.z); });
    P.needsUpdate = true; o.geometry.computeBoundingBox(); }
  async function measureFaces(M) { const EYEP = M.EYEP, faceImg = M.faces; const n = Math.round(faceImg.width / 512), c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d', { willReadFrequently: true });
    for (let i = 0; i < n; i++) { await pause(); x.clearRect(0, 0, 512, 512); x.drawImage(faceImg, i * 512, 0, 512, 512, 0, 0, 512, 512); const d = x.getImageData(0, 0, 512, 512).data, L = [], Rr = [], cols = [];
      for (let y = 0; y < 512; y++) for (let xx = 0; xx < 512; xx++) { const k = (y * 512 + xx) * 4, r = d[k] / 255, g = d[k + 1] / 255, b = d[k + 2] / 255, l = (r + g + b) / 3;
        if (g > r + 0.03 && g > b + 0.08 && l > 0.15 && l < 0.85) { (xx < 256 ? L : Rr).push([xx, y]); cols.push([r, g, b]); } }
      const fit = a => { if (a.length < 40) return null; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1; a.forEach(([ppx, ppy]) => { x0 = Math.min(x0, ppx); x1 = Math.max(x1, ppx); y0 = Math.min(y0, ppy); y1 = Math.max(y1, ppy); });
        const r = (x1 - x0 + 1) / 2, cx = (x0 + x1 + 1) / 2, cy = y1 + 1 - r; return new THREE.Vector4(cx / 512 * 0.25, 0.75 + cy / 512 * 0.25, r / 512 * 0.25, (y0 - cy) / r); };
      const e0 = fit(L), e1 = fit(Rr), m = j => cols.length ? cols.map(q => q[j]).sort((a, b) => a - b)[cols.length >> 1] : 0.5;
      EYEP.push({ open: e0 && e1 ? 1 : 0, e0, e1, iris: cols.length ? [m(0), m(1), m(2)] : null }); }
    const base = EYEP.find(e => e.open); if (base) { EYEP.forEach(e => { if (!e.open) { e.e0 = base.e0; e.e1 = base.e1; } }); M.mu.uIrisCol.value.setRGB(...base.iris); } }
  function eyesFor(a, idx) { if (!a.eu) return; const e = a.M.EYEP[idx]; if (!e || !e.e0) return; a.eu.uEyeOpen.value = e.open; a.eu.uEye0.value.copy(e.e0); a.eu.uEye1.value.copy(e.e1); }
  // The old "painted" character look, fixed.
  CU.uProxy.value = 0.85; CU.uSkin.value = 1; CU.uHair.value = 1; CU.uAmb.value = 0.3; CU.uShadeAmt.value = 0.6; CU.uPBR.value = 1; CU.uMetal.value = 1; CU.uPaint.value = 1.2; CU.uWarm.value = 0.6; CU.uLeather.value = 1;

  // Data URLs decoded here: no fetch, which the page's policy would stop. Pictures become ImageBitmaps, whose pixels are
  // unpacked beside the page, not while it waits.
  const bytesOf = (url) => Uint8Array.fromBase64(url.slice(url.indexOf(',') + 1));
  const bitmapOf = (bytes) => createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  async function loadModel(M) {
    [M.faces, M.mask] = await Promise.all([M.facesUrl, M.maskUrl].map(url => url ? bitmapOf(bytesOf(url)) : null));
    return new Promise((ok, bad) => new GLTFLoader()
      .register(parser => ({ name: 'LUDYN_pictures', loadTexture: async i => {
        const bytes = await parser.getDependency('bufferView', parser.json.images[parser.json.textures[i].source].bufferView);
        const tx = new THREE.Texture(await bitmapOf(bytes)); tx.flipY = false; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.needsUpdate = true; parser.associations.set(tx, { textures: i }); return tx; } }))
      .parse(bytesOf(M.glb).buffer, '', ok, bad));
  }
  // Prepares one model once; returns how to seat a copy of it at a desk.
  async function setupModel(M, gltf) {
    const src = gltf.scene; const box = new THREE.Box3().setFromObject(src); const h = box.max.y - box.min.y;
    const sbox = skinnedBox(src), k = 1.6 / (sbox.max.y - sbox.min.y);
    const mats = new Map();
    src.traverse(o => { if (!o.isMesh) return; const om = o.material; if (!mats.has(om)) {
        const orig = om.map || om.emissiveMap || null;
        if (orig) { orig.magFilter = orig.minFilter = THREE.NearestFilter; orig.generateMipmaps = false; orig.needsUpdate = true; }
        const bc = om.color || new THREE.Color(1, 1, 1), ec = om.emissive || new THREE.Color(0, 0, 0); const flat = (ec.r + ec.g + ec.b) > (bc.r + bc.g + bc.b) * 0.5 ? ec : bc;
        const m = ps1Mat({ map: orig, nrm: null, rim: 1, color: orig ? [1, 1, 1] : [flat.r, flat.g, flat.b] }); m.userData.orig = orig; m.userData.small = orig && orig.image ? texTo256(orig) : null; if (m.userData.small) m.uniforms.tMap.value = m.userData.small;
        m.uniforms.uHasProxy.value = 1; mats.set(om, m); }
      o.material = mats.get(om); });
    await pause(); src.updateMatrixWorld(true); addProxyNormals(src, box, h); await pause();
    const cmeshes = []; src.traverse(o => { if (o.isSkinnedMesh) cmeshes.push(o); });
    const headC = new THREE.Vector3(); let hn = 0; cmeshes.forEach(o => { if (/head/i.test(o.name)) { const P = o.geometry.attributes.position, q = new THREE.Vector3(); for (let i = 0; i < P.count; i++) { headC.add(q.fromBufferAttribute(P, i).applyMatrix4(o.bindMatrix)); hn++; } } }); headC.divideScalar(Math.max(hn, 1));
    const mats0 = [...mats.values()]; const aimg = (mats0.find(m => m.userData.orig) || {}).userData; M.aimg0 = aimg && aimg.orig; const cvA = document.createElement('canvas');
    if (aimg && aimg.orig) { cvA.width = aimg.orig.image.width; cvA.height = aimg.orig.image.height; cvA.getContext('2d', { willReadFrequently: true }).drawImage(aimg.orig.image, 0, 0); }
    const pxA = cvA.width ? cvA.getContext('2d').getImageData(0, 0, cvA.width, cvA.height).data : null, flipA = aimg && aimg.orig ? aimg.orig.flipY : false; await pause();
    const sampleM = o => { const g = o.geometry, uvA = g.attributes.uv, out = []; if (!pxA || !uvA) return out; const idx = g.index ? g.index.array : null, n = idx ? idx.length : uvA.count;
      const at = (u, w) => { const x = Math.min(cvA.width - 1, Math.max(0, Math.floor(u * cvA.width))), y = Math.min(cvA.height - 1, Math.max(0, Math.floor((flipA ? 1 - w : w) * cvA.height))), q = (y * cvA.width + x) * 4; out.push([pxA[q] / 255, pxA[q + 1] / 255, pxA[q + 2] / 255]); };
      for (let i = 0; i < uvA.count; i++) at(uvA.getX(i), uvA.getY(i));
      for (let tri = 0; tri < n; tri += 3) { const a0 = idx ? idx[tri] : tri, b0 = idx ? idx[tri + 1] : tri + 1, c0 = idx ? idx[tri + 2] : tri + 2; at((uvA.getX(a0) + uvA.getX(b0) + uvA.getX(c0)) / 3, (uvA.getY(a0) + uvA.getY(b0) + uvA.getY(c0)) / 3); } return out; };
    const lumOf = c => (c[0] + c[1] + c[2]) / 3, med = a => { const q = i => a.map(c => c[i]).sort((x, y) => x - y)[a.length >> 1]; return a.length ? [q(0), q(1), q(2)] : null; };
    const headM = cmeshes.find(o => /head/i.test(o.name)), bodyM = cmeshes.find(o => /^body/i.test(o.name)), handM = cmeshes.find(o => /mitten|hand/i.test(o.name));
    const ref = (headM && med(sampleM(headM).filter(c => lumOf(c) > 0.62 && c[0] > c[2]))) || [0.99, 0.79, 0.78]; M.mu.uSkinRef.value.setRGB(...ref);
    const isSkinPx = c => { const l = lumOf(c), r = lumOf(ref); return Math.hypot(c[0] / l - ref[0] / r, c[1] / l - ref[1] / r, c[2] / l - ref[2] / r) < 0.15 && l > r * 0.75; };
    const bodyS = (bodyM && med(sampleM(bodyM).filter(isSkinPx))) || ref, handS = (handM && med(sampleM(handM))) || bodyS, handTint = new THREE.Color(bodyS[0] / handS[0], bodyS[1] / handS[1], bodyS[2] / handS[2]);
    for (const o of cmeshes) { await pause(); const g = o.geometry, nm = o.name.toLowerCase(), km = restK(o) * k;
      if (/choker/.test(nm)) chokerFit(o, km);
      const sn = smoothNormals(g); g.setAttribute('snormal', new THREE.BufferAttribute(sn, 3)); g.setAttribute('pnormal', new THREE.BufferAttribute(proxyNormals(o, sn, headC), 3));
      o.userData.cp = { uIsHair: /hair/.test(nm) ? 1 : 0, uIsHead: /head/.test(nm) ? 1 : 0, uRestK: km, uTint: /mitten|hand/.test(nm) ? handTint.clone() : new THREE.Color(1, 1, 1), uIsBoot: /^boot/.test(nm) ? 1 : 0,
        uBeltY: /^body/.test(nm) && cvA.width ? beltRange(o, cvA, pxA) : new THREE.Vector2(1e9, -1e9), uSole: soleOf(o), uSoleH: soleH(o),
        uMat: /coat/.test(nm) ? 1 : /mitten|hand/.test(nm) ? 7 : /boot|strap|choker/.test(nm) ? 2 : /hair/.test(nm) ? 3 : /head/.test(nm) ? 4 : /body/.test(nm) ? 6 : 0, uWMul: /head/.test(nm) ? 0.7 : /strap|choker/.test(nm) ? 0.5 : 1 }; }
    const atlasMat = mats0.find(m => m.userData.small), clips = Object.fromEntries(gltf.animations.map(c => [c.name, c]));
    let maskT = null; if (M.mask) { maskT = new THREE.Texture(M.mask); maskT.flipY = false; maskT.colorSpace = THREE.NoColorSpace; maskT.magFilter = maskT.minFilter = THREE.NearestFilter; maskT.generateMipmaps = false; maskT.needsUpdate = true; }
    return (deskIndex) => {
      const i = agents.length;
      const body = SkeletonUtils.clone(src); body.scale.setScalar(k); body.position.y = -sbox.min.y * k;
      let face = null;
      if (atlasMat) { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(atlasMat.userData.small.image, 0, 0);
        const tx = new THREE.CanvasTexture(c); tx.flipY = atlasMat.userData.small.flipY; tx.magFilter = tx.minFilter = THREE.NearestFilter; tx.generateMipmaps = false;
        face = { x, t: tx, cur: -1 }; }
      const eu = { uFaceIdx: { value: -1 }, uEye0: { value: new THREE.Vector4(0, 0, 0.01, 0) }, uEye1: { value: new THREE.Vector4(0, 0, 0.01, 0) }, uEyeOpen: { value: 0 }, uPale: { value: 0 } }, mapT = face ? face.t : (aimg && aimg.orig);
      const parts = []; body.traverse(o => { if (o.isSkinnedMesh && src.getObjectByName(o.name) && src.getObjectByName(o.name).userData.cp) parts.push(o); });
      const newMats = [];
      parts.forEach(o => { const cp = src.getObjectByName(o.name).userData.cp, pu = {};
        for (const [kk, vv] of Object.entries(cp)) pu[kk] = { value: vv };
        const glassPart = !!(maskT && cp.uMat === 1); if (glassPart) { pu.tMask = { value: maskT }; pu.uGlassM = { value: 1 }; }
        const m = new THREE.ShaderMaterial({ uniforms: { ...CU, ...M.mu, ...pu, ...eu, tMap: { value: mapT } }, vertexShader: toonV, fragmentShader: toonF, side: THREE.DoubleSide });
        o.material = m; m.userData.lo = mapT; m.userData.hi = !!face; m.userData.eu = eu; m.userData.face = face; m.userData.M = M; newMats.push(m);
        const hm = new THREE.ShaderMaterial({ uniforms: { tMap: m.uniforms.tMap, tMask: { value: maskT }, uGlassM: { value: glassPart ? 1 : 0 }, uHullW: CU.uHullW, uRes: CU.uRes, uSnap: CU.uSnap, uLow: CU.uLow, uWMul: { value: cp.uWMul }, uLineC: { value: 0 } }, vertexShader: hullV, fragmentShader: hullF, side: THREE.BackSide });
        const hl = new THREE.SkinnedMesh(o.geometry, hm); hl.bind(o.skeleton, o.bindMatrix); hl.frustumCulled = false; hl.layers.set(1); hl.visible = !/glasses/i.test(o.name); hl.userData.agent = i; o.parent.add(hl); hl.position.copy(o.position); hl.quaternion.copy(o.quaternion); hl.scale.copy(o.scale);
        if (glassPart) ['back', 'front'].forEach((sd, j) => {
          const gm = new THREE.ShaderMaterial({ uniforms: { ...CU, ...pu, tMap: m.uniforms.tMap, tMask: { value: maskT }, uLayer: { value: sd === 'back' ? 0.5 : 1 }, uGlassOp: { value: 0.2 } }, vertexShader: toonV, fragmentShader: glassF,
            side: sd === 'back' ? THREE.BackSide : THREE.FrontSide, transparent: true, depthWrite: false,
            blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
          const gmesh = new THREE.SkinnedMesh(o.geometry, gm); gmesh.bind(o.skeleton, o.bindMatrix); gmesh.frustumCulled = false; gmesh.renderOrder = 11 + j; gmesh.layers.set(1); gmesh.userData.agent = i;
          o.parent.add(gmesh); gmesh.position.copy(o.position); gmesh.quaternion.copy(o.quaternion); gmesh.scale.copy(o.scale); });
        if (cp.uIsHead) { const em = new THREE.ShaderMaterial({ uniforms: { ...CU, ...M.mu, ...pu, ...eu, tMap: m.uniforms.tMap }, vertexShader: toonV, fragmentShader: toonF, defines: { EYE_PASS: '' }, transparent: true, depthWrite: false, side: THREE.FrontSide,
            blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
          const e = new THREE.SkinnedMesh(o.geometry, em); e.bind(o.skeleton, o.bindMatrix); e.frustumCulled = false; e.renderOrder = 10; e.layers.set(1); e.userData.agent = i; o.parent.add(e); e.position.copy(o.position); e.quaternion.copy(o.quaternion); e.scale.copy(o.scale); } });
      const mixer = new THREE.AnimationMixer(body), acts = {};
      for (const [n, c] of Object.entries(clips)) acts[n] = mixer.clipAction(c);
      body.userData.y0 = body.position.y; const g = new THREE.Group(); g.add(body); agentRoot.add(g);
      body.traverse(o => { if (o.isMesh) { o.layers.set(1); o.userData.agent = i; o.frustumCulled = false; } });
      // Tea cup (on a break) and a sheet of paper (round finished) in the right hand.
      const hand = body.getObjectByName('RightHand'); let cup = null, paper = null;
      if (hand) { cup = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.025, 0.07, 8), ps1Mat({ color: [0.93, 0.9, 0.82] })); cup.scale.setScalar(1 / k); cup.position.set(0, 0.075, 0);
        cup.layers.set(1); cup.userData.agent = i; cup.frustumCulled = false; cup.visible = false; hand.add(cup);
        paper = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.2), ps1Mat({ color: [0.97, 0.95, 0.9], emis: 0.15 })); paper.scale.setScalar(1 / k); paper.position.set(0, 0.11, 0.02);
        paper.layers.set(1); paper.userData.agent = i; paper.frustumCulled = false; paper.visible = false; hand.add(paper); }
      const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.7), blobMat); blob.rotation.x = -Math.PI / 2; blob.position.y = 0.01; g.add(blob);
      const bub = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), ps1Mat({ map: bub0('busy'), emis: 0.6 })); bub.position.y = 2.0; g.add(bub);
      const tag = el('button', 'office-tag', tagsEl); tag.type = 'button'; tag.dataset.testid = 'office-tag';
      tag.addEventListener('click', () => { if (a.member && opts.onPick) opts.onPick(a.member.id); });
      tag.addEventListener('pointerenter', (e) => { if (a.member && opts.onHover) opts.onHover(a.member, e.clientX, e.clientY); });
      tag.addEventListener('pointerleave', () => opts.onHover && opts.onHover(null)); el('i', 'office-tag__dot', tag); const tagName = el('span', '', tag);
      const desk = desks[deskIndex]; g.position.copy(desk.seat); g.rotation.y = Math.PI + desk.turn; g.visible = false; tag.style.display = 'none';
      const lane = new THREE.Vector3(deskIndex % 2 ? 0.45 : -0.45, 0, deskIndex < 2 ? -0.3 : 0.3);
      const a = { i, M, lane, desk: deskIndex, g, body, bub, tag, tagName, blob, wp: (deskIndex * 2) % WAYPOINTS.length, phase: deskIndex * 1.3, mixer, acts, clip: '', face, blinkT: 2 + deskIndex, pause: 0, cup, paper, eu, member: null, act: null, path: null, leg: 0 };
      agents.push(a); return a;
    };
  }
  const bubCache = {}; const bub0 = k => bubCache[k] || (bubCache[k] = bubbleTex(k));

  /* ---------- the look: how it is drawn, the light of the time of day, the effects (office-look.ts) ---------- */
  const LIGHTS = {
    day: { sun: [-0.55, 0.75, 0.35], sunC: [0.72, 0.66, 0.56], sky: [0.5, 0.52, 0.62], gnd: [0.32, 0.27, 0.26], low: [0.92, 0.9, 1.05], high: [1.08, 1.0, 0.88], lamp: 0 },
    dusk: { sun: [-0.8, 0.46, 0.22], sunC: [0.98, 0.5, 0.24], sky: [0.4, 0.34, 0.47], gnd: [0.3, 0.2, 0.22], low: [0.94, 0.84, 1.08], high: [1.14, 0.97, 0.82], lamp: 0.55 },
    night: { sun: [-0.45, 0.8, 0.3], sunC: [0.14, 0.19, 0.34], sky: [0.2, 0.23, 0.37], gnd: [0.14, 0.12, 0.2], low: [0.84, 0.9, 1.16], high: [1.1, 1.0, 0.86], lamp: 1.25 },
  };
  light = LIGHTS.day;
  function drawSky(which) { const tx = TX.sky, x = tx.userData.canvas.getContext('2d');
    for (let j = 0; j < 32; j++) px(x, which === 'night' ? `hsl(${226 - j * .5},46%,${11 + j * .5}%)` : which === 'dusk' ? `hsl(${(262 + j * 3.6) % 360},${38 + j * .6}%,${30 + j * .9}%)` : `hsl(${205 - j * .6},60%,${78 - j * .9}%)`, 0, j, 32, 1);
    if (which === 'night') { for (const [a, b] of [[3, 4], [9, 11], [14, 3], [19, 13], [27, 12], [30, 3], [5, 18]]) px(x, '#f3ecdf', a, b, 1, 1); px(x, '#f5cfae', 22, 4, 4, 4); px(x, 'hsl(224,46%,14%)', 21, 3, 3, 3); }
    else { const c = which === 'dusk' ? '#f5b54a' : '#ffffff'; px(x, c, 6, 8, 8, 2); px(x, c, 9, 6, 4, 2); px(x, c, 20, 14, 7, 2); }
    tx.needsUpdate = true; }
  // A lamp over each desk somebody sits at, once the daylight goes.
  function lamps() { LU.uPLp.value.forEach(p => p.set(0, -99, 0)); const own = light.lamp > 0 ? pieces.filter(p => p.piece.kind === 'lamp').slice(0, LAMPS - MOST_DESKS) : [];
    own.forEach((p, i) => { LU.uPLp.value[MOST_DESKS + i].set(p.piece.x, 1.35, p.piece.z); LU.uPLc.value[MOST_DESKS + i].setRGB(light.lamp * 1.1, light.lamp * 0.72, light.lamp * 0.36); }); lampMats.forEach(m => { m.uniforms.uEmis.value = light.lamp > 0 ? 0.95 : 0.2; });
    desks.forEach((d, i) => { const on = light.lamp > 0 && agents.some(a => a.desk === i && a.g.visible); LU.uPLp.value[i].set(d.g.position.x + 0.1, on ? 1.75 : -99, d.g.position.z + 0.25); LU.uPLc.value[i].setRGB(light.lamp, light.lamp * 0.66, light.lamp * 0.34); }); }
  function setLook(look, time) {
    const retro = look.draw === 'retro', size = { fine: 1.5, medium: 2.5, coarse: 4 }[look.grain];
    S.pixOn = look.draw !== 'smooth'; S.pix = size; S.camPix = size * 2; S.camPixOn = retro; S.dither = retro;
    LU.uMode.value = CU.uMode.value = retro ? 0 : 1; LU.uSnap.value = retro ? 1 : 0;
    S.bloom = look.glow; S.dust = look.dust && !GLASS; LU.uShadowOn.value = look.shadow ? 1 : 0; pC.u.uPost.value = look.grade ? 1 : 0;
    pC.u.uBri.value = look.bright ?? 1; pC.u.uCol.value = look.colour ?? 1; look0.floor = look.floor; look0.wall = look.wall; look0.sofa = look.sofa; paintRoom();
    light = LIGHTS[time]; LU.uSun.value.set(...light.sun).normalize(); LU.uSunC.value.setRGB(...light.sunC); LU.uSkyC.value.setRGB(...light.sky); LU.uGndC.value.setRGB(...light.gnd);
    pC.u.uST.value.setRGB(...light.low); pC.u.uHT.value.setRGB(...light.high); pC.u.uBloomK.value = time === 'night' ? 0.11 : 0.07;
    host.dataset.light = time; host.dataset.draw = look.draw;
    drawSky(time); lamps(); resize(); invalidate(); opts.onChange && opts.onChange(); }

  /* ---------- render targets and the pixel pipeline ---------- */
  const near = { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter };
  const rtA = new THREE.WebGLRenderTarget(2, 2, near); rtA.depthTexture = new THREE.DepthTexture(2, 2);
  const rtS = new THREE.WebGLRenderTarget(1024, 1024, near); rtS.depthTexture = new THREE.DepthTexture(1024, 1024); LU.tShadow.value = rtS.depthTexture;
  const sunCam = new THREE.OrthographicCamera(-9, 9, 9, -9, 0.1, 60); sunCam.layers.enableAll();
  function aimSun() { const reach = GLASS ? 14 : Math.max(9, RW * 0.86); sunCam.left = sunCam.bottom = -reach; sunCam.right = sunCam.top = reach; sunCam.updateProjectionMatrix(); }
  const depthMat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  const rtB = new THREE.WebGLRenderTarget(2, 2, { ...near, depthBuffer: false }), rtM = new THREE.WebGLRenderTarget(2, 2, { ...near, depthBuffer: false });
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), fsGeo = new THREE.PlaneGeometry(2, 2);
  const fs = (frag, u) => { const m = new THREE.ShaderMaterial({ uniforms: u, depthTest: false, depthWrite: false, vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`, fragmentShader: frag });
    const s = new THREE.Scene(); s.add(new THREE.Mesh(fsGeo, m)); return { s, u }; };
  const PAL = ['15121a', '241d2e', '3a2f45', '4d3f5c', '5b4f6e', '6f6187', '8a7ca3', 'a99fc0', '9e8f78', 'b8a98f', 'c9bba4', 'e4ddd0', 'f3ecdf', 'ffffff', '4a2c1d', '6f4630', '8a5b3c', 'b07a52', 'c98a6e', 'e8b48f', 'f5cfae', '6e1a3a', 'a8274f', 'd9416d', 'f07f9c', 'ff5d6c', '1b4d63', '2b8fa8', '4fd0e0', 'a8f0f0', '1f2a44', '3b6fd8', '5fb0ff', '2f5a3a', '3f9a5c', '7fe0a8', 'c98a2e', 'f5b54a', 'ffd34d', '2b2731', '7a4f8a', 'a36cb3', '0b1220', '141a2a', '5a6a8a', '2a3550', 'e0d0f0', '9a6a47'].map(hx => new THREE.Color('#' + hx));
  const pQ = fs(`varying vec2 vUv; uniform sampler2D tC, tD; uniform vec2 uLow; uniform float uOn, uOut, uOutC, uPal, uPersp, uNear, uFar, uOutTh; uniform vec3 uPalC[48], uOutTint;
    const mat4 DM = mat4(-4., 2., -3., 3.,  0., -2., 1., -1.,  -3., 3., -4., 2.,  1., -1., 0., -2.);
    float D(vec2 o){ float d = texture2D(tD, vUv + o / uLow).r; if (uPersp < .5) return d * (uFar - uNear); float z = d * 2. - 1.; return 2. * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
    void main(){ vec4 c = texture2D(tC, vUv);
      if (uOut > 0.5) { float d0 = D(vec2(0.)); float far = max(max(D(vec2(1, 0)), D(vec2(-1, 0))), max(D(vec2(0, 1)), D(vec2(0, -1))));
        if (far - d0 > (uPersp > .5 ? d0 * 0.06 : 0.25) * uOutTh) c.rgb = uOutC > 0.5 ? vec3(0.08, 0.06, 0.1) : c.rgb * uOutTint; }
      if (uOn > 0.5) { ivec2 p = ivec2(mod(gl_FragCoord.xy, 4.)); c.rgb = clamp(floor((c.rgb * 255. + DM[p.x][3 - p.y]) / 8.), 0., 31.) / 31.; }
      if (uPal > 0.5) { vec3 best = c.rgb; float bd = 1e9;
        for (int i = 0; i < 48; i++) { vec3 d = c.rgb - uPalC[i]; float e = dot(d * d, vec3(0.3, 0.59, 0.11)); if (e < bd) { bd = e; best = uPalC[i]; } } c.rgb = best; }
      gl_FragColor = c; }`, { tC: { value: null }, tD: { value: null }, uLow: { value: new THREE.Vector2(1, 1) }, uOn: { value: 0 }, uOut: { value: 1 }, uOutC: { value: 0 }, uPal: { value: 1 }, uPalC: { value: PAL }, uOutTh: { value: 1 }, uOutTint: { value: new THREE.Color(0.52, 0.47, 0.6) }, uPersp: { value: 0 }, uNear: { value: 0.1 }, uFar: { value: 100 } });
  const pC = fs(`varying vec2 vUv; uniform sampler2D tC, tM, tDep; uniform float uPet; uniform vec2 uLow, uScr, uFrac, uOrg; uniform float uAway, uCCTV, uS, uBloom, uBloomK, uPost, uCA, uVig, uGrain, uCon, uSat, uT, uBri, uCol; uniform vec3 uST, uHT, uSelC;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    vec3 F(vec2 p){ return texture2D(tC, (floor(p) + .5) / uLow).rgb; } vec4 F4(vec2 p){ return texture2D(tC, (floor(p) + .5) / uLow); } float M(vec2 p){ return texture2D(tM, (floor(p) + .5) / uLow).r; }
    void main(){ vec2 lp = (gl_FragCoord.xy - uOrg - uScr * .5) / uS + uLow * .5 + uFrac;
      vec2 d = (lp - uLow * .5) / (uLow * .5);
      if (uCCTV > .5) { d *= 1. + 0.1 * dot(d, d); lp = uLow * .5 + d * uLow * .5; if (abs(d.x) > 1. || abs(d.y) > 1.) { gl_FragColor = vec4(0., 0., 0., 1.); return; } }
      vec3 c = F(lp);
      if (uPost > .5 && uCA > 0.) { vec2 o = d * dot(d, d) * .5 * uCA; c.r = F(lp - o).r; c.b = F(lp + o).b; }
      if (uBloom > .5) { vec3 g = vec3(0.); for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++) { vec4 s = F4(lp + vec2(i, j)); g += s.rgb * s.a * exp(-float(i * i + j * j) / 5.); } c += g * uBloomK; }
      if (uPost > .5) {
        float l = dot(c, vec3(.299, .587, .114)); c *= mix(uST, uHT, smoothstep(0.1, 0.8, l));
        c = (c - .5) * uCon + .5; l = dot(c, vec3(.299, .587, .114)); c = mix(vec3(l), c, uSat);
        c *= 1. - uVig * dot(d, d) * .35; c += (h(floor(lp) + floor(uT * 12.)) - .5) * uGrain * .09; }
      c *= uBri; c = mix(vec3(dot(c, vec3(.299, .587, .114))), c, uCol);
      if (uCCTV > .5) { float l = dot(c, vec3(.299, .587, .114)); c = mix(vec3(l), c, 0.35) * vec3(0.86, 1.06, 0.92);
        c *= mod(floor(lp.y), 2.) < 1. ? 0.84 : 1.; c += (h(floor(lp) + floor(uT * 15.)) - .5) * 0.07; c *= 1. - dot(d, d) * 0.28; }
      if (uAway > .5) { float l = dot(c, vec3(.299, .587, .114)); c = mix(c, vec3(l) * 0.55, 0.6); }
      float m = M(lp); if (m < .5 && max(max(M(lp + vec2(1, 0)), M(lp - vec2(1, 0))), max(M(lp + vec2(0, 1)), M(lp - vec2(0, 1)))) > .5) c = uSelC;
      float al = 1.; if (uPet > .5) { al = texture2D(tDep, (floor(lp) + .5) / uLow).r < 1. ? 1. : 0.; if (M(lp) < .5 && al < .5) { float mo = max(max(M(lp + vec2(1, 0)), M(lp - vec2(1, 0))), max(M(lp + vec2(0, 1)), M(lp - vec2(0, 1)))); al = mo; } }
      gl_FragColor = vec4(c, al); }`,
    { tC: { value: null }, tM: { value: null }, tDep: { value: null }, uPet: { value: 0 }, uLow: { value: new THREE.Vector2(1, 1) }, uScr: { value: new THREE.Vector2(1, 1) }, uFrac: { value: new THREE.Vector2() }, uOrg: { value: new THREE.Vector2() }, uAway: { value: 0 }, uS: { value: 3 }, uBloom: { value: 1 },
      uCCTV: { value: 0 }, uBloomK: { value: 0.07 }, uPost: { value: 1 }, uCA: { value: 1 }, uVig: { value: 0.35 }, uGrain: { value: 0.2 }, uCon: { value: 1.05 }, uSat: { value: 1 }, uBri: { value: 1 }, uCol: { value: 1 }, uT: { value: 0 }, uST: { value: new THREE.Color(0.92, 0.9, 1.05) }, uHT: { value: new THREE.Color(1.08, 1.0, 0.88) }, uSelC: { value: new THREE.Color(0.96, 0.71, 0.29) } });

  /* ---------- camera: isometric (45° round, 30° down: floor lines 2:1), snapped to the pixel grid ---------- */
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const PITCH = GLASS ? Math.PI / 4.4 : Math.PI / 6;
  let W = 2, H = 2, lowW = 2, lowH = 2, dpr = 1, fitZoom = 2;
  const frac = new THREE.Vector2();
  function effPix() { return S.view !== 'iso' ? (S.camPixOn ? S.camPix : 1 / dpr) : S.pixOn ? S.pix : 1 / dpr; }
  let sized = false;   // the first fit() comes a moment after the room is made (below)
  function resize() { if (!sized) return; dpr = Math.min(devicePixelRatio || 1, 2); W = Math.round(cw() * dpr); H = Math.round(ch() * dpr); if (R.domElement.width !== W || R.domElement.height !== H) R.setSize(W, H, false);
    const p = effPix(), sc = p * dpr; PPM = S.zoom * 32 / p; lowW = Math.ceil(W / sc) + 2; lowH = Math.ceil(H / sc) + 2;
    for (const rt of [rtA, rtB, rtM]) rt.setSize(lowW, lowH); LU.uGrid.value.set(lowW, lowH);
    cam.left = -lowW / 2 / PPM; cam.right = lowW / 2 / PPM; cam.top = lowH / 2 / PPM; cam.bottom = -lowH / 2 / PPM; cam.updateProjectionMatrix();
    cctvs.forEach(c => { c.cam.aspect = lowW / lowH; c.cam.updateProjectionMatrix(); });
    pC.u.uLow.value.set(lowW, lowH); pQ.u.uLow.value.set(lowW, lowH); pC.u.uScr.value.set(W, H); pC.u.uS.value = sc;
    host.classList.toggle('office3d--short', cw() < opts.shortUnder); }
  const _r = new THREE.Vector3(), _u = new THREE.Vector3(), _d = new THREE.Vector3(), _fwv = new THREE.Vector3();
  function activeCam() { return S.view === 'iso' ? cam : cctvs[+S.view[1]].cam; }
  function placeCCTV(i) {
    const c = cctvs[i], yaw = c.pivot.rotation.y, tilt = c.body.rotation.x, dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(tilt), -Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt));
    c.cam.position.copy(c.g.position).addScaledVector(dir, 0.35); c.cam.lookAt(c.cam.position.clone().add(dir)); c.cam.updateMatrixWorld();
    LU.uCamDir.value.copy(dir).negate(); frac.set(0, 0); }
  function placeCamera() {
    if (S.view[0] === 'c') { placeCCTV(+S.view[1]); return; }
    _d.set(Math.sin(S.yaw) * Math.cos(PITCH), Math.sin(PITCH), Math.cos(S.yaw) * Math.cos(PITCH));
    cam.position.copy(S.target).addScaledVector(_d, 30); cam.lookAt(S.target); cam.updateMatrixWorld(); LU.uCamDir.value.copy(_d);
    _r.setFromMatrixColumn(cam.matrixWorld, 0); _u.setFromMatrixColumn(cam.matrixWorld, 1);
    if (S.snap) { const p = 1 / PPM, tr = cam.position.dot(_r), tu = cam.position.dot(_u), sr = Math.round(tr / p) * p, su = Math.round(tu / p) * p;
      cam.position.addScaledVector(_r, sr - tr).addScaledVector(_u, su - tu); frac.set((tr - sr) / p, (tu - su) / p); cam.updateMatrixWorld(); }
    else frac.set(0, 0);
  }
  function setZoom(z) { S.zoom = z; resize(); invalidate(); }
  // The whole room fits the view (92 %): the room's eight corners projected.
  function fit() { S.target.set(0, 1.0, 0); S.zoom = 2; resize(); placeCamera(); let m = 0; const v = new THREE.Vector3();
    for (const x of [-RW / 2, RW / 2]) for (const y of [0, WH]) for (const z of [-RD / 2, RD / 2]) { v.set(x, y, z).project(cam); m = Math.max(m, Math.abs(v.x), Math.abs(v.y)); }
    fitZoom = 2 * 0.92 / Math.max(m, 0.01);
    if (GLASS) { placeGlass(); S.target.set(0, 0.55, 0); fitZoom = ch() / 32 / opts.glass.metres; }
    setZoom(fitZoom); }

  /* ---------- views, input ---------- */
  function setView(v) { if (v[0] === 'c' && !cctvs[+v[1]]) v = 'iso'; S.view = v; cctvEl.hidden = v === 'iso'; if (v[0] === 'c') ccName.textContent = 'CAM ' + (+v[1] + 1); resize(); invalidate(); opts.onChange && opts.onChange(); }
  let drag = null, moved = 0;
  const local = (e) => { const r = host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function boardAt(x, y) { for (const B of BOARDS) { if (!B.m || B.el.style.display === 'none') continue; const [a, b, c, d, e, f] = B.m, det = a * d - b * c; if (Math.abs(det) < 1e-9) continue;
    const ppx = x - e, ppy = y - f, u = (d * ppx - c * ppy) / det, v = (-b * ppx + a * ppy) / det; if (u >= 0 && u <= B.W0 && v >= 0 && v <= B.H0) return B; } return null; }
  const ray = new THREE.Raycaster();
  function screenToNdc(x, y) { const sx = x * dpr, sy = (ch() - y) * dpr, sc = effPix() * dpr; const lx = (sx - W / 2) / sc + lowW / 2 + frac.x, ly = (sy - H / 2) / sc + lowH / 2 + frac.y; return new THREE.Vector2(lx / lowW * 2 - 1, ly / lowH * 2 - 1); }
  function agentAt(x, y) { ray.setFromCamera(screenToNdc(x, y), activeCam()); ray.layers.set(1); const hit = ray.intersectObjects(agentRoot.children.filter(c => c.visible), true)[0]; return hit ? hit.object.userData.agent : -1; }
  function cctvAt(x, y) { if (S.view !== 'iso') return -1; ray.setFromCamera(screenToNdc(x, y), activeCam()); ray.layers.set(0); const hc = ray.intersectObjects(cctvs.map(c => c.g), true)[0]; return hc ? hc.object.userData.cctv : -1; }
  /* ---------- arranging: the furniture is dragged over the floor; a frame shows what is held and whether it may stand there ---------- */
  const edit = { on: false, id: null, hold: null, piece: null, ok: true };
  const heldFrame = new THREE.Group(), frameMat = ps1Mat({ color: [0.96, 0.71, 0.29], emis: 1 }); heldFrame.visible = false; scene.add(heldFrame);
  const bars = [0, 1, 2, 3].map(() => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.03, 1), frameMat); heldFrame.add(m); return m; });
  const pieceOf = (id) => pieces.find(p => p.piece.id === id);
  function showHeld() {
    const one = edit.on && edit.id ? pieceOf(edit.id) : null; heldFrame.visible = !!one && S.view === 'iso'; if (!one) return;
    const r = footprint(edit.piece || one.piece), b = 0.06; heldFrame.position.set(r.x, 0.04, r.z); frameMat.uniforms.uColor.value.setRGB(...(edit.ok ? [0.96, 0.71, 0.29] : [1, 0.25, 0.25]));
    [[0, -r.d, r.w * 2 + b, b], [0, r.d, r.w * 2 + b, b], [-r.w, 0, b, r.d * 2 + b], [r.w, 0, b, r.d * 2 + b]].forEach(([x, z, w, d], i) => { bars[i].position.set(x, 0, z); bars[i].scale.set(w, 1, d); }); }
  function hold(id) { if (edit.id === id) return; edit.id = id; edit.piece = null; edit.ok = true; showHeld(); invalidate(); if (opts.onHold) opts.onHold(id); }
  function pieceAt(x, y) { room.updateMatrixWorld(); ray.setFromCamera(screenToNdc(x, y), activeCam()); ray.layers.set(0); const hit = ray.intersectObjects(pieces.map(p => p.g), true)[0]; return hit ? hit.object.userData.piece : null; }
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), _hit = new THREE.Vector3();
  function floorAt(x, y) { ray.setFromCamera(screenToNdc(x, y), activeCam()); return ray.ray.intersectPlane(ground, _hit); }
  function tryAt(x, z) { const one = pieceOf(edit.id); edit.piece = within({ ...one.piece, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 }, plan.size); edit.ok = fits(edit.piece, plan.pieces, plan);
    one.g.position.set(edit.piece.x, 0, edit.piece.z); const d = desks.find(k => k.piece === one.piece); if (d) { const at = spot(edit.piece, 0, 0.65); d.seat.set(at.x, 0, at.z); } showHeld(); invalidate(); }
  /** Let go: it stays where it may stand, else it goes back. */
  function drop() { const next = edit.piece, ok = edit.ok, one = pieceOf(edit.id); edit.hold = null; edit.piece = null; edit.ok = true; if (!next || !one) return;
    if (ok && (next.x !== one.piece.x || next.z !== one.piece.z)) { if (opts.onPieces) opts.onPieces(plan.pieces.map(p => p.id === next.id ? next : p)); } else { if (!ok && opts.onPieces) opts.onPieces(null); placeAll(); }
    showHeld(); invalidate(); }
  const onDown = e => { host.focus({ preventScroll: true }); if (e.button !== 0) return;
    if (edit.on && S.view === 'iso') { const [x, y] = local(e), id = pieceAt(x, y); hold(id); if (id) { const at = floorAt(x, y), p = pieceOf(id).piece; if (at) edit.hold = { x: p.x - at.x, z: p.z - at.z }; stageEl.setPointerCapture(e.pointerId); stageEl.classList.add('office3d__stage--drag'); return; } }
    drag = { x: e.clientX, y: e.clientY, sx: e.screenX, sy: e.screenY }; moved = 0; stageEl.setPointerCapture(e.pointerId); stageEl.classList.add('office3d__stage--drag'); };
  const onMove = e => {
    const [x, y] = local(e);
    if (edit.hold) { const at = floorAt(x, y); if (at) tryAt(at.x + edit.hold.x, at.z + edit.hold.z); return; }
    if (edit.on && !drag) { stageEl.style.cursor = pieceAt(x, y) ? 'move' : ''; return; }
    if (!drag) { const hb = boardAt(x, y); if (hb !== hoverBoard) { hoverBoard = hb; invalidate(); }
      const ag = hb ? -1 : agentAt(x, y); if (ag !== selected) { selected = ag; stageEl.style.cursor = ag >= 0 || cctvAt(x, y) >= 0 ? 'pointer' : ''; invalidate(); if (opts.onHover) opts.onHover(ag >= 0 ? agents[ag].member : null, e.clientX, e.clientY); } return; }
    if (PET && opts.moveBy) { const dx = e.screenX - drag.sx, dy = e.screenY - drag.sy; if (dx || dy) { opts.moveBy(dx, dy); drag.sx = e.screenX; drag.sy = e.screenY; moved += Math.abs(dx) + Math.abs(dy); } return; }
    if (S.view !== 'iso') return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    const k = 1 / (S.zoom * 32);
    S.target.addScaledVector(_r, -dx * k).addScaledVector(new THREE.Vector3(_u.x, 0, _u.z).normalize(), dy * k / Math.sin(PITCH)); S.target.x = THREE.MathUtils.clamp(S.target.x, -RW * 0.6, RW * 0.6); S.target.z = THREE.MathUtils.clamp(S.target.z, -RD * 0.62, RD * 0.62); invalidate(); };
  const onUp = e => { stageEl.classList.remove('office3d__stage--drag'); if (edit.hold) { drop(); return; } if (edit.on) { drag = null; return; } if (drag && PET && moved > 3 && opts.dragEnd) opts.dragEnd(); if (drag && moved < 6) { const [x, y] = local(e); const cc = cctvAt(x, y);
      if (cc >= 0) setView('c' + cc); else { const ag = agentAt(x, y); if (ag >= 0 && agents[ag].member && opts.onPick) opts.onPick(agents[ag].member.id); } }
    drag = null; };
  const onLeave = () => { if (hoverBoard || selected >= 0) { hoverBoard = null; selected = -1; invalidate(); if (opts.onHover) opts.onHover(null); } };
  const onWheel = e => { e.preventDefault(); if (PET && opts.resizeBy) { opts.resizeBy(e.deltaY < 0 ? 1.1 : 1 / 1.1); return; }
    setZoom(THREE.MathUtils.clamp(S.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), fitZoom * 0.8, fitZoom * 4)); };
  const onKey = e => {
    if (edit.on && S.view === 'iso') { const step = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key];
      if (step) { e.preventDefault(); if (edit.id) { const p = pieceOf(edit.id).piece; tryAt(p.x + step[0], p.z + step[1]); drop(); } return; }
      if (e.key === 'n' || e.key === 'N') { const i = pieces.findIndex(p => p.piece.id === edit.id); hold(pieces[(i + 1) % pieces.length].piece.id); return; }
      if (opts.onEditKey && opts.onEditKey(e.key, edit.id)) { e.preventDefault(); e.stopPropagation(); return; } }
    if (e.key === 'Escape' && S.view !== 'iso') { setView('iso'); e.stopPropagation(); } if (e.key === 'q' || e.key === 'Q') { S.yawTarget -= Math.PI / 2; invalidate(); } if (e.key === 'e' || e.key === 'E') { S.yawTarget += Math.PI / 2; invalidate(); } };
  stageEl.addEventListener('pointerdown', onDown); stageEl.addEventListener('pointermove', onMove); stageEl.addEventListener('pointerup', onUp); stageEl.addEventListener('pointerleave', onLeave);
  // On the whole office, so the wheel works over the name tags and boards too.
  host.addEventListener('wheel', onWheel, { passive: false }); host.addEventListener('keydown', onKey);

  /* ---------- data: who sits where, how each acts, the boards ---------- */
  let view = null, viewKey = '', held = false, dataCalls = 0;
  const pickModel = (member) => /霧莉|wuli/i.test(member.name) ? MODELS.wuli : /霧荊|wujing/i.test(member.name) ? MODELS.wujing : (hashOf(member.id) % 2 ? MODELS.wuli : MODELS.wujing);
  function hashOf(s) { let hv = 0; for (let i = 0; i < s.length; i++) hv = (hv * 31 + s.charCodeAt(i)) >>> 0; return hv; }
  function syncAgents() {
    if (!view || !MODELS.wujing.build || !MODELS.wuli.build) return;
    agents.filter(a => a.desk >= Math.min(view.seats.length, desks.length)).forEach(a => { a.member = null; a.g.visible = false; a.tag.style.display = 'none'; });
    view.seats.slice(0, desks.length).forEach((member, d) => {
      const M = member ? pickModel(member) : null;
      let want = M ? agents.find(a => a.desk === d && a.M === M) : null;
      if (M && !want) want = M.build(d);
      agents.filter(a => a.desk === d).forEach(a => {
        const on = a === want;
        if (on && (!a.member || a.member.situation !== member.situation)) {
          const before = a.act; a.act = actOf(member.situation);
          if (a.act.tea && !(before && before.tea)) { a.g.position.copy(desks[d].seat); a.pause = 0; a.path = null; a.leg = 0; }
          a.bub.material.uniforms.tMap.value = bub0(a.act.sign || 'busy'); a.bub.visible = !!a.act.sign;
          a.eu.uPale.value = a.act.faded ? 1 : 0;
          if (a.act.faded || reduced) { a.clip = ''; Object.values(a.acts).forEach(x => x.stop()); }
        }
        a.member = on ? member : null; a.g.visible = on; a.tag.style.display = on ? '' : 'none';
        if (on) { a.tagName.textContent = member.name; if (member.job) a.tagName.append(h('small', 'office-tag__job', member.job)); a.tag.dataset.situation = member.situation; a.tag.dataset.need = String(a.act.needsYou); a.tag.dataset.member = member.id; }
      });
    });
    lamps();
  }
  const PLAIN = { back1: 'members', back2: 'quests', back3: 'usage' };
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = String(text); return e; };
  function renderBoards() {
    if (!view) return;
    const q = view.quest, mb = view.members;
    for (const B of BOARDS) {
      B.el.replaceChildren(); B.key = (view.walls || PLAIN)[B.id] || 'none'; B.g.visible = B.key !== 'none';
      B.el.className = `office-board office-board--${B.key}`; B.el.dataset.testid = `office-board-${B.key}`; B.el.dataset.low = String(B.h < 1);
      if (B.key === 'none') { B.el.style.display = 'none'; continue; }
      const title = (text) => { const head = h('h3', 'office-board__head'); head.append(h('span', '', text)); B.el.append(head); };
      // A list: as many lines as there is room for, then how many more.
      const list = (rows, none) => { const fit = B.h < 1 ? 2 : Math.floor((B.h * 200 - 104) / 62); if (rows.length === 0) B.el.append(h('p', 'office-board__none', none));
        const shown = rows.length > fit ? rows.slice(0, fit - (B.h < 1 ? 0 : 1)) : rows;
        for (const [text, side, mark] of shown) { const row = h('div', 'office-board__line'); row.append(h('i', `office-board__mark office-board__mark--${mark}`), h('span', 'office-board__name', text)); if (side) row.append(h('s', 'office-board__state', side)); B.el.append(row); }
        if (rows.length > shown.length && B.h >= 1) B.el.append(h('div', 'office-board__more', t('say.office.moreLines', { count: rows.length - shown.length }))); };
      const lists = view.lists || {};
      if (B.key === 'doing') { title(t('name.office.show.doing')); list((lists.doing || []).map(x => [x.title, x.side, 'go']), t('say.office.none.doing')); }
      if (B.key === 'waiting') { title(t('name.office.show.waiting')); list((lists.waiting || []).map(x => [x.title, x.side, 'ask']), t('say.office.none.waiting')); }
      if (B.key === 'accepted') { title(t('name.office.show.accepted')); list((lists.accepted || []).map(x => [x.title, x.side, 'done']), t('say.office.none.accepted')); }
      if (B.key === 'context') { title(t('name.office.show.context'));
        const rows = (lists.context || []).slice(0, B.h < 1 ? 2 : Math.floor((B.h * 200 - 96) / 50)); if (rows.length === 0) B.el.append(h('p', 'office-board__none', t('say.office.none.context')));
        for (const one of rows) { const row = h('div', 'office-board__ctx'); row.dataset.full = String(one.percent >= 80); const track = h('span', 'office-board__track'), fill = h('i', ''); fill.style.width = `${one.percent}%`; track.append(fill); row.append(h('span', 'office-board__name', one.name), track, h('span', 'office-board__pct', `${Math.round(one.percent)}%`)); B.el.append(row); } }
      if (B.key === 'clock') { const c = lists.clock || { time: '', day: '' }; B.el.append(h('b', 'office-board__time', c.time), h('span', 'office-board__day', c.day)); }
      if (B.key === 'note') B.el.append(h('p', 'office-board__note', lists.note || t('say.office.none.note')));
      if (B.key === 'quests') {
        const head = h('h3', 'office-board__head'); head.append(h('span', '', t('name.quest.plural')), h('small', '', t('say.office.acceptedToday', { count: q.acceptedToday }))); B.el.append(head);
        const cols = h('div', 'office-board__cols');
        for (const [n, label, hot, short] of [[q.working, t('name.quest.stamp.working'), false, false], [q.needsYou, t('name.office.needsYou'), q.needsYou > 0, true], [q.toAccept, t('name.quest.stamp.to-accept'), q.toAccept > 0, true], [q.away, t('state.member.away'), false, false]]) {
          const c = h('div', 'office-board__col'); c.dataset.hot = String(hot); c.dataset.short = String(short); c.append(h('b', '', n), h('span', '', label)); cols.append(c); }
        B.el.append(cols);
      }
      if (B.key === 'members') {
        const head = h('h3', 'office-board__head'); head.append(h('span', '', t('name.member.plural')), h('small', '', t('say.office.memberCount', { count: mb.total }))); B.el.append(head);
        const dots = h('div', 'office-board__dots');
        for (const line of mb.lines) {
          const row = h('div', 'office-board__member'); row.dataset.need = String(line.needsYou); row.dataset.situation = line.situation;
          const who = h('span', 'office-board__name', line.name); if (line.job) who.append(h('small', 'office-board__job', line.job));
          row.append(h('i', 'office-board__dot'), who, h('s', 'office-board__state', t(`state.member.${line.situation}`))); B.el.append(row);
          const dot = h('i', 'office-board__dot'); dot.dataset.situation = line.situation; dot.dataset.need = String(line.needsYou); dots.append(dot); }
        if (mb.more > 0) B.el.append(h('div', 'office-board__more', t('say.office.more', { count: mb.more })));
        B.el.append(dots);
      }
      if (B.key === 'usage') {
        const head = h('h3', 'office-board__head'); head.append(h('span', '', t('name.usage.title'))); B.el.append(head);
        for (const bar of view.usage) {
          const row = h('div', 'office-board__usage'); row.dataset.cli = bar.cli;
          const track = h('span', 'office-board__track'); const fill = h('i', ''); fill.style.width = `${bar.usedPercent ?? 0}%`; track.append(fill);
          const src = cliLogoUrl(bar.cli);
          let mark: HTMLElement;
          if (src === null) { mark = h('span', 'office-board__word', CLI_WORD[bar.cli]); row.dataset.word = 'true'; }
          else { const logo = document.createElement('img'); logo.className = 'office-board__logo'; logo.src = src; logo.alt = CLI_NAME[bar.cli]; logo.title = CLI_NAME[bar.cli]; mark = logo; }
          row.append(mark, track, h('span', 'office-board__pct', bar.usedPercent === null ? '—' : `${Math.round(bar.usedPercent)}%`)); B.el.append(row); }
      }
    }
  }

  /* ---------- one camera through the whole pipeline ---------- */
  const MT = { A: rtA, B: rtB, M: rtM }, _fw = new THREE.Vector3();
  let tt = 0;
  /** The characters' pictures at full size, as soon as they are in; returns them. */
  function bigPictures() {
    for (const M of Object.values(MODELS)) {
      const a0 = M.aimg0; if (!M.fullTex && a0 && a0.image) { const tx = new THREE.Texture(a0.image); tx.flipY = a0.flipY; tx.colorSpace = THREE.NoColorSpace; tx.magFilter = THREE.NearestFilter; tx.minFilter = THREE.LinearMipmapLinearFilter; tx.needsUpdate = true; M.fullTex = tx; }
      const fi = M.faces; if (!M.mu.tFace.value && fi) { const tx = new THREE.Texture(fi); tx.flipY = false; tx.colorSpace = THREE.NoColorSpace; tx.magFilter = THREE.NearestFilter; tx.minFilter = THREE.LinearFilter; tx.generateMipmaps = false; tx.needsUpdate = true; M.mu.tFace.value = tx; M.mu.uFaceN.value = Math.round(fi.width / 512); } }
    return Object.values(MODELS).flatMap(M => [M.fullTex, M.mu.tFace.value].filter(Boolean));
  }
  function renderView(ac, T, lw, lh, o) {
    LU.uGrid.value.set(lw, lh); ac.getWorldDirection(_fw); LU.uCamDir.value.copy(_fw).negate();
    const iso = ac === cam; if (!iso) walls.forEach(w => w.mats.forEach(m => m.uniforms.uFade.value = 1));
    bigPictures();
    agents.forEach(a => a.body.traverse(c => { const m = c.material; if (!c.isSkinnedMesh || !m || !m.userData || !m.userData.hi) return; const M = m.userData.M, full = !o.pix && M.fullTex && M.mu.tFace.value; m.uniforms.tMap.value = full ? M.fullTex : m.userData.lo; m.userData.eu.uFaceIdx.value = full ? Math.max(0, m.userData.face.cur) : -1; }));
    R.setClearColor(0x15121a, 0); R.setRenderTarget(T.A); R.clear(); ac.layers.set(0); R.render(scene, ac);
    R.autoClear = false; ac.layers.set(1);
    if (S.xray && agents.length) { scene.overrideMaterial = xrayMat; R.render(scene, ac); scene.overrideMaterial = null; }
    R.render(scene, ac); R.autoClear = true;
    pQ.u.tC.value = T.A.texture; pQ.u.tD.value = T.A.depthTexture; pQ.u.uLow.value.set(lw, lh); pQ.u.uOn.value = S.dither && o.pix ? 1 : 0; pQ.u.uPal.value = o.pix ? 1 : 0; pQ.u.uPersp.value = ac.isPerspectiveCamera ? 1 : 0; pQ.u.uNear.value = ac.near; pQ.u.uFar.value = ac.far; R.setRenderTarget(T.B); R.render(pQ.s, fsCam);
    R.setRenderTarget(T.M); R.setClearColor(0x000000, 1); R.clear();
    if (o.sel >= 0) { const keep = agentRoot.children.map(c => c.visible); agentRoot.children.forEach((c, i) => c.visible = i === o.sel && keep[i]); ac.layers.set(1); scene.overrideMaterial = maskMat; R.render(scene, ac); scene.overrideMaterial = null; agentRoot.children.forEach((c, i) => c.visible = keep[i]); }
    ac.layers.set(0); ac.layers.enable(1);
    if (!iso) walls.forEach(w => w.mats.forEach(m => m.uniforms.uFade.value = w.fade));
    R.setRenderTarget(null); R.setViewport(o.x, o.y, o.w, o.h);
    const u = pC.u; u.tDep.value = T.A.depthTexture; u.uPet.value = PET ? 1 : 0; u.tC.value = T.B.texture; u.tM.value = T.M.texture; u.uLow.value.set(lw, lh); u.uScr.value.set(o.w, o.h); u.uOrg.value.set(o.x, o.y); u.uS.value = o.s; u.uFrac.value.copy(o.frac);
    u.uT.value = tt; u.uBloom.value = S.bloom ? 1 : 0; u.uCCTV.value = o.cctv; u.uAway.value = 0; R.render(pC.s, fsCam); }

  /* ---------- a frame ---------- */
  const turnTo = (a, ry, k) => { const by = ry - a.g.rotation.y; a.g.rotation.y += Math.atan2(Math.sin(by), Math.cos(by)) * Math.min(1, k); };
  const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
  let last = performance.now(), scrT = 0;
  // Something on screen moves by itself: a member acting at a desk or walking, the view turning, a wall fading.
  function moving() {
    if (Math.abs(S.yawTarget - S.yaw) > 1e-3 || walls.some(w => Math.abs(w.fade - w.want) > 0.01)) return true;
    if (S.view !== 'iso') return true;
    if (reduced) return false;
    return agents.some(a => a.g.visible && a.act && (a.act.tea || (a.act.clip && !a.act.faded)));
  }
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.1); last = now; tt += dt;
    S.yaw += (S.yawTarget - S.yaw) * Math.min(1, dt * 8); if (Math.abs(S.yawTarget - S.yaw) < 1e-3) S.yaw = S.yawTarget;
    placeCamera();
    CU.uL.value.copy(LU.uSun.value); CU.uLC.value.copy(LU.uSunC.value).multiplyScalar(1.3); CU.uSky.value.copy(LU.uSkyC.value); CU.uGnd.value.copy(LU.uGndC.value); CU.uTime.value = tt;
    const camDir = new THREE.Vector3(Math.sin(S.yaw), 0, Math.cos(S.yaw));
    walls.forEach(w => { w.want = S.view === 'iso' && w.nrm.dot(camDir) < -0.2 ? 0.12 : 1; w.fade += (w.want - w.fade) * Math.min(1, dt * 6); if (Math.abs(w.want - w.fade) < 0.01) w.fade = w.want; w.mats.forEach(m => m.uniforms.uFade.value = w.fade); });
    const acp = activeCam().position; plants.forEach(p => p.rotation.y = Math.atan2(acp.x - p.position.x, acp.z - p.position.z));
    cctvs.forEach((c, i) => { c.pivot.rotation.y = c.base + (reduced ? 0 : Math.sin(tt * 0.22 + i * 2.1) * 0.38); c.led.visible = (tt % 1.4) < 0.7; c.g.visible = !GLASS && S.view !== 'c' + i; });
    scrT += dt; if (scrT > 0.25 || desks.some(d => d.shown === '')) { scrT = 0; desks.forEach((d, i) => { const a = agents.find(x => x.desk === i && x.g.visible); const s = !a ? 'off' : a.member.situation === 'working' ? 'work' : a.member.situation === 'crashed' ? 'block' : (a.member.situation === 'asking' || a.member.situation === 'finished') ? 'wait' : 'off'; if (s === 'work' || d.shown !== s) drawScreen(d.st, s, tt); d.shown = s; }); }
    agents.forEach(a => { if (!a.g.visible || !a.act) return;
      a.bub.rotation.y = Math.atan2(acp.x - a.g.position.x, acp.z - a.g.position.z) - a.g.rotation.y; a.bub.position.y = 1.75 + (reduced ? 0 : Math.sin(tt * 3 + a.phase) * 0.04);
      const desk = desks[a.desk]; let face = FACE.normal; const still = a.act.faded || reduced;
      if (a.act.tea) {   // on a break: along the walkway; at the tea corner, stops for a drink
        desk.chair.rotation.y = 0;
        if (reduced) { const at = !GLASS && stops.tea.length && stops.tea[a.desk % stops.tea.length]; if (at) { a.g.position.set(at.x, 0, at.z); if (stops.face) a.g.rotation.y = Math.atan2(stops.face.x - at.x, stops.face.z - at.z); } else a.g.position.copy(WAYPOINTS[0]).add(a.lane); playClip(a, 'Drink', 0); face = FACE.happy; }
        else if (!GLASS) {   // round the furniture: to the tea, to the window, to the tea, to the sofas
          if (a.pause > 0) { const tea = a.leg % 2 === 0, to = tea ? stops.face : a.leg % 4 === 1 ? { x: -RW / 2, z: a.g.position.z } : null; a.pause -= dt; playClip(a, tea ? 'Drink' : 'Idle'); face = FACE.happy;
            if (to) turnTo(a, Math.atan2(to.x - a.g.position.x, to.z - a.g.position.z), dt * 4); if (a.pause <= 0) { a.leg++; a.path = null; } }
          else { if (!a.path) { const to = [stops.tea, stops.window, stops.tea, stops.rest][a.leg % 4]; a.path = to.length ? walk.way(a.g.position, to[a.desk % to.length]) : []; }
            const next = a.path[0];
            if (!next) a.pause = a.leg % 2 === 0 ? 8 : 3;
            else { _v.set(next.x - a.g.position.x, 0, next.z - a.g.position.z); const dist = _v.length(); if (dist < 0.05) a.path.shift(); else { _v.normalize(); a.g.position.addScaledVector(_v, Math.min(dist, 1.1 * dt)); turnTo(a, Math.atan2(_v.x, _v.z), dt * 8); } playClip(a, 'Walk'); } } }
        else if (a.pause > 0) { a.pause -= dt; playClip(a, 'Drink'); face = FACE.happy;
          const ry = Math.atan2(3.6 - a.g.position.x, -3.6 - a.g.position.z); a.g.rotation.y += Math.atan2(Math.sin(ry - a.g.rotation.y), Math.cos(ry - a.g.rotation.y)) * Math.min(1, dt * 4); }
        else { _v.copy(WAYPOINTS[a.wp]).add(a.lane).sub(a.g.position); _v.y = 0; const dist = _v.length();
          if (dist < 0.05) { if (a.wp === 0) a.pause = 8; a.wp = (a.wp + 1) % WAYPOINTS.length; }
          else { _v.normalize(); a.g.position.addScaledVector(_v, Math.min(dist, 1.1 * dt)); const ry = Math.atan2(_v.x, _v.z); a.g.rotation.y += Math.atan2(Math.sin(ry - a.g.rotation.y), Math.cos(ry - a.g.rotation.y)) * Math.min(1, dt * 8); }
          playClip(a, 'Walk'); } }
      else {   // at the desk: typing, waiting with a raised hand or a sheet of paper, slumped over a crash
        a.g.position.copy(desk.seat); playClip(a, a.act.clip, still ? 0 : 0.35);
        const sw = a.member.situation === 'asking' && !still ? Math.sin(tt * 0.7 + a.phase) * 0.45 * Math.max(0, Math.sin(tt * 0.23 + a.phase)) : 0;
        desk.chair.rotation.y = sw; a.g.rotation.y = Math.PI + desk.turn + sw;
        if (a.member.situation === 'working') face = FACE.focus; else if (a.member.situation === 'crashed') face = FACE.trouble;
        else if (a.member.situation === 'finished') face = FACE.happy; }
      a.body.position.y = a.body.userData.y0; a.body.rotation.z = 0;
      a.mixer.update(still ? 0 : dt);
      if (a.cup) { a.cup.visible = a.clip === 'Drink'; a.paper.visible = a.member.situation === 'finished';
        for (const prop of [a.cup, a.paper]) if (prop.visible) { prop.parent.updateWorldMatrix(true, false); a.g.updateWorldMatrix(false, false);
          prop.quaternion.copy(prop.parent.getWorldQuaternion(_q).invert()).multiply(a.g.getWorldQuaternion(_q2)); } }
      if (!still) { a.blinkT -= dt; if (a.blinkT < 0) a.blinkT = 2.5 + Math.random() * 3; }
      setFace(a, !still && a.blinkT < 0.12 && face !== FACE.happy ? FACE.blink : face);
    });
    const shownAgents = agents.filter(a => a.g.visible);
    for (let i = 0; i < MOST_DESKS; i++) { const a = shownAgents[i]; if (a) LU.uAOCirc.value[i].set(a.g.position.x, a.g.position.z, 0.2); else LU.uAOCirc.value[i].set(0, 0, -1); }
    agents.forEach(a => { a.blob.visible = LU.uAOOn.value < 0.5; });
    dust.visible = S.dust; if (dust.visible) { const P = dustGeo.attributes.position, Ld = LU.uSun.value;
      for (let i = 0; i < dustN; i++) { const [u, v, w, ph] = dustBase.subarray(i * 4, i * 4 + 4); const tm = (w * 3.2 + tt * 0.06 * (0.5 + u)) % 3.2;
        const x = -RW / 2 + 0.05 - Ld.x * tm, y = 0.95 + v * 1.4 - Ld.y * tm + Math.sin(tt * 0.7 + ph) * 0.05, z = (-1.8 + u * 2.6) - Ld.z * tm + Math.cos(tt * 0.5 + ph) * 0.05;
        P.setXYZ(i, x, Math.max(0.05, y), z); } P.needsUpdate = true; }
    if (LU.uShadowOn.value > 0.5 && LU.uMode.value > 0.5) { sunCam.position.copy(LU.uSun.value).multiplyScalar(25); sunCam.lookAt(0, 0, 0); sunCam.updateMatrixWorld();
      const hide = [skyWin, floor, dust, heldFrame, ...plants, ...agents.flatMap(a => [a.bub, a.blob]), ...walls.filter(w => w.fade < 0.5).map(w => w.g)]; const vis = hide.map(o => o.visible); hide.forEach(o => o.visible = false);
      scene.overrideMaterial = depthMat; R.setRenderTarget(rtS); R.setClearColor(0xffffff, 1); R.clear(); R.render(scene, sunCam); scene.overrideMaterial = null; hide.forEach((o, i) => o.visible = vis[i]);
      LU.uShadowMat.value.multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse); }
    const ac = activeCam();
    renderView(ac, MT, lowW, lowH, { x: 0, y: 0, w: W, h: H, s: effPix() * dpr, frac, pix: S.view === 'iso' ? S.pixOn : S.camPixOn, cctv: S.view[0] === 'c' ? 1 : 0, sel: selected });
    if (S.view !== 'iso') { const d = new Date(), p2 = n => String(n).padStart(2, '0'); ccTime.textContent = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
      ccRec.style.visibility = (tt % 1.4) < 0.7 ? 'visible' : 'hidden'; }
    // Wall boards: three corners projected to the view, as a CSS affine matrix; hidden when the wall is cut away,
    // turned away or off screen. The board under the pointer is shown large (to read it).
    { const sc2 = effPix(), cwv = cw(), chv = ch();
      const toScr = (v) => { v.project(ac); const lx = (v.x * .5 + .5) * lowW - frac.x, ly = (v.y * .5 + .5) * lowH - frac.y; return [(lx - lowW / 2) * sc2 + cwv / 2, chv - ((ly - lowH / 2) * sc2 + chv / 2), v.z]; };
      BOARDS.forEach(B => { const wv = walls[B.wi], n = wv.nrm;
        const facing = _fwv.copy(ac.getWorldDirection(_fwv)).dot(n) < 0;
        if (B.key === 'none' || S.view !== 'iso' || wv.fade < 0.5 || !facing) { B.el.style.display = 'none'; return; }
        const p0 = toScr(new THREE.Vector3(-B.w / 2, B.h / 2, 0.03).applyMatrix4(B.g.matrixWorld)), p1 = toScr(new THREE.Vector3(B.w / 2, B.h / 2, 0.03).applyMatrix4(B.g.matrixWorld)), p2 = toScr(new THREE.Vector3(-B.w / 2, -B.h / 2, 0.03).applyMatrix4(B.g.matrixWorld));
        if (p0[2] > 1 || p1[2] > 1 || p2[2] > 1) { B.el.style.display = 'none'; return; }
        const W0 = B.w * B.pxPerM, H0 = B.h * B.pxPerM, a = (p1[0] - p0[0]) / W0, b = (p1[1] - p0[1]) / W0, c = (p2[0] - p0[0]) / H0, d = (p2[1] - p0[1]) / H0;
        B.m = [a, b, c, d, p0[0], p0[1]]; B.W0 = W0; B.H0 = H0; B.el.style.display = '';
        if (B === hoverBoard) { const k = Math.min(cwv * 0.92 / W0, chv * 0.86 / H0); B.el.classList.add('office-board--zoom'); B.el.style.transform = `matrix(${k},0,0,${k},${(cwv - W0 * k) / 2},${(chv - H0 * k) / 2})`; }
        else { B.el.classList.remove('office-board--zoom'); B.el.style.transform = `matrix(${a},${b},${c},${d},${p0[0]},${p0[1]})`; } });
      agents.forEach(a => { if (!a.g.visible) return; _v.copy(a.g.position); _v.y += 2.35; _v.project(ac); a.tag.style.visibility = _v.z > 1 || S.view !== 'iso' ? 'hidden' : '';
        const lx = (_v.x * .5 + .5) * lowW - frac.x, ly = (_v.y * .5 + .5) * lowH - frac.y;
        a.tag.style.left = ((lx - lowW / 2) * sc2 + cwv / 2) + 'px'; a.tag.style.top = (chv - ((ly - lowH / 2) * sc2 + chv / 2)) + 'px'; a.tag.classList.toggle('office-tag--sel', a.i === selected); }); }
    frames++;
  }

  /* ---------- when to draw: on a change, and while something moves, MOVING_FPS times a second ---------- */
  let raf = 0, timer = 0, dirty = true, lastDraw = 0, disposed = false, frames = 0, shownNow = true, open = false;
  function invalidate() { dirty = true; schedule(); }
  function schedule() { if (disposed || raf || !shownNow) return; raf = requestAnimationFrame(tick); }
  function tick(now) {
    raf = 0; if (disposed || !open || !shownNow || host.clientWidth === 0) return;
    const move = moving();
    if (!dirty && !move) return;
    const gap = 1000 / MOVING_FPS;
    if (!dirty && now - lastDraw < gap - 4) { clearTimeout(timer); timer = setTimeout(schedule, gap - (now - lastDraw)); return; }
    if (now - last > 250) last = now - gap;   // after a pause, start again from one step, not from a jump
    dirty = false; lastDraw = now; frame(now);
    if (moving()) { clearTimeout(timer); timer = setTimeout(schedule, gap); }
  }
  const ro = new ResizeObserver(() => { if (!sized) return; const keepFit = Math.abs(S.zoom - fitZoom) < 1e-6; if (keepFit) fit(); else resize(); invalidate(); });
  ro.observe(host);
  const io = new IntersectionObserver((entries) => { shownNow = entries.some(e => e.isIntersecting); if (shownNow) invalidate(); });
  io.observe(host);
  const onVis = () => { shownNow = !document.hidden; if (shownNow) invalidate(); };
  document.addEventListener('visibilitychange', onVis);
  let lastRoom = '';
  function setRoom(next) {
    const key = JSON.stringify([next.size, next.pieces.map(p => [p.id, p.kind])]), same = key === planKey; plan = next; planKey = key;
    if (same) { const by = new Map(next.pieces.map(p => [p.id, p])); pieces.forEach(one => { const d = desks.find(k => k.piece === one.piece); one.piece = by.get(one.piece.id); if (d) d.piece = one.piece; }); placeAll(); }
    else { if (!GLASS) { RW = ROOMS[next.size].w; RD = ROOMS[next.size].d; } if (S.view !== 'iso') setView('iso'); buildRoom(); aimSun();
      if (next.size !== lastRoom) fit(); lastRoom = next.size; syncAgents(); renderBoards(); }
    if (edit.id && !pieceOf(edit.id)) hold(null);
    showHeld(); invalidate(); }
  // Until it is told otherwise (the desk pet never is): the room as it has always been.
  { const first = arrange('small', 'rows'); setRoom({ size: 'small', walls: PLAIN, pieces: GLASS ? first.filter(p => p.kind === 'desk' || p.kind === 'plant') : first }); }

  // Put together in short parts, the page's own work in between (warm.ts): nothing is drawn before the graphics card has
  // what it takes. The room alone first; behind the glass there is nothing to see until everybody sits.
  const everyLayer = () => { const one = cam.clone(); one.layers.enableAll(); return one; };
  const passes = () => [{ scene, camera: everyLayer(), parts: { into: rtA, list: scene.children.flatMap(one => one === agentRoot ? agents.map(a => a.g) : one).filter(one => one.visible) } }, { scene, camera: cam, instead: xrayMat }, { scene, camera: cam, instead: maskMat }, { scene, camera: sunCam, instead: depthMat }, { scene: pQ.s, camera: fsCam }, { scene: pC.s, camera: fsCam }];
  (async () => {
    await pause(); if (disposed) return; sized = true; fit(); await pause(); if (disposed) return;
    // While the characters are unpacked, what the room takes is got ready.
    const room = warm(R, passes(), [], () => disposed).then(() => { if (!GLASS && !disposed) { open = true; invalidate(); } });
    const made = [];
    for (const M of [MODELS.wujing, MODELS.wuli]) {
      const gltf = await loadModel(M); await pause(); if (disposed) return;
      made.push(await setupModel(M, gltf)); await measureFaces(M); await pause(); if (disposed) return;
    }
    await room;
    [MODELS.wujing.build, MODELS.wuli.build] = made;
    open = false; syncAgents(); await warm(R, passes(), bigPictures(), () => disposed); if (disposed) return;
    open = true; invalidate();
    opts.onReady && opts.onReady();
  })().catch((err) => { opts.onError && opts.onError(String((err && err.message) || err)); });

  return {
    setData(next) { dataCalls++; if (held) return; const key = JSON.stringify(next); if (key === viewKey) return; viewKey = key; view = next; syncAgents(); renderBoards(); invalidate(); },
    /** The test entry: shows the given data and ignores LUDYN's own until released (null). */
    hold(next) { if (next) { held = false; this.setData(next); held = true; } else { held = false; viewKey = ''; } },
    setView,
    get view() { return S.view; },
    get pixel() { return S.pixOn; },
    setPixel(on) { S.pixOn = !!on; resize(); invalidate(); opts.onChange && opts.onChange(); },
    setLook,
    /** The room: its size, its pieces and which boards hang (office-plan.ts). */
    setRoom(next) { if (!GLASS) setRoom(next); },
    /** Arranging on or off; `holdPiece` picks one up by its name. */
    setEditing(on) { edit.on = on; host.classList.toggle('office3d--edit', on); if (on) { if (S.view !== 'iso') setView('iso'); } else { edit.hold = null; hold(null); } hoverBoard = null; stageEl.style.cursor = ''; showHeld(); invalidate(); },
    holdPiece: hold,
    /** Nearer or farther, from where the view is. */
    zoomBy(by) { if (S.view !== 'iso') setView('iso'); setZoom(THREE.MathUtils.clamp(S.zoom * by, fitZoom * 0.8, fitZoom * 4)); },
    fit() { if (S.view !== 'iso') setView('iso'); fit(); },
    get zoom() { return S.zoom / fitZoom; },
    /** For the checks: where a place on the floor is on screen. */
    onScreen(x, z) { const v = new THREE.Vector3(x, 0, z).project(activeCam()), lx = (v.x * .5 + .5) * lowW - frac.x, ly = (v.y * .5 + .5) * lowH - frac.y, k = effPix(); return [(lx - lowW / 2) * k + cw() / 2, ch() - ((ly - lowH / 2) * k + ch() / 2)]; },
    cameras: () => cctvs.map((_, i) => 'c' + i),
    /** For the checks: how many times the scene has been drawn, and what is on screen. */
    probe: () => ({ frames, dataCalls, moving: moving(), size: plan.size, desks: desks.length, pieces: plan.pieces, held: edit.id, look: { ...look0 }, seated: agents.filter(a => a.g.visible).map(a => ({ id: a.member.id, desk: a.desk, model: a.M.key, clip: a.clip, sign: a.act && a.act.sign, pale: a.eu.uPale.value })) }),
    dispose() {
      disposed = true; cancelAnimationFrame(raf); clearTimeout(timer); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', onVis);
      host.removeEventListener('keydown', onKey); host.removeEventListener('wheel', onWheel);
      scene.traverse(o => { if (o.geometry) o.geometry.dispose(); const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []; ms.forEach(m => { for (const v of Object.values(m.uniforms || {})) if (v && v.value && v.value.isTexture) v.value.dispose(); m.dispose(); }); });
      [rtA, rtB, rtM, rtS].forEach(rt => rt.dispose()); R.dispose(); R.forceContextLoss();
      host.replaceChildren(); host.classList.remove('office3d', 'office3d--short');
    },
  };
}
