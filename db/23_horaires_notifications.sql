-- ============================================================
--  23 — Horaires de notification (messages)
--
--  Chaque membre de l'équipe peut choisir ses heures : en dehors, les
--  messages arrivent sans faire sonner son téléphone ; un rappel part à
--  l'ouverture du créneau, et le résident reçoit une réponse automatique
--  si personne n'est joignable.
--
--  utilisateurs.preferences : { "horaires": { "actif": true,
--                                             "debut": "08:00", "fin": "18:00" } }
--  notifications.push_differe : push retenu, à envoyer à l'ouverture.
--
--  Sans ce script, Locamp fonctionne comme avant (notifications à toute heure).
-- ============================================================
alter table public.utilisateurs  add column if not exists preferences  jsonb   not null default '{}'::jsonb;
alter table public.notifications add column if not exists push_differe boolean not null default false;

create index if not exists idx_notifications_push_differe
  on public.notifications (destinataire_user_id) where push_differe;
