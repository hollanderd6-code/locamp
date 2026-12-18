-- ============================================================
--  26 — Déclarations d'absence (taxe de séjour)
--  Le résident déclare sur l'honneur, depuis son espace locataire, une
--  période d'absence de tout son foyer, et la signe. Le camping l'accepte
--  (les nuits sont retirées de la taxe de séjour des mois concernés) ou la
--  refuse. Aucune table existante n'est modifiée.
-- ============================================================
begin;

create table if not exists public.absences_declarees (
  id             uuid primary key default gen_random_uuid(),
  camping_id     uuid not null references public.campings(id) on delete cascade,
  resident_id    uuid not null references public.residents(id) on delete cascade,
  date_depart    date not null,
  date_retour    date not null,
  nuits          integer not null check (nuits > 0),
  motif          text,
  signature_png  text not null,                 -- signature manuscrite (image)
  signataire     text not null,                 -- nom tel qu'il figurait à la signature
  signe_le       timestamptz not null default now(),
  ip             text,
  user_agent     text,
  empreinte      text,                          -- SHA-256 du contenu attesté
  statut         text not null default 'envoyee' check (statut in ('envoyee','acceptee','refusee')),
  ajustements    jsonb not null default '{}'::jsonb,   -- nuits retirées par mois, pour pouvoir revenir en arrière
  traite_le      timestamptz,
  traite_par     uuid references public.utilisateurs(id) on delete set null,
  reponse        text,
  created_at     timestamptz not null default now(),
  check (date_retour > date_depart)
);
create index if not exists idx_absences_camping on public.absences_declarees(camping_id, statut, created_at desc);
create index if not exists idx_absences_resident on public.absences_declarees(resident_id, created_at desc);

alter table public.absences_declarees enable row level security;
revoke all on public.absences_declarees from anon, authenticated;
grant select, insert, update, delete on public.absences_declarees to service_role;

commit;
