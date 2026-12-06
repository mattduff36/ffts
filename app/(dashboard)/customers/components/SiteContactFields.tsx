import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { siteContactFields, type SiteContacts } from '@/lib/quotes/site-contacts';

const labels = {
  primary_contact_name: 'Primary contact name',
  primary_contact_email: 'Primary contact email',
  billing_contact_name: 'Billing contact name',
  billing_contact_email: 'Billing contact email',
};

export function SiteContactFields({ id, site, onChange, errorFor }: {
  id: string;
  site: SiteContacts;
  onChange: (key: keyof SiteContacts, value: string) => void;
  errorFor?: (key: keyof SiteContacts) => string;
}) {
  return <fieldset className="space-y-2 sm:col-span-2">
    <legend className="text-sm font-semibold text-white">Site contacts</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      {siteContactFields.map(key => {
        const error = errorFor?.(key);
        const fieldId = `${id}-${key}`;
        return <div key={key} className="space-y-1">
          <Label htmlFor={fieldId}>{labels[key]}</Label>
          <Input id={fieldId} type={key.endsWith('_email') ? 'email' : 'text'}
            value={site[key] ?? ''} onChange={event => onChange(key, event.target.value)}
            className="border-slate-600 bg-slate-800" aria-invalid={Boolean(error)}
            aria-describedby={error ? `${fieldId}-error` : undefined} />
          {error && <p id={`${fieldId}-error`} className="text-xs text-red-300">{error}</p>}
        </div>;
      })}
    </div>
  </fieldset>;
}
