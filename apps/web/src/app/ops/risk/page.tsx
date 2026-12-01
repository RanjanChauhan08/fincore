import { PageHeader } from '@/components/layout/PageHeader';
import { RiskAlerts } from '@/components/ops/Risk';

export default function Page() {
  return (
    <>
      <PageHeader title="Risk alerts" description="Velocity, structuring and other rule-based signals from the finance engine." />
      <RiskAlerts />
    </>
  );
}
