import { WalletDetail } from '@/components/customer/WalletDetail';

export default async function Page({ params }: { params: Promise<{ walletId: string }> }) {
  return <WalletDetail walletId={(await params).walletId} />;
}
