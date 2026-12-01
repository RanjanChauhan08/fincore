'use client';

import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';

interface Note {
  id: string;
  channel: 'email' | 'sms';
  subject: string;
  body: string;
  status: string;
  created_at: string;
}

/** The email/SMS sandbox for this user: what FinCore "sent". Nothing reaches a real inbox or phone. */
export function Messages() {
  const q = useData<Note[]>('me/notifications?limit=50');
  return (
    <QueryState isLoading={q.isLoading} error={q.error}>
      {q.data?.length === 0 ? (
        <EmptyState title="No messages" description="Emails and SMS from FinCore appear here." />
      ) : (
        <ul className="space-y-2">
          {q.data?.map((n) => (
            <li key={n.id} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={n.channel === 'sms' ? 'indigo' : 'blue'}>{n.channel.toUpperCase()}</Badge>
                <span className="font-medium">{n.subject}</span>
                <span className="text-slate-500">{formatDateTime(n.created_at)}</span>
                <Badge tone={n.status === 'sent' ? 'green' : n.status === 'failed' ? 'red' : 'amber'}>{n.status}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-700">{n.body}</p>
            </li>
          ))}
        </ul>
      )}
    </QueryState>
  );
}
