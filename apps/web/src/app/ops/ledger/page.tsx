import { PageHeader } from '@/components/layout/PageHeader';
import { LedgerView } from '@/components/ops/Ledger';

export default function Page() {
  return (
    <>
      <PageHeader title="Ledger and settlement" description="Trial balance, provider payouts and reconciliation." />
      <LedgerView />
    </>
  );
}
