import { can, type Role, type UiPermission } from './auth/roles';

export interface NavItem {
  href: string;
  label: string;
}

export const CUSTOMER_NAV: NavItem[] = [
  { href: '/app', label: 'Overview' },
  { href: '/app/transfers', label: 'Send money' },
  { href: '/app/beneficiaries', label: 'Beneficiaries' },
  { href: '/app/top-up', label: 'Add money' },
  { href: '/app/disputes', label: 'Disputes' },
  { href: '/app/notifications', label: 'Messages' },
];

const OPS_NAV: (NavItem & { needs?: UiPermission })[] = [
  { href: '/ops', label: 'Overview' },
  { href: '/ops/customers', label: 'Customers', needs: 'customers:read' },
  { href: '/ops/transfers', label: 'Transfers', needs: 'customers:read' },
  { href: '/ops/disputes', label: 'Disputes', needs: 'customers:read' },
  { href: '/ops/risk', label: 'Risk alerts', needs: 'risk:read' },
  { href: '/ops/ledger', label: 'Ledger & settlement', needs: 'ledger:read' },
  { href: '/ops/audit', label: 'Audit trail', needs: 'audit:read' },
  { href: '/ops/admin', label: 'Administration', needs: 'users:manage' },
];

export function navFor(role: Role): NavItem[] {
  if (role === 'customer') return CUSTOMER_NAV;
  return OPS_NAV.filter((i) => !i.needs || can(role, i.needs)).map(({ href, label }) => ({ href, label }));
}
