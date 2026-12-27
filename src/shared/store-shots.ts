// The screenshot rule of the store checklist (Steam: at least 5, 1920x1080 minimum, 16:9; at least 4 marked suitable
// for all ages: https://partner.steamgames.com/doc/store/assets/standard, read 2026-12-06). Shared: core counts, the
// window says what each picture lacks. Nothing is ever cropped.

export const SHOTS_NEEDED = 5;
export const ALL_AGES_NEEDED = 4;
export const MIN_WIDTH = 1920;
export const MIN_HEIGHT = 1080;

/** What a picture lacks for Steam, or null when usable: too small first, else not 16:9. */
export function shotProblem(width: number, height: number): 'small' | 'ratio' | null {
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return 'small';
  // 16:9 exactly in whole pixels (1920x1080, 2560x1440, 3840x2160 ...): width x 9 = height x 16.
  if (width * 9 !== height * 16) return 'ratio';
  return null;
}
