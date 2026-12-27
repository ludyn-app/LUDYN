// @ts-nocheck
// Getting a 3D picture ready without holding the page up: the first drawing of a scene waits for every shader it uses
// and sends every picture at once, seconds in which nothing on the page answers. Here the shaders are handed to the
// graphics card one by one and waited for with the page free, and what is left is done in short parts with the page's
// own work in between. Type checking is off as in office-scene.ts: three.js ships no types.

/** One part of the work may take this long before the page gets its turn. */
const PART_MS = 12;

/** The page's turn: input and drawing come before the next part. */
export const pause = (ms = 0) => new Promise((next) => setTimeout(next, ms));

/**
 * Once the page's frames come one after another again. While the graphics card is still at a page that has just come up,
 * asking it for a 3D picture keeps the page waiting (measured: 100 to 180 ms instead of 7). The first frames say
 * nothing: the page is let run a few ahead. Not for longer than `most`.
 */
const STEADY_MS = 200;
export const calm = (most = 1500) =>
  new Promise((done) => {
    const end = setTimeout(done, most);
    let before = 0;
    let since = 0;
    const look = (now) => {
      if (!before || now - before > 34) since = now;
      before = now;
      if (now - since < STEADY_MS) return requestAnimationFrame(look);
      clearTimeout(end);
      setTimeout(done);
    };
    requestAnimationFrame(look);
  });

/** One 3D picture is made at a time: two at once keep the graphics card, and then the page, waiting. */
let queue = Promise.resolve();
export const inTurn = (job) => (queue = queue.then(job).catch(() => undefined));

async function inParts(list, work, stopped) {
  let from = performance.now();
  for (const one of list) {
    if (stopped()) return;
    work(one);
    if (performance.now() - from > PART_MS) {
      await pause();
      from = performance.now();
    }
  }
}

/**
 * Once the graphics card has done what it was given. Drawing a thing for the first time can make it finish a shader for
 * that very shape (Direct3D, 20 to 70 ms each): handed over one after another they hold up the page's own frames for
 * 0.4 s, though the page itself is free. One at a time, the frames come in between.
 */
async function drawn(gl) {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  do await pause(4);
  while (!gl.isContextLost() && sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED);
  gl.deleteSync(sync);
}

/**
 * Everything the given scenes need is on the graphics card when this ends. `scenes`: { scene, camera, instead, parts } —
 * with `instead`, the material all of its things are drawn with in some pass (three.js' overrideMaterial); with `parts`,
 * things of the scene drawn once here, one after another and out of sight (into `parts.into`), so that the first real
 * drawing finds their shapes sent. `more`: pictures that no material shows yet.
 */
export async function warm(renderer, scenes, more = [], stopped = () => false) {
  const pictures = new Set(more);
  const { programs } = renderer.info;
  for (const { scene, camera, instead } of scenes) {
    const meshes = [];
    scene.traverse((one) => one.material && meshes.push(one));
    for (const { material } of meshes) for (const uniform of Object.values(material.uniforms ?? {})) if (uniform?.value?.isTexture && !uniform.value.isRenderTargetTexture && !uniform.value.isDepthTexture) pictures.add(uniform.value);
    const seen = new Set();
    let from = performance.now();
    for (const mesh of meshes) {
      const own = mesh.material;
      const key = `${(instead ?? own).id} ${!!mesh.isSkinnedMesh}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const before = programs.length;
      if (instead) mesh.material = instead;
      renderer.compile(mesh, camera, scene);
      mesh.material = own;
      const made = programs.slice(before);
      while (!stopped() && !made.every((program) => program.isReady())) await pause(4);
      if (stopped()) return;
      for (const program of made) {
        program.getUniforms();
        program.getAttributes();
      }
      if (made.length > 0 || performance.now() - from > PART_MS) {
        await pause();
        from = performance.now();
      }
    }
  }
  await inParts(pictures, (picture) => renderer.initTexture(picture), stopped);
  for (const { camera, parts } of scenes) {
    for (const part of parts?.list ?? []) {
      if (stopped()) return;
      renderer.setRenderTarget(parts.into);
      renderer.render(part, camera);
      renderer.setRenderTarget(null);
      await drawn(renderer.getContext());
    }
  }
}
