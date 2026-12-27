import { useEffect, useRef, useState } from 'react';
import type { Member } from '../../shared/api-types.ts';
import { t } from '../i18n.ts';
import { motionOff } from '../motion.ts';
import { DESKS, seats } from '../office-model.ts';
import { lightOf, useOfficeLook } from '../office/office-look.ts';
import type { mountOffice } from '../office/office-scene.ts';
import { calm, inTurn } from '../office/warm.ts';
import { officeMembers } from '../OfficeView.tsx';

// The glass wall behind My Desk: the office itself, seen from above, with up to four members at what they are doing
// now: those at work first, then those who wait. It is looked at, not operated. Its light and effects are the ones
// chosen with the office's gear; it is always drawn fine, for the members are small here.

type Scene = ReturnType<typeof mountOffice>;

/**
 * Built once and kept for the next time the desk is opened: building it at every opening held the page up for about a
 * second. Taken out of the page it draws nothing.
 */
interface Kept {
  room: HTMLElement;
  scene: Scene;
  still: boolean;
  /** When there is something to see. */
  up: Promise<void>;
}
let kept: Kept | null = null;

export function DeskGlass({ members, now }: { members: Member[]; now: number }) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const [ready, setReady] = useState(false);
  const [look] = useOfficeLook();
  const light = lightOf(look.time, new Date(now));

  useEffect(() => {
    let gone = false;
    const still = motionOff();
    const put = (one: Kept) => {
      host.current!.append(one.room);
      scene.current = one.scene;
      show();
      void one.up.then(() => !gone && setReady(true));
    };
    // The motion setting is read as the room is built.
    if (kept && kept.still !== still) {
      kept.scene.dispose();
      kept = null;
    }
    if (kept) put(kept);
    else {
      // The papers first, then the desk (DeskStage.tsx), then the room behind it.
      void calm().then(() =>
        inTurn(async () => {
          const { mountOffice } = await import('../office/office-scene.ts');
          await calm();
          if (gone || !host.current || kept) return;
          const room = document.createElement('div');
          room.className = 'deskglass__room';
          host.current.append(room);
          let up = () => {};
          kept = { room, still, up: new Promise((done) => (up = done)), scene: mountOffice(room, { still, glass: { metres: 3 }, onReady: () => up(), onError: () => (kept = null) }) };
          put(kept);
        }),
      ); // without it the wall stays plain
    }
    return () => {
      gone = true;
      scene.current = null;
      kept?.room.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Those at work are never left out for those who wait: the room has four desks.
  const crew = officeMembers(members);
  const working = crew.filter((one) => one.situation === 'working').slice(0, DESKS);
  const sitting = [...working, ...seats(crew.filter((one) => one.situation !== 'working'), DESKS - working.length)];
  const key = JSON.stringify(sitting);
  const show = () => {
    scene.current?.setLook({ ...look, draw: 'smooth' }, light);
    scene.current?.setData({ seats: sitting, quest: { working: 0, needsYou: 0, toAccept: 0, away: 0, acceptedToday: 0 }, members: { total: 0, lines: [], more: 0 }, usage: [] });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(show, [key, look, light]);

  return (
    <div className="deskglass" data-ready={ready} data-testid="desk-glass" role="img" aria-label={t('name.deskpage.glass', { names: sitting.flatMap((one) => (one ? [one.name] : [])).join('、') })}>
      <div className="deskglass__room" ref={host} inert />
      <span className="deskglass__shine" />
      <span className="deskglass__frame">
        <i />
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}
