/** Role-based access. Resource-level checks (a customer sees only their own wallets) live in the services. */
export const ROLES = ['customer', 'support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES: Role[] = ['support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'];

const PERMISSIONS = {
  'wallet:own': ['customer'],
  'customers:read': ['support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'],
  'transfers:read_all': ['support_agent', 'operations_analyst', 'finance_admin', 'platform_admin'],
  'disputes:review': ['support_agent', 'finance_admin'],
  'disputes:resolve': ['finance_admin'],
  'money:reverse': ['finance_admin'],
  'money:refund': ['finance_admin'],
  'settlements:run': ['finance_admin'],
  'ledger:read': ['operations_analyst', 'finance_admin', 'platform_admin'],
  'risk:manage': ['operations_analyst'],
  'risk:read': ['operations_analyst', 'finance_admin', 'support_agent'],
  'reconciliation:run': ['operations_analyst', 'finance_admin'],
  'reports:read': ['operations_analyst', 'finance_admin', 'platform_admin'],
  'accounts:freeze': ['finance_admin', 'platform_admin'],
  'audit:read': ['finance_admin', 'platform_admin'],
  'users:manage': ['platform_admin'],
  'jobs:manage': ['platform_admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export const isStaff = (role: Role) => role !== 'customer';
