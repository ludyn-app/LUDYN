import { useState, type ComponentProps } from 'react';
import { useFillWindow } from './fill-window.ts';
import './fill-window.css';
import './meaning-map.css';
import { t } from './i18n.ts';
import { LessonMapPanel } from './LessonMapPanel.tsx';
import { LessonMeaningMap } from './LessonMeaningMap.tsx';
import { MEANING_SEARCH } from './meaning.ts';

/** The lesson map's two ways: the topic islands as before, or every lesson by meaning. */
export function LessonMaps(props: ComponentProps<typeof LessonMapPanel>) {
  // A proposal to fold is drawn on the islands.
  const [way, setWay] = useState<'islands' | 'meaning'>('islands');
  const [fill, setFill] = useFillWindow();
  const ways = MEANING_SEARCH && (
    <span className="meaning__ways" role="group" aria-label={t('name.lessonMap')}>
      <button type="button" className="button" aria-pressed={way === 'islands'} data-testid="lesson-map-islands" onClick={() => setWay('islands')}>
        {t('name.meaning.islands')}
      </button>
      <button type="button" className="button" aria-pressed={way === 'meaning'} data-testid="lesson-map-meaning" onClick={() => setWay('meaning')}>
        {t('name.meaning.way')}
      </button>
    </span>
  );
  const fillButton = <FillButton on={fill} set={setFill} />;
  if (way === 'meaning') {
    return (
      <LessonMeaningMap
        client={props.client}
        data={props.data}
        project={props.project}
        tools={{ before: ways, after: fillButton }}
        fill={fill}
        onUnfill={() => setFill(false)}
        onOpenLesson={props.onOpenLesson}
        onIslands={() => setWay('islands')}
        basket={props.basket}
        onBasket={props.onBasket}
        onAsk={props.onAsk}
      />
    );
  }
  return (
    <div className="lessonmaps" onKeyDown={(event) => event.key === 'Escape' && fill && !event.defaultPrevented && setFill(false)}>
      <LessonMapPanel {...props} tools={{ before: ways, after: fillButton }} />
    </div>
  );
}

export function FillButton({ on, set }: { on: boolean; set(on: boolean): void }) {
  return (
    <button type="button" className="button fillbutton" data-testid="fill-window" aria-pressed={on} onClick={() => set(!on)}>
      {on ? t('do.fill.back') : t('do.fill.window')}
    </button>
  );
}
