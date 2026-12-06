BEGIN;

-- The board supports permanent visit removal as well as cancellation/return.
-- Keep a job-level marker so subsequent quote saves respect that decision.
ALTER TABLE public.schedule_jobs ADD COLUMN last_visit_removed_at timestamptz;
CREATE FUNCTION public.ffts_record_visit_removal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.schedule_jobs SET last_visit_removed_at=now() WHERE id=OLD.job_id AND source_type='quote';
  RETURN NULL;
END $$;
CREATE TRIGGER record_quote_visit_removal AFTER DELETE ON public.schedule_visits
  FOR EACH ROW EXECUTE FUNCTION public.ffts_record_visit_removal();
REVOKE ALL ON FUNCTION public.ffts_record_visit_removal() FROM PUBLIC,anon,authenticated;

-- Runs after the board's atomic placement has had the opportunity to insert a
-- custom timed visit. Merely reading or editing unrelated legacy data never books it.
CREATE FUNCTION public.ffts_ensure_first_quote_visit(p_quote_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  q public.quotes%ROWTYPE;
  j public.schedule_jobs%ROWTYPE;
  t timestamptz;
BEGIN
  SELECT * INTO q FROM public.quotes WHERE id=p_quote_id FOR UPDATE;
  IF q.start_date IS NULL OR NOT q.is_latest_version OR q.commercial_status <> 'open' THEN RETURN NULL; END IF;
  SELECT * INTO j FROM public.schedule_jobs WHERE quote_id=q.id AND source_type='quote' FOR UPDATE;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Unable to find the job for this quote.'; END IF;
  IF EXISTS (SELECT 1 FROM public.schedule_visits WHERE job_id=j.id) THEN
    SELECT min(v.starts_at) INTO t FROM public.schedule_visits v
      WHERE v.job_id=j.id AND v.status <> 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM public.quote_revisits r WHERE r.visit_id=v.id)
      AND NOT EXISTS (SELECT 1 FROM public.schedule_visit_backlog b WHERE b.visit_id=v.id);
    RETURN t;
  END IF;
  IF j.last_visit_removed_at IS NOT NULL THEN RETURN NULL; END IF;
  t := (q.start_date + time '08:00') AT TIME ZONE 'Europe/London';
  INSERT INTO public.schedule_visits
    (job_id,sequence_number,title,starts_at,ends_at,status,created_by,updated_by)
  VALUES (j.id,1,j.title,t,t+make_interval(mins=>least(180,greatest(30,coalesce(nullif(q.estimated_duration_minutes,0),180)))),
    'planned',coalesce(q.updated_by,q.created_by),coalesce(q.updated_by,q.created_by));
  RETURN t;
END $$;

CREATE FUNCTION public.ffts_book_newly_dated_quote()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.start_date IS NOT NULL AND (TG_OP='INSERT' OR OLD.start_date IS DISTINCT FROM NEW.start_date) THEN
    PERFORM public.ffts_ensure_first_quote_visit(NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER book_newly_dated_quote AFTER INSERT OR UPDATE OF start_date ON public.quotes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ffts_book_newly_dated_quote();

CREATE FUNCTION public.ffts_save_quote_booking(p_quote_id uuid,p_date date,p_alert integer,p_actor uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE q public.quotes%ROWTYPE; j uuid; t timestamptz;
BEGIN
  SELECT * INTO q FROM public.quotes WHERE id=p_quote_id FOR UPDATE;
  IF q.id IS NULL OR NOT q.is_latest_version OR q.commercial_status <> 'open' OR q.status NOT IN ('po_received','in_progress') THEN
    RAISE EXCEPTION 'Choose an open, accepted or in-progress quote.';
  END IF;
  SELECT id INTO j FROM public.schedule_jobs WHERE quote_id=q.id AND source_type='quote' FOR UPDATE;
  IF q.start_date IS DISTINCT FROM p_date AND EXISTS(SELECT 1 FROM public.schedule_visits WHERE job_id=j AND status <> 'cancelled') THEN
    RAISE EXCEPTION 'This job has a visit. Use Reschedule on the board to move or clear it.';
  END IF;
  UPDATE public.quotes SET start_date=p_date,start_alert_days=p_alert,updated_by=p_actor WHERE id=q.id;
  IF p_date IS NOT NULL THEN t:=public.ffts_ensure_first_quote_visit(q.id); END IF;
  RETURN t;
END $$;

CREATE TABLE public.quote_revisits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  reason text CHECK (length(reason)<=1000),
  requested_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  visit_id uuid UNIQUE REFERENCES public.schedule_visits(id) ON DELETE SET NULL,
  cleared_at timestamptz,
  cleared_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE INDEX quote_revisits_quote_idx ON public.quote_revisits(quote_id,requested_at DESC);
ALTER TABLE public.quote_revisits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_revisits FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.quote_revisits TO service_role;

CREATE VIEW public.quote_scheduling_state WITH (security_invoker=true) AS
SELECT q.id AS quote_id, f.starts_at AS first_visit_at,
  CASE WHEN r.id IS NOT NULL AND r.outstanding THEN 'Revisit required'
       WHEN r.id IS NOT NULL THEN 'Revisit booked'
       WHEN f.starts_at IS NOT NULL THEN 'Booked' ELSE 'Awaiting booking' END AS stage,
  CASE WHEN r.id IS NOT NULL THEN CASE WHEN NOT r.outstanding THEN r.starts_at END ELSE f.starts_at END AS visit_at,
  r.id AS revisit_id,r.reason, r.returned_minutes,j.id AS job_id,
  q.start_date IS NOT NULL AND j.id IS NOT NULL AND j.last_visit_removed_at IS NULL
    AND NOT EXISTS (SELECT FROM public.schedule_visits any_visit WHERE any_visit.job_id=j.id) AS can_recover
FROM public.quotes q
LEFT JOIN public.schedule_jobs j ON j.quote_id=q.id AND j.source_type='quote' AND j.status <> 'cancelled'
LEFT JOIN LATERAL (
  SELECT min(v.starts_at) AS starts_at FROM public.schedule_visits v
  WHERE v.job_id=j.id AND v.status <> 'cancelled'
    AND NOT EXISTS (SELECT FROM public.schedule_visit_backlog b WHERE b.visit_id=v.id)
    AND NOT EXISTS (SELECT FROM public.quote_revisits linked WHERE linked.visit_id=v.id)
) f ON TRUE
LEFT JOIN LATERAL (
  SELECT request.id,request.reason,v.starts_at,extract(epoch FROM (b.original_ends_at-b.original_starts_at))/60 AS returned_minutes,
    (v.id IS NULL OR v.status='cancelled' OR b.visit_id IS NOT NULL) AS outstanding
  FROM public.quote_revisits request
  LEFT JOIN public.schedule_visits v ON v.id=request.visit_id
  LEFT JOIN public.schedule_visit_backlog b ON b.visit_id=v.id
  WHERE request.quote_id=q.id AND request.cleared_at IS NULL AND v.status IS DISTINCT FROM 'completed'
  ORDER BY outstanding DESC,request.requested_at DESC,request.id LIMIT 1
) r ON TRUE
WHERE q.is_latest_version AND q.commercial_status='open'
AND q.status IN ('po_received','won','in_progress','completed_part');

REVOKE ALL ON public.quote_scheduling_state FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.quote_scheduling_state TO service_role;

CREATE FUNCTION public.ffts_change_quote_revisit(p_quote_id uuid,p_action text,p_request uuid,p_reason text,
  p_start timestamptz,p_end timestamptz,p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  q public.quotes%ROWTYPE; current_state public.quote_scheduling_state%ROWTYPE;
  r public.quote_revisits%ROWTYPE; j public.schedule_jobs%ROWTYPE;
  on_date date; original_duration interval; new_visit uuid; event_title text;
BEGIN
  SELECT * INTO q FROM public.quotes WHERE id=p_quote_id FOR UPDATE;
  SELECT * INTO current_state FROM public.quote_scheduling_state WHERE quote_id=q.id;
  IF current_state.quote_id IS NULL THEN RAISE EXCEPTION 'This quote is no longer active.'; END IF;
  IF p_action='flag' THEN
    IF current_state.stage='Revisit required' THEN RETURN; END IF;
    IF p_request IS DISTINCT FROM current_state.revisit_id THEN RAISE EXCEPTION 'The revisit changed. Refresh the quote.'; END IF;
    INSERT INTO public.quote_revisits (quote_id,reason,requested_by) VALUES(q.id,nullif(trim(p_reason),''),p_actor);
    event_title:='Revisit required';
  ELSE
    SELECT * INTO r FROM public.quote_revisits WHERE id=p_request AND quote_id=q.id FOR UPDATE;
    IF r.id IS NULL THEN RAISE EXCEPTION 'Choose an existing revisit request.'; END IF;
    IF p_action='clear' THEN
      IF r.cleared_at IS NOT NULL THEN RETURN; END IF;
      UPDATE public.quote_revisits SET cleared_at=now(),cleared_by=p_actor WHERE id=r.id;
      event_title:='Revisit requirement cleared';
    ELSIF p_action='book' THEN
      IF r.cleared_at IS NOT NULL OR r.id IS DISTINCT FROM current_state.revisit_id THEN
        RAISE EXCEPTION 'The revisit changed. Refresh the quote.';
      END IF;
      IF current_state.stage='Revisit booked' THEN RETURN; END IF;
      on_date:=(p_start AT TIME ZONE 'Europe/London')::date;
      IF p_start IS NULL OR p_end IS NULL OR p_end-p_start < interval '30 minutes'
        OR (p_end AT TIME ZONE 'Europe/London')::date <> on_date THEN
        RAISE EXCEPTION 'Choose a visit of at least 30 minutes on the same day.';
      END IF;
      IF q.start_date IS NULL OR current_state.first_visit_at IS NULL THEN RAISE EXCEPTION 'Book the first visit before booking the revisit.'; END IF;
      IF on_date < q.start_date THEN RAISE EXCEPTION 'Choose a revisit date on or after the first booking.'; END IF;
      SELECT * INTO j FROM public.schedule_jobs WHERE id=current_state.job_id FOR UPDATE;
      SELECT original_ends_at-original_starts_at INTO original_duration FROM public.schedule_visit_backlog WHERE visit_id=r.visit_id;
      IF original_duration IS NOT NULL THEN
        IF p_end-p_start <> original_duration THEN
          RAISE EXCEPTION 'Use the original visit duration when placing a returned visit.';
        END IF;
        PERFORM public.schedule_queued_visit_v1(gen_random_uuid(),r.visit_id,p_start,p_actor);
      ELSE
        IF on_date > j.end_date THEN
          UPDATE public.schedule_jobs SET end_date=on_date,updated_by=p_actor WHERE id=j.id;
        END IF;
        INSERT INTO public.schedule_visits(job_id,sequence_number,title,starts_at,ends_at,status,created_by,updated_by)
        SELECT j.id,coalesce(max(v.sequence_number),0)+1,j.title,p_start,p_end,'planned',p_actor,p_actor
        FROM public.schedule_visits v WHERE v.job_id=j.id RETURNING id INTO new_visit;
        UPDATE public.quote_revisits SET visit_id=new_visit WHERE id=r.id;
      END IF;
      event_title:='Revisit booked';
    ELSE RAISE EXCEPTION 'Unknown revisit action.';
    END IF;
  END IF;
  INSERT INTO public.quote_timeline_events(quote_id,quote_thread_id,quote_reference,event_type,title,description,actor_user_id)
    VALUES(q.id,coalesce(q.quote_thread_id,q.id),q.quote_reference,'revisit_'||p_action,event_title,
      CASE WHEN p_action='flag' THEN nullif(trim(p_reason),'') WHEN p_action='book' THEN to_char(p_start AT TIME ZONE 'Europe/London','DD Mon YYYY HH24:MI') END,p_actor);
END $$;

REVOKE ALL ON FUNCTION public.ffts_book_newly_dated_quote(),public.ffts_ensure_first_quote_visit(uuid),
  public.ffts_save_quote_booking(uuid,date,integer,uuid),public.ffts_change_quote_revisit(uuid,text,uuid,text,timestamptz,timestamptz,uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ffts_save_quote_booking(uuid,date,integer,uuid),
  public.ffts_change_quote_revisit(uuid,text,uuid,text,timestamptz,timestamptz,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.sync_operational_quote_schedule_job()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  resolved_reference TEXT;
  resolved_title TEXT;
  resolved_end_date DATE;
  resolved_job_id UUID;
  is_schedulable BOOLEAN;
BEGIN
  is_schedulable :=
    NEW.is_latest_version = TRUE
    AND NEW.commercial_status = 'open'
    AND NEW.start_date IS NOT NULL;

  IF NOT is_schedulable THEN
    UPDATE public.schedule_jobs
    SET
      status = 'cancelled',
      updated_by = COALESCE(NEW.updated_by, NEW.created_by),
      updated_at = NOW()
    WHERE quote_id = NEW.id
      AND source_type = 'quote';
    RETURN NEW;
  END IF;

  resolved_reference := COALESCE(
    NULLIF(BTRIM(NEW.base_quote_reference), ''),
    NEW.quote_reference
  );
  resolved_title := COALESCE(
    NULLIF(BTRIM(NEW.subject_line), ''),
    NULLIF(BTRIM(NEW.project_description), ''),
    'Quoted work'
  );
  resolved_end_date :=
    GREATEST(NEW.start_date + GREATEST(COALESCE(NEW.estimated_duration_days, 1), 1) - 1,
      (SELECT max((visit.starts_at AT TIME ZONE 'Europe/London')::date)
       FROM public.quote_revisits request JOIN public.schedule_visits visit ON visit.id=request.visit_id
       WHERE request.quote_id=NEW.id AND visit.status <> 'cancelled'
         AND NOT EXISTS (SELECT FROM public.schedule_visit_backlog b WHERE b.visit_id=visit.id)));

  UPDATE public.schedule_jobs
  SET
    job_reference = resolved_reference,
    title = resolved_title,
    description = NEW.project_description,
    site_address = NEW.site_address,
    status = CASE WHEN NEW.status = 'in_progress' THEN 'in_progress' ELSE 'scheduled' END,
    start_date = NEW.start_date,
    end_date = resolved_end_date,
    estimated_duration_minutes = NEW.estimated_duration_minutes,
    required_staff_count = NEW.required_staff_count,
    customer_id = NEW.customer_id,
    customer_site_id = NEW.customer_site_id,
    updated_by = COALESCE(NEW.updated_by, NEW.created_by),
    updated_at = NOW()
  WHERE quote_id = NEW.id
    AND source_type = 'quote'
  RETURNING id INTO resolved_job_id;

  IF resolved_job_id IS NULL THEN
    INSERT INTO public.schedule_jobs (
      job_reference,
      title,
      description,
      site_address,
      status,
      source_type,
      start_date,
      end_date,
      estimated_duration_minutes,
      required_staff_count,
      quote_id,
      customer_id,
      customer_site_id,
      created_by,
      updated_by
    )
    VALUES (
      resolved_reference,
      resolved_title,
      NEW.project_description,
      NEW.site_address,
      CASE WHEN NEW.status = 'in_progress' THEN 'in_progress' ELSE 'scheduled' END,
      'quote',
      NEW.start_date,
      resolved_end_date,
      NEW.estimated_duration_minutes,
      NEW.required_staff_count,
      NEW.id,
      NEW.customer_id,
      NEW.customer_site_id,
      NEW.created_by,
      COALESCE(NEW.updated_by, NEW.created_by)
    )
    ON CONFLICT (job_reference) DO UPDATE
    SET
      title = EXCLUDED.title,
      description = EXCLUDED.description,
      site_address = EXCLUDED.site_address,
      status = EXCLUDED.status,
      source_type = 'quote',
      start_date = EXCLUDED.start_date,
      end_date = EXCLUDED.end_date,
      estimated_duration_minutes = EXCLUDED.estimated_duration_minutes,
      required_staff_count = EXCLUDED.required_staff_count,
      quote_id = EXCLUDED.quote_id,
      customer_id = EXCLUDED.customer_id,
      customer_site_id = EXCLUDED.customer_site_id,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
    WHERE public.schedule_jobs.source_type = 'quote'
    RETURNING id INTO resolved_job_id;
  END IF;

  IF resolved_job_id IS NULL THEN
    RAISE EXCEPTION 'Scheduling job reference % is already owned by a non-Quote job.', resolved_reference;
  END IF;

  UPDATE public.schedule_visits
  SET
    status = 'cancelled',
    updated_by = COALESCE(NEW.updated_by, NEW.created_by),
    updated_at = NOW()
  WHERE job_id = resolved_job_id
    AND status <> 'cancelled'
    AND NOT EXISTS (SELECT FROM public.schedule_visit_backlog b WHERE b.visit_id=schedule_visits.id)
    AND (
      (starts_at AT TIME ZONE 'Europe/London')::DATE < NEW.start_date
      OR (starts_at AT TIME ZONE 'Europe/London')::DATE > resolved_end_date
    );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.schedule_queued_visit_v1(
  p_request_id UUID,
  p_visit_id UUID,
  p_starts_at TIMESTAMPTZ,
  p_actor_user_id UUID
)
RETURNS TABLE (
  visit_id UUID,
  job_id UUID,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  job_start_date DATE,
  job_end_date DATE
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_visit public.schedule_visits%ROWTYPE;
  v_backlog public.schedule_visit_backlog%ROWTYPE;
  v_job_seed public.schedule_jobs%ROWTYPE;
  v_job public.schedule_jobs%ROWTYPE;
  v_quote public.quotes%ROWTYPE;
  v_existing public.schedule_visit_transition_requests%ROWTYPE;
  v_target_date DATE;
  v_new_start DATE;
  v_new_end DATE;
  v_resolved_ends TIMESTAMPTZ;
  v_input_hash TEXT;
  v_result JSONB;
BEGIN
  IF p_request_id IS NULL OR p_visit_id IS NULL OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'A request, visit, and actor are required.';
  END IF;
  IF p_starts_at IS NULL THEN
    RAISE EXCEPTION 'INVALID_VISIT_WINDOW'
      USING ERRCODE = 'P0001';
  END IF;

  v_input_hash := md5(
    concat_ws(
      '|',
      p_visit_id::TEXT,
      'schedule',
      p_starts_at::TEXT
    )
  );
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::TEXT, 0));

  SELECT *
  INTO v_existing
  FROM public.schedule_visit_transition_requests AS transition
  WHERE transition.request_id = p_request_id;

  IF FOUND THEN
    IF v_existing.action <> 'schedule'
       OR v_existing.visit_id <> p_visit_id
       OR v_existing.input_hash <> v_input_hash THEN
      RAISE EXCEPTION 'REQUEST_ID_REUSED'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN QUERY
    SELECT
      (v_existing.result->>'visit_id')::UUID,
      (v_existing.result->>'job_id')::UUID,
      (v_existing.result->>'starts_at')::TIMESTAMPTZ,
      (v_existing.result->>'ends_at')::TIMESTAMPTZ,
      (v_existing.result->>'job_start_date')::DATE,
      (v_existing.result->>'job_end_date')::DATE;
    RETURN;
  END IF;

  SELECT *
  INTO v_visit
  FROM public.schedule_visits AS visit
  WHERE visit.id = p_visit_id;

  IF v_visit.id IS NULL THEN
    RAISE EXCEPTION 'VISIT_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_job_seed
  FROM public.schedule_jobs AS job
  WHERE job.id = v_visit.job_id;

  IF v_job_seed.id IS NULL THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;

  v_target_date := (p_starts_at AT TIME ZONE 'Europe/London')::DATE;

  IF v_job_seed.source_type = 'quote' THEN
    -- Match the authoritative Quote -> job -> visit lock order used by sync.
    SELECT *
    INTO v_quote
    FROM public.quotes AS quote
    WHERE quote.id = v_job_seed.quote_id
    FOR UPDATE;

    IF v_quote.id IS NULL
       OR v_quote.is_latest_version IS DISTINCT FROM TRUE
       OR v_quote.commercial_status IS DISTINCT FROM 'open'
       OR v_quote.start_date IS NULL THEN
      RAISE EXCEPTION 'QUOTE_NOT_SCHEDULABLE'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT *
    INTO v_job
    FROM public.schedule_jobs AS job
    WHERE job.id = v_visit.job_id
    FOR UPDATE;
    IF v_job.source_type <> 'quote'
       OR v_job.quote_id IS DISTINCT FROM v_quote.id THEN
      RAISE EXCEPTION 'JOB_CHANGED'
        USING ERRCODE = 'P0001';
    END IF;
  ELSE
    SELECT *
    INTO v_job
    FROM public.schedule_jobs AS job
    WHERE job.id = v_visit.job_id
    FOR UPDATE;
    IF v_job.source_type = 'quote'
       OR v_job.status IN ('completed', 'cancelled') THEN
      RAISE EXCEPTION 'JOB_NOT_SCHEDULABLE'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT *
  INTO v_visit
  FROM public.schedule_visits AS visit
  WHERE visit.id = p_visit_id
  FOR UPDATE;
  IF v_visit.id IS NULL OR v_visit.job_id <> v_job.id THEN
    RAISE EXCEPTION 'VISIT_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_visit.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'VISIT_NOT_QUEUEABLE'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_backlog
  FROM public.schedule_visit_backlog AS backlog
  WHERE backlog.visit_id = p_visit_id
  FOR UPDATE;
  IF v_backlog.visit_id IS NULL THEN
    RAISE EXCEPTION 'VISIT_NOT_QUEUED'
      USING ERRCODE = 'P0001';
  END IF;
  v_resolved_ends := p_starts_at
    + (v_backlog.original_ends_at - v_backlog.original_starts_at);
  IF (p_starts_at AT TIME ZONE 'Europe/London')::DATE
     <> (v_resolved_ends AT TIME ZONE 'Europe/London')::DATE THEN
    RAISE EXCEPTION 'VISIT_MUST_FIT_ONE_DAY'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_job.source_type = 'quote' AND EXISTS (
    SELECT FROM public.quote_revisits r WHERE r.visit_id=v_visit.id
  ) THEN
    IF v_target_date < v_quote.start_date THEN
      RAISE EXCEPTION 'A revisit must be on or after the first booking.';
    END IF;
    v_new_start := v_job.start_date;
    v_new_end := greatest(v_job.end_date,v_target_date);
    UPDATE public.schedule_jobs SET end_date=v_new_end,updated_by=p_actor_user_id,updated_at=now()
      WHERE schedule_jobs.id=v_job.id RETURNING * INTO v_job;
  ELSIF v_job.source_type = 'quote' THEN
    v_new_start := LEAST(v_quote.start_date, v_target_date);
    v_new_end := GREATEST(
      v_quote.start_date
        + GREATEST(COALESCE(v_quote.estimated_duration_days, 1), 1) - 1,
      v_target_date
    );

    UPDATE public.quotes
    SET
      start_date = v_new_start,
      estimated_duration_days = (v_new_end - v_new_start) + 1,
      updated_by = p_actor_user_id,
      updated_at = NOW()
    WHERE quotes.id = v_quote.id;

    SELECT *
    INTO v_job
    FROM public.schedule_jobs AS job
    WHERE job.id = v_visit.job_id;
  ELSE
    v_new_start := LEAST(v_job.start_date, v_target_date);
    v_new_end := GREATEST(v_job.end_date, v_target_date);

    UPDATE public.schedule_jobs
    SET
      start_date = v_new_start,
      end_date = v_new_end,
      updated_by = p_actor_user_id,
      updated_at = NOW()
    WHERE schedule_jobs.id = v_job.id
    RETURNING * INTO v_job;
  END IF;

  -- Remove the marker inside this transaction before updating the immutable
  -- visit snapshot. Other transactions cannot observe the deletion until commit.
  DELETE FROM public.schedule_visit_backlog AS backlog
  WHERE backlog.visit_id = v_visit.id;

  UPDATE public.schedule_visits
  SET
    starts_at = p_starts_at,
    ends_at = v_resolved_ends,
    updated_by = p_actor_user_id,
    updated_at = NOW()
  WHERE schedule_visits.id = v_visit.id;

  INSERT INTO public.schedule_visit_transition_events (
    visit_id,
    job_id,
    action,
    actor_user_id,
    from_starts_at,
    from_ends_at,
    to_starts_at,
    to_ends_at
  )
  VALUES (
    v_visit.id,
    v_visit.job_id,
    'schedule',
    p_actor_user_id,
    v_visit.starts_at,
    v_visit.ends_at,
    p_starts_at,
    v_resolved_ends
  );

  v_result := jsonb_build_object(
    'visit_id', v_visit.id,
    'job_id', v_visit.job_id,
    'starts_at', p_starts_at,
    'ends_at', v_resolved_ends,
    'job_start_date', v_job.start_date,
    'job_end_date', v_job.end_date
  );

  INSERT INTO public.schedule_visit_transition_requests (
    request_id,
    action,
    visit_id,
    actor_user_id,
    input_hash,
    result
  )
  VALUES (
    p_request_id,
    'schedule',
    v_visit.id,
    p_actor_user_id,
    v_input_hash,
    v_result
  );

  RETURN QUERY
  SELECT
    v_visit.id,
    v_visit.job_id,
    p_starts_at,
    v_resolved_ends,
    v_job.start_date,
    v_job.end_date;
END;
$$;

-- Quote form updates run with the authenticated role. The Scheduling board has
-- its own manager-checked planning-range and placement transactions.
CREATE FUNCTION public.ffts_guard_quote_form_range() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF current_setting('role',true)='authenticated' AND OLD.start_date IS NOT NULL
    AND (OLD.start_date IS DISTINCT FROM NEW.start_date OR OLD.estimated_duration_days IS DISTINCT FROM NEW.estimated_duration_days)
    AND EXISTS (
      SELECT FROM public.schedule_jobs j JOIN public.schedule_visits v ON v.job_id=j.id
      WHERE j.quote_id=OLD.id AND v.status <> 'cancelled'
        AND (OLD.start_date IS DISTINCT FROM NEW.start_date OR
          (v.starts_at AT TIME ZONE 'Europe/London')::date > NEW.start_date+greatest(coalesce(NEW.estimated_duration_days,1),1)-1)
    ) THEN RAISE EXCEPTION 'This job has a visit. Use Reschedule on the board to change its planning dates.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_quote_form_visits BEFORE UPDATE OF start_date,estimated_duration_days ON public.quotes
FOR EACH ROW EXECUTE FUNCTION public.ffts_guard_quote_form_range();
REVOKE ALL ON FUNCTION public.ffts_guard_quote_form_range() FROM PUBLIC,anon,authenticated;

COMMIT;
