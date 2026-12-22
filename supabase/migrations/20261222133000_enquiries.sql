BEGIN;

-- Server-only, like workbooks_pilot. No customer notes, intake details or
-- workbook answers are copied into PostgREST-readable scheduling rows.
CREATE SCHEMA enquiries;
REVOKE ALL ON SCHEMA enquiries FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE enquiries.records (
  id uuid PRIMARY KEY,
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  site_id uuid NOT NULL REFERENCES public.customer_sites(id),
  intake jsonb NOT NULL,
  assignee uuid REFERENCES public.profiles(id),
  status text NOT NULL CHECK (status IN
    ('New','Assigned','Scheduled','In progress','On hold','Cancelled','Complete')),
  required text[] NOT NULL DEFAULT '{}',
  revision integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_by uuid REFERENCES public.profiles(id),
  completed_at timestamptz,
  quote_id uuid UNIQUE REFERENCES public.quotes(id) ON DELETE SET NULL,
  CHECK ((status='Complete') = (completed_at IS NOT NULL AND completed_by IS NOT NULL)),
  CHECK (quote_id IS NULL OR status='Complete')
);
CREATE INDEX ON enquiries.records(assignee);
CREATE INDEX ON enquiries.records(customer_id,site_id);

CREATE TABLE enquiries.surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enquiry_id uuid NOT NULL REFERENCES enquiries.records(id),
  template_id text NOT NULL,
  body jsonb NOT NULL,
  submitted_by uuid REFERENCES public.profiles(id),
  submitted_at timestamptz,
  UNIQUE(enquiry_id,template_id),
  CHECK ((submitted_at IS NULL) = (submitted_by IS NULL))
);
CREATE TABLE enquiries.photo_versions (
  LIKE workbooks_pilot.photo_versions INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES,
  FOREIGN KEY(run_id) REFERENCES enquiries.surveys(id),
  FOREIGN KEY(author) REFERENCES public.profiles(id)
);
CREATE TABLE enquiries.files (
  id uuid PRIMARY KEY,
  enquiry_id uuid NOT NULL REFERENCES enquiries.records(id),
  name text NOT NULL,
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4000000),
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id)
);
CREATE INDEX ON enquiries.files(enquiry_id);
CREATE TABLE enquiries.changes (
  request_id uuid PRIMARY KEY,
  actor uuid NOT NULL REFERENCES public.profiles(id),
  enquiry_id uuid NOT NULL REFERENCES enquiries.records(id),
  action text NOT NULL,
  fingerprint text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE enquiries.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries.surveys ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries.photo_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries.changes ENABLE ROW LEVEL SECURITY;

-- Extend only the source domain. Keep all three existing ownership cases
-- unchanged, and require a unique enquiry instead of a fake project/quote.
ALTER TABLE public.schedule_jobs
  ADD COLUMN enquiry_id uuid UNIQUE REFERENCES enquiries.records(id),
  DROP CONSTRAINT schedule_jobs_source_type_check,
  DROP CONSTRAINT schedule_jobs_source_owner_check,
  ADD CONSTRAINT schedule_jobs_source_type_check CHECK
    (source_type IN ('sample','manual','quote','enquiry')),
  ADD CONSTRAINT schedule_jobs_source_owner_check CHECK (
    (enquiry_id IS NULL AND (
      (source_type='sample' AND quote_id IS NULL AND quote_project_number_id IS NULL)
      OR (source_type='manual' AND quote_id IS NULL AND quote_project_number_id IS NOT NULL)
      OR (source_type='quote' AND quote_id IS NOT NULL)
    )) OR (source_type='enquiry' AND enquiry_id IS NOT NULL
      AND quote_id IS NULL AND quote_project_number_id IS NULL)
  );

-- Ordinary staffing stays on the board. Only the transactional booking path
-- owns the time, job and lifecycle; a board edit must not orphan an assignment.
CREATE FUNCTION enquiries.guard_job() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE protected boolean;
BEGIN
  protected := (TG_OP <> 'INSERT' AND OLD.enquiry_id IS NOT NULL)
    OR (TG_OP <> 'DELETE' AND NEW.enquiry_id IS NOT NULL);
  IF protected AND (current_setting('ffts.enquiry_booking',true) IS DISTINCT FROM 'on'
      OR NOT has_schema_privilege(current_user,'enquiries','USAGE')) THEN
    RAISE EXCEPTION 'Manage quoting visits from Enquiries.';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_enquiry_job BEFORE INSERT OR UPDATE OR DELETE ON public.schedule_jobs
  FOR EACH ROW EXECUTE FUNCTION enquiries.guard_job();

CREATE FUNCTION enquiries.guard_visit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE protected boolean;
BEGIN
  SELECT EXISTS(SELECT FROM public.schedule_jobs j WHERE j.enquiry_id IS NOT NULL
    AND ((TG_OP <> 'INSERT' AND j.id=OLD.job_id) OR (TG_OP <> 'DELETE' AND j.id=NEW.job_id)))
    INTO protected;
  IF protected AND (current_setting('ffts.enquiry_booking',true) IS DISTINCT FROM 'on'
      OR NOT has_schema_privilege(current_user,'enquiries','USAGE')) THEN
    RAISE EXCEPTION 'Manage quoting visits from Enquiries.';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_enquiry_visit BEFORE INSERT OR UPDATE OR DELETE ON public.schedule_visits
  FOR EACH ROW EXECUTE FUNCTION enquiries.guard_visit();

CREATE FUNCTION enquiries.guard_backlog() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.schedule_visits v JOIN public.schedule_jobs j ON j.id=v.job_id
      WHERE v.id=NEW.visit_id AND j.enquiry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Manage quoting visits from Enquiries.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_enquiry_backlog BEFORE INSERT OR UPDATE ON public.schedule_visit_backlog
  FOR EACH ROW EXECUTE FUNCTION enquiries.guard_backlog();

CREATE FUNCTION enquiries.guard_staffing() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.schedule_jobs j WHERE j.id=NEW.job_id AND j.enquiry_id IS NOT NULL)
    AND NOT EXISTS(SELECT FROM public.schedule_visits v WHERE v.job_id=NEW.job_id
      AND v.id=NEW.visit_id AND v.status='planned'
      AND (v.starts_at AT TIME ZONE 'Europe/London')::date=NEW.work_date) THEN
    RAISE EXCEPTION 'Choose the active quoting visit.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_enquiry_employee BEFORE INSERT OR UPDATE ON public.schedule_employee_assignments
  FOR EACH ROW EXECUTE FUNCTION enquiries.guard_staffing();
CREATE TRIGGER guard_enquiry_plant BEFORE INSERT OR UPDATE ON public.schedule_plant_assignments
  FOR EACH ROW EXECUTE FUNCTION enquiries.guard_staffing();

CREATE VIEW enquiries.current_records AS
SELECT e.*, 'ENQ-'||e.number AS reference, c.company_name AS customer, s.site_name AS site,
  concat_ws(', ',s.address_line_1,s.address_line_2,s.city,s.county,s.postcode) AS address,
  j.id AS job_id,v.id AS visit_id,v.starts_at,v.ends_at,
  CASE WHEN j.id IS NULL THEN array_remove(ARRAY[e.assignee],NULL)
    ELSE crew.people END AS people,
  concat_ws(':',e.revision::text,e.quote_id::text,v.id::text,v.updated_at::text,crew.stamp) AS token
FROM enquiries.records e
JOIN public.customers c ON c.id=e.customer_id
JOIN public.customer_sites s ON s.id=e.site_id AND s.customer_id=e.customer_id
LEFT JOIN public.schedule_jobs j ON j.enquiry_id=e.id
LEFT JOIN public.schedule_visits v ON v.job_id=j.id
LEFT JOIN LATERAL (
  SELECT coalesce(array_agg(a.profile_id ORDER BY a.created_at,a.id),'{}') AS people,
    string_agg(a.id::text||a.updated_at::text,',' ORDER BY a.id) AS stamp
  FROM public.schedule_employee_assignments a
  WHERE a.job_id=j.id AND a.visit_id=v.id AND a.work_date=(v.starts_at AT TIME ZONE 'Europe/London')::date
    AND ((j.status NOT IN ('cancelled','completed') AND v.status='planned')
      OR (e.status='Complete' AND j.status='completed' AND v.status='completed'))
    AND NOT EXISTS(SELECT FROM public.schedule_visit_backlog b WHERE b.visit_id=v.id)
) crew ON true;
REVOKE ALL ON ALL TABLES IN SCHEMA enquiries FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA enquiries FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
