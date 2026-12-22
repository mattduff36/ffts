'use client';

import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/hooks/useAuth';
import { PilotAvailable } from '@/components/workbooks/PilotLink';

export function EnquiryLink({ quote }: { quote: string }) {
  const { user, isManager, isAdmin } = useAuth();
  const enabled = useContext(PilotAvailable);
  const result = useQuery({
    queryKey: ['quote-enquiry', user?.id, quote],
    enabled: enabled && !!user && (isManager || isAdmin),
    retry: false, gcTime: 0,
    queryFn: async () => {
      const response = await fetch(`/api/enquiries?quote=${quote}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Enquiry unavailable');
      const data: { cards: { id: string; reference: string }[] } = await response.json();
      return data.cards[0] ?? null;
    },
  });
  if (!result.data || result.isError) return null;
  return <a href={`/enquiries?id=${result.data.id}`} className="underline" target="_blank" rel="noopener noreferrer">
    Enquiry {result.data.reference}
  </a>;
}
