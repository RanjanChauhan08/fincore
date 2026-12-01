import { PageHeader } from '@/components/layout/PageHeader';
import { AuditTrail } from '@/components/ops/Admin';

export default function Page() {
  return (
    <>
      <PageHeader title="Audit trail" description="Who did what, and when." />
      <AuditTrail />
    </>
  );
}
