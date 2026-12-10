-- Reverserer 00026_evidence_images.sql: fjerner opplastingsreglene, så ingen
-- kan laste opp flere bilder. Bøtta og bildene i den blir liggende (bevis i
-- eksisterende fester peker på dem). Vil du fjerne alt: tøm og slett bøtta
-- «evidence» under Storage i Supabase-dashbordet.
drop policy if exists evidence_upload_own_folder on storage.objects;
drop policy if exists evidence_delete_own on storage.objects;

delete from schema_migrations where version = '00026_evidence_images';
