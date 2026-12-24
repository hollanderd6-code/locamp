import Foundation

/// Ce qui distingue l'app Gestion de l'app Locataire. Le reste du code
/// (Commun/) est partage.
enum Configuration {
    /// Fichiers du pont embarques (backend/public/natif.js / .css).
    static let fichiersPont = "natif"

    /// Onglets natifs : les huit entrees du menu web s'y repartissent,
    /// les quatre moins frequentes vivent sous « Plus ».
    /// Onglets du compte connecte : un salarie n'a que Ventes et Messages
    /// (le serveur lui ferme tout le reste).
    @MainActor static var onglets: [OngletApp] { Pont.partage.estSalarie ? ongletsSalarie : ongletsGestion }
    @MainActor static var ecransPlus: [EcranPlus] {
        if Pont.partage.estSalarie { return [] }
        return ecransGestion + (Pont.partage.gereEquipe ? [equipe] : [])
    }

    /// Salarie : deux ecrans du site (backend/public/app.js, vueCaisse et vueMesMessages).
    static let ongletsSalarie: [OngletApp] = [
        OngletApp(id: "caisse", titre: "Ventes", symbole: "cart", groupes: ["caisse"]),
        OngletApp(id: "mes-messages", titre: "Messages", symbole: "bubble.left.and.bubble.right",
                  groupes: ["mes-messages"], badge: \.mesMessagesN),
    ]

    /// Gestion : ventes, stock, messages et salaries (ecrans du site, sous-onglets).
    static let equipe = EcranPlus(id: "equipe", titre: "Équipe", symbole: "person.3", badge: \.equipeN)

    static let ongletsGestion: [OngletApp] = [
        // Les quatre onglets sont natifs (Commun/Natif). La modification du
        // plan de la carte reste sur le site.
        OngletApp(id: "accueil", titre: "Accueil", symbole: "square.grid.2x2", groupes: ["dashboard"],
                  natif: .accueilGestion),
        OngletApp(id: "residents", titre: "Résidents", symbole: "person.2", groupes: ["residents"],
                  natif: .residentsGestion),
        OngletApp(id: "factures", titre: "Facturation", symbole: "doc.text", groupes: ["factures"], badge: \.factures,
                  natif: .facturationGestion),
        // iPhone : cinq onglets au plus, « Plus » compris. La Carte est sous
        // « Plus », et s'ouvre aussi en touchant « Occupation » a l'accueil.
        OngletApp(id: "messagerie", titre: "Messagerie", symbole: "bubble.left.and.bubble.right",
                  groupes: ["messagerie"], badge: \.messagerie, natif: .messagerieGestion),
    ]

    static let ecransGestion: [EcranPlus] = [
        EcranPlus(id: "carte", titre: "Carte", symbole: "map", natif: .carteGestion),
        EcranPlus(id: "compteurs", titre: "Compteurs", symbole: "gauge.with.dots.needle.33percent",
                  natif: .compteursGestion),
        EcranPlus(id: "compta", titre: "Comptabilité", symbole: "chart.bar.xaxis",
                  natif: .comptaGestion),
        EcranPlus(id: "parametres", titre: "Réglages", symbole: "gearshape"),
    ]

    /// Cloche des notifications dans la barre.
    static let cloche = true
    /// Plusieurs espaces camping : choix et creation dans le menu du compte.
    static let espacesCamping = true
    /// « Changer mon mot de passe » dans le menu du compte.
    static let motDePasse = true
    /// Paiement en ligne masque (regle App Store 3.1.1) : outil pro, non.
    static let paiementMasque = false

    /// Ecran a ouvrir quand on touche une notification push.
    static func ecran(pourNotification type: String?, entite: String?) -> String? {
        if type == "nouveau_message" { return "messagerie" }
        if type == "message_equipe" { return "mes-messages" }
        if type == "message_salarie" { return "equipe-messages" }
        if type == "nouvel_email" { return "emails" }
        if type == "stock_bas" { return "stock" }
        if type == "registre_laverie" { return "registre-laverie" }
        if type == "registre_securite" { return "registre-securite" }
        if type == "registre_duer" { return "duer" }
        if type == "vente_equipe" { return "equipe" }
        if type == "relance" || type == "paiement_recu" { return "impayes" }
        if entite == "facture" { return "factures" }
        return nil
    }
}
