/** Synthetic demo accounts (shown on the login page only when SHOW_DEMO_ACCOUNTS=true). */
export const DEMO_ACCOUNTS = [
  { email: 'asha@fincore.test', role: 'Customer' },
  { email: 'ravi@fincore.test', role: 'Customer' },
  { email: 'support@fincore.test', role: 'Support agent' },
  { email: 'analyst@fincore.test', role: 'Operations analyst' },
  { email: 'finance@fincore.test', role: 'Finance administrator' },
  { email: 'admin@fincore.test', role: 'Platform administrator' },
] as const;
export const DEMO_PASSWORD = 'Password123!';
