import { useState, type ChangeEvent, type FormEvent } from 'react';
import type { Role } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { ask } from './Ask.tsx';
import { avatarUrl, BUILTIN_AVATAR_KEYS, Dialog, failureText } from './ui.tsx';
import { headAttrs } from './heads.tsx';
import { RoleYours } from './RoleYours.tsx';

interface Props {
  client: ApiClient;
  roles: Role[];
  onClose(): void;
}

const AVATAR_SIZE = 128;

/** Shrinks a picked image to a small square so it can be stored with the role. */
async function toAvatar(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = AVATAR_SIZE;
  const side = Math.min(bitmap.width, bitmap.height);
  canvas
    .getContext('2d')!
    .drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  return canvas.toDataURL('image/webp', 0.85);
}

const blank = { title: '', specialty: '', instructions: '', avatar: 'custom' };

/** The user's own roles (name, portrait, instructions). */
export function RoleDialog({ client, roles, onClose }: Props) {
  // Unlisted ones belong to a member who was adjusted on the cast screen; they are not presets to manage here.
  const custom = roles.filter((role) => role.kind === 'custom' && role.listed);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState(blank);
  const [error, setError] = useState<string | null>(null);

  const edit = (role: Role | null) => {
    setEditingId(role?.id ?? null);
    setDraft(role ? { title: role.title, specialty: role.specialty, instructions: role.instructions, avatar: role.avatar } : blank);
    setError(null);
  };

  const run = async (action: () => Promise<unknown>) => {
    try {
      setError(null);
      await action();
      return true;
    } catch (failure) {
      setError(failureText(failure));
      return false;
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await run(() => (editingId ? client.updateRole(editingId, draft) : client.createRole(draft)));
    if (saved) edit(null);
  };

  const pickImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await run(async () => setDraft({ ...draft, avatar: await toAvatar(file) }));
  };

  const remove = async (role: Role) => {
    if (await ask(t('ask.role.remove', { name: role.title }), { yes: t('do.delete'), danger: true })) {
      void run(() => client.removeRole(role.id));
      if (editingId === role.id) edit(null);
    }
  };

  return (
    <Dialog title={t('name.role.custom')} onClose={onClose} testId="role-dialog">
      {custom.length > 0 && (
        <ul className="rolelist" data-testid="custom-roles">
          {custom.map((role) => (
            <li key={role.id} data-testid="custom-role">
              <img className="avatar" src={avatarUrl(role.avatar)} alt="" {...headAttrs(avatarUrl(role.avatar))} />
              <span className="rolelist__name">
                {role.title}
                <RoleYours role={role} roles={roles} />
              </span>
              <button className="button" onClick={() => edit(role)}>
                {t('do.edit')}
              </button>
              <button className="button button--danger" onClick={() => remove(role)}>
                {t('do.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="form" onSubmit={(event) => void submit(event)}>
        <h3 className="form__heading">{editingId ? t('name.role.edit') : t('name.role.new')}</h3>

        <label className="form__field">
          <span>{t('name.role.name')}</span>
          <input
            className="input"
            data-testid="role-title"
            value={draft.title}
            maxLength={60}
            required
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
        </label>

        <label className="form__field">
          <span>
            {t('name.role.specialty')} <small>{t('say.optional')}</small>
          </span>
          <input
            className="input"
            data-testid="role-specialty"
            value={draft.specialty}
            maxLength={200}
            onChange={(event) => setDraft({ ...draft, specialty: event.target.value })}
          />
        </label>

        <label className="form__field">
          <span>{t('name.role.instructions')}</span>
          <textarea
            className="input"
            data-testid="role-instructions"
            rows={5}
            value={draft.instructions}
            placeholder={t('say.role.instructionsPlaceholder')}
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </label>

        <fieldset className="form__group">
          <legend>{t('name.role.portrait')}</legend>
          <div className="avatars">
            <img className="avatar avatar--large" src={avatarUrl(draft.avatar)} alt="" data-testid="role-avatar-preview" {...headAttrs(avatarUrl(draft.avatar))} />
            {BUILTIN_AVATAR_KEYS.map((key) => (
              <button
                type="button"
                key={key}
                className="avatars__option"
                data-selected={draft.avatar === key}
                data-testid={`avatar-${key}`}
                onClick={() => setDraft({ ...draft, avatar: key })}
              >
                <img className="avatar" src={avatarUrl(key)} alt={key} {...headAttrs(avatarUrl(key))} />
              </button>
            ))}
            <label className="button">
              {t('do.role.pickImage')}
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden data-testid="role-avatar-file" onChange={(event) => void pickImage(event)} />
            </label>
          </div>
        </fieldset>

        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          {editingId && (
            <button className="button" type="button" onClick={() => edit(null)}>
              {t('do.role.newInstead')}
            </button>
          )}
          <button className="button" type="button" onClick={onClose}>
            {t('do.close')}
          </button>
          <button className="button button--primary" type="submit" data-testid="role-save">
            {editingId ? t('do.save') : t('do.role.create')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
