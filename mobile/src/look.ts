// LUDYN's look on the phone: the desktop's tokens (src/renderer/tokens.css) by the same names,
// and the design's frames. Light only.
export const color = {
  petrol: '#183b3e',
  ivory: '#fbf6ec',
  ink: '#0d0c0b',
  page: '#f0ede3',
  surface: '#fbf6ec',
  gold: '#f2c879',
  vermilion: '#ee5638',
  coral: '#f4886c',
  edge: '#80918e',
  muted: '#516a6a',
  /** --working-soft: ivory with 10% petrol; a turned-off button's fill (--muted on it reads 4.51:1). */
  workingSoft: '#e4e3db',
  /** --alert-soft, --alert-text: what went wrong (a wrong pairing code), text in vermilion that still reads 4.5:1. */
  alertSoft: '#f9e0d3',
  alertText: '#af412b',
  /** --mint: done (paired). */
  mint: '#6fb7ab',
  /** 45% mint in ivory: the stamp 「到電腦了」. */
  mintSoft: '#bcdacf',
  /** --warm-soft, --warm-text: the stamp 「還在手機裡」 (warm-text reads 4.5:1 on warm-soft). */
  warmSoft: '#f7e4be',
  warmText: '#79643f',
} as const;

/** The interface font, bundled in the APK; its weights are 500, 700 and 900. */
export const ui = 'LUDYNUI';
/** For codes (pairing, check code). */
export const mono = 'LUDYNMono';

/** --ctl: a 2.5px ink frame with a 3px solid shadow; no rounded corners. */
export const frame = { borderWidth: 2.5, borderColor: color.ink, borderRadius: 0, boxShadow: `3px 3px 0px ${color.ink}` } as const;

/** .btn.pri: the vermilion-to-coral button. */
export const primaryFill = `linear-gradient(100deg, ${color.vermilion}, ${color.coral})`;

/** Every touch target is at least this tall and wide. */
export const TOUCH = 48;
