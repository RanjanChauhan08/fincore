import { PageHeader } from '@/components/layout/PageHeader';
import { Beneficiaries } from '@/components/customer/Beneficiaries';

export default function Page() {
  return (
    <>
      <PageHeader title="Beneficiaries" description="People you can send money to." />
      <Beneficiaries />
    </>
  );
}
