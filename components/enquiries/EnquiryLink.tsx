'use client';

import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/hooks/useAuth';
import { PilotAvailable } from '@/components/workbooks/PilotLink';
import { useEnquiryScope } from './client';

export function EnquiryLink({ quote }: { quote: string }) {
  const { user, isManager, isAdmin } = useAuth();
  const enabled = useContext(PilotAvailable) && !!user && (isManager || isAdmin);
  const result = useQuery({
    queryKey: ['quote-enquiry', useEnquiryScope(), quote],
    refetchOnWindowFocus: 'always',
    enabled,
    retry: false, gcTime: 0,
    queryFn: async () => {
      const response = await fetch(`/api/enquiries?quote=${encodeURIComponent(quote)}&source`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Enquiry unavailable');
      const data: { id: string; reference: string } | null = await response.json();
      return data;
    },
  });
  if (!enabled || !result.data || result.isError) return null;
  return <a href={`/enquiries?id=${result.data.id}`} className="underline" target="_blank" rel="noopener noreferrer">
    Enquiry {result.data.reference}
  </a>;
}
