import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth/server-session';
import { homeFor } from '@/lib/auth/roles';

export default async function HomePage() {
  const session = await getSession();
  redirect(session ? homeFor(session.role) : '/login');
}
