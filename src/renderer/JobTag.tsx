import type { Role } from '../shared/api-types.ts';
import { getLocale } from './i18n.ts';
import './job-tag.css';

/** What a member does, as words; '' for the blank role, which says nothing until the user writes one. */
export const jobOf = (role: Role | undefined): string => (role === undefined || role.id === 'custom' ? '' : role.title);

/** A member's job, a small tag at the lower right of the name. Readers hear "name, job". */
export function JobTag({ role }: { role: Role | undefined }) {
  const job = jobOf(role);
  if (job === '') return null;
  return (
    <span className="jobtag" data-testid="job-tag" data-long={job.length > (getLocale() === 'en' ? 12 : 3)}>
      <span className="member__said">{getLocale() === 'zh-TW' ? '，' : ', '}</span>
      {job}
    </span>
  );
}
