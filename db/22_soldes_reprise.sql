-- ============================================================
--  Locamp — 22 : soldes de reprise (démarrage avec un solde existant)
--
--  Au démarrage sur Locamp, un résident peut déjà devoir de l'argent
--  (solde débiteur) ou avoir payé d'avance (solde créditeur), d'après
--  l'ancien logiciel ou le cahier. Ce montant est repris UNE fois, à une
--  date (en général la veille du démarrage) :
--    montant > 0 : débiteur, le résident doit ce montant au camping ;
--    montant < 0 : créditeur, le camping lui doit ce montant (avance).
--
--  Ce n'est PAS une facture : ni TVA, ni chiffre d'affaires, ni journal
--  fiscal. Le montant a déjà été facturé dans l'ancien système.
--  Il entre dans le solde du résident, son relevé (report à nouveau),
--  l'ouverture de l'exercice et les impayés. Un règlement rembourse
--  d'abord une reprise débitrice : l'imputation est notée dans
--  reglements.affectations sous la forme { reprise_id, montant }.
--
--  Une seule reprise par résident.
--  Rejouable sans effet (if not exists).
-- ============================================================

create table if not exists soldes_reprise (
  id            uuid primary key default gen_random_uuid(),
  camping_id    uuid not null references campings(id) on delete cascade,
  resident_id   uuid not null references residents(id) on delete cascade,
  montant       numeric(12,2) not null check (montant <> 0),
  date_reprise  date not null,
  libelle       text,
  created_by    uuid references utilisateurs(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint uq_soldes_reprise_resident unique (resident_id)
);
create index if not exists idx_soldes_reprise_camping on soldes_reprise(camping_id);
drop trigger if exists trg_soldes_reprise_updated on soldes_reprise;
create trigger trg_soldes_reprise_updated before update on soldes_reprise
  for each row execute function set_updated_at();

-- Sécurité : comme le reste de la base, seul le backend (service_role) y accède.
alter table soldes_reprise enable row level security;
revoke all on soldes_reprise from anon, authenticated;
grant all on soldes_reprise to service_role;
