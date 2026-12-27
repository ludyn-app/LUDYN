import type { HandoverPicture } from '../shared/api-types.ts';
import { listedFiles } from './handover-pictures.ts';
import { t } from './i18n.ts';

/** The files that came with a turn-in or a hand-over: their paths, and LUDYN's own pictures by name (path on hover). */
export function HandedFiles({ files, pictures, className }: { files: string[]; pictures: HandoverPicture[]; className: string }) {
  if (files.length === 0) return null;
  return (
    <ul className={className} data-testid="handed-files">
      {listedFiles(files, pictures).map(({ file, shot }) => (
        <li key={file}>{shot === null ? <code>{file}</code> : <span title={file}>{t('name.enginePicture.numbered', { n: shot })}</span>}</li>
      ))}
    </ul>
  );
}
