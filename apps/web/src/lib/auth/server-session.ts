import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ACCESS_COOKIE, verifyAccessToken, type Session } from './session';
import { isStaff } from './roles';

export async function getSession(): Promise<Session | null> {
  const cookieStore = await cookies();
  return verifyAccessToken(cookieStore.get(ACCESS_COOKIE)?.value);
}

/** Server-side guards used by the section layouts (defence in depth behind the middleware). */
export async function requireCustomer(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
  if (session.role !== 'customer') redirect('/forbidden');
  return session;
}

export async function requireStaff(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!isStaff(session.role)) redirect('/forbidden');
  return session;
}
