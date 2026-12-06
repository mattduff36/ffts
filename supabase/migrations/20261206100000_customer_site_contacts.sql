BEGIN;
ALTER TABLE public.customer_sites
  ADD COLUMN primary_contact_name text,
  ADD COLUMN primary_contact_email text,
  ADD COLUMN billing_contact_name text,
  ADD COLUMN billing_contact_email text;
NOTIFY pgrst, 'reload schema';
COMMIT;
