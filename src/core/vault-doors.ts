import { ownToolSecretOk, serviceKeyOk } from '../shared/vault-names.ts';
import type { SecretVault } from './own-tools/own-tools.ts';

// One vault, two doors. Own tools hand a secret to a program or an address the user named, and a project's files can
// propose which; a service member's key spends the user's money. So each side holds only its own door, and a door gives
// nothing that is not its own, whatever the code in front of it checked or forgot to check.

const door = (vault: SecretVault, mine: (name: unknown) => boolean): SecretVault => {
  const own = (name: string): string => {
    if (!mine(name)) throw new Error('This secret is not kept for this use.');
    return name;
  };
  return {
    available: () => vault.available(),
    put: async (name, value) => vault.put(own(name), value),
    get: async (name) => vault.get(own(name)),
    remove: async (name) => vault.remove(own(name)),
  };
};

export const ownToolsDoor = (vault: SecretVault): SecretVault => door(vault, ownToolSecretOk);
export const serviceKeysDoor = (vault: SecretVault): SecretVault => door(vault, serviceKeyOk);