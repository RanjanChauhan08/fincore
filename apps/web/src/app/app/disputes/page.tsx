import { PageHeader } from '@/components/layout/PageHeader';
import { CustomerDisputes } from '@/components/customer/Disputes';

export default function Page() {
  return (
    <>
      <PageHeader title="Disputes" description="Raise a problem with a transfer." />
      <CustomerDisputes />
    </>
  );
}
