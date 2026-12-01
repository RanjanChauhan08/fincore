/** Explicit transfer state machine. Any transition not listed here is a bug and is refused. */
export type TransferStatus = 'pending_confirmation' | 'completed' | 'failed' | 'cancelled' | 'reversed';

export const TRANSITIONS: Record<TransferStatus, TransferStatus[]> = {
  pending_confirmation: ['completed', 'cancelled', 'failed'],
  completed: ['reversed'],
  failed: [],
  cancelled: [],
  reversed: [],
};

export const canTransition = (from: TransferStatus, to: TransferStatus) => TRANSITIONS[from].includes(to);
