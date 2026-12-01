import { PageHeader } from '@/components/layout/PageHeader';
import { CustomerSearch } from '@/components/ops/Customers';

export default function Page() {
  return (
    <>
      <PageHeader title="Customers" description="Look up customers, their wallets and transfers." />
      <CustomerSearch />
    </>
  );
}
