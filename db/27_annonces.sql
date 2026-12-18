-- ============================================================
--  27 — Annonces aux résidents
--  Coupure d'eau, travaux, fermeture de l'accueil… : une annonce envoyée à
--  tout le camping ou à certains secteurs. Elle arrive dans la messagerie de
--  chaque résident (avec notification) et reste affichée en bandeau sur
--  l'accueil de son espace locataire jusqu'à sa date de fin.
--  Aucune table existante n'est modifiée.
-- ============================================================
begin;

create table if not exists public.annonces (
  id               uuid primary key default gen_random_uuid(),
  camping_id       uuid not null references public.campings(id) on delete cascade,
  categorie        text not null default 'info',
  titre            text not null,
  corps            text not null,
  secteurs         jsonb not null default '[]'::jsonb,   -- vide = tout le camping
  debut            date,
  fin              date,
  par_email        boolean not null default true,
  nb_destinataires integer not null default 0,
  auteur_id        uuid references public.utilisateurs(id) on delete set null,
  retiree_le       timestamptz,
  created_at       timestamptz not null default now()
);
create index if not exists idx_annonces_camping on public.annonces(camping_id, created_at desc);

alter table public.annonces enable row level security;
revoke all on public.annonces from anon, authenticated;
grant select, insert, update, delete on public.annonces to service_role;

commit;
