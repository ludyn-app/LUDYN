import { useEffect, useState } from 'react';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { lineupOf } from './Lineup.tsx';
import type { TeamData } from './team.ts';
import { Dialog } from './ui.tsx';

/** What each tool is called with when its button is pressed without changing anything. */
const EXAMPLES: Record<string, (questId: string) => Record<string, unknown>> = {
  quest_open: () => ({ title: 'Test quest' }),
  whats_in_my_hands: () => ({}),
  quest_read: (questId) => ({ quest_id: questId }),
  team_list: () => ({}),
  hand_over: (questId) => ({ quest_id: questId, to: '', kind: 'pass', note: 'Handed over from the test panel.' }),
  split_up: (questId) => ({ quest_id: questId, parts: [{ to: '', title: 'Part', note: 'A part from the test panel.' }] }),
  drawer_drop: () => ({ text: 'A note from the test panel.' }),
  team_notice: () => ({ paths: ['Docs'], intent: 'Notice from the test panel' }),
  team_propose: () => ({ kind: 'rule', title: 'Rule from the test panel', text: 'Proposed by the test member.' }),
  team_commission_draft: () => ({ to: '', title: 'Commission from the test panel', text: 'Drafted by the test member.' }),
  team_shift_note_draft: () => ({ done: 'Drafted by the test member.', stuck: '', back: '', items: [{ status: 'Half done', branch: 'main', commit: '', mark: 'ask-me' }] }),
};

/**
 * The development entry the design asks for: any member can be made the "test member": no AI
 * runs; each tool has a button that calls it as that member, through the same code a member's
 * CLI reaches. Opened with Ctrl+Shift+F12.
 */
export function DevPanel({ client, data, team, onClose }: { client: ApiClient; data: LiveData; team: TeamData; onClose(): void }) {
  const members = lineupOf(data).flatMap(({ project, members: list }) => list.map((member) => ({ member, project })));
  const [memberId, setMemberId] = useState(members[0]?.member.id ?? '');
  const [tools, setTools] = useState<string[]>([]);
  const [tool, setTool] = useState('whats_in_my_hands');
  const [args, setArgs] = useState('{}');
  const [result, setResult] = useState('');
  const [teamProject, setTeamProject] = useState(data.projects[0]?.id ?? '');
  const teamTest = (route: string, body: Record<string, unknown>) =>
    void client.teamAction(teamProject, route, body).then(
      (board) => setResult(JSON.stringify({ clockOffsetMs: board.clockOffsetMs, entries: board.entries.length }, null, 2)),
      (error) => setResult(String(error)),
    );

  useEffect(() => void client.listTools().then(setTools).catch(() => {}), [client]);
  const held = team.quests.find((quest) => quest.holderMemberId === memberId && quest.acceptedAt === null);

  const choose = (name: string) => {
    setTool(name);
    setArgs(JSON.stringify((EXAMPLES[name] ?? (() => ({})))(held?.id ?? ''), null, 2));
  };

  const call = async () => {
    try {
      const outcome = await client.callTool(memberId, tool, JSON.parse(args) as Record<string, unknown>);
      setResult(JSON.stringify(outcome, null, 2));
    } catch (error) {
      setResult(String(error));
    }
  };

  return (
    <Dialog title={t('name.dev.panel')} onClose={onClose} testId="dev-panel">
      <div className="form">
        <label className="form__field">
          <span>{t('name.dev.member')}</span>
          <select className="input" data-testid="dev-member" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
            {members.map(({ member, project }) => (
              <option key={member.id} value={member.id}>
                {project.name} / {member.name}
              </option>
            ))}
          </select>
        </label>
        <div className="dev__tools" data-testid="dev-tools">
          {tools.map((name) => (
            <button key={name} className="button" data-testid={`dev-tool-${name}`} aria-pressed={name === tool} onClick={() => choose(name)}>
              {name}
            </button>
          ))}
        </div>
        <label className="form__field">
          <span>{tool}</span>
          <textarea className="input dev__args" data-testid="dev-args" rows={7} spellCheck={false} value={args} onChange={(event) => setArgs(event.target.value)} />
        </label>
        <div className="form__actions">
          <button className="button button--primary" data-testid="dev-call" disabled={memberId === ''} onClick={() => void call()}>
            {t('do.dev.call')}
          </button>
        </div>
        {/* The human team's test buttons. */}
        <div className="form__field" data-testid="dev-team">
          <span>{t('name.dev.team')}</span>
          <select className="input" data-testid="dev-team-project" value={teamProject} onChange={(event) => setTeamProject(event.target.value)}>
            {data.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <span className="dev__tools">
            <button className="button" data-testid="dev-team-forward" disabled={teamProject === ''} onClick={() => teamTest('dev/clock', { offsetMs: 25 * 3_600_000 })}>
              {t('do.dev.fastForward')}
            </button>
            <button className="button" data-testid="dev-team-clock-back" disabled={teamProject === ''} onClick={() => teamTest('dev/clock', { offsetMs: 0 })}>
              {t('do.dev.clockBack')}
            </button>
            <button className="button" data-testid="dev-team-generate" disabled={teamProject === ''} onClick={() => teamTest('dev/generate', { count: 200 })}>
              {t('do.dev.generate')}
            </button>
          </span>
        </div>
        <pre className="about__text" data-testid="dev-result">
          {result}
        </pre>
      </div>
    </Dialog>
  );
}
