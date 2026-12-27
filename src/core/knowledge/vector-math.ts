// Vector math for the graph and maps, free of any database: the input is a list of vectors. How
// many principal components is up to the caller: the maps ask for 2, the knowledge graph for 3.

type Vector = ArrayLike<number>;

export const dot = (a: Vector, b: Vector) => {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += a[index]! * b[index]!;
  return sum;
};

/** Deterministic PRNG (linear congruential), so the same data gives the same picture. */
export function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** One vector per item from the vectors of its chunks: the mean, L2-normalized. */
export function meanNormalized(chunkVectors: Vector[]): Float32Array {
  const dim = chunkVectors[0]?.length ?? 0;
  const sum = new Float64Array(dim);
  for (const vector of chunkVectors) for (let index = 0; index < dim; index++) sum[index]! += vector[index]!;
  let norm = 0;
  for (let index = 0; index < dim; index++) norm += sum[index]! * sum[index]!;
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(dim);
  for (let index = 0; index < dim; index++) out[index] = sum[index]! / norm;
  return out;
}

/**
 * The first `components` principal components by power iteration with deflation on the centred
 * matrix, never forming the dim x dim covariance. Returns each item's coordinates on them.
 */
export function pca(rows: Vector[], dim: number, components: number): { coords: number[][]; explained: number[] } {
  const n = rows.length;
  if (n === 0) return { coords: [], explained: [] };
  const mean = new Float64Array(dim);
  for (const row of rows) for (let index = 0; index < dim; index++) mean[index]! += row[index]! / n;
  const centred = rows.map((row) => {
    const out = new Float64Array(dim);
    for (let index = 0; index < dim; index++) out[index] = row[index]! - mean[index]!;
    return out;
  });
  let total = 0;
  for (const row of centred) total += dot(row, row);
  const random = rng(42);
  const found: Float64Array[] = [];
  const explained: number[] = [];
  for (let k = 0; k < components; k++) {
    let v = new Float64Array(dim).map(() => random() - 0.5);
    let lambda = 0;
    for (let step = 0; step < 60; step++) {
      const w = new Float64Array(dim);
      for (const row of centred) {
        const projection = dot(row, v);
        if (projection) for (let index = 0; index < dim; index++) w[index]! += projection * row[index]!;
      }
      for (const u of found) {
        const projection = dot(w, u);
        for (let index = 0; index < dim; index++) w[index]! -= projection * u[index]!;
      }
      const norm = Math.sqrt(dot(w, w)) || 1;
      lambda = norm;
      for (let index = 0; index < dim; index++) w[index]! /= norm;
      v = w;
    }
    found.push(v);
    explained.push(total ? lambda / total : 0);
  }
  return { coords: centred.map((row) => found.map((component) => dot(row, component))), explained };
}

/** k-means++ on unit vectors, similarity by inner product (cosine on the sphere). */
export function kmeans(rows: Vector[], dim: number, k: number): { assign: number[]; k: number } {
  const n = rows.length;
  if (n <= k) return { assign: rows.map((_, index) => index), k: n };
  const random = rng(7);
  const centers: Vector[] = [rows[Math.floor(random() * n)]!];
  const d2 = new Float64Array(n).fill(Infinity);
  while (centers.length < k) {
    const center = centers[centers.length - 1]!;
    let sum = 0;
    for (let index = 0; index < n; index++) {
      const distance = 1 - dot(rows[index]!, center);
      if (distance < d2[index]!) d2[index] = distance;
      sum += Math.max(d2[index]!, 0);
    }
    let r = random() * sum;
    let pick = 0;
    for (let index = 0; index < n; index++) {
      r -= Math.max(d2[index]!, 0);
      if (r <= 0) {
        pick = index;
        break;
      }
    }
    centers.push(rows[pick]!);
  }
  const assign = new Int32Array(n);
  let means = centers.map((center) => Float64Array.from(center as ArrayLike<number>));
  for (let step = 0; step < 15; step++) {
    let moved = 0;
    for (let index = 0; index < n; index++) {
      let best = 0;
      let bestScore = -Infinity;
      for (let j = 0; j < k; j++) {
        const score = dot(rows[index]!, means[j]!);
        if (score > bestScore) {
          bestScore = score;
          best = j;
        }
      }
      if (assign[index] !== best) {
        assign[index] = best;
        moved++;
      }
    }
    const next = Array.from({ length: k }, () => new Float64Array(dim));
    for (let index = 0; index < n; index++) for (let d = 0; d < dim; d++) next[assign[index]!]![d]! += rows[index]![d]!;
    means = next.map((center) => {
      const norm = Math.sqrt(dot(center, center)) || 1;
      return center.map((value) => value / norm);
    });
    if (!moved) break;
  }
  return { assign: Array.from(assign), k };
}

/** How many clusters when the caller does not say: sqrt(n / 2), at most 16. */
export const clusterCount = (n: number, wanted?: number) => Math.max(1, Math.min(wanted || Math.round(Math.sqrt(n / 2)), 16, n));
