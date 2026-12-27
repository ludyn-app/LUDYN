import type { QuotaNotice } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { deskWaits, useEngineNow } from './EnginePanel.tsx';
import { signInPapers, useOwnSignIn } from './OwnSignIn.tsx';
import { usePlayDeskLines } from './PlayDeskLines.tsx';
import { lineupOf } from './Lineup.tsx';
import { useOwnToolFaults } from './OwnToolsPanel.tsx';
import { proofDeskCount, useProofDesk } from './ProofTicket.tsx';
import type { TeamData } from './team.ts';
import { updateLines, useUpdate } from './UpdateLine.tsx';
import { useEstimateGaps } from './LessonsFromWork.tsx';
import { usePhoneLeft } from './PhoneLeftLines.tsx';
import { deskWithout, useWaitingSlips } from './waiting-count.ts';

/**
 * How many things are on My Desk: the desk items, the knowledge lines (a scrap set aside woke up, lessons to look at,
 * q), the waiting tray (slips, and a member asking in the terminal without a slip, one member never counted twice), the
 * update line, own tools that fail, and proof tickets. Since the crew frame the count is on the rail, where My Desk now
 * is. The estimate gaps count too, and a phone that cancelled its pairing (docs/api/phone.md §3 leave); the 已記成心得 lines
 * are receipts and count nowhere. Since the final version the rail and the desk itself read one and the same list: what
 * the desk draws is what is counted, with the play window's lines, the quota notices, what the engine waits for and the
 * notes left long. The reports (the last time away, the last YOLO) are receipts too, marked `data-receipt` on the desk.
 */
export function useDeskPile(client: ApiClient, data: LiveData, team: TeamData, quotaNotices: QuotaNotice[]) {
  const groups = lineupOf(data);
  const slips = useWaitingSlips(client, data);
  const asking = slips.count + groups.flatMap((group) => group.members).filter((member) => member.now.question !== null && !slips.asking.has(member.id)).length;
  const items = deskWithout(team.desk, slips.asking);
  const stale = team.notes.filter((note) => note.questId === null && note.stale);
  const update = useUpdate(client, data);
  const faults = useOwnToolFaults(client, data);
  const proofs = useProofDesk(client, data);
  const playLines = usePlayDeskLines(client, data);
  const engineNow = useEngineNow(client, data);
  const gaps = useEstimateGaps(client, data);
  const phonesLeft = usePhoneLeft(client, data);
  const ownSignIn = useOwnSignIn(client, data);
  // The notes left long are one line together.
  const count = asking + items.length + signInPapers(ownSignIn) + (stale.length > 0 ? 1 : 0) + team.woke.length + team.shelfLines.length + updateLines(update) + faults.length + proofDeskCount(proofs) + playLines.length + deskWaits(engineNow).length + quotaNotices.length + gaps.length + phonesLeft.length;
  return { items, stale, update, faults, proofs, playLines, engineNow, gaps, phonesLeft, ownSignIn, count };
}
