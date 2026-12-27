/**
 * A request the mailbox turns down: the HTTP status and a short code, as docs/api/phone.md section 5 lists them. A rate
 * limit's refusal also says what was refused (`hold`, a count's name) and until when it stays refused (`until`), so a
 * Worker instance can refuse the same again by itself until then, without asking the gate (src/isolate.ts).
 */
export class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly hold: string | undefined;
  readonly until: number | undefined;
  constructor(status: number, code: string, held?: { hold: string; until: number }) {
    super(`${status} ${code}`);
    this.name = 'Refusal';
    this.status = status;
    this.code = code;
    this.hold = held?.hold;
    this.until = held?.until;
  }
}

/** A box that does not exist and a wrong key get the same answer: nobody learns which boxes exist. */
export const wrongKey = () => new Refusal(401, 'wrong_key');
