BEGIN;

ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE public.quotes ADD COLUMN IF NOT EXISTS no_charge_reason text;

CREATE TABLE IF NOT EXISTS public.quote_finance_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  quote_thread_id uuid NOT NULL,
  effective_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  baseline boolean NOT NULL DEFAULT false,
  workflow_event boolean NOT NULL DEFAULT true,
  snapshot jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS quote_finance_history_thread_date ON public.quote_finance_history(quote_thread_id, effective_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.quote_job_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_thread_id uuid NOT NULL,
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE RESTRICT,
  cost_date date NOT NULL,
  category text NOT NULL CHECK(category IN ('materials','subcontractor','plant','vehicle','labour','other')),
  description text NOT NULL CHECK(length(trim(description)) > 0),
  supplier text,
  amount numeric(12,2) NOT NULL CHECK(amount > 0),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quote_job_costs_thread_date ON public.quote_job_costs(quote_thread_id, cost_date);

CREATE TABLE IF NOT EXISTS public.quote_labour_cost_rates (
  effective_from date PRIMARY KEY,
  hourly_rate numeric(12,2) NOT NULL CHECK(hourly_rate > 0),
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.quote_finance_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_job_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_labour_cost_rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_finance_history, public.quote_job_costs, public.quote_labour_cost_rates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.quote_finance_history, public.quote_job_costs, public.quote_labour_cost_rates TO authenticated;
GRANT ALL ON public.quote_finance_history, public.quote_job_costs, public.quote_labour_cost_rates TO service_role;
DROP POLICY IF EXISTS finance_history_read ON public.quote_finance_history;
CREATE POLICY finance_history_read ON public.quote_finance_history FOR SELECT TO authenticated USING (public.effective_has_module_permission('quotes'));
DROP POLICY IF EXISTS job_cost_read ON public.quote_job_costs;
CREATE POLICY job_cost_read ON public.quote_job_costs FOR SELECT TO authenticated USING (public.effective_has_module_permission('quotes'));
DROP POLICY IF EXISTS labour_rate_read ON public.quote_labour_cost_rates;
CREATE POLICY labour_rate_read ON public.quote_labour_cost_rates FOR SELECT TO authenticated USING (public.effective_has_module_permission('quotes'));

CREATE OR REPLACE FUNCTION public.quote_finance_dates() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status IN ('po_received','in_progress','completed_part','completed_full') THEN
      NEW.accepted := true;
      -- Do not manufacture acceptance dates when jumping directly to a later stage.
      IF NEW.status = 'po_received' THEN NEW.accepted_at := coalesce(NEW.accepted_at, now()); END IF;
    END IF;
    IF NEW.status = 'in_progress' THEN NEW.started_at := coalesce(NEW.started_at, now()); NEW.started := true; END IF;
    IF NEW.status = 'completed_full' THEN NEW.completed_at := coalesce(NEW.completed_at, now()); END IF;
    IF NEW.status IN ('po_received','in_progress','completed_part') THEN NEW.completed_at := NULL; END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS quote_finance_dates ON public.quotes;
CREATE TRIGGER quote_finance_dates BEFORE INSERT OR UPDATE ON public.quotes FOR EACH ROW EXECUTE FUNCTION public.quote_finance_dates();

-- Only the trigger owner may append snapshots; clients cannot forge financial history.
CREATE OR REPLACE FUNCTION public.capture_quote_finance_history() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE effective timestamptz := clock_timestamp(); customer_name text; workflow boolean := true;
BEGIN
  IF NOT NEW.is_latest_version THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    -- A revision inherits job progress; it changes the commercial version, not the work stage.
    workflow := NOT EXISTS (SELECT 1 FROM public.quote_finance_history h WHERE h.quote_thread_id=coalesce(NEW.quote_thread_id,NEW.id));
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.status, NEW.total, NEW.customer_id, NEW.subject_line, NEW.project_description, NEW.accepted_at, NEW.started_at, NEW.completed_at, NEW.no_charge_reason)
       IS NOT DISTINCT FROM
       (OLD.status, OLD.total, OLD.customer_id, OLD.subject_line, OLD.project_description, OLD.accepted_at, OLD.started_at, OLD.completed_at, OLD.no_charge_reason) THEN RETURN NEW; END IF;
    workflow := NEW.status IS DISTINCT FROM OLD.status OR (NEW.status='po_received' AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at) OR (NEW.status='in_progress' AND NEW.started_at IS DISTINCT FROM OLD.started_at) OR (NEW.status='completed_full' AND NEW.completed_at IS DISTINCT FROM OLD.completed_at);
    IF workflow THEN
      effective := CASE NEW.status WHEN 'po_received' THEN coalesce(NEW.accepted_at,effective)
        WHEN 'in_progress' THEN coalesce(NEW.started_at,effective)
        WHEN 'completed_full' THEN coalesce(NEW.completed_at,effective) ELSE effective END;
    END IF;
  END IF;
  SELECT company_name INTO customer_name FROM public.customers WHERE id = NEW.customer_id;
  INSERT INTO public.quote_finance_history(quote_id,quote_thread_id,effective_at,workflow_event,snapshot)
  VALUES (NEW.id,coalesce(NEW.quote_thread_id,NEW.id),effective,workflow,to_jsonb(NEW) || jsonb_build_object('customer_name',customer_name));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.quote_finance_dates(), public.capture_quote_finance_history() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS capture_quote_finance_history ON public.quotes;
CREATE TRIGGER capture_quote_finance_history AFTER INSERT OR UPDATE ON public.quotes FOR EACH ROW EXECUTE FUNCTION public.capture_quote_finance_history();

INSERT INTO public.quote_finance_history(quote_id,quote_thread_id,effective_at,baseline,snapshot)
SELECT q.id,coalesce(q.quote_thread_id,q.id),clock_timestamp(),true,to_jsonb(q) || jsonb_build_object('customer_name',c.company_name)
FROM public.quotes q LEFT JOIN public.customers c ON c.id=q.customer_id WHERE q.is_latest_version AND NOT EXISTS (SELECT 1 FROM public.quote_finance_history h WHERE h.quote_id=q.id);

COMMENT ON TABLE public.quote_finance_history IS 'Financial quote snapshots from installation forward. Baselines do not assert earlier historical status or value.';
COMMENT ON TABLE public.quote_job_costs IS 'Actual job costs, net of VAT, independent of customer selling-price line items. Append-only through the protected server finance endpoint.';
COMMIT;
