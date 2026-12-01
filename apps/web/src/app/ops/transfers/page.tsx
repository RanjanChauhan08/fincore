import { PageHeader } from '@/components/layout/PageHeader';
import { OpsTransfers } from '@/components/ops/Transfers';

export default function Page() {
  return (
    <>
      <PageHeader title="Transfers" description="Every transfer on the platform. Finance can reverse completed transfers." />
      <OpsTransfers />
    </>
  );
}
