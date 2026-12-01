import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { requireCustomer } from '@/lib/auth/server-session';

export default async function CustomerLayout({ children }: { children: ReactNode }) {
  return <AppShell session={await requireCustomer()}>{children}</AppShell>;
}
