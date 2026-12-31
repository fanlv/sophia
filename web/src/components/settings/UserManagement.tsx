import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../auth';
import { useAuthPrincipal } from '../../auth';
import { useConfirmation } from '../../contexts/Confirmation';
import { fetchAgentList } from '../../api/agents';
import { requestJSON } from '../../api/requestJSON';
import type { AgentSummary } from '../../types';

interface Role { id: string; name: string; builtIn: boolean }
interface LegacyJob { id: string; title: string; updatedAt: number }
async function apiError(response: Response) { const raw = await response.text(); try { const body = JSON.parse(raw) as { msg?: string; error?: string }; return body.msg || body.error || raw; } catch { return raw; } }

export function UserManagement() {
  const { t } = useTranslation();
  const confirm = useConfirmation();
  const principal = useAuthPrincipal();
  const canManage = principal?.permissions.includes('users.manage') ?? false;
  const canReadRoles = principal?.permissions.includes('roles.read') ?? false;
  const canAssignLegacy = principal?.permissions.includes('system.manage') ?? false;
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selectedID, setSelectedID] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleIDs, setRoleIDs] = useState<string[]>(['member']);
  const [chatAgentIDs, setChatAgentIDs] = useState<string[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [legacyJobs, setLegacyJobs] = useState<LegacyJob[]>([]);
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState(false);
  const selected = useMemo(() => users.find((user) => user.id === selectedID), [selectedID, users]);
  const selectedCanChange = canManage && selected?.status !== 'deleted';
  const fieldsDisabled = deleting || !selectedCanChange;

  const load = useCallback(async () => {
    setMessage('');
    try {
      const [usersResponse, rolesResponse] = await Promise.all([fetch('/api/v1/users'), canReadRoles ? fetch('/api/v1/roles') : null]);
      if (!usersResponse.ok) throw new Error(await apiError(usersResponse));
      setUsers(((await usersResponse.json()) as { users: AuthUser[] }).users);
      if (rolesResponse) {
        if (!rolesResponse.ok) throw new Error(await apiError(rolesResponse));
        setRoles(((await rolesResponse.json()) as { roles: Role[] }).roles);
      }
    } catch (error) { setMessage(String(error)); }
  }, [canReadRoles]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (selected) {
      setUsername(selected.username);
      setDisplayName(selected.displayName);
      setRoleIDs(selected.roleIds);
      setChatAgentIDs(selected.chatAgentIds ?? []);
    }
  }, [selected]);
  useEffect(() => {
    if (!canManage || !roleIDs.includes('chat-only')) return;
    const controller = new AbortController();
    void fetchAgentList(controller.signal).then(setAgents).catch((error) => {
      if (!controller.signal.aborted) setMessage(String(error));
    });
    return () => controller.abort();
  }, [canManage, roleIDs]);
  useEffect(() => {
    if (!canAssignLegacy) return;
    const controller = new AbortController();
    void requestJSON<{ jobs: LegacyJob[] }>('/api/v1/job/legacy', { signal: controller.signal })
      .then(({ jobs }) => setLegacyJobs(jobs)).catch((error) => {
        if (!controller.signal.aborted) setMessage(String(error));
      });
    return () => controller.abort();
  }, [canAssignLegacy]);

  const clearForm = () => {
    setSelectedID('');
    setUsername('');
    setDisplayName('');
    setPassword('');
    setRoleIDs(['member']);
    setChatAgentIDs([]);
  };

  const create = async () => {
    const response = await fetch('/api/v1/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, displayName, password, roleIds: roleIDs, chatAgentIds: chatAgentIDs }) });
    if (!response.ok) { setMessage(await apiError(response)); return; }
    clearForm();
    await load();
  };
  const update = async (status?: string) => {
    if (!selected) return;
    const response = await fetch(`/api/v1/users/${selected.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: selected.version, username, displayName, roleIds: roleIDs, chatAgentIds: chatAgentIDs, ...(status ? { status } : {}) }) });
    if (!response.ok) { setMessage(await apiError(response)); return; }
    await load();
  };

  async function assignLegacy(jobs: LegacyJob[]) {
    const job = jobs[0];
    const count = jobs.length;
    if (!job) return;
    if (!selected || selected.status !== 'active' || !(await confirm({
      title: t('chatOnly.assignLegacyTitle'),
      message: count === 1
        ? t('chatOnly.assignLegacyMessage', { title: job.title, name: selected.displayName })
        : t('chatOnly.assignAllLegacyMessage', { count, name: selected.displayName }),
      confirmLabel: t('chatOnly.assignLegacy', { name: selected.displayName }),
    }))) return;
    try {
      const jobIds = jobs.map((item) => item.id);
      await requestJSON('/api/v1/job/legacy/claim', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerId: selected.id, jobIds }),
      });
      const assigned = new Set(jobIds);
      setLegacyJobs((current) => current.filter((item) => !assigned.has(item.id)));
    } catch (error) {
      setMessage(String(error));
    }
  }
  const remove = async () => {
    if (!selected || deleting || !(await confirm({
      title: t('settings.confirmDeleteUser', { name: selected.username }),
      message: t('settings.confirmDeleteUserMessage'),
      confirmLabel: t('settings.permanentlyDeleteUser'),
      destructive: true,
    }))) return;
    setDeleting(true);
    setMessage('');
    try {
      const response = await fetch(`/api/v1/users/${selected.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: selected.version }),
      });
      if (!response.ok) {
        const error = await apiError(response);
        await load();
        setMessage(error);
        return;
      }
      setUsers((current) => current.filter((user) => user.id !== selected.id));
      clearForm();
      await load();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setDeleting(false);
    }
  };
  const resetPassword = async () => {
    if (!selected || !password) return;
    setMessage('');
    try {
      const response = await fetch(`/api/v1/users/${selected.id}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: selected.version, password }),
      });
      if (!response.ok) { setMessage(await apiError(response)); return; }
      setPassword('');
      await load();
      setMessage(current => current || t('settings.userManagement.passwordReset'));
    } catch (error) {
      setMessage(String(error));
    }
  };

  return (
    <div className="auth-admin">
      <section className="settings-section">
        <h3 className="settings-section-title">{t('settings.userManagement.title')}</h3>
        <p className="settings-section-desc">{t('settings.userManagement.description')}</p>
        {message && <pre className="auth-admin-message" role="status">{message}</pre>}
        <div className="auth-admin-list">
          {users.map((user) => (
            <button key={user.id} className={selectedID === user.id ? 'active' : ''}
              disabled={deleting} onClick={() => { setSelectedID(user.id); setPassword(''); }}>
              <strong>{user.displayName}</strong>
              <span>{user.username} · {t('settings.userManagement.status.' + user.status, { defaultValue: user.status })}{user.roleIds.length > 0 && ` · ${user.roleIds.join(', ')}`}</span>
            </button>
          ))}
        </div>
      </section>
      {(selected || canManage) && (
        <section className="settings-section">
          <h3 className="settings-section-title">{selected ? t(selectedCanChange ? 'settings.userManagement.edit' : 'settings.userManagement.details', {
              name: selected.username,
            }) : t('settings.userManagement.create')}</h3>
          <div className="settings-form-group">
            <label className="settings-label" htmlFor="user-management-username">{t('auth.username')}</label>
            <input id="user-management-username" className="settings-input" data-testid="user-username-input" disabled={fieldsDisabled}
              value={username} onChange={(event) => setUsername(event.target.value)} />
          </div>
          <div className="settings-form-group">
            <label className="settings-label" htmlFor="user-management-display-name">{t('settings.account.displayName')}</label>
            <input id="user-management-display-name" className="settings-input" data-testid="user-display-name-input" disabled={fieldsDisabled}
              value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          </div>
          <div className="settings-form-group">
            <label className="settings-label" htmlFor="user-management-password">
              {t(selected ? 'settings.userManagement.newTemporaryPassword' : 'settings.userManagement.temporaryPassword')}
            </label>
            <input id="user-management-password" type="password" autoComplete="new-password" className="settings-input" data-testid="user-password-input" disabled={fieldsDisabled}
              value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          <div className="settings-form-group">
            <span id="user-management-roles" className="settings-label">{t('settings.userManagement.roles')}</span>
            <div className="auth-admin-checks" role="group" aria-labelledby="user-management-roles">
              {roles.map((role) => (
                <label key={role.id}>
                  <input type="checkbox" data-role-id={role.id} disabled={fieldsDisabled} checked={roleIDs.includes(role.id)}
                    onChange={(event) => setRoleIDs((current) => {
                      if (!event.target.checked) return current.filter((id) => id !== role.id);
                      if (role.id === 'chat-only') return [role.id];
                      return [...current.filter((id) => id !== 'chat-only'), role.id];
                    })} /> {role.id === 'chat-only' ? t('chatOnly.role') : role.name}
                </label>
              ))}
            </div>
          </div>
          {roleIDs.includes('chat-only') && <div className="settings-form-group">
            <span id="user-chat-agents" className="settings-label">{t('chatOnly.agents')}</span>
            <div className="auth-admin-checks" role="group" aria-labelledby="user-chat-agents">
              {agents.map((agent) => <label key={agent.id}>
                <input type="checkbox" disabled={fieldsDisabled} checked={chatAgentIDs.includes(agent.id)}
                  onChange={(event) => setChatAgentIDs((current) => event.target.checked
                    ? [...current, agent.id] : current.filter((id) => id !== agent.id))} /> {agent.title}
              </label>)}
            </div>
          </div>}
          {canManage && (
            <div className="settings-btn-group">
              {selected ? (
                <>
                  {selectedCanChange && (
                    <>
                      <button className="settings-btn settings-btn-primary" disabled={deleting} onClick={() => void update()}>{t('common.save')}</button>
                      <button className="settings-btn settings-btn-secondary" disabled={deleting}
                        onClick={() => void update(selected.status === 'active' ? 'disabled' : 'active')}>
                        {t(selected.status === 'active' ? 'settings.userManagement.disable' : 'settings.userManagement.restore')}
                      </button>
                      <button className="settings-btn settings-btn-secondary" disabled={deleting || !password}
                        onClick={() => void resetPassword()}>{t('settings.userManagement.resetPassword')}</button>
                    </>
                  )}
                  <button className="settings-btn settings-btn-danger" disabled={deleting} onClick={() => void remove()}>
                    {t('settings.permanentlyDeleteUser')}
                  </button>
                  <button className="settings-btn settings-btn-secondary" disabled={deleting} onClick={clearForm}>{t('settings.userManagement.new')}</button>
                </>
              ) : (
                <button className="settings-btn settings-btn-primary" data-testid="user-create-button"
                  disabled={deleting || !username || !password || roleIDs.length === 0} onClick={() => void create()}>{t('settings.userManagement.create')}</button>
              )}
            </div>
          )}
        </section>
      )}
      {canAssignLegacy && selected?.status === 'active' && legacyJobs.length > 0 && <section className="settings-section">
        <h3 className="settings-section-title">{t('chatOnly.legacyJobs')}</h3>
        {legacyJobs.length > 1 && <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void assignLegacy(legacyJobs)}>
          {t('chatOnly.assignAllLegacy', { name: selected.displayName })}
        </button>}
        <div className="auth-admin-list">
          {legacyJobs.map((job) => <button type="button" key={job.id} onClick={() => void assignLegacy([job])}>
            <strong>{job.title}</strong>
            <span>{new Date(job.updatedAt).toLocaleString()} · {t('chatOnly.assignLegacy', { name: selected.displayName })}</span>
          </button>)}
        </div>
      </section>}
    </div>
  );
}
