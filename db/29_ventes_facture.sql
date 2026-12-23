-- ============================================================
--  Locamp — 29 : ventes « paiement plus tard » sur la facture du résident
--
--  prestation_id relie la vente à la prestation créée dans la fiche du
--  résident, reprise sur sa prochaine facture. Permet de la retirer si le
--  résident paie avant, ou si la vente est annulée.
--
--  Ne modifie aucune vente existante. Rejouable sans effet.
-- ============================================================
alter table equipe_ventes add column if not exists prestation_id uuid references prestations(id) on delete set null;
create index if not exists idx_equipe_ventes_resident on equipe_ventes(camping_id, resident_id, created_at desc) where resident_id is not null;
