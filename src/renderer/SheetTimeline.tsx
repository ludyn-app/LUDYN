import { useState } from 'react';
import type { SheetTurn } from '../shared/api-types.ts';
import { getLocale, t } from './i18n.ts';
import { timelineOf, type TimelineEntry, type TimelineKind } from './sheet-timeline.ts';
import './sheet-timeline.css';

/** The dots' pictures where a single character would not be read (English). */
const ICON: Record<TimelineKind, string> = {
  brief: 'M2 3h10v7H6l-3 3v-3H2z',
  read: 'M2 3h4l1 1 1-1h4v8H8l-1 1-1-1H2z',
  change: 'M2 12l1-3 7-7 2 2-7 7z',
  run: 'M4 2l7 5-7 5z',
  ask: 'M7 2a3 3 0 0 1 2 5L8 8v1H6V7l2-2a1 1 0 1 0-2 0H4a3 3 0 0 1 3-3zM6 10h2v2H6z',
  report: 'M2 7l2-2 2 2 5-5 2 2-7 7z',
};

/** What one round did, in order. */
export function SheetTimeline({ turn }: { turn: SheetTurn }) {
  return (
    <ol className="timeline" data-testid="step-list">
      {timelineOf(turn).map((entry) => (
        <Entry key={entry.id} entry={entry} />
      ))}
    </ol>
  );
}

function Entry({ entry }: { entry: TimelineEntry }) {
  const [open, setOpen] = useState(false);
  const locale = getLocale();
  const plain = entry.kind === 'brief' || entry.kind === 'ask' || entry.kind === 'report';
  return (
    <li data-kind={entry.kind} data-failed={entry.failed === true} data-testid="timeline-entry">
      <span className="timeline__dot" aria-hidden="true">
        {locale === 'zh-TW' ? (
          t(`name.sheet.dot.${entry.kind}`)
        ) : (
          <svg viewBox="0 0 14 14" width="14" height="14">
            <path d={ICON[entry.kind]} fill="currentColor" />
          </svg>
        )}
      </span>
      <div className="timeline__what">
        {!entry.files && <strong>{t(entry.kind === 'brief' ? 'name.sheet.brief' : entry.kind === 'report' ? 'name.sheet.report' : `name.sheet.event.${entry.kind}`)} </strong>}
        {entry.files ? (
          <button type="button" className="timeline__fold" aria-expanded={open} data-testid="timeline-reads" onClick={() => setOpen(!open)}>
            {t('say.sheet.reads', { count: entry.files.length })}
          </button>
        ) : (
          <span className={plain ? 'timeline__words' : 'timeline__code'}>
            {entry.text}
            {entry.added !== undefined && ` +${entry.added} −${entry.removed}`}
          </span>
        )}
        {entry.failed && <span className="timeline__bad"> {t('name.sheet.failed')}</span>}
        {entry.waiting && <span className="timeline__bad"> {t('name.stamp.needs-you')}</span>}
        {entry.last && <small className="timeline__last">{entry.last}</small>}
        {entry.files && open && (
          <ul>
            {entry.files.map((file, index) => (
              <li key={index}>{file}</li>
            ))}
          </ul>
        )}
      </div>
      <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })}</time>
    </li>
  );
}
