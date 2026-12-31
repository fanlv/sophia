import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthPrincipal } from '../../auth';
import { useConfirmation } from '../../contexts/Confirmation';

interface Permission { id: string; description: string }
interface Role { id: string; name: string; description: string; permissions: string[]; builtIn: boolean; version: number }
interface UserRoleRef { roleIds: string[] | null }
async function apiError(response: Response) { const raw = await response.text(); try { const body = JSON.parse(raw) as { msg?: string; error?: string }; return body.msg || body.error || raw; } catch { return raw; } }

export function RoleManagement() {
  const { t } = useTranslation();
  const confirm = useConfirmation();
  const principal = useAuthPrincipal();
  const canManage = principal?.permissions.includes('roles.manage') ?? false;
  const canReadUsers = principal?.permissions.includes('users.read') ?? false;
  const [roles, setRoles] = useState<Role[]>([]); const [permissions, setPermissions] = useState<Permission[]>([]); const [selectedID, setSelectedID] = useState('');
  const [users, setUsers] = useState<UserRoleRef[]>([]);
  const [name, setName] = useState(''); const [description, setDescription] = useState(''); const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]); const [message, setMessage] = useState('');
  const selected = useMemo(() => roles.find((role) => role.id === selectedID), [roles, selectedID]);
  const load = useCallback(async () => { try { const [rr, pr, ur] = await Promise.all([fetch('/api/v1/roles'), fetch('/api/v1/permissions'), canReadUsers ? fetch('/api/v1/users') : null]); if (!rr.ok) throw new Error(await apiError(rr)); if (!pr.ok) throw new Error(await apiError(pr)); setRoles(((await rr.json()) as { roles: Role[] }).roles); setPermissions(((await pr.json()) as { permissions: Permission[] }).permissions); if (ur) { if (!ur.ok) throw new Error(await apiError(ur)); setUsers(((await ur.json()) as { users: UserRoleRef[] }).users); } } catch (error) { setMessage(String(error)); } }, [canReadUsers]);
  useEffect(() => { void load(); }, [load]); useEffect(() => { if (selected) { setName(selected.name); setDescription(selected.description || ''); setSelectedPermissions(selected.permissions); } }, [selected]);
  const save = async () => { const endpoint = selected ? `/api/v1/roles/${selected.id}` : '/api/v1/roles'; const response = await fetch(endpoint, { method: selected ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(selected ? { version: selected.version } : {}), name, description, permissions: selectedPermissions }) }); if (!response.ok) { setMessage(await apiError(response)); return; } setSelectedID(''); setName(''); setDescription(''); setSelectedPermissions([]); await load(); };
  const affectedUsers = selected ? users.filter((user) => (user.roleIds || []).includes(selected.id)).length : 0;
  const copy = () => { if (!selected) return; setSelectedID(''); setName(t('settings.roleManagement.copyName', { name: selected.name })); setDescription(selected.description); setSelectedPermissions([...selected.permissions]); };
  const remove = async () => {
    if (!selected || !(await confirm({
      title: t('settings.confirmDeleteRole', { name: selected.name }),
      message: t('settings.roleUsage', { count: affectedUsers }),
      confirmLabel: t('common.delete'),
      destructive: true,
    }))) return;
    const response = await fetch(`/api/v1/roles/${selected.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: selected.version }),
    });
    if (!response.ok) { setMessage(await apiError(response)); return; }
    setSelectedID('');
    await load();
  };
  const clearForm = () => {
    setSelectedID('');
    setName('');
    setDescription('');
    setSelectedPermissions([]);
  };

  return (
    <div className="auth-admin">
      <section className="settings-section">
        <h3 className="settings-section-title">{t('settings.roleManagement.title')}</h3>
        {message && <pre className="auth-admin-message" role="alert">{message}</pre>}
        <div className="auth-admin-list">
          {roles.map(role => {
            const count = users.filter(user => (user.roleIds || []).includes(role.id)).length;
            return (
              <button type="button" key={role.id} data-role-id={role.id} className={selectedID === role.id ? 'active' : ''} onClick={() => setSelectedID(role.id)}>
                <strong>{role.name}</strong>
                <span>
                  {t(role.builtIn ? 'settings.roleManagement.builtIn' : 'settings.roleManagement.custom')}
                  {' · '}{t('settings.roleManagement.permissionCount', { count: role.permissions.length })}
                  {canReadUsers && (' · ' + t('settings.roleManagement.userCount', { count }))}
                </span>
              </button>
            );
          })}
        </div>
        {canManage && (
          <button type="button" className="settings-btn settings-btn-secondary" data-testid="role-new-button" onClick={clearForm}>
            {t('settings.roleManagement.new')}
          </button>
        )}
      </section>
      {(selected || canManage) && (
        <section className="settings-section">
          <h3 className="settings-section-title">
            {selected ? t(canManage && !selected.builtIn ? 'settings.roleManagement.edit' : 'settings.roleManagement.details', {
              name: selected.name,
            }) : t('settings.roleManagement.create')}
          </h3>
          <div className="settings-form-group">
            <label className="settings-label" htmlFor="role-management-name">{t('settings.roleManagement.name')}</label>
            <input id="role-management-name" className="settings-input" data-testid="role-name-input" value={name}
              disabled={!canManage || selected?.builtIn} onChange={event => setName(event.target.value)} />
          </div>
          <div className="settings-form-group">
            <label className="settings-label" htmlFor="role-management-description">{t('settings.roleManagement.description')}</label>
            <input id="role-management-description" className="settings-input" data-testid="role-description-input" value={description}
              disabled={!canManage || selected?.builtIn} onChange={event => setDescription(event.target.value)} />
          </div>
          <div className="auth-admin-permissions">
            {permissions.filter(permission => permission.id !== 'chat.use' || selected?.id === 'chat-only').map(permission => (
              <label key={permission.id}>
                <input type="checkbox" data-permission-id={permission.id} disabled={!canManage || selected?.builtIn}
                  checked={selectedPermissions.includes(permission.id)}
                  onChange={event => setSelectedPermissions(current => event.target.checked
                    ? [...current, permission.id]
                    : current.filter(id => id !== permission.id))} />
                <span><strong>{permission.id}</strong><small>{permission.description}</small></span>
              </label>
            ))}
          </div>
          {canManage && (
            <div className="settings-btn-group">
              {selected && selected.id !== 'chat-only' && <button type="button" className="settings-btn settings-btn-secondary" onClick={copy}>{t('settings.roleManagement.copy')}</button>}
              {!selected?.builtIn && (
                <button type="button" className="settings-btn settings-btn-primary" data-testid="role-save-button" disabled={!name} onClick={() => void save()}>
                  {t('common.save')}
                </button>
              )}
              {selected && !selected.builtIn && <button type="button" className="settings-btn settings-btn-danger" onClick={() => void remove()}>{t('common.delete')}</button>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
