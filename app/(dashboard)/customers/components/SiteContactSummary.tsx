import type { SiteContacts } from '@/lib/quotes/site-contacts';

export function SiteContactSummary({ site }: { site: SiteContacts }) {
  const primary = [site.primary_contact_name, site.primary_contact_email].filter(Boolean).join(' / ');
  const billing = [site.billing_contact_name, site.billing_contact_email].filter(Boolean).join(' / ');
  if (!primary && !billing) return null;
  return <dl className="mt-2 space-y-1 text-sm text-slate-300">
    {primary && <div><dt className="inline text-slate-400">Primary contact </dt><dd className="inline break-words">{primary}</dd></div>}
    {billing && <div><dt className="inline text-slate-400">Billing contact </dt><dd className="inline break-words">{billing}</dd></div>}
  </dl>;
}
