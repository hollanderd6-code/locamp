-- ============================================================
--  24 — Suivi de l'espace locataire
--
--  Dates affichées dans la gestion (liste et fiche des résidents) :
--    portail_invite_le          dernière invitation envoyée
--    portail_active_le          activation de l'espace (mot de passe choisi)
--    portail_derniere_visite    dernière ouverture de l'espace / de l'appli
--
--  Sans ce script, Locamp fonctionne comme avant (statut sans les dates).
-- ============================================================
alter table public.residents add column if not exists portail_invite_le        timestamptz;
alter table public.residents add column if not exists portail_active_le        timestamptz;
alter table public.residents add column if not exists portail_derniere_visite  timestamptz;
