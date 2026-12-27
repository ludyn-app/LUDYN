import type { SecretVault } from '../../src/core/own-tools/own-tools.ts';
import { vaultNameOk } from '../../src/shared/vault-names.ts';

/** A vault in memory that refuses the names the real one (src/main/secret-vault.ts) refuses. */
export function memoryVault(values: Map<string, string>, available: () => boolean = () => true): SecretVault {
  const named = (name: string) => {
    if (!vaultNameOk(name)) throw new Error('A secret needs a plain name.');
    return name;
  };
  return {
    available,
    put: async (name, value) => void values.set(named(name), value),
    get: async (name) => values.get(named(name)),
    remove: async (name) => void values.delete(named(name)),
  };
}
