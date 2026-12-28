-- ============================================================
--  33 — Numéro de série à la vente (bouteilles de gaz…)
--  Un produit peut exiger un numéro de série à chaque vente : le
--  salarié le tape (un par bouteille) ou prend l'étiquette en photo.
--  La photo est rangée dans le stockage privé « documents ».
--  Sans risque à relancer.
-- ============================================================
alter table public.equipe_produits add column if not exists numero_serie_requis boolean not null default false;
alter table public.equipe_ventes   add column if not exists numeros_serie text[];
alter table public.equipe_ventes   add column if not exists photo_serie   text;

-- Retrouver une bouteille par son numéro (réclamation, rappel du fournisseur).
create index if not exists idx_equipe_ventes_series on public.equipe_ventes using gin (numeros_serie);

notify pgrst, 'reload schema';
