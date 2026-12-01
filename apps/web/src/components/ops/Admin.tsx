'use client';

import { useState } from 'react';
import { useReauth } from '@/components/providers/ReauthProvider';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btnSecondary, Table } from '@/components/ui/Table';
import { FormAlert } from '@/components/forms/FormAlert';
import { inputClassName } from '@/components/forms/Field';
import { ROLES, ROLE_LABELS, type Role } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';

interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  mfa_enabled: boolean;
  disabled_at: string | null;
  locked_until: string | null;
}
interface FailedJob {
  id: string;
  queue: string;
  job_name: string;
  error: string;
  attempts: number;
  failed_at: string;
  retried_at: string | null;
}
interface AuditRow {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  created_at: string;
  after: unknown;
}

export function UsersAdmin() {
  const { userId } = useSession();
  const reauth = useReauth();
  const [error, setError] = useState<string | null>(null);
  const users = useData<User[]>('ops/users');
  const jobs = useData<FailedJob[]>('ops/failed-jobs');

  async function update(u: User, body: Record<string, unknown>) {
    setError(null);
    try {
      await reauth(() => bff(`ops/users/${u.id}`, { method: 'PATCH', body }));
      await users.refetch();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'REAUTH_CANCELLED')) setError(err instanceof ApiError ? err.message : 'Update failed.');
    }
  }
  async function retry(id: string) {
    await bff(`ops/failed-jobs/${id}/retry`, { method: 'POST' }).catch((e) => setError(e.message));
    await jobs.refetch();
  }

  return (
    <div className="space-y-8">
      <FormAlert message={error} />
      <QueryState isLoading={users.isLoading} error={users.error}>
        <Table caption="Users" head={['Name', 'Email', 'Role', 'MFA', 'State', '']}>
          {users.data?.map((u) => (
            <tr key={u.id}>
              <td className="px-3 py-2">{u.name}</td>
              <td className="px-3 py-2">{u.email}</td>
              <td className="px-3 py-2">
                <label className="sr-only" htmlFor={`role-${u.id}`}>
                  Role for {u.name}
                </label>
                <select
                  id={`role-${u.id}`}
                  value={u.role}
                  disabled={u.id === userId}
                  onChange={(e) => update(u, { role: e.target.value })}
                  className={inputClassName}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-3 py-2">{u.mfa_enabled ? <Badge tone="green">on</Badge> : <Badge>off</Badge>}</td>
              <td className="px-3 py-2">
                {u.disabled_at ? (
                  <Badge tone="red">disabled</Badge>
                ) : u.locked_until && new Date(u.locked_until) > new Date() ? (
                  <Badge tone="amber">locked</Badge>
                ) : (
                  <Badge tone="green">active</Badge>
                )}
              </td>
              <td className="space-x-1 px-3 py-2 whitespace-nowrap">
                {u.id !== userId && (
                  <button type="button" className={btnSecondary} onClick={() => update(u, { disabled: !u.disabled_at })}>
                    {u.disabled_at ? 'Enable' : 'Disable'}
                  </button>
                )}
                {u.locked_until && (
                  <button type="button" className={btnSecondary} onClick={() => update(u, { unlock: true })}>
                    Unlock
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </QueryState>
      <Card title="Failed background jobs">
        <QueryState isLoading={jobs.isLoading} error={jobs.error}>
          {jobs.data?.length === 0 ? (
            <p className="text-sm text-slate-500">No failed jobs.</p>
          ) : (
            <Table caption="Failed jobs" head={['Failed', 'Queue', 'Job', 'Error', 'Attempts', '']}>
              {jobs.data?.map((j) => (
                <tr key={j.id}>
                  <td className="px-3 py-2 text-slate-600">{formatDateTime(j.failed_at)}</td>
                  <td className="px-3 py-2">{j.queue}</td>
                  <td className="px-3 py-2">{j.job_name}</td>
                  <td className="px-3 py-2 text-slate-600">{j.error}</td>
                  <td className="px-3 py-2">{j.attempts}</td>
                  <td className="px-3 py-2">
                    {j.retried_at ? (
                      <Badge>retried</Badge>
                    ) : (
                      <button type="button" className={btnSecondary} onClick={() => retry(j.id)}>
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </QueryState>
      </Card>
    </div>
  );
}

export function AuditTrail() {
  const [before, setBefore] = useState<string | null>(null);
  const q = useData<AuditRow[]>(`ops/audit?limit=50${before ? `&before=${before}` : ''}`);
  return (
    <QueryState isLoading={q.isLoading} error={q.error}>
      <p className="mb-3 text-sm text-slate-600">Append-only: the database rejects any update or delete of these rows.</p>
      <Table caption="Audit events" head={['When', 'Who', 'Action', 'Entity', 'Details']}>
        {q.data?.map((a) => (
          <tr key={a.id}>
            <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(a.created_at)}</td>
            <td className="px-3 py-2">
              {a.actor_name ?? 'system'} <span className="text-xs text-slate-500">{a.actor_role}</span>
            </td>
            <td className="px-3 py-2">
              <code>{a.action}</code>
            </td>
            <td className="px-3 py-2">
              {a.entity_type} <span className="text-xs text-slate-500">{a.entity_id?.slice(0, 8)}</span>
            </td>
            <td className="px-3 py-2 max-w-sm truncate text-xs text-slate-600">{a.after ? JSON.stringify(a.after) : ''}</td>
          </tr>
        ))}
      </Table>
      {q.data && q.data.length === 50 && (
        <button type="button" className={`${btnSecondary} mt-3`} onClick={() => setBefore(q.data!.at(-1)!.id)}>
          Older
        </button>
      )}
    </QueryState>
  );
}
