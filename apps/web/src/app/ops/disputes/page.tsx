import { PageHeader } from '@/components/layout/PageHeader';
import { DisputeQueue } from '@/components/ops/Disputes';

export default function Page() {
  return (
    <>
      <PageHeader title="Dispute queue" description="Support reviews; finance resolves." />
      <DisputeQueue />
    </>
  );
}
