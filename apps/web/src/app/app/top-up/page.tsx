import { PageHeader } from '@/components/layout/PageHeader';
import { TopUp } from '@/components/customer/TopUp';

export default function Page() {
  return (
    <>
      <PageHeader title="Add money" description="Card top-ups in provider test mode." />
      <TopUp />
    </>
  );
}
