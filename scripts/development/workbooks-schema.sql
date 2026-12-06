-- Private development pilot only. Tables are deliberately outside the exposed API schema.
BEGIN;
CREATE SCHEMA IF NOT EXISTS workbooks_pilot;
REVOKE ALL ON SCHEMA workbooks_pilot FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS workbooks_pilot.templates (
 id text NOT NULL, version integer NOT NULL CHECK(version>0), body jsonb NOT NULL,
 actor uuid REFERENCES public.profiles(id), retired boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(id,version)
);
CREATE TABLE IF NOT EXISTS workbooks_pilot.runs (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES public.profiles(id), assigned_to uuid REFERENCES public.profiles(id),
 site_id uuid NOT NULL REFERENCES public.customer_sites(id), quote_id uuid REFERENCES public.quotes(id),
 visit_id uuid REFERENCES public.schedule_visits(id), revision integer NOT NULL DEFAULT 1, body jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS workbooks_pilot.history (
 run_id uuid NOT NULL REFERENCES workbooks_pilot.runs(id), revision integer NOT NULL, actor uuid REFERENCES public.profiles(id),
 saved_at timestamptz NOT NULL DEFAULT now(), reason text NOT NULL, body jsonb NOT NULL, PRIMARY KEY(run_id,revision)
);
CREATE TABLE IF NOT EXISTS workbooks_pilot.settings (id boolean PRIMARY KEY DEFAULT true CHECK(id), version integer NOT NULL, body jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS workbooks_pilot.events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL REFERENCES workbooks_pilot.runs(id),
 key text NOT NULL, title text NOT NULL, recipient text NOT NULL, due text NOT NULL,
 status text NOT NULL CHECK(status IN ('open','resolved')), UNIQUE(run_id,key)
);
CREATE TABLE IF NOT EXISTS workbooks_pilot.sites(site_id uuid PRIMARY KEY REFERENCES public.customer_sites(id));
INSERT INTO public.customers(id,company_name,contact_name,contact_email,short_name) VALUES
('ede60000-0000-4000-8000-000000000001','Willow Field Pilot','Pilot Site Contact','site@example.invalid','WFP') ON CONFLICT(id) DO NOTHING;
INSERT INTO public.customer_sites(id,customer_id,site_name,address_line_1,city,postcode,primary_contact_name,primary_contact_email)
VALUES('ede60000-0000-4000-8000-000000000002','ede60000-0000-4000-8000-000000000001','Willow Field demonstration site','1 Example Lane','Example Town','NG1 1AA','Pilot Site Contact','site@example.invalid') ON CONFLICT(id) DO NOTHING;
INSERT INTO workbooks_pilot.sites VALUES('ede60000-0000-4000-8000-000000000002') ON CONFLICT DO NOTHING;
ALTER TABLE workbooks_pilot.events ADD COLUMN IF NOT EXISTS dismissed boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS workbooks_pilot.issued (key text PRIMARY KEY, bytes bytea NOT NULL);
ALTER TABLE workbooks_pilot.events ADD COLUMN IF NOT EXISTS message_id uuid;
CREATE TABLE IF NOT EXISTS workbooks_pilot.routing(label text PRIMARY KEY, profile_id uuid NOT NULL REFERENCES public.profiles(id));
CREATE TABLE IF NOT EXISTS workbooks_pilot.test_people(profile_id uuid PRIMARY KEY REFERENCES public.profiles(id));
CREATE TABLE IF NOT EXISTS workbooks_pilot.drafts(actor uuid PRIMARY KEY REFERENCES public.profiles(id),template_id text NOT NULL,body jsonb NOT NULL);
ALTER TABLE workbooks_pilot.issued ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES workbooks_pilot.runs(id);
ALTER TABLE workbooks_pilot.issued ADD COLUMN IF NOT EXISTS revision integer;
ALTER TABLE workbooks_pilot.issued ADD COLUMN IF NOT EXISTS audience text;
ALTER TABLE workbooks_pilot.issued ADD COLUMN IF NOT EXISTS issued_at timestamptz DEFAULT now();
COMMIT;
