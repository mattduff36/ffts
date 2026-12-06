export interface SiteContacts {
  primary_contact_name?: string | null;
  primary_contact_email?: string | null;
  billing_contact_name?: string | null;
  billing_contact_email?: string | null;
}

export const siteContactFields = [
  'primary_contact_name', 'primary_contact_email', 'billing_contact_name', 'billing_contact_email',
] as const;

export function quoteContactDefaults(
  customer?: { contact_name?: string | null; contact_email?: string | null },
  site?: SiteContacts,
) {
  const name = site?.primary_contact_name?.trim() || customer?.contact_name?.trim() || '';
  return {
    attention_name: name,
    attention_email: site?.primary_contact_email?.trim() || customer?.contact_email?.trim() || '',
    salutation: name ? `Dear ${name.split(/\s+/)[0]},` : '',
  };
}
