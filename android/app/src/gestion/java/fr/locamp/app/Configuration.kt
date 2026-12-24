package fr.locamp.app

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.People
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material.icons.outlined.ShoppingCart
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.People

/** Ce qui distingue l'app Gestion de l'app Locataire. Le reste du code est commun. */
object Configuration {
    /** Fichiers du pont embarques (assets, copies depuis backend/public). */
    const val FICHIERS_PONT = "natif"

    /** Onglets du compte connecte : un salarie n'a que Ventes et Messages
     *  (le serveur lui ferme tout le reste). */
    val onglets: List<Onglet> get() = if (Pont.estSalarie) ongletsSalarie else ongletsGestion
    val ecransPlus: List<EcranPlus>
        get() = when {
            Pont.estSalarie -> emptyList()
            Pont.gereEquipe -> ecransGestion + equipe
            else -> ecransGestion
        }
    /** Avant toute connexion (pas encore de role connu). */
    const val ongletInitial = "accueil"

    /** Salarie : deux ecrans du site (vueCaisse et vueMesMessages de app.js). */
    private val ongletsSalarie = listOf(
        Onglet("caisse", "Ventes", Icons.Outlined.ShoppingCart, Icons.Filled.ShoppingCart, listOf("caisse")),
        Onglet("mes-messages", "Messages", Icons.AutoMirrored.Outlined.Chat, Icons.AutoMirrored.Filled.Chat,
            listOf("mes-messages"), badge = { it.mesMessages }),
    )

    /** Gestion : ventes, stock, messages et salaries (ecrans du site, sous-onglets). */
    private val equipe = EcranPlus("equipe", "Équipe", Icons.Filled.Groups, badge = { it.equipe })

    /** Les huit entrees du menu web : quatre onglets, les autres sous « Plus ». */
    private val ongletsGestion = listOf(
        Onglet("accueil", "Accueil", Icons.Outlined.Dashboard, Icons.Filled.Dashboard, listOf("dashboard")),
        Onglet("residents", "Résidents", Icons.Outlined.People, Icons.Filled.People, listOf("residents")),
        Onglet("factures", "Facturation", Icons.Outlined.Description, Icons.Filled.Description, listOf("factures"),
            badge = { it.factures }),
        // Cinq onglets au plus, « Plus » compris : la Carte est sous « Plus ».
        Onglet("messagerie", "Messagerie", Icons.AutoMirrored.Outlined.Chat, Icons.AutoMirrored.Filled.Chat,
            listOf("messagerie"), badge = { it.messagerie }, natif = EcranNatif.MessagerieGestion),
    )

    private val ecransGestion = listOf(
        EcranPlus("carte", "Carte", Icons.Filled.Map),
        EcranPlus("compteurs", "Compteurs", Icons.Filled.Speed),
        EcranPlus("compta", "Comptabilité", Icons.Filled.BarChart),
        EcranPlus("parametres", "Réglages", Icons.Filled.Settings),
    )

    /** Cloche des notifications dans la barre du haut. */
    const val CLOCHE = true
    /** Plusieurs espaces camping : choix et creation dans le menu du compte. */
    const val ESPACES_CAMPING = true
    /** « Changer mon mot de passe » dans le menu du compte. */
    const val MOT_DE_PASSE = true
    /** Paiement en ligne masque : outil professionnel, non. */
    const val PAIEMENT_MASQUE = false

    /** Ecran a ouvrir quand on touche une notification push. */
    fun ecranPourNotification(type: String?, entite: String?): String? = when {
        type == "nouveau_message" -> "messagerie"
        type == "message_equipe" -> "mes-messages"
        type == "message_salarie" -> "equipe-messages"
        type == "nouvel_email" -> "emails"
        type == "stock_bas" -> "stock"
        type == "registre_laverie" -> "registre-laverie"
        type == "registre_securite" -> "registre-securite"
        type == "registre_duer" -> "duer"
        type == "vente_equipe" -> "equipe"
        type == "relance" || type == "paiement_recu" -> "impayes"
        entite == "facture" -> "factures"
        else -> null
    }
}
