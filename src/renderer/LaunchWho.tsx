import type { Member, ServiceMember } from '../shared/api-types.ts';
import { t } from './i18n.ts';

/** Who does what is started: a member, or their drawer; or a service member. */
export interface LaunchTo {
  memberId: string;
  /** Set instead of memberId: nothing starts by itself there, so there is no drawer and no art question either. */
  serviceId?: string;
  toDrawer: boolean;
}

/** The "who" row of both start dialogs (the workbench's and the design doc's). */
export function LaunchWho({ members, services, value, onChange }: { members: Member[]; services: ServiceMember[]; value: LaunchTo; onChange(value: LaunchTo): void }) {
  const service = services.find((one) => one.id === value.serviceId);
  const pick = (id: string) => onChange(services.some((one) => one.id === id) ? { memberId: '', serviceId: id, toDrawer: false } : { memberId: id, toDrawer: value.toDrawer });
  return (
    <>
      <div className="board__row">
        <select className="input" data-testid="launch-member" value={value.serviceId ?? value.memberId} onChange={(event) => pick(event.target.value)}>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
          {services.length > 0 && (
            <optgroup label={t('name.service.member')}>
              {services.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}（{one.role}）
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {!service && (
          <label>
            <input type="checkbox" data-testid="launch-drawer" checked={value.toDrawer} onChange={(event) => onChange({ ...value, toDrawer: event.target.checked })} /> {t('name.bench.toDrawer')}
          </label>
        )}
      </div>
      {service && (
        <p className="board__small" data-testid="launch-service-how">
          {t('say.service.assignHow', { name: service.name })}
        </p>
      )}
    </>
  );
}
