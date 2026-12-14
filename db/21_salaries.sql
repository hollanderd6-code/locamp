-- ============================================================
--  Locamp — 21 : salariés (ventes, stock, messagerie d'équipe)
--
--  - nouveau rôle « salarie » sur user_campings : accès limité aux
--    écrans Ventes et Messages (filtré côté serveur, middleware/auth.js) ;
--  - produits vendus par l'équipe (gaz, jetons…), prix fixé par le camping,
--    stock suivi ou non ;
--  - ventes : simple cahier de suivi (qui, quoi, quand, combien, moyen de
--    paiement). Elles ne sont PAS des encaissements : rien ne part en
--    facture, au journal fiscal ni en comptabilité ;
--  - mouvements de stock : chaque vente, annulation, réapprovisionnement
--    ou inventaire laisse une ligne (historique, jamais modifié) ;
--  - messages entre le camping et chaque salarié.
--
--  Les fonctions equipe_* font la vente et la mise à jour du stock dans la
--  même transaction : deux ventes simultanées ne peuvent pas vendre la
--  même dernière bouteille.
--
--  Rejouable sans effet (if not exists / create or replace).
-- ============================================================

-- 1. Rôle « salarie » --------------------------------------------------
alter table user_campings drop constraint if exists user_campings_role_check;
alter table user_campings add constraint user_campings_role_check
  check (role in ('admin','gestionnaire','comptabilite','lecture','salarie'));

-- 2. Produits ------------------------------------------------------------
create table if not exists equipe_produits (
  id            uuid primary key default gen_random_uuid(),
  camping_id    uuid not null references campings(id) on delete cascade,
  nom           text not null,
  prix_ttc      numeric(10,2) not null default 0 check (prix_ttc >= 0),
  stock_suivi   boolean not null default false,
  stock         integer not null default 0,
  seuil_alerte  integer not null default 0 check (seuil_alerte >= 0),
  actif         boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_equipe_produits_camping on equipe_produits(camping_id, nom);
drop trigger if exists trg_equipe_produits_updated on equipe_produits;
create trigger trg_equipe_produits_updated before update on equipe_produits
  for each row execute function set_updated_at();

-- 3. Ventes --------------------------------------------------------------
create table if not exists equipe_ventes (
  id              uuid primary key default gen_random_uuid(),
  camping_id      uuid not null references campings(id) on delete cascade,
  produit_id      uuid not null references equipe_produits(id) on delete restrict,
  produit_nom     text not null,                 -- copie : le nom peut changer ensuite
  quantite        integer not null check (quantite > 0),
  prix_unitaire   numeric(10,2) not null,        -- copie du prix au moment de la vente
  montant         numeric(10,2) not null,
  mode_paiement   text not null check (mode_paiement in ('especes','carte','cheque','autre')),
  resident_id     uuid references residents(id) on delete set null,
  client          text,                          -- acheteur hors fiche (passage, visiteur)
  note            text,
  vendeur_id      uuid not null references utilisateurs(id) on delete restrict,
  annulee_at      timestamptz,
  annulee_par     uuid references utilisateurs(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists idx_equipe_ventes_camping on equipe_ventes(camping_id, created_at desc);
create index if not exists idx_equipe_ventes_vendeur on equipe_ventes(vendeur_id, created_at desc);

-- 4. Mouvements de stock -------------------------------------------------
create table if not exists equipe_stock_mouvements (
  id            uuid primary key default gen_random_uuid(),
  camping_id    uuid not null references campings(id) on delete cascade,
  produit_id    uuid not null references equipe_produits(id) on delete cascade,
  type          text not null check (type in ('vente','annulation','reappro','inventaire')),
  quantite      integer not null,                -- signée : -2 pour une vente de 2
  stock_apres   integer not null,
  vente_id      uuid references equipe_ventes(id) on delete set null,
  user_id       uuid references utilisateurs(id) on delete set null,
  note          text,
  created_at    timestamptz not null default now()
);
create index if not exists idx_equipe_mvt_produit on equipe_stock_mouvements(produit_id, created_at desc);

-- 5. Messages camping <-> salarié ----------------------------------------
create table if not exists equipe_messages (
  id          uuid primary key default gen_random_uuid(),
  camping_id  uuid not null references campings(id) on delete cascade,
  salarie_id  uuid not null references utilisateurs(id) on delete cascade,  -- la conversation
  auteur      text not null check (auteur in ('gestion','salarie')),
  auteur_id   uuid references utilisateurs(id) on delete set null,
  corps       text not null check (length(corps) between 1 and 4000),
  lu          boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists idx_equipe_messages_conv on equipe_messages(camping_id, salarie_id, created_at);

-- 6. Fonctions (une transaction chacune) ---------------------------------

-- Enregistre une vente et sort le stock. Erreur « stock_insuffisant » si
-- le produit suivi n'a pas assez de stock.
create or replace function equipe_vendre(
  p_camping uuid, p_produit uuid, p_quantite integer, p_mode text,
  p_vendeur uuid, p_resident uuid default null, p_client text default null, p_note text default null
) returns equipe_ventes
language plpgsql set search_path = public as $$
declare
  pr equipe_produits;
  v  equipe_ventes;
begin
  if p_quantite is null or p_quantite <= 0 then raise exception 'quantite_invalide'; end if;
  select * into pr from equipe_produits
    where id = p_produit and camping_id = p_camping for update;
  if not found or not pr.actif then raise exception 'produit_introuvable'; end if;
  if pr.stock_suivi and pr.stock < p_quantite then raise exception 'stock_insuffisant'; end if;

  insert into equipe_ventes (camping_id, produit_id, produit_nom, quantite, prix_unitaire, montant,
                             mode_paiement, resident_id, client, note, vendeur_id)
  values (p_camping, p_produit, pr.nom, p_quantite, pr.prix_ttc, round(pr.prix_ttc * p_quantite, 2),
          p_mode, p_resident, nullif(trim(p_client), ''), nullif(trim(p_note), ''), p_vendeur)
  returning * into v;

  if pr.stock_suivi then
    update equipe_produits set stock = stock - p_quantite where id = p_produit;
    insert into equipe_stock_mouvements (camping_id, produit_id, type, quantite, stock_apres, vente_id, user_id)
    values (p_camping, p_produit, 'vente', -p_quantite, pr.stock - p_quantite, v.id, p_vendeur);
  end if;
  return v;
end $$;

-- Annule une vente (jamais supprimée) et remet le stock.
create or replace function equipe_annuler_vente(p_camping uuid, p_vente uuid, p_user uuid)
returns equipe_ventes
language plpgsql set search_path = public as $$
declare
  v  equipe_ventes;
  pr equipe_produits;
begin
  select * into v from equipe_ventes where id = p_vente and camping_id = p_camping for update;
  if not found then raise exception 'vente_introuvable'; end if;
  if v.annulee_at is not null then raise exception 'deja_annulee'; end if;

  update equipe_ventes set annulee_at = now(), annulee_par = p_user where id = p_vente returning * into v;

  select * into pr from equipe_produits where id = v.produit_id for update;
  if pr.stock_suivi then
    update equipe_produits set stock = stock + v.quantite where id = pr.id;
    insert into equipe_stock_mouvements (camping_id, produit_id, type, quantite, stock_apres, vente_id, user_id)
    values (p_camping, pr.id, 'annulation', v.quantite, pr.stock + v.quantite, v.id, p_user);
  end if;
  return v;
end $$;

-- Réapprovisionnement (p_type = 'reappro', p_valeur = quantité reçue) ou
-- inventaire (p_type = 'inventaire', p_valeur = stock compté).
create or replace function equipe_stock(
  p_camping uuid, p_produit uuid, p_type text, p_valeur integer, p_user uuid, p_note text default null
) returns equipe_produits
language plpgsql set search_path = public as $$
declare
  pr      equipe_produits;
  nouveau integer;
  ecart   integer;
begin
  select * into pr from equipe_produits where id = p_produit and camping_id = p_camping for update;
  if not found then raise exception 'produit_introuvable'; end if;
  if not pr.stock_suivi then raise exception 'stock_non_suivi'; end if;
  if p_type = 'reappro' then
    if p_valeur is null or p_valeur <= 0 then raise exception 'quantite_invalide'; end if;
    nouveau := pr.stock + p_valeur;
  elsif p_type = 'inventaire' then
    if p_valeur is null or p_valeur < 0 then raise exception 'quantite_invalide'; end if;
    nouveau := p_valeur;
  else
    raise exception 'type_invalide';
  end if;

  ecart := nouveau - pr.stock;
  update equipe_produits set stock = nouveau where id = p_produit returning * into pr;
  insert into equipe_stock_mouvements (camping_id, produit_id, type, quantite, stock_apres, user_id, note)
  values (p_camping, p_produit, p_type, ecart, nouveau, p_user, nullif(trim(p_note), ''));
  return pr;
end $$;

-- 7. Sécurité : comme le reste de la base, seul le backend (service_role) y accède.
alter table equipe_produits         enable row level security;
alter table equipe_ventes           enable row level security;
alter table equipe_stock_mouvements enable row level security;
alter table equipe_messages         enable row level security;
revoke all on equipe_produits, equipe_ventes, equipe_stock_mouvements, equipe_messages from anon, authenticated;
revoke all on function equipe_vendre(uuid, uuid, integer, text, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function equipe_annuler_vente(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function equipe_stock(uuid, uuid, text, integer, uuid, text) from public, anon, authenticated;
