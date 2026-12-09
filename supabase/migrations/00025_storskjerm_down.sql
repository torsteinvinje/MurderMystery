-- Reverserer 00025_storskjerm.sql. Rører ingen data: dropper kun de tre
-- funksjonene. games.owner_id kom fra 00003 og beholdes (også for fester som
-- ble knyttet til en konto via host_link_game_to_account).
drop function if exists host_link_game_to_account(uuid);
drop function if exists screen_get_game(uuid);
drop function if exists screen_list_my_games();

delete from schema_migrations where version = '00025_storskjerm';
