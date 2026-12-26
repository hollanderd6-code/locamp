-- ============================================================
--  32 — Co-titulaire d'un résident (couple : M. et Mme)
--  Deux noms, deux prénoms : le second titulaire figure sur le
--  contrat, les factures et les e-mails. Sans risque à relancer.
-- ============================================================
alter table public.residents add column if not exists co_civilite text;
alter table public.residents add column if not exists co_nom      text;
alter table public.residents add column if not exists co_prenom   text;

notify pgrst, 'reload schema';
