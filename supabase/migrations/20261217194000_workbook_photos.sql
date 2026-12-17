-- The private workbook-photos bucket is provisioned separately. Only the server can access these objects.
BEGIN;
CREATE TABLE IF NOT EXISTS workbooks_pilot.photo_versions (
 run_id uuid NOT NULL REFERENCES workbooks_pilot.runs(id) ON DELETE CASCADE,
 photo_id text NOT NULL CHECK (photo_id ~ '^[a-zA-Z0-9_-]{1,96}$'),
 version integer NOT NULL CHECK (version >= 0),
 author uuid REFERENCES public.profiles(id),
 created timestamptz NOT NULL DEFAULT clock_timestamp(),
 object_path text UNIQUE,
 thumbnail text NOT NULL CHECK (length(thumbnail)<=560000 AND thumbnail LIKE 'data:image/jpeg;base64,%'),
 fingerprint text NOT NULL,
 PRIMARY KEY(run_id,photo_id,version),
 CHECK ((version=0 AND author IS NULL AND object_path IS NULL) OR
        (version>0 AND author IS NOT NULL AND object_path IS NOT NULL))
);
ALTER TABLE workbooks_pilot.photo_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON workbooks_pilot.photo_versions FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
