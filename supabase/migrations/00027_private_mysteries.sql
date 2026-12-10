-- ============================================================================
-- MIGRASJON 00027 — Egne mysterier er private
--
-- Hullet dette tetter: list_mysteries viste ALLE mysterier — også de verter
-- har skrevet selv — til alle som åpnet siden. Og create_game lot hvem som
-- helst starte en fest fra et hvilket som helst mysterium i katalogen. Den som
-- starter en fest blir vert, og verten ser morderen, alle hemmelighetene og
-- oppklaringen. Kort sagt: med lenken til siden kunne hvem som helst lese
-- løsningen på et privat mysterium. Det er uakseptabelt når mysteriet er
-- skrevet om ekte venner til en ekte fest.
--
-- Nå:
--   • list_mysteries viser de innebygde mysteriene til alle, men egne
--     mysterier BARE til kontoen som eier dem (owner_id = auth.uid()).
--   • create_game nekter å starte en fest fra et eget mysterium for andre enn
--     eieren — samme feilmelding som om mysteriet ikke fantes, så det røper
--     ikke engang at det finnes.
--   • owner_claim_mystery knytter et mysterium uten eier (laget uten
--     innlogging) til kontoen din. Krever forfatternøkkelen, som allerede gir
--     full redigeringstilgang — så det gir ingen ny tilgang. Et mysterium som
--     tilhører en ANNEN konto kan ikke overtas. Verkstedet kaller den av seg
--     selv når en innlogget forfatter åpner mysteriet.
--
-- Konsekvens: egne mysterier som ble laget uten innlogging, forsvinner fra
-- katalogen til forfatteren åpner dem i verkstedet mens hen er innlogget.
-- Innholdet er urørt. Innebygde mysterier fungerer som før, også uten konto.
--
-- Trygg å kjøre flere ganger.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Katalogen: innebygde for alle, egne bare for eieren
-- ----------------------------------------------------------------------------

create or replace function list_mysteries()
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  return (
    select coalesce(json_agg(json_build_object(
      'id', m.id,
      'title', m.title,
      'intro', m.intro,
      'is_builtin', m.is_builtin,
      'suspect_count', (select count(*) from mystery_suspects s where s.mystery_id = m.id),
      'polaroid_count', (select count(*) from mystery_polaroids p where p.mystery_id = m.id),
      'ready', (select count(*) from mystery_suspects s where s.mystery_id = m.id) >= 2
           and (select count(*) from mystery_suspects s where s.mystery_id = m.id and s.is_killer) = 1,
      'created_at', m.created_at
    ) order by m.is_builtin desc, m.created_at), '[]'::json)
    from mysteries m
    where m.is_builtin
       or (v_uid is not null and m.owner_id = v_uid)
  );
end $$;

-- ----------------------------------------------------------------------------
-- 2) Start en fest: bare fra innebygde mysterier eller dine egne
--    (Ellers identisk med 00007.)
-- ----------------------------------------------------------------------------

create or replace function create_game(p_mystery_id uuid default null)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_mystery  mysteries;
  v_game     games;
  v_code     text;
  v_chars    text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_suspects int;
  v_killers  int;
begin
  if p_mystery_id is null then
    select * into v_mystery from mysteries where is_builtin order by created_at limit 1;
  else
    select * into v_mystery from mysteries where id = p_mystery_id;
  end if;
  if v_mystery.id is null then
    raise exception 'Fant ikke mysteriet';
  end if;

  -- Et eget mysterium kan bare spilles av kontoen som eier det. Samme
  -- melding som over: røper ikke at mysteriet finnes.
  if not v_mystery.is_builtin
     and (v_mystery.owner_id is null or v_mystery.owner_id is distinct from auth.uid()) then
    raise exception 'Fant ikke mysteriet';
  end if;

  select count(*), count(*) filter (where is_killer)
    into v_suspects, v_killers
  from mystery_suspects where mystery_id = v_mystery.id;
  if v_suspects < 2 then
    raise exception 'Mysteriet «%» trenger minst to mistenkte før det kan spilles', v_mystery.title;
  end if;
  if v_killers <> 1 then
    raise exception 'Mysteriet «%» må ha nøyaktig én morder (har %)', v_mystery.title, v_killers;
  end if;

  loop
    select string_agg(substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1), '')
      into v_code
      from generate_series(1, 4);
    exit when not exists (select 1 from games where code = v_code);
  end loop;

  insert into games (code, mystery_id, title, intro, resolution, runbook, owner_id)
  values (v_code, v_mystery.id, v_mystery.title, v_mystery.intro, v_mystery.resolution,
          coalesce(v_mystery.runbook, ''), auth.uid())
  returning * into v_game;

  insert into suspects (game_id, sort_order, name, tagline, public_info, secret, alibi, is_killer)
  select v_game.id, s.sort_order, s.name, s.tagline, s.public_info, s.secret, s.alibi, s.is_killer
  from mystery_suspects s
  where s.mystery_id = v_mystery.id;

  insert into polaroids (game_id, sort_order, title, caption, image_url)
  select v_game.id, p.sort_order, p.title, p.caption, p.image_url
  from mystery_polaroids p
  where p.mystery_id = v_mystery.id;

  perform _poke(v_game.id, 'game');

  return json_build_object(
    'game_id', v_game.id,
    'code', v_game.code,
    'host_token', v_game.host_token
  );
end $$;

-- ----------------------------------------------------------------------------
-- 3) Knytt et mysterium uten eier til kontoen din
-- ----------------------------------------------------------------------------

create or replace function owner_claim_mystery(p_owner_token uuid)
returns json
language plpgsql security definer set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_mystery mysteries := _owner_mystery(p_owner_token);
begin
  if v_uid is null then
    raise exception 'Ikke innlogget';
  end if;

  if v_mystery.owner_id is not null and v_mystery.owner_id <> v_uid then
    raise exception 'Mysteriet tilhører en annen konto';
  end if;

  if v_mystery.owner_id is null then
    update mysteries set owner_id = v_uid where id = v_mystery.id;
  end if;

  return json_build_object('ok', true, 'mystery_id', v_mystery.id);
end $$;

revoke execute on function owner_claim_mystery(uuid) from public, anon;
grant execute on function owner_claim_mystery(uuid) to authenticated;

select record_migration('00027_private_mysteries', 'egne mysterier er private: katalog og festoppstart kun for eieren');
