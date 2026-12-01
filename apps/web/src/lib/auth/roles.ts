export const ROLES = ['customer', 'support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export const ROLE_LABELS: Record<Role, string> = {
  customer: 'Customer',
  support_agent: 'Support agent',
  operations_analyst: 'Operations analyst',
  finance_admin: 'Finance administrator',
  platform_admin: 'Platform administrator',
};

export const isStaff = (role: Role) => role !== 'customer';
export const homeFor = (role: Role) => (role === 'customer' ? '/app' : '/ops');

/**
 * UI-level permissions: they decide which links and buttons are shown. The API enforces the same
 * rules on every request, so hiding a button is a convenience, never the security control.
 */
const UI_PERMISSIONS = {
  'customers:read': ['support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'],
  'disputes:review': ['support_agent', 'finance_admin'],
  'disputes:resolve': ['finance_admin'],
  'money:reverse': ['finance_admin'],
  'money:refund': ['finance_admin'],
  'settlements:run': ['finance_admin'],
  'ledger:read': ['operations_analyst', 'finance_admin', 'platform_admin'],
  'risk:read': ['operations_analyst', 'finance_admin', 'support_agent'],
  'risk:manage': ['operations_analyst'],
  'reconciliation:run': ['operations_analyst', 'finance_admin'],
  'reports:read': ['operations_analyst', 'finance_admin', 'platform_admin'],
  'accounts:freeze': ['finance_admin', 'platform_admin'],
  'audit:read': ['finance_admin', 'platform_admin'],
  'users:manage': ['platform_admin'],
} as const satisfies Record<string, readonly Role[]>;
export type UiPermission = keyof typeof UI_PERMISSIONS;
export const can = (role: Role, p: UiPermission) => (UI_PERMISSIONS[p] as readonly Role[]).includes(role);

const matches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
export const isProtectedPath = (pathname: string) => matches(pathname, '/app') || matches(pathname, '/ops');

/** /app is the customer area; /ops is the back office for every staff role. */
export function canAccess(role: Role, pathname: string): boolean {
  if (matches(pathname, '/app')) return role === 'customer';
  if (matches(pathname, '/ops')) return isStaff(role);
  return true;
}
