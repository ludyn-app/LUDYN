import { safeStorage } from 'electron';
import type { Lock } from './unlock-key.ts';

/**
 * Electron's safeStorage: on Windows its key is protected for the signed-in user (DPAPI). The asynchronous calls are used
 * because the synchronous ones are deprecated in Electron 45. The synchronous question is asked as well: with a key in
 * Local State that is not in the right form the asynchronous one still says yes, and what it locks then never opens again.
 */
export const windowsLock: Lock = {
  available: async () => safeStorage.isEncryptionAvailable() && (await safeStorage.isAsyncEncryptionAvailable()),
  lock: (text) => safeStorage.encryptStringAsync(text),
  open: async (data) => (await safeStorage.decryptStringAsync(data)).result,
};
