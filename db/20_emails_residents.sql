-- ============================================================
-- Lot 20 — adresses e-mail des résidents en minuscules
-- ============================================================
-- À COLLER DANS  Supabase → SQL Editor  ET EXÉCUTER. Rejouable.
--
-- POURQUOI
-- L'adresse e-mail sert d'identifiant au portail locataire. Une fiche
-- saisie « Jean.Dupont@gmail.com » ou avec un espace en trop ne pouvait
-- pas se connecter. Le backend range désormais les adresses en minuscules
-- et sans espaces ; ce script met les fiches déjà saisies au même format.
--
-- Ne touche qu'à la colonne email de la table residents (aucune donnée
-- fiscale). Une adresse vide devient NULL.
-- ============================================================

update residents
   set email = nullif(lower(btrim(email)), '')
 where email is not null
   and email is distinct from nullif(lower(btrim(email)), '');

-- Contrôle : adresses portées par plusieurs fiches actives. Ce n'est pas
-- une erreur (couple sur deux emplacements, locataire dans deux campings) :
-- le portail lui fait choisir son espace à la connexion.
select email, count(*) as fiches_actives
  from residents
 where actif and email is not null
 group by email
having count(*) > 1
 order by 2 desc;
