// What a page says about itself, read when the user pins from the play window (filled in from what the page says,
// anything it does not say is "not known"). Shared by main (which reads the page), the pane (which shows it) and core
// (which keeps it).

export type PinLicense = 'unknown' | 'own' | 'cc0' | 'ccby' | 'ccbysa' | 'ccbync' | 'bought' | 'custom';

/** What main read from the page and its response, as data (never instructions: the page is not trusted). */
export interface PageFacts {
  url: string;
  title: string;
  /** The site's own name when the page gives one (og:site_name), else empty: the pane falls back to the host. */
  siteName: string;
  /** meta author, article:author, or JSON-LD author/creator name; empty when the page says none. */
  author: string;
  /** The licence as the page writes it (a rel=license link's text or address, JSON-LD license); empty when none. */
  licenseText: string;
  /** A rel=license link's address or JSON-LD license URL, when there is one. */
  licenseUrl: string;
  /** robots / googlebot meta values and X-Robots-Tag header values, lower-cased. */
  robots: string[];
  /** A TDMRep reservation: the tdm-reservation meta or header is 1. */
  tdmReserved: boolean;
}

/** The licence kinds a page's licence maps to without guessing: only Creative Commons addresses or their exact names. */
export function licenseOf(facts: Pick<PageFacts, 'licenseText' | 'licenseUrl'>): PinLicense {
  const url = facts.licenseUrl.toLowerCase();
  const text = facts.licenseText.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/creativecommons\.org\/publicdomain\/zero\//.test(url) || /^cc0( 1\.0)?$/.test(text)) return 'cc0';
  const cc = /creativecommons\.org\/licenses\/([a-z-]+)\//.exec(url)?.[1] ?? /^cc[ -](by(?:[ -](?:sa|nc|nd))*)(?: \d\.\d)?$/.exec(text)?.[1]?.replace(/ /g, '-');
  if (cc === 'by') return 'ccby';
  if (cc === 'by-sa') return 'ccbysa';
  if (cc === 'by-nc') return 'ccbync';
  return 'unknown';
}

/** Why the pane says the page does not agree to AI use, or null: the page's own mark first, then the site's default. */
export type NoAiReason = 'page' | 'site' | null;

/** The marks LUDYN knows: noai / noimageai in robots meta or X-Robots-Tag, TDMRep. */
export function pageSaysNoAi(facts: Pick<PageFacts, 'robots' | 'tdmReserved'>): boolean {
  return facts.tdmReserved || facts.robots.some((value) => /(^|[\s,])(noai|noimageai)([\s,]|$)/.test(value));
}

/** Sites whose pages are treated as not agreeing to AI use by default (ArtStation, DeviantArt). */
const NO_AI_SITES = ['artstation.com', 'deviantart.com'];

export function siteSaysNoAi(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return NO_AI_SITES.some((site) => host === site || host.endsWith(`.${site}`));
}

export function noAiReason(facts: PageFacts): NoAiReason {
  return pageSaysNoAi(facts) ? 'page' : siteSaysNoAi(facts.url) ? 'site' : null;
}
