-- ============================================================
--  25 — Rapprochement bancaire
--  Les lignes du relevé de banque importées (CSV ou OFX), et ce à quoi
--  chacune a été pointée : un bordereau de remise, un ou plusieurs
--  encaissements (virement, lot de cartes bancaires…), ou rien (ignorée).
--  Aucune table existante n'est modifiée.
-- ============================================================
begin;

create table if not exists public.banque_lignes (
  id              uuid primary key default gen_random_uuid(),
  camping_id      uuid not null references public.campings(id) on delete cascade,
  date_operation  date not null,
  libelle         text not null default '',
  montant         numeric(12,2) not null,           -- > 0 : crédit, < 0 : débit
  empreinte       text not null,                    -- évite d'importer deux fois la même ligne
  fichier         text,
  statut          text not null default 'a_pointer' check (statut in ('a_pointer','pointee','ignoree')),
  rapproche_type  text check (rapproche_type in ('remise','reglements')),
  rapproche_ids   jsonb not null default '[]'::jsonb,  -- id de la remise, ou des encaissements
  pointe_le       timestamptz,
  pointe_par      uuid references public.utilisateurs(id) on delete set null,
  created_at      timestamptz not null default now()
);
create unique index if not exists uq_banque_lignes_empreinte on public.banque_lignes(camping_id, empreinte);
create index if not exists idx_banque_lignes_camping on public.banque_lignes(camping_id, date_operation desc);

alter table public.banque_lignes enable row level security;
revoke all on public.banque_lignes from anon, authenticated;
grant select, insert, update, delete on public.banque_lignes to service_role;

commit;
