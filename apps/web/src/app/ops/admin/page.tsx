import { PageHeader } from '@/components/layout/PageHeader';
import { UsersAdmin } from '@/components/ops/Admin';

export default function Page() {
  return (
    <>
      <PageHeader title="Administration" description="Users, roles and failed background jobs." />
      <UsersAdmin />
    </>
  );
}
