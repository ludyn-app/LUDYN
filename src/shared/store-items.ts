// The store checklist for Steam (store preparation). Data only: what is on the list, which group, required or
// optional, and the official page each "Steam 要的" line comes from with the day it was read. The lines themselves are
// LUDYN's own words (locales say.store.need.<id>); the official sentences stay out of the screen. An item marked tbc
// has not been read from Steam's documentation: it says so and lists nothing (no guessing).

export type StoreGroup = 'text' | 'art' | 'form' | 'build' | 'check';
export type StoreItemId =
  | 'name' | 'short' | 'long' | 'tags'
  | 'header' | 'small' | 'main' | 'vert' | 'shots' | 'bg' | 'lcap' | 'lheader' | 'lhero' | 'llogo' | 'shortcutIcon' | 'appIcon' | 'trailer'
  | 'rating' | 'price' | 'sysreq'
  | 'build'
  | 'assets' | 'privacy';

export interface StoreItemDef {
  id: StoreItemId;
  group: StoreGroup;
  required: boolean;
  /** Not read from the official pages yet: shown as 待查, cannot be marked done or given to a member. */
  tbc: boolean;
  /** The official page of its "Steam 要的" line, and when it was read; null for tbc and for LUDYN's own items. */
  page: string | null;
  read: string | null;
}

const STD = 'https://partner.steamgames.com/doc/store/assets/standard';
const LIB = 'https://partner.steamgames.com/doc/store/assets/libraryassets';
const COM = 'https://partner.steamgames.com/doc/store/assets/community';
const TRL = 'https://partner.steamgames.com/doc/store/trailer';
const PAGE = 'https://partner.steamgames.com/doc/store/page';
const DESC = 'https://partner.steamgames.com/doc/store/page/description';
const TAGS = 'https://partner.steamgames.com/doc/store/tags';
const SURVEY = 'https://partner.steamgames.com/doc/gettingstarted/contentsurvey';
const PRICE = 'https://partner.steamgames.com/doc/store/pricing';
const REL = 'https://partner.steamgames.com/doc/store/releasing';
const D1 = '2026-11-29';
const D2 = '2026-12-06';

const item = (id: StoreItemId, group: StoreGroup, required: boolean, page: string | null, read: string | null): StoreItemDef => ({ id, group, required, tbc: page === null && id !== 'assets', page, read });

/** The list in its order. */
export const STORE_ITEMS: readonly StoreItemDef[] = [
  item('name', 'text', true, PAGE, D1),
  item('short', 'text', true, DESC, D2),
  item('long', 'text', true, PAGE, D1),
  item('tags', 'text', true, TAGS, D2),
  item('header', 'art', true, STD, D1),
  item('small', 'art', true, STD, D1),
  item('main', 'art', true, STD, D1),
  item('vert', 'art', true, STD, D1),
  item('shots', 'art', true, STD, D2),
  item('bg', 'art', false, STD, D1),
  item('lcap', 'art', true, LIB, D1),
  item('lheader', 'art', true, LIB, D1),
  item('lhero', 'art', true, LIB, D1),
  item('llogo', 'art', true, LIB, D1),
  item('shortcutIcon', 'art', true, COM, D2),
  item('appIcon', 'art', true, COM, D2),
  item('trailer', 'art', true, TRL, D1),
  item('rating', 'form', true, SURVEY, D2),
  item('price', 'form', true, PRICE, D2),
  item('sysreq', 'form', true, null, null),
  item('build', 'build', true, REL, D1),
  item('assets', 'check', true, null, null),
  item('privacy', 'check', true, null, null),
];

export const STORE_GROUPS: readonly StoreGroup[] = ['text', 'art', 'form', 'build', 'check'];

/** Steamworks, opened in the user's own browser; LUDYN never signs in for the user. */
export const STEAMWORKS_URL = 'https://partner.steamgames.com/';

export type StoreState = 'none' | 'draft' | 'done' | 'tbc';
