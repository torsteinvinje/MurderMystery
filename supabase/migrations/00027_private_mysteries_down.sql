-- Reverserer 00027_private_mysteries.sql. ADVARSEL: da blir egne mysterier
-- synlige og spillbare for alle igjen — også løsningen, via vertsvisningen.
-- Kjør 00002_mysteries.sql (list_mysteries) og 00007_runbooks.sql
-- (create_game) på nytt for de gamle definisjonene. Eierskap satt av
-- owner_claim_mystery (mysteries.owner_id) beholdes.
drop function if exists owner_claim_mystery(uuid);

delete from schema_migrations where version = '00027_private_mysteries';
