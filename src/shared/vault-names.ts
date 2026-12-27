// What a secret may be called in the vault (src/main/secret-vault.ts). Core asks for a name and main keeps it, so the rule
// is here once, and the tests' stand-in vaults use it too.

/** The secrets of own tools, named by the user: a plain name. */
const PLAIN_SECRET = /^[A-Za-z0-9_.-]{1,64}$/;

/** A name an own tool may ask for. No colon: the keys LUDYN itself spends with are never one of these. */
export const ownToolSecretOk = (name: unknown): name is string => typeof name === 'string' && PLAIN_SECRET.test(name);

/** The key of a service member LUDYN calls itself. The colon keeps it apart: no own tool can be given it by its name. */
const SERVICE_KEY = 'tripo:';
export const tripoKeyName = (serviceId: string): string => `${SERVICE_KEY}${serviceId}`;
export const serviceKeyOk = (name: unknown): name is string => typeof name === 'string' && name.startsWith(SERVICE_KEY) && PLAIN_SECRET.test(name.slice(SERVICE_KEY.length));

export const vaultNameOk = (name: string): boolean => ownToolSecretOk(name) || serviceKeyOk(name);
