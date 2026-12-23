-- ============================================================
--  Locamp — 28 : ventes de l'équipe « paiement plus tard »
--
--  - nouveau mode « plus_tard » : la marchandise est remise, l'argent
--    n'est pas encore reçu ;
--  - quand l'acheteur paie, mode_paiement prend le vrai moyen de paiement,
--    payee_at la date et payee_par la personne qui a reçu l'argent.
--
--  Toujours un cahier de suivi : rien ne part en facture ni en compta.
--  Ne modifie aucune vente existante. Rejouable sans effet.
-- ============================================================
alter table equipe_ventes add column if not exists payee_at timestamptz;
alter table equipe_ventes add column if not exists payee_par uuid references utilisateurs(id) on delete set null;

alter table equipe_ventes drop constraint if exists equipe_ventes_mode_paiement_check;
alter table equipe_ventes add constraint equipe_ventes_mode_paiement_check
  check (mode_paiement in ('especes','carte','cheque','autre','plus_tard'));

create index if not exists idx_equipe_ventes_payees on equipe_ventes(camping_id, payee_at) where payee_at is not null;
create index if not exists idx_equipe_ventes_dues on equipe_ventes(camping_id) where mode_paiement = 'plus_tard' and annulee_at is null;
