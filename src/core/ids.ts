import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // 32 symbols, no i/l/o/u

/** IDs are type-prefixed strings such as "prj_3f8k2m...". 20 symbols = 100 bits of randomness. */
export function newId(prefix: 'prj' | 'mbr' | 'ses' | 'rol' | 'msg' | 'qst' | 'dsk' | 'nte' | 'trn' | 'itm' | 'run' | 'alw' | 'use' | 'rcp' | 'prf' | 'exh' | 'hlp' | 'spc' | 'pic' | 'wps' | 'pas' | 'pla' | 'shot' | 'tab' | 'rnd' | 'dq' | 'rd' | 'dl' | 'tpl' | 'psi' | 'art' | 'adr' | 'aref' | 'asug' | 'aexp' | 'abn' | 'sbk' | 'sbv' | 'sshot' | 'sdft' | 'qdr' | 'ocd' | 'scd' | 'rtd' | 'wup' | 'dwe' | 'ovs' | 'con' | 'tri' | 'awy' | 'svc' | 'svx' | 'ylo' | 'bpr' | 'gol' | 'sim' | 'mkg' | 'egt' | 'egs' | 'aor' | 'aord' | 'wrk' | 'wpr' | 'sin' | 'call'): string {
  const bytes = randomBytes(20);
  let body = '';
  for (const byte of bytes) body += ALPHABET[byte & 31];
  return `${prefix}_${body}`;
}

/** Whether an ID on a stamp is a service member's; true after that service member was removed as well. */
export const isServiceId = (id: string): boolean => id.startsWith('svc_');
