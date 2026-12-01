import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { requireStaff } from '@/lib/auth/server-session';

export default async function OpsLayout({ children }: { children: ReactNode }) {
  return <AppShell session={await requireStaff()}>{children}</AppShell>;
}
