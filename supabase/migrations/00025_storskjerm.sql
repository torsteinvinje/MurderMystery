-- ============================================================================
-- MIGRASJON 00025 — Storskjerm: vis festen på en TV, uten at gjestene logger inn
--
-- Bruksmønsteret dette løser: verten styrer kvelden fra telefonen, og en PC
-- koblet til TV-en viser åstedsrapporten, de mistenkte, bevisene og til slutt
-- avsløringen for hele rommet. Gjestene trenger ingen kode og ingen telefon.
--
-- Hvordan PC-en vet hvilken fest den skal vise: verten logger inn på SAMME
-- konto på PC-en (/konto.html) og åpner /storskjerm.html. Festen er knyttet
-- til kontoen via games.owner_id, som create_game allerede setter når verten
-- er innlogget (00003/00007).
--
-- Tre funksjoner:
--   screen_list_my_games()            — festene på kontoen min, nyeste først
--   screen_get_game(p_game_id)        — det storskjermen viser for én fest
--   host_link_game_to_account(token)  — knytt en fest som ble startet UTEN
--                                       innlogging til kontoen min i etterkant
--
-- SIKKERHET (det viktigste i hele appen: morderen skal ikke lekke):
--   • Storskjermen står midt i rommet. Den regnes derfor som en GJEST, selv om
--     det er verten som er innlogget. screen_get_game returnerer bare det en
--     gjest får se: navn, beskrivelse og «Dette vet alle» for de mistenkte,
--     og bare bevis verten har avslørt. Aldri secret, alibi eller is_killer.
--   • Morderen og oppklaringen følger KUN med når games.status = 'revealed' —
--     nøyaktig samme port som get_reveal. Før det finnes de ikke i svaret.
--   • Begge skjermfunksjonene krever innlogging (auth.uid()) og viser bare
--     fester der owner_id = auth.uid(). Ingen festkode å gjette.
--   • host_link_game_to_account krever vertsnøkkelen. Den som har den,
--     styrer allerede festen fullt ut — å knytte den til egen konto gir ingen
--     ny tilgang. En fest som allerede tilhører en ANNEN konto kan ikke
--     overtas. (Samme modell som owner_claim_saboteur_game i 00012.)
--   • host_token returneres aldri.
--
-- Ingen tabeller eller kolonner endres.
--
-- Trygg å kjøre flere ganger.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Festene på kontoen min
-- ----------------------------------------------------------------------------

create or replace function screen_list_my_games()
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Ikke innlogget';
  end if;

  return (
    select coalesce(json_agg(json_build_object(
      'id', g.id,
      'code', g.code,
      'title', g.title,
      'status', g.status,
      'phase', g.phase,
      'created_at', g.created_at
    ) order by g.created_at desc), '[]'::json)
    from (
      select * from games
      where owner_id = v_uid
      order by created_at desc
      limit 30
    ) g
  );
end $$;

-- ----------------------------------------------------------------------------
-- 2) Det storskjermen viser for én fest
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
    -- Samme felter som get_public_suspects: det alle på festen får vite.
    'suspects', (
      select coalesce(json_agg(json_build_object(
        'id', s.id, 'sort_order', s.sort_order, 'name', s.name,
        'tagline', s.tagline, 'public_info', s.public_info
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
-- 3) Knytt en fest til kontoen min (for fester startet uten innlogging)
-- ----------------------------------------------------------------------------

create or replace function host_link_game_to_account(p_host_token uuid)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_game games := _host_game(p_host_token);
begin
  if v_uid is null then
    raise exception 'Logg inn på kontoen din på denne telefonen først';
  end if;

  if v_game.owner_id is not null and v_game.owner_id <> v_uid then
    raise exception 'Festen tilhører en annen konto';
  end if;

  if v_game.owner_id is null then
    update games set owner_id = v_uid where id = v_game.id;
  end if;

  return json_build_object('ok', true, 'game_id', v_game.id);
end $$;

-- ----------------------------------------------------------------------------
-- 4) Rettigheter: bare innloggede brukere
-- ----------------------------------------------------------------------------

revoke execute on function screen_list_my_games() from public, anon;
revoke execute on function screen_get_game(uuid) from public, anon;
revoke execute on function host_link_game_to_account(uuid) from public, anon;

grant execute on function screen_list_my_games() to authenticated;
grant execute on function screen_get_game(uuid) to authenticated;
grant execute on function host_link_game_to_account(uuid) to authenticated;

select record_migration('00025_storskjerm', 'storskjerm: vis festen på TV via vertskontoen');
