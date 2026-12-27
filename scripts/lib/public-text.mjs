import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * A public text (LICENSE, PROVENANCE.md, README.md) as it goes into the product, relative to the root. A repository
 * whose own file of that name is its working record keeps the public one in docs/public-draft/; otherwise it is the
 * one at the root.
 */
export const publicText = (root, name) => (existsSync(path.join(root, 'docs', 'public-draft', name)) ? `docs/public-draft/${name}` : name);
