-- Reverserer 00029_countdown_search.sql. Kjør 00028_screen_votes.sql og
-- 00007_runbooks.sql på nytt etterpå for de gamle screen_get_game og
-- host_get_game. Nedtellingen og ransakingsstemmene slettes. host_set_phase
-- fortsetter å godta 'ransaking' — det er ufarlig.
drop function if exists screen_set_search_vote(uuid, uuid, int);
drop function if exists screen_set_timer(uuid, text, int);
drop function if exists host_set_timer(uuid, text, int);
drop function if exists _set_timer(uuid, text, int);
alter table suspects drop constraint if exists suspects_search_votes_check;
alter table suspects drop column if exists search_votes;
alter table games drop column if exists timer_left_s;
alter table games drop column if exists timer_ends_at;

delete from schema_migrations where version = '00029_countdown_search';
