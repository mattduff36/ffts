import type { Customer } from '@/app/(dashboard)/customers/types';

export function matchesWorkspace(query: string, ...values: (string | null | undefined)[]) {
  const normalise = (value: string) => value.toLowerCase().replace(/[\s()\-+]+/g, '');
  return !query.trim() || values.some((value) => !!value && normalise(value).includes(normalise(query)));
}

export function matchesCustomer(query: string, item: Customer) {
  return matchesWorkspace(
    query,
    item.company_name,
    item.short_name,
    item.contact_email,
    item.contact_phone,
    item.contact_name,
    item.address_line_1,
    item.address_line_2,
    item.postcode,
    item.city,
    item.county,
    ...(item.secondary_contacts || []).flatMap((c) => [c.name, c.email, c.phone]),
    ...(item.sites || []).flatMap((s) => [
      s.site_name,
      s.address_line_1,
      s.address_line_2,
      s.city,
      s.county,
      s.postcode,
    ]),
  );
}
