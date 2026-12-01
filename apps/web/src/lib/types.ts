export interface Money {
  amount: string;
  amountMinor: number;
  currency: string;
}
export interface Wallet {
  id: string;
  accountNumber: string;
  name: string;
  currency: string;
  status: 'active' | 'frozen' | 'closed';
  balance: Money;
  held: Money;
  available: Money;
  simulated: boolean;
}
export type TransferStatus = 'pending_confirmation' | 'completed' | 'failed' | 'cancelled' | 'reversed';
export interface Transfer {
  id: string;
  status: TransferStatus;
  direction: 'outgoing' | 'incoming';
  from: { walletId: string; accountNumber: string };
  to: { walletId: string; accountNumber: string; nickname: string | null };
  amount: Money;
  fee: Money;
  total: Money;
  note: string | null;
  failureCode: string | null;
  createdAt: string;
}
export interface Beneficiary {
  id: string;
  nickname: string;
  accountNumber: string;
  currency: string;
  holderName: string;
}
export interface LedgerLine {
  id: string;
  type: string;
  description: string;
  direction: 'debit' | 'credit';
  amount: string;
  currency: string;
  createdAt: string;
}
export interface PaymentIntent {
  id: string;
  status: 'requires_confirmation' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  amount: Money;
  refunded: Money;
  failureReason: string | null;
  providerIntentId: string;
  createdAt: string;
}
export interface Dispute {
  id: string;
  status: 'open' | 'under_review' | 'resolved_customer' | 'resolved_rejected';
  reason: string;
  description: string;
  transferId: string | null;
  paymentIntentId: string | null;
  customer: { id: string; name: string };
  assignedTo: { id: string; name: string } | null;
  resolutionNote: string | null;
  version: number;
  createdAt: string;
}
export interface MfaChallenge {
  challengeId: string;
  channel: 'sms';
  expiresInSeconds: number;
  devCode?: string;
}
