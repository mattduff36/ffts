-- Synthetic site for the verified development database only.
BEGIN;
INSERT INTO public.customers(id,company_name,contact_name,contact_email,short_name) VALUES
('ede60000-0000-4000-8000-000000000001','Willow Field Pilot','Pilot Site Contact','site@example.invalid','WFP') ON CONFLICT(id) DO NOTHING;
INSERT INTO public.customer_sites(id,customer_id,site_name,address_line_1,city,postcode,primary_contact_name,primary_contact_email)
VALUES('ede60000-0000-4000-8000-000000000002','ede60000-0000-4000-8000-000000000001','Willow Field demonstration site','1 Example Lane','Example Town','NG1 1AA','Pilot Site Contact','site@example.invalid') ON CONFLICT(id) DO NOTHING;
INSERT INTO workbooks_pilot.sites VALUES('ede60000-0000-4000-8000-000000000002') ON CONFLICT DO NOTHING;
COMMIT;
