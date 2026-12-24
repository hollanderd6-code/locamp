-- ============================================================
--  Locamp — 31 : registres obligatoires
--    · laverie   : vérification hebdomadaire signée (décret 2012-412)
--    · sécurité  : vérifications, travaux, exercices, documents
--    · DUER      : document unique, versions conservées 40 ans
--
--  Une ligne signée ne se modifie pas : elle s'annule avec un motif.
--  Rejouable sans effet.
-- ============================================================
create table if not exists public.registre_machines (
  id           uuid primary key default gen_random_uuid(),
  camping_id   uuid not null references public.campings(id) on delete cascade,
  nom          text not null,
  type         text not null default 'lave_linge' check (type in ('lave_linge','seche_linge','essoreuse')),
  numero_serie text,
  actif        boolean not null default true,
  created_at   timestamptz not null default now()
);
create index if not exists idx_reg_machines on public.registre_machines (camping_id);

create table if not exists public.registre_entrees (
  id                      uuid primary key default gen_random_uuid(),
  camping_id              uuid not null references public.campings(id) on delete cascade,
  registre                text not null check (registre in ('laverie','securite')),
  categorie               text not null,
  date_constat            date not null,
  resultat                text not null default 'conforme' check (resultat in ('conforme','reserves','non_conforme','information')),
  observations            text,
  donnees                 jsonb not null default '{}'::jsonb,
  entreprise              text,
  date_prochaine          date,
  observations_signataire text,
  signataire_nom          text,
  signataire_qualite      text,
  signature_png           text,
  signe_le                timestamptz,
  empreinte               text,
  auteur_id               uuid,
  auteur_nom              text,
  created_at              timestamptz not null default now(),
  annulee_at              timestamptz,
  annulee_par             text,
  annulee_motif           text
);
create index if not exists idx_reg_entrees on public.registre_entrees (camping_id, registre, date_constat desc);

create table if not exists public.registre_documents (
  id           uuid primary key default gen_random_uuid(),
  camping_id   uuid not null references public.campings(id) on delete cascade,
  entree_id    uuid references public.registre_entrees(id) on delete set null,
  titre        text not null,
  storage_path text not null,
  mime         text not null,
  taille       integer,
  auteur_nom   text,
  created_at   timestamptz not null default now(),
  retire_at    timestamptz
);
create index if not exists idx_reg_documents on public.registre_documents (camping_id, entree_id);

-- Page de garde du registre de sécurité : responsables, consignes, moyens de secours.
create table if not exists public.registre_fiches (
  camping_id uuid primary key references public.campings(id) on delete cascade,
  contenu    jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.duer_versions (
  id             uuid primary key default gen_random_uuid(),
  camping_id     uuid not null references public.campings(id) on delete cascade,
  numero         integer,
  statut         text not null default 'brouillon' check (statut in ('brouillon','signee')),
  contenu        jsonb not null default '{}'::jsonb,
  motif          text,
  signataire_nom text,
  signature_png  text,
  signe_le       timestamptz,
  empreinte      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists duer_un_brouillon on public.duer_versions (camping_id) where statut = 'brouillon';
create unique index if not exists duer_numero_unique on public.duer_versions (camping_id, numero) where numero is not null;

-- Rappels déjà envoyés : la clé primaire empêche tout doublon.
create table if not exists public.registre_rappels (
  camping_id uuid not null references public.campings(id) on delete cascade,
  cle        text not null,
  created_at timestamptz not null default now(),
  primary key (camping_id, cle)
);

-- Seul le backend (service_role) y accède.
do $$
declare t text;
begin
  foreach t in array array['registre_machines','registre_entrees','registre_documents','registre_fiches','duer_versions','registre_rappels'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
