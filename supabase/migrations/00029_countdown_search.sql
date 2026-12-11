-- ============================================================================
-- MIGRASJON 00029 — Nedtelling og ransakings-avstemning
--
-- To nye ting på storskjermen:
--
--   1) NEDTELLING. Verten starter en nedtelling (f.eks. 60 minutter) fra
--      telefonen eller PC-en, og storskjermen viser minutter og sekunder.
--      Lagres som to kolonner på games:
--        • timer_ends_at — når nedtellingen når null (satt = går nå)
--        • timer_left_s  — sekunder igjen mens den står på pause
--      Ingen av dem satt = ingen nedtelling. Skjermen regner selv ned fra
--      timer_ends_at, og får serverens klokke (now) med for å rette opp en
--      PC-klokke som går feil.
--
--   2) RANSAKINGEN. En egen fase ('ransaking') der rommet stemmer over hvem
--      som skal ransakes; de tre med flest stemmer tømmer lommene. Stemmene
--      ligger i suspects.search_votes, adskilt fra drapsstemmene (votes), og
--      legges inn på storskjerm-PC-en akkurat som dem.
--
-- Endringer:
--   • games.timer_ends_at, games.timer_left_s, suspects.search_votes.
--   • _set_timer: felles logikk for start/pause/fortsett/stopp.
--   • host_set_timer (verten, med host_token) og screen_set_timer
--     (storskjermen, innlogget eier) — samme porter som resten.
--   • screen_set_search_vote: +1/−1 ransakingsstemme (som screen_set_vote).
--   • host_set_phase godtar 'ransaking'.
--   • host_get_game og screen_get_game returnerer nedtellingen;
--     screen_get_game også search_votes. Fortsatt ingen secret, alibi eller
--     is_killer, og løsningen bare når status = 'revealed'.
--
-- Hverken nedtellingen eller stemmene røper noe om hvem morderen er.
-- Trygg å kjøre flere ganger.
-- ============================================================================

alter table games add column if not exists timer_ends_at timestamptz;
alter table games add column if not exists timer_left_s int;
alter table suspects add column if not exists search_votes int not null default 0;

do $$ begin
  alter table suspects add constraint suspects_search_votes_check check (search_votes >= 0);
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 1) Nedtellingen
-- ----------------------------------------------------------------------------

-- Felles for verten og storskjermen. Kalles bare fra funksjonene under, som
-- har sjekket hvem som spør. p_action:
--   'start'  — start på nytt med p_minutes minutter
--   'pause'  — frys tiden som er igjen
--   'resume' — fortsett fra der den ble frosset
--   'stop'   — fjern nedtellingen fra skjermen
create or replace function _set_timer(p_game_id uuid, p_action text, p_minutes int)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_game games;
begin
  select * into v_game from games where id = p_game_id;

  if p_action = 'start' then
    if p_minutes is null or p_minutes < 1 or p_minutes > 600 then
      raise exception 'Nedtellingen må være mellom 1 og 600 minutter';
    end if;
    update games set timer_ends_at = now() + make_interval(mins => p_minutes),
                     timer_left_s = null
     where id = p_game_id;
  elsif p_action = 'pause' then
    if v_game.timer_ends_at is not null then
      update games set timer_left_s = greatest(0, ceil(extract(epoch from v_game.timer_ends_at - now()))::int),
                       timer_ends_at = null
       where id = p_game_id;
    end if;
  elsif p_action = 'resume' then
    if v_game.timer_left_s is not null then
      update games set timer_ends_at = now() + make_interval(secs => v_game.timer_left_s),
                       timer_left_s = null
       where id = p_game_id;
    end if;
  elsif p_action = 'stop' then
    update games set timer_ends_at = null, timer_left_s = null where id = p_game_id;
  else
    raise exception 'Ukjent valg for nedtellingen: %', p_action;
  end if;

  perform _poke(p_game_id, 'timer');
  select * into v_game from games where id = p_game_id;
  return json_build_object('ok', true, 'timer_ends_at', v_game.timer_ends_at,
                           'timer_left_s', v_game.timer_left_s, 'now', now());
end $$;

revoke execute on function _set_timer(uuid, text, int) from public, anon, authenticated;

-- Fra vertens telefon (host_token, som alle andre host_*-funksjoner).
create or replace function host_set_timer(p_host_token uuid, p_action text, p_minutes int default 60)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_game games := _host_game(p_host_token);
begin
  return _set_timer(v_game.id, p_action, p_minutes);
end $$;

grant execute on function host_set_timer(uuid, text, int) to anon, authenticated;

-- Fra storskjerm-PC-en (innlogget, bare egne fester).
create or replace function screen_set_timer(p_game_id uuid, p_action text, p_minutes int default 60)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Ikke innlogget';
  end if;
  if not exists (select 1 from games where id = p_game_id and owner_id = v_uid) then
    raise exception 'Fant ikke festen på kontoen din';
  end if;
  return _set_timer(p_game_id, p_action, p_minutes);
end $$;

revoke execute on function screen_set_timer(uuid, text, int) from public, anon;
grant execute on function screen_set_timer(uuid, text, int) to authenticated;

-- ----------------------------------------------------------------------------
-- 2) Ransakingsstemmer (som screen_set_vote, men i search_votes)
-- ----------------------------------------------------------------------------

create or replace function screen_set_search_vote(p_game_id uuid, p_suspect_id uuid, p_delta int)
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
     set search_votes = greatest(0, search_votes + p_delta)
   where id = p_suspect_id and game_id = v_game.id
  returning search_votes into v_votes;
  if not found then
    raise exception 'Ukjent mistenkt';
  end if;

  perform _poke(v_game.id, 'votes');
  return json_build_object('ok', true, 'search_votes', v_votes);
end $$;

revoke execute on function screen_set_search_vote(uuid, uuid, int) from public, anon;
grant execute on function screen_set_search_vote(uuid, uuid, int) to authenticated;

-- ----------------------------------------------------------------------------
-- 3) Ny fase: 'ransaking' (mellom etterforskningen og avstemningen)
-- ----------------------------------------------------------------------------

create or replace function host_set_phase(p_host_token uuid, p_phase text)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_game games := _host_game(p_host_token);
begin
  if p_phase not in ('velkommen', 'roller', 'mingling', 'ledetraader',
                     'forhor', 'ransaking', 'avstemning', 'avsloring') then
    raise exception 'Ukjent fase: %', p_phase;
  end if;

  update games set phase = p_phase where id = v_game.id;
  perform _poke(v_game.id, 'phase');
  return json_build_object('ok', true, 'phase', p_phase);
end $$;

-- ----------------------------------------------------------------------------
-- 4) Det verten ser — nå med nedtellingen (ellers som 00007)
-- ----------------------------------------------------------------------------

create or replace function host_get_game(p_host_token uuid)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_game games := _host_game(p_host_token);
begin
  return json_build_object(
    'id', v_game.id, 'code', v_game.code, 'status', v_game.status,
    'phase', v_game.phase, 'title', v_game.title, 'intro', v_game.intro,
    'resolution', v_game.resolution, 'runbook', coalesce(v_game.runbook, ''),
    'created_at', v_game.created_at,
    'timer_ends_at', v_game.timer_ends_at, 'timer_left_s', v_game.timer_left_s,
    'now', now()
  );
end $$;

-- ----------------------------------------------------------------------------
-- 5) Det storskjermen viser — nå med nedtelling og ransakingsstemmer
--    (ellers identisk med 00028)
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
      'intro', v_game.intro, 'status', v_game.status, 'phase', v_game.phase,
      'timer_ends_at', v_game.timer_ends_at, 'timer_left_s', v_game.timer_left_s
    ),
    -- Serverens klokke, så skjermen kan telle riktig selv om PC-klokka ikke gjør det.
    'now', now(),
    -- Det alle på festen får vite, pluss rommets stemmer.
    'suspects', (
      select coalesce(json_agg(json_build_object(
        'id', s.id, 'sort_order', s.sort_order, 'name', s.name,
        'tagline', s.tagline, 'public_info', s.public_info,
        'votes', s.votes, 'search_votes', s.search_votes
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

select record_migration('00029_countdown_search', 'nedtelling og ransakings-avstemning på storskjermen');
