/** What the platform needs from a payment provider. Implementations: simulated (default) and Stripe test mode. */
export type ProviderIntentStatus = 'requires_confirmation' | 'processing' | 'succeeded' | 'failed';

export interface ProviderEvent {
  id: string;
  type: 'payment_intent.succeeded' | 'payment_intent.payment_failed' | 'refund.succeeded' | 'refund.failed' | string;
  created: number;
  data: {
    object: { id: string; amount: number; currency: string; status: string; failure_reason?: string | null; payment_intent?: string };
  };
}

export interface ConfirmOptions {
  testCard: string;
  /** Simulation controls (simulated provider, non-production only). */
  simulate?: { duplicateWebhook?: boolean; amountOverrideMinor?: number };
}

export interface PaymentProvider {
  readonly name: string;
  createIntent(input: {
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ id: string; status: ProviderIntentStatus }>;
  /** Starts payment. The final outcome always arrives later through a signed webhook. */
  confirmIntent(providerIntentId: string, options: ConfirmOptions): Promise<{ status: ProviderIntentStatus; events: ProviderEvent[] }>;
  refund(input: {
    providerIntentId: string;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<{ id: string; status: 'pending' | 'succeeded' | 'failed'; events: ProviderEvent[] }>;
  payout(input: {
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    simulateFailure?: boolean;
  }): Promise<{ id: string; status: 'paid' | 'failed'; failureReason?: string }>;
  /** The provider's own view of payment intents, for reconciliation. */
  intentRecords(currency: string): Promise<{ ref: string; amountMinor: number; status: string }[]>;
}
