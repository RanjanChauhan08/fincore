import { PageHeader } from '@/components/layout/PageHeader';
import { Messages } from '@/components/customer/Messages';

export default function Page() {
  return (
    <>
      <PageHeader title="Messages" description="Emails and SMS from FinCore (sandbox; nothing is really sent)." />
      <Messages />
    </>
  );
}
