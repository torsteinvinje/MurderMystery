-- Reverserer 00028_screen_votes.sql. Kjør 00025_storskjerm.sql på nytt
-- etterpå for den gamle screen_get_game (uten votes). Stemmene slettes.
drop function if exists screen_set_vote(uuid, uuid, int);
alter table suspects drop constraint if exists suspects_votes_check;
alter table suspects drop column if exists votes;

delete from schema_migrations where version = '00028_screen_votes';
