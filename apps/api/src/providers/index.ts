import { env } from '../config/env.js';
import { simulatedProvider } from './simulated.js';
import { stripeProvider } from './stripe.js';
import type { PaymentProvider } from './types.js';

export const provider: PaymentProvider = env.PAYMENT_PROVIDER === 'stripe' ? stripeProvider : simulatedProvider;
