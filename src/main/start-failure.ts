// What the user reads when LUDYN could not start. No window is open yet, so the words are here and not in the language
// files; the language is the system's, as for the other boxes main shows by itself.

/** The start ended because the copy before an upgrade could not be made. */
export interface CopyFailed {
  /** Where the copy would have gone (beside the database). */
  folder: string;
  /** What the system said. */
  reason: string;
}

export class StartFailure extends Error {
  readonly copyFailed: CopyFailed | null;

  constructor(message: string, copyFailed: CopyFailed | null = null) {
    super(message);
    this.name = 'StartFailure';
    this.copyFailed = copyFailed;
  }
}

/** Not "nothing was upgraded": the copy that failed may be the one before a later step, with earlier steps done. */
export function startFailureWords(error: unknown, language: 'zh-TW' | 'en'): string {
  const copy = error instanceof StartFailure ? error.copyFailed : null;
  if (!copy) return `The local service could not start.\n\n${error instanceof Error ? error.message : String(error)}`;
  return language === 'zh-TW'
    ? `LUDYN 升級你的資料前會先備份。這次備份沒有存成，所以沒有繼續升級。你的資料都還在。\n\n請確認這個資料夾所在的磁碟還有空間、可以寫入，再開一次 LUDYN：\n${copy.folder}\n\n原因：${copy.reason}`
    : `LUDYN makes a copy before it upgrades your data. The copy could not be saved, so the upgrade did not go on. Your data is still there.\n\nCheck that the disk with this folder has space and can be written to, then open LUDYN again:\n${copy.folder}\n\nReason: ${copy.reason}`;
}
