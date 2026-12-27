// The mailbox's one shared place (docs/api/phone.md section 5): pairing codes' slots, and the counts of pairing
// attempts and new boxes. On Cloudflare it is a single Durable Object (src/cloudflare.ts), so every count is the whole
// mailbox's. Only pairing goes through it (looking a slot up, opening a box, putting a slot up or down): a paired
// computer and phone dropping, taking and watching letters never do.
//
// The rate limits:
//   - per address: 10 lookups a minute, 60 an hour; an IPv6 address counts by its /64 (src/address.ts);
//   - per IPv6 /48: 30 a minute, 180 an hour;
//   - only lookups that are let through are counted (see #lookupAllowed);
//   - the whole mailbox: 1000 a minute, but not as a hard cap: past it, each address gets only 2 a minute for the rest
//     of that minute. Someone sending thousands from many addresses slows everyone a little and stops nobody: a person
//     pairing tries once or twice.
//   - new boxes: 10 an hour per address, 30 per /48.
//
// Where the counts live: the hour counts in storage, the minute counts in memory. The gate object is put away by
// Cloudflare when idle, or restarted when deployed; its memory then starts empty. Losing a minute's counts costs at
// most one minute's allowance again; losing the hour's would hand back up to an hour's (six times the minute's) after
// each restart, so those are kept, one small write per lookup or box let through. Old hours' counts are deleted by the
// alarm.
//
// A refusal says until when it holds (the end of the minute or hour whose count is full), so a Worker instance can
// refuse the same again by itself until then without asking the gate (src/isolate.ts).

import type { Who } from './address.ts';
import { fresh } from './bytes.ts';
import type { MailboxLimits } from './limits.ts';
import { Refusal } from './refusal.ts';
import type { KeyValueStorage } from './storage.ts';

export interface SlotCard {
  box: string;
  dropKey: string;
  until: string;
}

interface SlotRecord {
  box: string;
  dropKey: string;
  until: number;
}

const slotKey = (name: string) => `slot:${name}`;
const ofBox = (box: string) => `box-slot:${box}`;
/** A slot is the first 4 symbols of a pairing code: Crockford base32, which has no I, L, O or U. */
export const SLOT_NAME = /^[0-9A-HJKMNP-TV-Z]{4}$/;

const MINUTE = 60_000;
const HOUR = 3_600_000;

/** Counts in the current minute, in memory: per name, and everyone's. */
class MinuteCounts {
  at = -1;
  total = 0;
  readonly byName = new Map<string, number>();
  roll(at: number): void {
    if (this.at === at) return;
    this.at = at;
    this.total = 0;
    this.byName.clear();
  }
  of(name: string): number {
    return this.byName.get(name) ?? 0;
  }
  add(names: string[], total = true): void {
    for (const name of names) this.byName.set(name, this.of(name) + 1);
    if (total) this.total++;
  }
}

/** Counts in the current hour, in storage (with a copy in memory). */
class HourCounts {
  readonly #storage: KeyValueStorage;
  #at = -1;
  readonly #cache = new Map<string, number>();
  constructor(storage: KeyValueStorage) {
    this.#storage = storage;
  }
  async of(hour: number, name: string): Promise<number> {
    if (this.#at !== hour) {
      this.#at = hour;
      this.#cache.clear();
    }
    let count = this.#cache.get(name);
    if (count === undefined) {
      count = (await this.#storage.get<number>(`count:${hour}:${name}`)) ?? 0;
      this.#cache.set(name, count);
    }
    return count;
  }
  async add(hour: number, names: string[]): Promise<void> {
    for (const name of names) {
      const count = (await this.of(hour, name)) + 1;
      this.#cache.set(name, count);
      await this.#storage.put(`count:${hour}:${name}`, count);
    }
  }
}

export class Gate {
  readonly #storage: KeyValueStorage;
  readonly #now: () => number;
  readonly #limits: MailboxLimits;
  readonly #minutes = new MinuteCounts();
  readonly #hours: HourCounts;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStorage, now: () => number, limits: MailboxLimits) {
    this.#storage = storage;
    this.#now = now;
    this.#limits = limits;
    this.#hours = new HourCounts(storage);
  }

  /** One count change at a time: two lookups at once cannot both slip under a limit. */
  #locked<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #slot(name: string): Promise<SlotRecord | undefined> {
    const slot = await this.#storage.get<SlotRecord>(slotKey(name));
    if (slot && slot.until <= this.#now()) {
      await this.#forget(name, slot.box);
      return undefined;
    }
    return slot;
  }

  async #forget(name: string, box: string): Promise<void> {
    await this.#storage.delete(slotKey(name));
    if ((await this.#storage.get<string>(ofBox(box))) === name) await this.#storage.delete(ofBox(box));
  }

  /** The alarm runs at the next hour at the latest while counts are kept, to delete the old hour's. */
  async #alarmBy(time: number): Promise<void> {
    const alarm = await this.#storage.getAlarm();
    if (alarm === null || time < alarm) await this.#storage.setAlarm(time);
  }

  /**
   * Whether one more lookup from `who` is allowed now. Only allowed lookups are counted: a refused one costs the
   * mailbox nothing, and counting it would let one address alone, refused all the time, make the mailbox busy for
   * everyone.
   */
  async #lookupAllowed(who: Who): Promise<void> {
    const limits = this.#limits;
    const now = this.#now();
    const minute = Math.floor(now / MINUTE);
    const hour = Math.floor(now / HOUR);
    const minuteEnd = (minute + 1) * MINUTE;
    const hourEnd = (hour + 1) * HOUR;
    const wide = who.wide !== who.key;
    const refuse = (name: string, until: number) => new Refusal(429, 'too_many_lookups', { hold: `lookup:${name}`, until });
    this.#minutes.roll(minute);
    const perMinute = this.#minutes.total >= limits.lookupsPerMinute ? limits.lookupsPerAddressWhenBusy : limits.lookupsPerAddressPerMinute;
    if (this.#minutes.of(`lookup:${who.key}`) >= perMinute) throw refuse(who.key, minuteEnd);
    if (wide && this.#minutes.of(`lookup:${who.wide}`) >= limits.lookupsPerWidePerMinute) throw refuse(who.wide, minuteEnd);
    if ((await this.#hours.of(hour, `lookup:${who.key}`)) >= limits.lookupsPerAddressPerHour) throw refuse(who.key, hourEnd);
    if (wide && (await this.#hours.of(hour, `lookup:${who.wide}`)) >= limits.lookupsPerWidePerHour) throw refuse(who.wide, hourEnd);
    const names = wide ? [`lookup:${who.key}`, `lookup:${who.wide}`] : [`lookup:${who.key}`];
    this.#minutes.add(names);
    await this.#hours.add(hour, names);
    await this.#alarmBy(hourEnd);
  }

  /** GET /v1/slot: each lookup is a pairing attempt, so it is counted before anything is looked at. */
  lookup(who: Who, name: string): Promise<SlotCard> {
    return this.#locked(async () => {
      await this.#lookupAllowed(who);
      const slot = SLOT_NAME.test(name) ? await this.#slot(name) : undefined;
      if (!slot) throw new Refusal(404, 'slot_unknown');
      return { box: slot.box, dropKey: slot.dropKey, until: new Date(slot.until).toISOString() };
    });
  }

  /**
   * GET /v1/up: this mailbox's id, made at random the first time it is asked and kept in the gate's storage. A
   * computer remembers it: a different id means a different mailbox's storage behind the same address (a Durable
   * Object binding or class renamed, another environment), where none of its boxes exist. It is told, not cleaned
   * up: nothing is removed because of it.
   */
  mailboxId(): Promise<string> {
    return this.#locked(async () => {
      const known = await this.#storage.get<string>('mailbox-id');
      if (known) return known;
      const id = fresh(16);
      await this.#storage.put('mailbox-id', id);
      return id;
    });
  }

  /** POST /v1/boxes: counted per address and per /48 (a computer opens one box; again only after a restore). */
  openAllowed(who: Who): Promise<void> {
    return this.#locked(async () => {
      const hour = Math.floor(this.#now() / HOUR);
      const until = (hour + 1) * HOUR;
      const wide = who.wide !== who.key;
      if ((await this.#hours.of(hour, `box:${who.key}`)) >= this.#limits.boxesPerAddressPerHour) throw new Refusal(429, 'too_many_boxes', { hold: `box:${who.key}`, until });
      if (wide && (await this.#hours.of(hour, `box:${who.wide}`)) >= this.#limits.boxesPerWidePerHour) throw new Refusal(429, 'too_many_boxes', { hold: `box:${who.wide}`, until });
      await this.#hours.add(hour, wide ? [`box:${who.key}`, `box:${who.wide}`] : [`box:${who.key}`]);
      await this.#alarmBy(until);
    });
  }

  /** PUT /v1/boxes/{box}/slot (the read key was checked by the box): one slot per box, the new one replaces it. */
  putSlot(box: string, name: string, dropKey: string, until: number): Promise<void> {
    return this.#locked(async () => {
      const held = await this.#slot(name);
      if (held && held.box !== box) throw new Refusal(409, 'slot_taken');
      await this.#clear(box);
      const record: SlotRecord = { box, dropKey, until: Math.min(until, this.#now() + this.#limits.slotMaxMs) };
      await this.#storage.put(slotKey(name), record);
      await this.#storage.put(ofBox(box), name);
      await this.#alarmBy(record.until);
    });
  }

  /** DELETE /v1/boxes/{box}/slot, and when the box goes. */
  clearSlot(box: string): Promise<void> {
    return this.#locked(() => this.#clear(box));
  }

  async #clear(box: string): Promise<void> {
    const name = await this.#storage.get<string>(ofBox(box));
    if (name === undefined) return;
    const slot = await this.#storage.get<SlotRecord>(slotKey(name));
    if (slot?.box === box) await this.#storage.delete(slotKey(name));
    await this.#storage.delete(ofBox(box));
  }

  /** The storage's alarm: slots past their time go, and counts of hours gone; then the next alarm is set. */
  alarm(): Promise<void> {
    return this.#locked(async () => {
      const now = this.#now();
      const hour = Math.floor(now / HOUR);
      let next: number | null = null;
      for (const [key, slot] of await this.#storage.list<SlotRecord>({ prefix: 'slot:' })) {
        if (slot.until <= now) await this.#forget(key.slice('slot:'.length), slot.box);
        else next = next === null ? slot.until : Math.min(next, slot.until);
      }
      for (const key of (await this.#storage.list<number>({ prefix: 'count:' })).keys()) {
        const at = Number(key.split(':')[1]);
        if (at < hour) await this.#storage.delete(key);
        else next = next === null ? (at + 1) * HOUR : Math.min(next, (at + 1) * HOUR);
      }
      if (next === null) await this.#storage.deleteAlarm();
      else await this.#storage.setAlarm(next);
    });
  }
}
