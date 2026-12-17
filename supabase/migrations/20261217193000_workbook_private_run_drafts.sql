-- Private editing state only; does not sign records or create official revisions/events/transitions.
BEGIN;
CREATE TABLE IF NOT EXISTS workbooks_pilot.run_drafts (
  actor uuid NOT NULL REFERENCES public.profiles(id),
  run_id uuid NOT NULL REFERENCES workbooks_pilot.runs(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  base_revision integer NOT NULL CHECK (base_revision > 0),
  stage text NOT NULL CHECK (stage IN ('survey', 'assessment', 'job-sheet')),
  template_version integer NOT NULL CHECK (template_version > 0),
  body jsonb,
  cursor jsonb NOT NULL DEFAULT '{"sectionId":"","scrollTop":0}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor, run_id),
  CHECK (body IS NULL OR jsonb_typeof(body) = 'object')
);
-- Null bodies are versioned tombstones: a stale tab cannot recreate a discarded draft.
ALTER TABLE workbooks_pilot.run_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON workbooks_pilot.run_drafts FROM PUBLIC, anon, authenticated;
-- Keep a version even after discarding/publishing the existing private Designer draft.
CREATE TABLE IF NOT EXISTS workbooks_pilot.designer_draft_state (
  actor uuid PRIMARY KEY REFERENCES public.profiles(id),
  version integer NOT NULL CHECK (version > 0),
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE workbooks_pilot.designer_draft_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON workbooks_pilot.designer_draft_state FROM PUBLIC, anon, authenticated;
COMMIT;
