import { notFound } from 'next/navigation';
import Enquiries from '@/components/enquiries/Enquiries';
import { enquiryActor } from '@/lib/server/enquiries-access';
import { PilotError } from '@/lib/server/workbooks-access';

export const dynamic = 'force-dynamic';
export default async function EnquiriesPage() {
  await enquiryActor().catch((e: unknown) => {
    if (e instanceof PilotError) notFound();
    throw e;
  });
  return <main className="mx-auto max-w-5xl space-y-4 p-4">
    <h1 className="text-2xl font-semibold">Enquiries</h1>
    <Enquiries />
  </main>;
}
