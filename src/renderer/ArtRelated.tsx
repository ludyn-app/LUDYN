import { useEffect, useState } from 'react';
import type { ApiClient } from './api.ts';
import { getLocale, t } from './i18n.ts';
import './art-related.css';

type Info = { books: Array<{ boardName: string; version: number }>; members: Array<{ id: string; art: boolean; role: { zh: string; en: string } }> };

/**
 * The 美術相關 row of the three dialogs that open a quest: only when the project has a style book in effect. `value` is the
 * user's own tick; undefined follows the member's role, and the row says so. Once the user has ticked or unticked it,
 * changing the member does not change it back.
 */
export function ArtRelatedRow({ client, projectId, memberId, value, onChange }: { client: ApiClient; projectId: string; memberId: string; value: boolean | undefined; onChange(value: boolean): void }) {
  const [info, setInfo] = useState<Info | null>(null);
  useEffect(() => {
    let gone = false;
    client.styleBooksInEffect(projectId).then((read) => !gone && setInfo(read), () => {});
    return () => {
      gone = true;
    };
  }, [client, projectId]);
  if (!info || info.books.length === 0) return null;
  const member = info.members.find((one) => one.id === memberId);
  const role = member ? (getLocale() === 'zh-TW' ? member.role.zh : member.role.en) : '';
  return (
    <div className="artrel" data-testid="art-related">
      <label className="artrel__tick">
        <input type="checkbox" data-testid="art-related-tick" checked={value ?? member?.art ?? false} onChange={(event) => onChange(event.target.checked)} />
        <b>{t('name.quest.artRelated')}</b>
        {info.books.map((book) => (
          <span className="artrel__book" key={book.boardName} title={book.boardName}>
            {info.books.length > 1 ? book.boardName : t('name.sb.book')} {t('name.sb.version', { v: book.version })}
          </span>
        ))}
      </label>
      <p className="artrel__hint" data-testid="art-related-hint">
        {[...new Set(info.books.map((book) => t('say.quest.artRelated', { v: book.version })))].join(' ')}
        {value === undefined && role !== '' && <> {t('say.quest.artRelatedRole', { role })}</>}
      </p>
    </div>
  );
}
