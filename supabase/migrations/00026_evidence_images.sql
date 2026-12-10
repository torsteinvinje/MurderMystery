-- ============================================================================
-- MIGRASJON 00026 — Bevisbilder: last opp bilder rett fra telefonen
--
-- Til nå kunne et bevis bare ha en bilde-URL som verten limte inn fra et
-- annet sted. Nå kan verten (og forfatteren i verkstedet) ta et bilde og laste
-- det opp direkte. Bildet havner i Supabase Storage, og adressen lagres i
-- image_url akkurat som en innlimt lenke — ingen tabeller endres.
--
-- Oppsett: én lagringsbøtte, «evidence».
--   • Offentlig lesbar: TV-en og gjestenes telefoner må kunne vise bildet.
--     Filnavnene er tilfeldige UUID-er (src/lib/upload.js), og bøtta kan ikke
--     listes, så et bilde av et bevis som ikke er avslørt ennå kan ikke
--     gjettes. Gjestene får adressen først når verten avslører beviset
--     (get_public_polaroids / screen_get_game filtrerer på revealed).
--   • Bare bilder (jpeg/png/webp), maks 5 MB. Nettleseren krymper bildet og
--     lagrer det som JPEG før opplasting, så det er normalt langt under.
--   • Bare innloggede kontoer kan laste opp, og bare i en mappe med sin egen
--     bruker-id. De kan slette sine egne bilder, ingen andres.
--   • Ingen SELECT-policy: bøtta kan ikke listes via API-et. Offentlige
--     bøtter serverer enkeltfiler uten å gå via RLS.
--
-- Trygg å kjøre flere ganger.
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('evidence', 'evidence', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Innlogget bruker: last opp i egen mappe, «<bruker-id>/<tilfeldig>.jpg».
drop policy if exists evidence_upload_own_folder on storage.objects;
create policy evidence_upload_own_folder on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Innlogget bruker: slett egne bilder.
drop policy if exists evidence_delete_own on storage.objects;
create policy evidence_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

select record_migration('00026_evidence_images', 'bevisbilder: last opp til Supabase Storage');
