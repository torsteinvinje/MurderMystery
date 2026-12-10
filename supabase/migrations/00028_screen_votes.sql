-- ============================================================================
-- MIGRASJON 00028 — Avstemning på storskjermen
--
-- På storskjerm-fester logger ingen gjester inn, så de kan ikke stemme i
-- appen. I stedet sier alle hvem de tror er morderen, og verten legger inn
-- stemmene på PC-en som viser storskjermen (+ og −). Skjermen viser tellingen
-- live, og i neste fase («Avsløringen») resultatet — før den røde knappen.
--
-- Endringer:
--   • suspects.votes: antall stemmer på hver mistenkt i denne festen.
--   • screen_get_game returnerer nå også votes per mistenkt. Ellers identisk
--     med 00025: fortsatt ingen secret, alibi eller is_killer, og løsningen
--     bare når status = 'revealed'.
--   • screen_set_vote(p_game_id, p_suspect_id, p_delta): +1 eller −1, aldri
--     under 0. Samme port som de andre skjermfunksjonene: innlogget, og bare
--     fester der owner_id = auth.uid().
--
-- Stemmetallet røper ingenting om hvem morderen er — det er rommets gjetning.
-- Kolonnen er ikke med i kolonne-grantene på suspects, så klienten kan
-- uansett ikke lese den direkte, bare via screen_get_game.
--
-- Trygg å kjøre flere ganger.
-- ============================================================================

alter table suspects add column if not exists votes int not null default 0;

do $$ begin
  alter table suspects add constraint suspects_votes_check check (votes >= 0);
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 1) Det storskjermen viser — nå med stemmer
-- ----------------------------------------------------------------------------

create or replace function screen_get_game(p_game_id uuid)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_game   games;
  v_reveal json := null;
begin
  if v_uid is null then
    raise exception 'Ikke innlogget';
  end if;

  select * into v_game from games where id = p_game_id and owner_id = v_uid;
  if not found then
    raise exception 'Fant ikke festen på kontoen din';
  end if;

  -- Løsningen: KUN etter at verten har trykket på den røde knappen.
  if v_game.status = 'revealed' then
    select json_build_object(
      'killer', json_build_object('id', s.id, 'name', s.name, 'tagline', s.tagline),
      'resolution', v_game.resolution
    ) into v_reveal
    from suspects s
    where s.game_id = v_game.id and s.is_killer
    limit 1;
  end if;

  return json_build_object(
    'game', json_build_object(
      'id', v_game.id, 'code', v_game.code, 'title', v_game.title,
      'intro', v_game.intro, 'status', v_game.status, 'phase', v_game.phase
    ),
    -- Det alle på festen får vite, pluss rommets stemmer.
    'suspects', (
      select coalesce(json_agg(json_build_object(
        'id', s.id, 'sort_order', s.sort_order, 'name', s.name,
        'tagline', s.tagline, 'public_info', s.public_info, 'votes', s.votes
      ) order by s.sort_order, s.created_at), '[]'::json)
      from suspects s
      where s.game_id = v_game.id
    ),
    -- Bare bevis verten har avslørt (samme filter som get_public_polaroids).
    'polaroids', (
      select coalesce(json_agg(json_build_object(
        'id', pol.id, 'sort_order', pol.sort_order, 'title', pol.title,
        'caption', pol.caption, 'image_url', pol.image_url
      ) order by pol.sort_order, pol.created_at), '[]'::json)
      from polaroids pol
      where pol.game_id = v_game.id
        and pol.revealed
    ),
    'reveal', v_reveal
  );
end $$;

-- ----------------------------------------------------------------------------
-- 2) Legg til / trekk fra én stemme
-- ----------------------------------------------------------------------------

create or replace function screen_set_vote(p_game_id uuid, p_suspect_id uuid, p_delta int)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_game  games;
  v_votes int;
begin
  if v_uid is null then
    raise exception 'Ikke innlogget';
  end if;

  select * into v_game from games where id = p_game_id and owner_id = v_uid;
  if not found then
    raise exception 'Fant ikke festen på kontoen din';
  end if;

  if p_delta is null or p_delta not in (-1, 1) then
    raise exception 'En stemme er +1 eller −1';
  end if;

  update suspects
     set votes = greatest(0, votes + p_delta)
   where id = p_suspect_id and game_id = v_game.id
  returning votes into v_votes;
  if not found then
    raise exception 'Ukjent mistenkt';
  end if;

  perform _poke(v_game.id, 'votes');
  return json_build_object('ok', true, 'votes', v_votes);
end $$;

revoke execute on function screen_set_vote(uuid, uuid, int) from public, anon;
grant execute on function screen_set_vote(uuid, uuid, int) to authenticated;

select record_migration('00028_screen_votes', 'avstemning på storskjermen: verten legger inn stemmer på PC-en');
