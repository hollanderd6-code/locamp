-- ============================================================
--  Locamp — 30 : boîte e-mail de chaque camping
--
--  Les e-mails restent chez l'hébergeur (OVH) : Locamp les lit à la
--  demande et n'en garde aucune copie. Seuls sont enregistrés l'adresse,
--  le mot de passe CHIFFRÉ (lib/coffre.js) et le repère du dernier e-mail
--  signalé, pour ne pas notifier deux fois.
--
--  Rejouable sans effet.
-- ============================================================
create table if not exists public.email_comptes (
  camping_id      uuid primary key references public.campings(id) on delete cascade,
  adresse         text not null,
  nom             text,                        -- nom affiché aux destinataires
  serveur         text not null default 'ssl0.ovh.net',
  secret_chiffre  text not null,
  statut          text not null default 'ok' check (statut in ('ok','erreur')),
  envoi_ok        boolean not null default false,
  dernier_uid     bigint not null default 0,
  uid_validite    text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Seul le backend (service_role) y accède.
alter table public.email_comptes enable row level security;
revoke all on public.email_comptes from anon, authenticated;
grant select, insert, update, delete on public.email_comptes to service_role;
