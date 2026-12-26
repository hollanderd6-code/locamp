import SwiftUI

/// Creer ou modifier un resident (POST / PUT /api/residents).
struct FormulaireResident: View {
    /// nil : nouveau resident.
    let fiche: FicheResident?
    let termine: (_ residentId: String?) -> Void

    @Environment(\.dismiss) private var fermer
    @State private var civilite = ""
    @State private var prenom = ""
    @State private var nom = ""
    @State private var avecCo = false
    @State private var coCivilite = ""
    @State private var coPrenom = ""
    @State private var coNom = ""
    @State private var email = ""
    @State private var telephone = ""
    @State private var adresse = ""
    @State private var emplacementId = ""
    @State private var avecAssurance = false
    @State private var assuranceFin = Date.now
    @State private var assuranceRef = ""
    @State private var notes = ""
    @State private var actif = true
    @State private var emplacements: [Emplacement] = []
    @State private var envoi = false
    @State private var erreur: String?

    private var nouveau: Bool { fiche == nil }
    private var aUnContact: Bool {
        !email.trimmingCharacters(in: .whitespaces).isEmpty || !telephone.trimmingCharacters(in: .whitespaces).isEmpty
    }
    private var valide: Bool { !nom.trimmingCharacters(in: .whitespaces).isEmpty && aUnContact }

    var body: some View {
        NavigationStack {
            Form {
                Section("Identité") {
                    Picker("Civilité", selection: $civilite) {
                        Text("—").tag(""); Text("M.").tag("M."); Text("Mme").tag("Mme")
                    }
                    TextField("Prénom", text: $prenom).textContentType(.givenName)
                    TextField("Nom", text: $nom).textContentType(.familyName)
                }
                Section {
                    Toggle("Co-titulaire (couple)", isOn: $avecCo.animation())
                    if avecCo {
                        Picker("Civilité", selection: $coCivilite) {
                            Text("—").tag(""); Text("M.").tag("M."); Text("Mme").tag("Mme")
                        }
                        TextField("Prénom", text: $coPrenom)
                        TextField("Nom (vide = même nom)", text: $coNom)
                    }
                } footer: {
                    if avecCo {
                        Text("Figure sur le contrat, les factures et les e-mails : « M. et Mme Jean et Marie Dupont ».")
                    }
                }
                Section {
                    TextField("E-mail", text: $email)
                        .textContentType(.emailAddress).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Téléphone", text: $telephone).textContentType(.telephoneNumber).keyboardType(.phonePad)
                    TextField("Adresse", text: $adresse, axis: .vertical).textContentType(.fullStreetAddress)
                } header: {
                    Text("Contact")
                } footer: {
                    // Meme regle que le serveur : l'un ou l'autre suffit.
                    Text("Renseignez au moins l'un des deux : e-mail ou téléphone.")
                        .foregroundStyle(aUnContact ? Color.secondary : Color.red)
                }
                Section("Emplacement") {
                    Picker("Emplacement", selection: $emplacementId) {
                        Text("Aucun").tag("")
                        ForEach(emplacements) { e in
                            Text([e.numero?.valeur, e.secteur].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).tag(e.id)
                        }
                    }
                }
                Section("Assurance") {
                    Toggle("Attestation reçue", isOn: $avecAssurance.animation())
                    if avecAssurance {
                        DatePicker("Valable jusqu'au", selection: $assuranceFin, displayedComponents: .date)
                            .environment(\.locale, Fmt.fr)
                        TextField("Référence du contrat", text: $assuranceRef)
                    }
                }
                Section("Notes internes") {
                    TextField("Visibles par l'équipe seulement", text: $notes, axis: .vertical).lineLimit(3...8)
                }
                if nouveau {
                    Section {
                    } footer: {
                        Text(email.isEmpty ? "Avec un e-mail, vous pourrez inviter le résident à son espace locataire (factures, documents, messages)."
                                           : "Aucun e-mail n'est envoyé à la création : invitez le résident depuis sa fiche sur le site, quand vous le souhaitez.")
                    }
                } else {
                    Section {
                        Toggle("Résident actif", isOn: $actif)
                    } footer: {
                        Text("Un ancien résident n'est plus facturé ; son historique est conservé.")
                    }
                }
                if let erreur {
                    Section { Label(erreur, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red) }
                }
            }
            .navigationTitle(nouveau ? "Nouveau résident" : "Modifier")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler", systemImage: "xmark") { fermer() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(nouveau ? "Créer" : "Enregistrer", systemImage: "checkmark") { Task { await enregistrer() } }
                        .buttonStyle(.glassProminent)
                        .disabled(!valide || envoi)
                }
            }
            .task { await preparer() }
        }
        .interactiveDismissDisabled(envoi)
    }

    private func preparer() async {
        if let r = fiche?.resident {
            civilite = r.civilite ?? ""; prenom = r.prenom ?? ""; nom = r.nom ?? ""
            avecCo = r.aUnCoTitulaire
            coCivilite = r.co_civilite ?? ""; coPrenom = r.co_prenom ?? ""; coNom = r.co_nom ?? ""
            email = r.email ?? ""; telephone = r.telephone ?? ""; adresse = r.adresse ?? ""
            emplacementId = fiche?.emplacement?.id ?? ""
            if let d = Fmt.date(r.assurance_expire_le) { avecAssurance = true; assuranceFin = d }
            assuranceRef = r.assurance_ref ?? ""; notes = r.notes_internes ?? ""; actif = r.actif != false
        }
        // Ordre des numeros (9 avant 10), comme sur le site.
        emplacements = ((try? await ClientAPI.partage.requete("/api/emplacements", as: ReponseEmplacements.self).emplacements) ?? [])
            .sorted { ($0.numero?.valeur ?? "").localizedStandardCompare($1.numero?.valeur ?? "") == .orderedAscending }
    }

    private func enregistrer() async {
        envoi = true; erreur = nil
        defer { envoi = false }
        func texte(_ s: String) -> Any { let t = s.trimmingCharacters(in: .whitespacesAndNewlines); return t.isEmpty ? NSNull() : t }
        var corps: [String: Any] = [
            "civilite": texte(civilite), "prenom": texte(prenom), "nom": nom.trimmingCharacters(in: .whitespaces),
            "email": texte(email.lowercased()), "telephone": texte(telephone), "adresse": texte(adresse),
            "emplacement_id": emplacementId.isEmpty ? NSNull() : emplacementId,
            "assurance_expire_le": avecAssurance ? assuranceFin.formatted(.iso8601.year().month().day()) : NSNull(),
            "assurance_ref": avecAssurance ? texte(assuranceRef) : NSNull(),
            "notes_internes": texte(notes),
            // Co-titulaire retire : les trois champs a vide (le serveur les efface).
            "co_civilite": avecCo ? texte(coCivilite) : NSNull(),
            "co_prenom": avecCo ? texte(coPrenom) : NSNull(),
            "co_nom": avecCo ? texte(coNom) : NSNull(),
        ]
        struct R: Decodable { struct Res: Decodable { let id: String }; let resident: Res }
        do {
            let r: R
            if let id = fiche?.resident.id {
                corps["actif"] = actif
                r = try await ClientAPI.partage.requete("/api/residents/\(id)", methode: "PUT", corps: corps, as: R.self)
            } else {
                corps["actif"] = true
                r = try await ClientAPI.partage.requete("/api/residents", methode: "POST", corps: corps, as: R.self)
            }
            Pont.partage.afficherToast(nouveau ? "Résident créé" : "Fiche enregistrée")
            termine(r.resident.id)
            fermer()
        } catch {
            erreur = error.localizedDescription
        }
    }
}
