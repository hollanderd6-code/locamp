import Foundation

/// Acces direct a l'API Locamp pour les ecrans natifs.
///
/// La session appartient au site : il la transmet a l'app par le pont
/// (message « auth ») a chaque connexion, changement de camping ou
/// deconnexion. Rien n'est stocke sur le disque.
@MainActor
@Observable
final class ClientAPI {
    static let partage = ClientAPI()

    struct Identifiants: Equatable {
        var base: URL
        var jeton: String
        /// Camping actif (en-tete x-camping-id), app Gestion seulement.
        var camping: String?
        /// Exercice choisi dans le menu du compte (bornes AAAA-MM-JJ).
        var debut: String? = nil
        var fin: String? = nil
        /// Role sur le camping actif (admin, gestionnaire, comptabilite, lecture).
        var role: String? = nil
    }

    var identifiants: Identifiants?
    /// Incremente a chaque changement de session, de camping ou d'exercice :
    /// les ecrans natifs rechargent leurs donnees.
    var revision = 0

    /// « ?debut=…&fin=… » de l'exercice choisi, ou vide.
    var exercice: String {
        guard let d = identifiants?.debut, let f = identifiants?.fin else { return "" }
        return "debut=\(d)&fin=\(f)"
    }

    /// Un chargement interrompu (session qui se precise, ecran quitte) n'est
    /// pas une panne : URLSession le signale par URLError.cancelled, les ecrans
    /// attendent CancellationError. Sans cette conversion, « Impossible
    /// d'afficher cette page — annulé » apparaissait au lancement.
    private static func executer(_ r: URLRequest) async throws -> (Data, URLResponse) {
        do { return try await URLSession.shared.data(for: r) }
        catch let e as URLError where e.code == .cancelled { throw CancellationError() }
    }

    /// Donnees brutes (PDF genere a la volee).
    func donnees(_ chemin: String) async throws -> Data {
        guard let id = identifiants, let url = URL(string: chemin, relativeTo: id.base) else { throw Erreur.horsSession }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        r.setValue("Bearer \(id.jeton)", forHTTPHeaderField: "Authorization")
        if let c = id.camping { r.setValue(c, forHTTPHeaderField: "x-camping-id") }
        let (data, rep) = try await Self.executer(r)
        let code = (rep as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { Pont.partage.sessionExpiree(); throw Erreur.sessionExpiree }
        guard (200..<300).contains(code) else { throw Erreur.serveur("Erreur serveur (\(code)).") }
        return data
    }

    /// Telecharge un fichier (lien signe) dans le dossier temporaire.
    func telecharger(_ adresse: String, nom: String) async throws -> URL {
        guard let u = URL(string: adresse) else { throw Erreur.serveur("Lien invalide.") }
        let (tmp, rep) = try await URLSession.shared.download(from: u)
        guard let h = rep as? HTTPURLResponse, (200..<300).contains(h.statusCode) else { throw Erreur.serveur("Fichier indisponible.") }
        return try Self.ranger(tmp, nom: nom)
    }

    static func ranger(_ source: URL, nom: String) throws -> URL {
        let dossier = FileManager.default.temporaryDirectory.appendingPathComponent("Apercus", isDirectory: true)
        try? FileManager.default.createDirectory(at: dossier, withIntermediateDirectories: true)
        let cible = dossier.appendingPathComponent(nom.replacingOccurrences(of: "/", with: "-"))
        try? FileManager.default.removeItem(at: cible)
        try FileManager.default.moveItem(at: source, to: cible)
        return cible
    }

    enum Erreur: LocalizedError {
        case horsSession, sessionExpiree, serveur(String)
        var errorDescription: String? {
            switch self {
            case .horsSession: "Connexion en cours…"
            case .sessionExpiree: "Session expirée, reconnectez-vous."
            case .serveur(let m): m
            }
        }
    }

    struct Vide: Decodable {}

    func requete<T: Decodable>(_ chemin: String, methode: String = "GET",
                               corps: [String: Any]? = nil, as type: T.Type = T.self) async throws -> T {
        guard let id = identifiants, let url = URL(string: chemin, relativeTo: id.base) else {
            throw Erreur.horsSession
        }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        r.httpMethod = methode
        r.setValue("Bearer \(id.jeton)", forHTTPHeaderField: "Authorization")
        if let c = id.camping { r.setValue(c, forHTTPHeaderField: "x-camping-id") }
        if let corps {
            r.httpBody = try JSONSerialization.data(withJSONObject: corps)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, reponse) = try await Self.executer(r)
        let code = (reponse as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 {
            Pont.partage.sessionExpiree()
            throw Erreur.sessionExpiree
        }
        guard (200..<300).contains(code) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Erreur.serveur(msg ?? "Erreur serveur (\(code)).")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

// MARK: - Modeles

struct MessageFil: Decodable, Identifiable, Equatable {
    let id: String
    let auteur: String          // "camping" ou "resident"
    let corps: String
    let created_at: String
    var lu: Bool?

    var date: Date { DateISO.lire(created_at) }
}

struct ReponseFil: Decodable { let messages: [MessageFil] }
struct ReponseEnvoi: Decodable { let message: MessageFil }

struct Conversation: Decodable, Identifiable, Hashable {
    let resident_id: String
    let resident_nom: String
    let non_lus: Int
    let dernier_message: Dernier
    var id: String { resident_id }

    struct Dernier: Decodable, Hashable {
        let auteur: String
        let corps: String
        let date: String
    }
}

struct ReponseConversations: Decodable { let conversations: [Conversation] }

struct ResidentCourt: Decodable, Identifiable, Hashable {
    let id: String
    let nom: String?
    let prenom: String?
    let actif: Bool?
    var nomComplet: String { "\(prenom ?? "") \(nom ?? "")".trimmingCharacters(in: .whitespaces) }
}

struct ReponseResidents: Decodable { let residents: [ResidentCourt] }

enum DateISO {
    private static let avecFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let simple = ISO8601DateFormatter()

    static func lire(_ s: String) -> Date {
        lireOptionnel(s) ?? .now
    }
    static func lireOptionnel(_ s: String) -> Date? {
        avecFraction.date(from: s) ?? simple.date(from: s)
    }
}

/// Initiales d'un nom : « Marie Dupont » -> « MD ».
func initiales(_ nom: String) -> String {
    nom.split(separator: " ").prefix(2).compactMap { $0.first.map(String.init) }.joined().uppercased()
}
