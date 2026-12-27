import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';

// A 3D reference, turned with the mouse. LUDYN reads the OBJ file itself and draws it with WebGL: no package
// (requirement 4.4). Flat shading from each triangle's own normal, one light; the model is centred and scaled to
// fit. "存這個角度" saves what is drawn now as a PNG.

/** Parses the vertices and faces of an OBJ file into a flat list of triangles (x, y, z per corner). */
export function parseObj(text: string): Float32Array {
  const points: number[][] = [];
  const out: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const [x, y, z] = line.slice(2).trim().split(/\s+/).map(Number);
      if ([x, y, z].every((value) => Number.isFinite(value))) points.push([x!, y!, z!]);
    } else if (line.startsWith('f ')) {
      // "f a b c d…", each corner "v", "v/vt", "v//vn" or "v/vt/vn"; negative indices count from the end.
      const corners = line
        .slice(2)
        .trim()
        .split(/\s+/)
        .map((corner) => Number(corner.split('/')[0]))
        .map((index) => (index < 0 ? points.length + index : index - 1))
        .filter((index) => Number.isInteger(index) && index >= 0 && index < points.length);
      for (let at = 1; at + 1 < corners.length; at += 1) out.push(...points[corners[0]!]!, ...points[corners[at]!]!, ...points[corners[at + 1]!]!);
    }
  }
  return new Float32Array(out);
}

/** Each triangle's corners with the triangle's normal, the model centred and scaled into a unit sphere. */
function prepare(triangles: Float32Array): { positions: Float32Array; normals: Float32Array } {
  const count = triangles.length / 3;
  let [minX, minY, minZ, maxX, maxY, maxZ] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let at = 0; at < count; at += 1) {
    const [x, y, z] = [triangles[at * 3]!, triangles[at * 3 + 1]!, triangles[at * 3 + 2]!];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  const [cx, cy, cz] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const scale = 1.6 / Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-9);
  const positions = new Float32Array(triangles.length);
  for (let at = 0; at < count; at += 1) {
    positions[at * 3] = (triangles[at * 3]! - cx) * scale;
    positions[at * 3 + 1] = (triangles[at * 3 + 1]! - cy) * scale;
    positions[at * 3 + 2] = (triangles[at * 3 + 2]! - cz) * scale;
  }
  const normals = new Float32Array(triangles.length);
  for (let tri = 0; tri < count / 3; tri += 1) {
    const p = (corner: number, axis: number) => positions[(tri * 3 + corner) * 3 + axis]!;
    const [ux, uy, uz] = [p(1, 0) - p(0, 0), p(1, 1) - p(0, 1), p(1, 2) - p(0, 2)];
    const [vx, vy, vz] = [p(2, 0) - p(0, 0), p(2, 1) - p(0, 1), p(2, 2) - p(0, 2)];
    let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(nx, ny, nz) || 1;
    [nx, ny, nz] = [nx / length, ny / length, nz / length];
    for (let corner = 0; corner < 3; corner += 1) normals.set([nx, ny, nz], (tri * 3 + corner) * 3);
  }
  return { positions, normals };
}

const VERTEX = `attribute vec3 position; attribute vec3 normal; uniform mat3 turn; uniform float aspect; varying float light;
void main() { vec3 p = turn * position; vec3 n = normalize(turn * normal); light = 0.35 + 0.65 * abs(dot(n, normalize(vec3(0.4, 0.6, 1.0))));
  gl_Position = vec4(p.x / aspect, p.y, -p.z * 0.4, 1.0); }`;
const FRAGMENT = `precision mediump float; varying float light; void main() { gl_FragColor = vec4(vec3(0.44, 0.72, 0.67) * light, 1.0); }`;

function turnMatrix(pitch: number, yaw: number): Float32Array {
  const [cp, sp, cy, sy] = [Math.cos(pitch), Math.sin(pitch), Math.cos(yaw), Math.sin(yaw)];
  // Column-major: yaw around y, then pitch around x.
  return new Float32Array([cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]);
}

export function ModelView({ client, refId, onSaved, onFail }: { client: ApiClient; refId: string; onSaved: () => void; onFail: (message: string) => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const draw = useRef<((pitch: number, yaw: number) => void) | null>(null);
  const angle = useRef({ pitch: -0.35, yaw: 0.6 });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const text = await client.artFileText(refId);
        const element = canvas.current;
        if (!alive || !element) return;
        const gl = element.getContext('webgl', { preserveDrawingBuffer: true, antialias: true });
        const triangles = parseObj(text);
        if (!gl || triangles.length === 0) return;
        const { positions, normals } = prepare(triangles);
        const shader = (type: number, source: string) => {
          const made = gl.createShader(type)!;
          gl.shaderSource(made, source);
          gl.compileShader(made);
          return made;
        };
        const program = gl.createProgram()!;
        gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
        gl.linkProgram(program);
        gl.useProgram(program);
        const buffer = (data: Float32Array, name: string) => {
          gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          const at = gl.getAttribLocation(program, name);
          gl.enableVertexAttribArray(at);
          gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 0, 0);
        };
        buffer(positions, 'position');
        buffer(normals, 'normal');
        gl.enable(gl.DEPTH_TEST);
        draw.current = (pitch, yaw) => {
          gl.viewport(0, 0, element.width, element.height);
          gl.clearColor(0.12, 0.16, 0.27, 1);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.uniformMatrix3fv(gl.getUniformLocation(program, 'turn'), false, turnMatrix(pitch, yaw));
          gl.uniform1f(gl.getUniformLocation(program, 'aspect'), element.width / element.height);
          gl.drawArrays(gl.TRIANGLES, 0, positions.length / 3);
        };
        draw.current(angle.current.pitch, angle.current.yaw);
        setReady(true);
      } catch {
        // The file is gone or cannot be read: the dark box stays.
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, refId]);

  const turn = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const [x0, y0] = [event.clientX, event.clientY];
    const start = { ...angle.current };
    const move = (next: PointerEvent) => {
      angle.current = { pitch: Math.max(-1.5, Math.min(1.5, start.pitch - (next.clientY - y0) / 120)), yaw: start.yaw + (next.clientX - x0) / 120 };
      draw.current?.(angle.current.pitch, angle.current.yaw);
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const save = async () => {
    const element = canvas.current;
    if (!element || !ready) return;
    try {
      await client.saveArtAngle(refId, element.toDataURL('image/png'));
      onSaved();
    } catch (error) {
      onFail(failureText(error));
    }
  };

  return (
    <>
      <div className="artopen__big artopen__big--model artmodel">
        <canvas ref={canvas} width={640} height={360} data-testid="art-model" data-ready={ready} onPointerDown={turn} />
      </div>
      <div className="artrow">
        <span className="dsay">{t('say.art.turn')}</span>
        <span className="dsp" />
        <button type="button" className="button" disabled={!ready} data-testid="art-save-angle" onClick={() => void save()}>
          {t('do.art.saveAngle')}
        </button>
      </div>
    </>
  );
}
