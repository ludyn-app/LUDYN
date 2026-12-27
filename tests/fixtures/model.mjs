// A whole GLB made here: a cube of 12 triangles, its own material, no picture. For the checks of the model preview.

export function cubeGlb() {
  const corners = [];
  const normals = [];
  const index = [];
  // Each side: its direction, and the two it lies along.
  for (const [n, u, v] of [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]]) {
    const first = corners.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      corners.push(...n.map((one, axis) => (one + a * u[axis] + b * v[axis]) / 2));
      normals.push(...n);
    }
    index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  const bytes = Buffer.concat([Buffer.from(Float32Array.from(corners).buffer), Buffer.from(Float32Array.from(normals).buffer), Buffer.from(Uint16Array.from(index).buffer)]);
  const points = corners.length * 4;
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.72, 0.45, 0.2, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: bytes.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: points }, { buffer: 0, byteOffset: points, byteLength: points }, { buffer: 0, byteOffset: points * 2, byteLength: index.length * 2 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: corners.length / 3, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: corners.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: index.length, type: 'SCALAR' },
    ],
  };
  const chunk = (kind, body, fill) => {
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, fill)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(padded.length, 0);
    head.write(kind, 4, 'latin1');
    return Buffer.concat([head, padded]);
  };
  const body = Buffer.concat([chunk('JSON', Buffer.from(JSON.stringify(json)), 0x20), chunk('BIN\0', bytes, 0)]);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}
