BEGIN;
SET LOCAL lock_timeout = '5s';

-- Append-only snapshots for changes to estimator access, workbook policy and internal figures.
CREATE TABLE enquiries.settings_history (
  revision integer PRIMARY KEY CHECK (revision > 0),
  types jsonb NOT NULL,
  estimators uuid[] NOT NULL,
  actor uuid NOT NULL REFERENCES public.profiles(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE enquiries.estimates (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enquiry_id uuid NOT NULL REFERENCES enquiries.records(id),
  actor uuid NOT NULL REFERENCES public.profiles(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  amount_pence bigint CHECK (amount_pence BETWEEN 0 AND 999999999),
  crew integer CHECK (crew BETWEEN 1 AND 999),
  site_minutes integer CHECK (site_minutes BETWEEN 0 AND 600000),
  travel_minutes integer CHECK (travel_minutes BETWEEN 0 AND 600000),
  extra_plant text NOT NULL CHECK (length(extra_plant) <= 1000)
);
CREATE INDEX ON enquiries.estimates(enquiry_id,sequence DESC);
ALTER TABLE enquiries.settings_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries.estimates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON enquiries.settings_history, enquiries.estimates FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE enquiries.estimates_sequence_seq FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
