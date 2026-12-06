-- New acceptances are covered immediately. Historical eligibility is previewed before opt-in.
CREATE TABLE public.quote_booking_reminder_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  accepted_from timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.quote_booking_reminder_settings DEFAULT VALUES;
CREATE TABLE public.quote_booking_reminder_delivery (
  quote_thread_id uuid PRIMARY KEY,
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  in_app_at timestamptz,
  email_state text NOT NULL DEFAULT 'pending'
    CHECK (email_state IN ('pending','sending','sent','skipped','uncertain')),
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  email_attempted_at timestamptz,
  problem text
);
ALTER TABLE public.quote_booking_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_booking_reminder_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_booking_reminder_settings, public.quote_booking_reminder_delivery FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.quote_booking_reminder_settings, public.quote_booking_reminder_delivery TO service_role;
