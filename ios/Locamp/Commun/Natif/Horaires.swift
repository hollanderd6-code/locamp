import SwiftUI

/// Horaires des notifications de messages (backend/lib/horaires.js) :
/// en dehors, les messages arrivent sans faire sonner le telephone ; un
/// rappel part a l'ouverture du creneau. Reglage de la personne connectee.
struct HorairesNotificationsView: View {
    @Environment(Pont.self) private var pont
    @Environment(\.dismiss) private var fermer
    @State private var actif = false
    @State private var debut = HorairesNotificationsView.date("08:00")
    @State private var fin = HorairesNotificationsView.date("18:00")
    @State private var charge = false
    @State private var envoi = false
    @State private var erreur: String?

    private struct Reponse: Decodable {
        struct Prefs: Decodable { let horaires: Horaires? }
        struct Horaires: Decodable { let actif: Bool?; let debut: String?; let fin: String? }
        let preferences: Prefs?
        let indisponible: Bool?
    }

    var body: some View {
        Form {
            Section {
                Toggle("Limiter mes notifications à un créneau", isOn: $actif)
                if actif {
                    DatePicker("De", selection: $debut, displayedComponents: .hourAndMinute)
                    DatePicker("À", selection: $fin, displayedComponents: .hourAndMinute)
                }
            } footer: {
                Text("Pour les messages des résidents et de l'équipe. En dehors de ces heures, les messages arrivent bien dans Locamp mais votre téléphone ne sonne pas. À l'heure de début, une seule notification résume ce qui est arrivé. Si personne de l'équipe n'est joignable, le résident reçoit une réponse automatique.")
            }
            if let erreur {
                Section { Text(erreur).foregroundStyle(.red) }
            }
        }
        .navigationTitle("Horaires")
        .toolbarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Enregistrer", systemImage: "checkmark") { Task { await enregistrer() } }
                    .disabled(!charge || envoi)
            }
        }
        .disabled(!charge)
        .task { await charger() }
    }

    private func charger() async {
        do {
            let r = try await ClientAPI.partage.requete("/api/auth/preferences", as: Reponse.self)
            if r.indisponible == true { erreur = "Réglage pas encore disponible sur le serveur." }
            if let h = r.preferences?.horaires {
                actif = h.actif ?? false
                if let d = h.debut { debut = Self.date(d) }
                if let f = h.fin { fin = Self.date(f) }
            }
            charge = true
        } catch { erreur = error.localizedDescription }
    }

    private func enregistrer() async {
        envoi = true; defer { envoi = false }
        let d = Self.texte(debut), f = Self.texte(fin)
        do {
            _ = try await ClientAPI.partage.requete("/api/auth/preferences", methode: "PUT",
                corps: ["horaires": ["actif": actif, "debut": d, "fin": f]], as: ClientAPI.Vide.self)
            pont.afficherToast(actif ? "Notifications de \(d) à \(f)" : "Notifications à toute heure")
            fermer()
        } catch { erreur = error.localizedDescription }
    }

    private static let format: DateFormatter = {
        let f = DateFormatter(); f.locale = Locale(identifier: "fr_FR"); f.dateFormat = "HH:mm"; return f
    }()
    static func date(_ hhmm: String) -> Date { format.date(from: hhmm) ?? .now }
    static func texte(_ d: Date) -> String { format.string(from: d) }
}
