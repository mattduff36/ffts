BEGIN;
SET LOCAL lock_timeout = '5s';
-- Keep the booked bounds for history. Only completed enquiry visits release capacity.
ALTER TABLE public.schedule_visits ADD COLUMN enquiry_released_at timestamptz,
  ADD CONSTRAINT schedule_release_only_on_completion CHECK (enquiry_released_at IS NULL OR status='completed');
SET LOCAL ffts.enquiry_booking = 'on';
UPDATE public.schedule_visits v SET enquiry_released_at=e.completed_at
  FROM public.schedule_jobs j JOIN enquiries.records e ON e.id=j.enquiry_id
  WHERE v.job_id=j.id AND v.status='completed' AND e.status='Complete';

CREATE FUNCTION enquiries.guard_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.enquiry_released_at IS NOT NULL AND
    (current_setting('ffts.enquiry_booking',true) IS DISTINCT FROM 'on'
     OR NOT has_schema_privilege(current_user,'enquiries','USAGE')
     OR NOT EXISTS (SELECT FROM public.schedule_jobs WHERE id=NEW.job_id AND enquiry_id IS NOT NULL))
    THEN RAISE EXCEPTION 'Only completed enquiry bookings can release reserved time.'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_enquiry_release BEFORE INSERT OR UPDATE OF enquiry_released_at,job_id
  ON public.schedule_visits FOR EACH ROW EXECUTE FUNCTION enquiries.guard_release();

CREATE FUNCTION enquiries.protect_completed_crew() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT FROM public.schedule_visits WHERE id=OLD.visit_id AND enquiry_released_at IS NOT NULL FOR UPDATE)
    THEN RAISE EXCEPTION 'Completed quoting visits are read only.'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_completed_employee BEFORE UPDATE OR DELETE ON public.schedule_employee_assignments
  FOR EACH ROW EXECUTE FUNCTION enquiries.protect_completed_crew();
CREATE TRIGGER protect_completed_plant BEFORE UPDATE OR DELETE ON public.schedule_plant_assignments
  FOR EACH ROW EXECUTE FUNCTION enquiries.protect_completed_crew();

-- Preserve the existing locks, idempotency checks and overrides. Refuse unexpected function bodies.
DO $$
DECLARE f record; definition text; changed int := 0;
BEGIN
  FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND proname IN ('create_schedule_assignment_v1','move_schedule_assignment_v1') LOOP
    definition := pg_get_functiondef(f.oid);
    IF regexp_count(definition,'v_visit.starts_at < other_visit.ends_at') <> 2
       OR regexp_count(definition,'ON other_visit.id = assignment.visit_id') <> 2 THEN
      RAISE EXCEPTION 'Unexpected assignment function body %', f.oid;
    END IF;
    definition := replace(definition,'v_visit.starts_at < other_visit.ends_at',
      'v_visit.starts_at < least(other_visit.ends_at, other_visit.enquiry_released_at)');
    definition := regexp_replace(definition,'(AND assignment\.work_date = [pv]_work_date)',
      '\1 AND (other_visit.enquiry_released_at IS NULL OR other_visit.enquiry_released_at > other_visit.starts_at)', 'g');
    IF regexp_count(definition,'other_visit.enquiry_released_at IS NULL') <> 2 THEN
      RAISE EXCEPTION 'Unexpected work date guard %',f.oid;
    END IF;
    EXECUTE definition;
    changed := changed+1;
  END LOOP;
  IF changed <> 2 THEN RAISE EXCEPTION 'Missing assignment routines'; END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
