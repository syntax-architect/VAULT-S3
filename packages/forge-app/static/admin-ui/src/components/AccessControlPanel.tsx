import React, { useCallback, useEffect, useState } from 'react';
import { LogOut, RefreshCw, ShieldCheck, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client';
import type { AuthMeDto, OrgMemberDto, OrgRole, UserSessionDto } from '../types';
import { FadeRise, SectionHeader, StatusDot } from './MotionPrimitives';

const ROLE_OPTIONS: OrgRole[] = ['viewer', 'operator', 'admin', 'owner'];

export const AccessControlPanel: React.FC = () => {
  const [me, setMe] = useState<AuthMeDto | null>(null);
  const [members, setMembers] = useState<OrgMemberDto[]>([]);
  const [sessions, setSessions] = useState<UserSessionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [meRes, membersRes, sessionsRes] = await Promise.all([
        api.getMe(),
        api.listMembers(),
        api.listOrgSessions(),
      ]);
      setMe(meRes);
      setMembers(membersRes);
      setSessions(sessionsRes);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load access controls');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRoleChange = async (member: OrgMemberDto, nextRole: OrgRole) => {
    setBusyId(member.id);
    try {
      const updated = await api.updateMemberRole(member.id, nextRole);
      setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      toast.success(`Updated ${member.displayName} to ${nextRole}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Role update blocked');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleSuspend = async (member: OrgMemberDto) => {
    const nextStatus = member.status === 'suspended' ? 'active' : 'suspended';
    setBusyId(member.id);
    try {
      const res = await api.updateMemberStatus(member.id, nextStatus);
      setMembers((prev) => prev.map((m) => (m.id === res.member.id ? res.member : m)));
      toast.success(
        nextStatus === 'suspended'
          ? `${member.displayName} suspended (${res.sessionsRevoked} session(s) revoked)`
          : `${member.displayName} reactivated`
      );
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeSession = async (session: UserSessionDto) => {
    setBusyId(session.id);
    try {
      const updated = await api.revokeOrgSession(session.id);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      toast.success('Session revoked immediately');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Session revoke failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAll = async (member: OrgMemberDto) => {
    setBusyId(member.id);
    try {
      const res = await api.revokeAllMemberSessions(member.id);
      toast.success(`Revoked ${res.revokedCount} active session(s) for ${member.displayName}`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to revoke sessions');
    } finally {
      setBusyId(null);
    }
  };

  const canManageOwners = me?.role === 'owner';

  return (
    <div className="stack">
      <SectionHeader
        title="Access & sessions"
        subtitle="Manage Clerk B2B organization members, least-privilege RBAC roles, and instant server-side session revocation."
        actions={
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.6} />
            Refresh
          </button>
        }
      />

      <FadeRise className="card card-pad">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <ShieldCheck size={18} strokeWidth={1.6} />
            <div>
              <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                {me?.user.displayName ?? 'Loading…'} {me?.user.email ? `(${me.user.email})` : ''}
              </div>
              <div className="card-desc mono">
                Provider: {me?.authProvider ?? '—'} · Role: {me?.role ?? '—'} · Org: {me?.tenant.clerkOrgId ?? me?.tenant.cloudId ?? '—'}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              void api.logout().then(() => toast.success('Current session revoked'));
            }}
          >
            <LogOut size={14} strokeWidth={1.6} />
            Sign out current session
          </button>
        </div>
      </FadeRise>

      <FadeRise delay={0.04} className="card">
        <div className="card-header">
          <h2 className="card-title">Organization members ({members.length})</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Role</th>
                <th>Status</th>
                <th>Last login (UTC)</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="empty-state">
                    {loading ? 'Loading members…' : 'No organization members synced yet.'}
                  </td>
                </tr>
              ) : (
                members.map((m) => {
                  const isSelf = me?.user.memberId === m.id;
                  const roleLocked = isSelf || (m.role === 'owner' && !canManageOwners) || busyId === m.id;
                  return (
                    <tr key={m.id}>
                      <td>
                        <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                          {m.displayName} {isSelf && <span className="badge badge-neutral">You</span>}
                        </div>
                        <div className="card-desc mono">{m.email}</div>
                      </td>
                      <td>
                        <select
                          aria-label={`Role for ${m.displayName}`}
                          value={m.role}
                          disabled={roleLocked}
                          onChange={(e) => void handleRoleChange(m, e.target.value as OrgRole)}
                          style={{
                            background: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 6,
                            padding: '4px 8px',
                            fontSize: 12.5,
                          }}
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r} value={r} disabled={r === 'owner' && !canManageOwners}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className={`badge ${m.status === 'active' ? 'badge-accent' : 'badge-neutral'}`}>
                          <StatusDot tone={m.status === 'active' ? 'ok' : 'danger'} />
                          {m.status}
                        </span>
                      </td>
                      <td className="mono">
                        {m.lastLoginAt ? m.lastLoginAt.slice(0, 16).replace('T', ' ') : '—'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={busyId === m.id}
                            onClick={() => void handleRevokeAll(m)}
                          >
                            Revoke sessions
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={roleLocked}
                            onClick={() => void handleToggleSuspend(m)}
                          >
                            <UserX size={13} strokeWidth={1.6} />
                            {m.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </FadeRise>

      <FadeRise delay={0.08} className="card">
        <div className="card-header">
          <h2 className="card-title">B2B sessions ({sessions.length})</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Device / agent</th>
                <th>Provider</th>
                <th>Status</th>
                <th>Last seen (UTC)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-state">
                    {loading ? 'Loading sessions…' : 'No active sessions recorded.'}
                  </td>
                </tr>
              ) : (
                sessions.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                        {s.memberDisplayName ?? s.actorAccountId}{' '}
                        {s.isCurrent && <span className="badge badge-accent">Current</span>}
                      </div>
                      <div className="card-desc mono">{s.memberEmail ?? s.id.slice(0, 12)}</div>
                    </td>
                    <td className="mono">{s.userAgentSummary ?? 'Unknown client'}</td>
                    <td>
                      <span className="badge badge-neutral">{s.authProvider}</span>
                    </td>
                    <td>
                      <span className={`badge ${s.status === 'active' ? 'badge-accent' : 'badge-neutral'}`}>
                        {s.status}
                      </span>
                    </td>
                    <td className="mono">{s.lastSeenAt.slice(0, 16).replace('T', ' ')}</td>
                    <td>
                      {s.status === 'active' ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busyId === s.id}
                          onClick={() => void handleRevokeSession(s)}
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="card-desc mono">{s.revokedReason ?? 'revoked'}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </FadeRise>
    </div>
  );
};
