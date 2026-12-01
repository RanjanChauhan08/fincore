import { PageHeader } from '@/components/layout/PageHeader';
import { SendMoney } from '@/components/customer/SendMoney';
import { TransferHistory } from '@/components/customer/TransferHistory';

export default function Page() {
  return (
    <>
      <PageHeader title="Send money" description="Transfers between FinCore wallets. Simulated funds only." />
      <SendMoney />
      <TransferHistory />
    </>
  );
}
