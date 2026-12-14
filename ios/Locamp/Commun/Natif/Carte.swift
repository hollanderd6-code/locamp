import SwiftUI

struct DonneesCarte: Decodable {
    struct Occupant: Decodable, Hashable { let id: String; let nom: String?; let prenom: String? }
    struct Empl: Decodable, Identifiable, Hashable {
        let id: String
        let numero: TexteSouple?
        let secteur: String?
        let type: String?
        let statut: String?
        let coord_x: Montant?
        let coord_y: Montant?
        let resident: Occupant?
        var num: String { numero?.valeur ?? "" }
        var occupant: String { [resident?.prenom, resident?.nom].compactMap { $0 }.joined(separator: " ") }
    }
    let emplacements: [Empl]
}

struct ElementCarte: Decodable, Identifiable {
    let id: String
    let type: String
    let libelle: String?
    let x: Montant
    let y: Montant
    let largeur: Montant?
    let hauteur: Montant?
    let x2: Montant?
    let y2: Montant?
    let couleur: String?
}
struct ReponseElements: Decodable { let elements: [ElementCarte] }

/// Coordonnee du plan en CGFloat (conversion explicite : les Xcode plus
/// anciens ne convertissent pas Double en CGFloat tout seuls).
private extension Montant { var pt: CGFloat { CGFloat(valeur) } }

/// Etat d'un emplacement sur la carte (memes regles et couleurs que le site,
/// STATUT_STYLE dans backend/public/app.js).
enum EtatEmpl: String, CaseIterable, Identifiable {
    case occupe, impaye, libre, reserve, indisponible
    var id: String { rawValue }
    var titre: String {
        switch self {
        case .occupe: "Occupés"; case .impaye: "Impayés"; case .libre: "Libres"
        case .reserve: "Réservés"; case .indisponible: "Hors service"
        }
    }
    var fond: Color {
        switch self {
        case .occupe: Color(red: 0.184, green: 0.420, blue: 0.341)
        case .impaye: Color(red: 0.761, green: 0.255, blue: 0.047)
        case .libre: .white
        case .reserve: Color(red: 0.863, green: 0.902, blue: 0.984)
        case .indisponible: Color(red: 0.894, green: 0.902, blue: 0.890)
        }
    }
    var trait: Color {
        switch self {
        case .occupe, .impaye: fond
        case .libre: Color(red: 0.561, green: 0.651, blue: 0.600)
        case .reserve: Color(red: 0.231, green: 0.435, blue: 0.847)
        case .indisponible: Color(red: 0.788, green: 0.804, blue: 0.784)
        }
    }
    var texte: Color {
        switch self {
        case .occupe, .impaye: .white
        case .libre: Color(red: 0.227, green: 0.275, blue: 0.251)
        case .reserve: Color(red: 0.118, green: 0.247, blue: 0.580)
        case .indisponible: Color(red: 0.357, green: 0.400, blue: 0.373)
        }
    }
}

/// La carte du camping : plan zoomable ou grille par secteur. La
/// modification du plan reste sur le site pour l'instant.
struct CarteView: View {
    struct Donnees { let carte: DonneesCarte; let elements: [ElementCarte]; let enRetard: Set<String> }

    @State private var source = Source<Donnees> {
        let api = ClientAPI.partage
        async let c = api.requete("/api/emplacements/carte", as: DonneesCarte.self)
        async let e = try? api.requete("/api/carte-elements", as: ReponseElements.self)
        async let i = try? api.requete("/api/relances/impayes", as: Impayes.self)
        let (cc, ee, ii) = try await (c, e, i)
        return Donnees(carte: cc, elements: ee?.elements ?? [],
                       enRetard: Set((ii?.impayes ?? []).filter(\.en_retard).compactMap(\.resident_id)))
    }
    @State private var vue = 0
    @State private var filtre: EtatEmpl?
    @State private var recherche = ""
    @State private var choisi: DonneesCarte.Empl?

    var body: some View {
        Chargeur(etat: source.etat, reessayer: source.rafraichir) { d in
            let etat: (DonneesCarte.Empl) -> EtatEmpl = { e in
                if let r = e.resident { return d.enRetard.contains(r.id) ? .impaye : .occupe }
                if e.statut == "reserve" { return .reserve }
                if e.statut == "indisponible" { return .indisponible }
                return .libre
            }
            let q = recherche.trimmingCharacters(in: .whitespaces)
            let visible: (DonneesCarte.Empl) -> Bool = { e in
                (filtre == nil || etat(e) == filtre) && (q.isEmpty || e.num.localizedStandardContains(q) || e.occupant.localizedStandardContains(q))
            }
            VStack(spacing: 0) {
                Legende(compte: Dictionary(grouping: d.carte.emplacements, by: etat).mapValues(\.count),
                        total: d.carte.emplacements.count, filtre: $filtre)
                if vue == 0 {
                    PlanZoomable(emplacements: d.carte.emplacements, elements: d.elements, etat: etat, visible: visible) { choisi = $0 }
                } else {
                    GrilleSecteurs(emplacements: d.carte.emplacements, etat: etat, visible: visible) { choisi = $0 }
                }
            }
            .sheet(item: $choisi) { e in FicheEmplacement(emplacement: e, etat: etat(e)) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            Picker("Vue", selection: $vue) { Text("Plan").tag(0); Text("Par secteur").tag(1) }
                .pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 6)
        }
        .navigationTitle("Carte")
        .toolbarTitleDisplayMode(.inline)
        .searchable(text: $recherche, prompt: "Emplacement ou résident")
        .barreGestion()
        .charger(source)
        .navigationDestination(for: ResidentCible.self) { FicheResidentView(residentId: $0.id) }
    }
}

private struct Legende: View {
    let compte: [EtatEmpl: Int]
    let total: Int
    @Binding var filtre: EtatEmpl?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                puce(nil, "Tous \(total)")
                ForEach(EtatEmpl.allCases) { e in
                    if let n = compte[e], n > 0 { puce(e, "\(e.titre) \(n)") }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 6)
        }
    }

    private func puce(_ e: EtatEmpl?, _ texte: String) -> some View {
        Button { withAnimation(.smooth) { filtre = filtre == e ? nil : e } } label: {
            HStack(spacing: 6) {
                if let e {
                    RoundedRectangle(cornerRadius: 3).fill(e.fond)
                        .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(e.trait, style: StrokeStyle(lineWidth: 1, dash: e == .libre ? [3, 2] : [])))
                        .frame(width: 12, height: 12)
                }
                Text(texte).font(.footnote.weight(.medium))
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
        .buttonStyle(.plain)
        .glassEffect(filtre == e ? Glass.regular.tint(Color.accentColor.opacity(0.25)).interactive() : Glass.regular.interactive(), in: .capsule)
    }
}

// MARK: - Plan

private struct PlanZoomable: View {
    let emplacements: [DonneesCarte.Empl]
    let elements: [ElementCarte]
    let etat: (DonneesCarte.Empl) -> EtatEmpl
    let visible: (DonneesCarte.Empl) -> Bool
    let choisir: (DonneesCarte.Empl) -> Void

    static let W: CGFloat = 1000, H: CGFloat = 620
    /// Zoom choisi par l'utilisateur (1 = plan cadre a l'ecran).
    @State private var zoom: CGFloat = 1
    /// Deplacement au doigt, en points d'ecran.
    @State private var decalage: CGSize = .zero
    @GestureState private var pince: CGFloat = 1
    @GestureState private var glisse: CGSize = .zero

    static let pad: CGFloat = 20
    static let pleine = CGSize(width: 42, height: 30)
    static let jeu: CGFloat = 2

    /// Une parcelle placee, a la position bornee au plan comme sur le site.
    struct Place: Identifiable { let emp: DonneesCarte.Empl; let x: CGFloat; let y: CGFloat; var id: String { emp.id } }

    private var places: [Place] {
        emplacements.compactMap { e in
            guard let x = e.coord_x?.pt, let y = e.coord_y?.pt else { return nil }
            return Place(emp: e, x: min(max(x, Self.pad), Self.W - Self.pad), y: min(max(y, Self.pad), Self.H - Self.pad))
        }
    }

    /// Taille de chaque parcelle (taillesPastilles, app.js). Une rangee posee
    /// plus serree que la taille d'une parcelle les faisait se chevaucher :
    /// on garde la position et on retrecit les parcelles qui se touchent,
    /// en hauteur pour une colonne, en largeur pour une ligne.
    private var tailles: [String: CGSize] {
        let ps = places
        var t = Dictionary(uniqueKeysWithValues: ps.map { ($0.id, Self.pleine) })
        let W = Self.pleine.width, H = Self.pleine.height
        for i in ps.indices {
            for j in ps.indices where j > i {
                let a = ps[i], b = ps[j]
                let dx = abs(a.x - b.x), dy = abs(a.y - b.y)
                if dx >= W || dy >= H { continue }
                if dy / H >= dx / W {
                    let h = max(12, dy - Self.jeu)
                    for id in [a.id, b.id] { t[id]!.height = min(t[id]!.height, h) }
                } else {
                    let w = max(18, dx - Self.jeu)
                    for id in [a.id, b.id] { t[id]!.width = min(t[id]!.width, w) }
                }
            }
        }
        return t
    }

    /// Le cadre reellement occupe : on ignore le vide autour du plan.
    private var cadre: CGRect {
        var r = CGRect.null
        for p in places {
            r = r.union(CGRect(x: p.x - 34, y: p.y - 46, width: 68, height: 76))
        }
        for el in elements {
            let x = el.x.pt, y = el.y.pt
            switch el.type {
            case "allee", "barriere":
                let x2 = el.x2?.pt ?? x + (el.type == "allee" ? 260 : 180), y2 = el.y2?.pt ?? y
                r = r.union(CGRect(x: min(x, x2) - 10, y: min(y, y2) - 10, width: abs(x2 - x) + 20, height: abs(y2 - y) + 20))
            case "arbre":
                r = r.union(CGRect(x: x - 16, y: y - 17, width: 32, height: 32))
            case "texte":
                let l = CGFloat((el.libelle ?? "Texte").count) * 9 + 20
                r = r.union(CGRect(x: x - l / 2, y: y - 13, width: l, height: 26))
            default:
                let d = Self.defs[el.type] ?? Self.defs["local"]!
                r = r.union(CGRect(x: x, y: y, width: el.largeur?.pt ?? d.w, height: el.hauteur?.pt ?? d.h))
            }
        }
        if r.isNull { return CGRect(x: 0, y: 0, width: Self.W, height: Self.H) }
        return r.insetBy(dx: -16, dy: -16)
    }

    var body: some View {
        GeometryReader { geo in
            let c = cadre
            // Echelle qui fait tenir le plan entier dans l'ecran.
            let ajuste = min(geo.size.width / c.width, geo.size.height / c.height)
            let z = min(max(zoom * pince, 1), 6)
            let s = ajuste * z
            // Le cadre centre a l'ecran, puis le deplacement de l'utilisateur.
            let centre = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
            let ox = centre.x - (c.midX * s) + decalage.width + glisse.width
            let oy = centre.y - (c.midY * s) + decalage.height + glisse.height

            ZStack(alignment: .topLeading) {
                // Memes couches que le site (renderCarte, app.js) : cadres des
                // secteurs, decor, parcelles, puis noms des allees par-dessus.
                Canvas { ctx, _ in dessinerSecteurs(&ctx); dessinerDecor(&ctx) }
                    .frame(width: Self.W, height: Self.H)
                    .allowsHitTesting(false)
                ForEach(places) { p in
                    Button { choisir(p.emp) } label: { Pastille_(emp: p.emp, etat: etat(p.emp), taille: tailles[p.id] ?? Self.pleine) }
                        .buttonStyle(.plain)
                        .opacity(visible(p.emp) ? 1 : 0.18)
                        .position(x: p.x, y: p.y)
                }
                Canvas { ctx, _ in dessinerLibellesAllees(&ctx) }
                    .frame(width: Self.W, height: Self.H)
                    .allowsHitTesting(false)
            }
            .frame(width: Self.W, height: Self.H, alignment: .topLeading)
            .scaleEffect(s, anchor: .topLeading)
            .offset(x: ox, y: oy)
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .contentShape(.rect)
            .clipped()
            .gesture(
                SimultaneousGesture(
                    MagnifyGesture().updating($pince) { v, st, _ in st = v.magnification }
                        .onEnded { v in
                            let nz = min(max(zoom * v.magnification, 1), 6)
                            // Le zoom garde le centre de l'ecran a sa place.
                            decalage = CGSize(width: decalage.width * nz / zoom, height: decalage.height * nz / zoom)
                            zoom = nz
                            if nz == 1 { withAnimation(.smooth) { decalage = .zero } }
                        },
                    DragGesture(minimumDistance: 4).updating($glisse) { v, st, _ in st = v.translation }
                        .onEnded { v in
                            decalage.width += v.translation.width
                            decalage.height += v.translation.height
                        }
                )
            )
            .onTapGesture(count: 2) {
                withAnimation(.smooth) {
                    if zoom > 1.4 { zoom = 1; decalage = .zero } else { zoom = 2.5; decalage = .zero }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if zoom > 1.01 || decalage != .zero {
                    Button { withAnimation(.smooth) { zoom = 1; decalage = .zero } } label: {
                        Label("Recadrer", systemImage: "arrow.up.left.and.arrow.down.right")
                            .labelStyle(.iconOnly).font(.title3).padding(12)
                    }
                    .buttonStyle(.glass)
                    .padding(16)
                    .transition(.scale.combined(with: .opacity))
                }
            }
        }
        .background(Color(red: 0.937, green: 0.953, blue: 0.937))
    }

    /// Cadres des secteurs (zonesSecteurs, app.js) : un cadre autour des
    /// parcelles d'un meme secteur, nomme et compte (occupees / total).
    private func dessinerSecteurs(_ ctx: inout GraphicsContext) {
        var zones: [String: (x1: CGFloat, y1: CGFloat, x2: CGFloat, y2: CGFloat, n: Int, occ: Int)] = [:]
        var ordre: [String] = []
        for e in emplacements {
            guard let s = e.secteur, !s.isEmpty, let x = e.coord_x?.pt, let y = e.coord_y?.pt else { continue }
            if zones[s] == nil { zones[s] = (x, y, x, y, 0, 0); ordre.append(s) }
            var z = zones[s]!
            z.x1 = min(z.x1, x); z.y1 = min(z.y1, y); z.x2 = max(z.x2, x); z.y2 = max(z.y2, y)
            z.n += 1; if e.resident != nil { z.occ += 1 }
            zones[s] = z
        }
        for nom in ordre {
            guard let z = zones[nom], z.n > 1 else { continue }
            let x = max(4, z.x1 - 34), y = max(4, z.y1 - 46)
            let r = CGRect(x: x, y: y, width: min(Self.W - 4, z.x2 + 34) - x, height: min(Self.H - 4, z.y2 + 30) - y)
            let forme = Path(roundedRect: r, cornerRadius: 14)
            ctx.fill(forme, with: .color(.white.opacity(0.5)))
            ctx.stroke(forme, with: .color(Self.hex(0xD3E0D6)), lineWidth: 1)
            let nomT = Text(nom.uppercased()).font(.system(size: 11, weight: .semibold)).tracking(0.44).foregroundStyle(Self.hex(0x3A4640))
            let compte = Text("\(z.occ) / \(z.n)").font(.system(size: 11)).foregroundStyle(Self.hex(0x5B665F))
            let titre = Text("\(nomT)  \(compte)")
            ctx.draw(titre, at: CGPoint(x: x + 14, y: y + 15), anchor: .leading)
        }
    }

    /// Ordre de dessin du site : surfaces, traces, batiments, arbres, textes.
    private static func couche(_ type: String) -> Int {
        switch type {
        case "zone", "eau": 0
        case "allee", "barriere": 1
        case "arbre": 3
        case "texte": 4
        default: 2
        }
    }

    private func dessinerDecor(_ ctx: inout GraphicsContext) {
        let tries = elements.enumerated().sorted { (Self.couche($0.element.type), $0.offset) < (Self.couche($1.element.type), $1.offset) }
        for el in tries.map(\.element) {
            let x = el.x.pt, y = el.y.pt
            switch el.type {
            case "allee", "barriere":
                var p = Path()
                p.move(to: CGPoint(x: x, y: y))
                p.addLine(to: CGPoint(x: el.x2?.pt ?? x + (el.type == "allee" ? 260 : 180), y: el.y2?.pt ?? y))
                if el.type == "allee" {
                    ctx.stroke(p, with: .color(.white), style: StrokeStyle(lineWidth: 20, lineCap: .round))
                } else {
                    ctx.stroke(p, with: .color(Self.hex(0x8A948E)), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [8, 6]))
                }
            case "arbre":
                // Trois feuillages et un tronc, comme sur le site.
                for (cx, cy, r, c) in [(0.0, -4.0, 13.0, 0x5B8C63), (-7, 2, 9, 0x4E7C56), (7, 2, 9, 0x6B9E72)] as [(CGFloat, CGFloat, CGFloat, Int)] {
                    ctx.fill(Path(ellipseIn: CGRect(x: x + cx - r, y: y + cy - r, width: 2 * r, height: 2 * r)), with: .color(Self.hex(c).opacity(0.92)))
                }
                ctx.fill(Path(roundedRect: CGRect(x: x - 2, y: y + 6, width: 4, height: 9), cornerRadius: 1.5), with: .color(Self.hex(0x7A5C3E)))
            case "texte":
                // Centre sur son point, comme le site (text-anchor:middle).
                ctx.draw(Text(el.libelle ?? "Texte").font(.system(size: 15, weight: .semibold)).foregroundStyle(Self.hex(0x3E5A4B)),
                         at: CGPoint(x: x, y: y), anchor: .center)
            default:
                let d = Self.defs[el.type] ?? Self.defs["local"]!
                let zone = d.zone
                let w = el.largeur?.pt ?? d.w, h = el.hauteur?.pt ?? d.h
                let r = CGRect(x: x, y: y, width: w, height: h)
                let forme = Path(roundedRect: r, cornerRadius: zone ? 22 : 10)
                let fond = el.couleur.flatMap(Self.hex) ?? Self.hex(d.fond)
                ctx.fill(forme, with: .color(fond.opacity(zone ? 0.7 : 1)))
                if zone {
                    ctx.stroke(forme, with: .color(Self.hex(0xB9CDBF)), style: StrokeStyle(lineWidth: 1, dash: [7, 6]))
                } else {
                    ctx.stroke(forme, with: .color(Self.hex(0x17201C).opacity(0.14)), lineWidth: 1)
                }
                let lib = el.libelle ?? d.lib
                if !zone, let sym = d.symbole {
                    var icone = ctx.resolve(Image(systemName: sym))
                    icone.shading = .color(Self.hex(d.texte).opacity(0.9))
                    ctx.draw(icone, in: CGRect(x: r.midX - 11, y: r.midY - 21, width: 22, height: 22))
                }
                ctx.draw(Text(lib).font(.system(size: 12, weight: .bold)).foregroundStyle(Self.hex(zone ? 0x3A4640 : d.texte)),
                         at: CGPoint(x: r.midX, y: zone ? r.midY : r.midY + 20))
            }
        }
    }

    /// Nom de chaque allee, dans une pastille posee au tiers du trace et
    /// inclinee comme lui (dessinerLibelleAllee, app.js), au-dessus des parcelles.
    private func dessinerLibellesAllees(_ ctx: inout GraphicsContext) {
        for el in elements where el.type == "allee" {
            let lib = (el.libelle?.isEmpty == false ? el.libelle! : "Allée").uppercased()
            let x = el.x.pt, y = el.y.pt
            let x2 = el.x2?.pt ?? x + 260, y2 = el.y2?.pt ?? y
            let mx = x + (x2 - x) * 0.32, my = y + (y2 - y) * 0.32
            let larg = CGFloat(lib.count) * 6.6 + 18
            var c = ctx
            c.translateBy(x: mx, y: my)
            c.rotate(by: .radians(atan2(y2 - y, x2 - x)))
            let fond = Path(roundedRect: CGRect(x: -larg / 2, y: -8, width: larg, height: 16), cornerRadius: 8)
            c.fill(fond, with: .color(.white))
            c.stroke(fond, with: .color(Self.hex(0xE3E7E2)), lineWidth: 1)
            c.draw(Text(lib).font(.system(size: 10, weight: .semibold)).tracking(0.6).foregroundStyle(Self.hex(0x5B665F)), at: .zero)
        }
    }

    /// Batiments et surfaces : taille par defaut, couleurs et libelle du
    /// site (ELEM_DEFS, app.js) ; une icone systeme remplace son dessin.
    struct Def { let lib: String; let w: CGFloat; let h: CGFloat; let fond: Int; let texte: Int; let symbole: String?; var zone = false }
    static let defs: [String: Def] = [
        "accueil": Def(lib: "Accueil", w: 120, h: 76, fond: 0xFFFFFF, texte: 0x17201C, symbole: "house"),
        "sanitaires": Def(lib: "Sanitaires", w: 96, h: 64, fond: 0xE5ECFB, texte: 0x2347A3, symbole: "shower"),
        "piscine": Def(lib: "Piscine", w: 140, h: 86, fond: 0xD6ECF3, texte: 0x1D5A70, symbole: "water.waves"),
        "restaurant": Def(lib: "Restaurant", w: 106, h: 70, fond: 0xFBE7DC, texte: 0x8A3010, symbole: "fork.knife"),
        "laverie": Def(lib: "Laverie", w: 90, h: 62, fond: 0xEFEAF8, texte: 0x5B3FA0, symbole: "washer"),
        "aire_jeux": Def(lib: "Aire de jeux", w: 106, h: 70, fond: 0xFDF1D8, texte: 0x7A4E08, symbole: "figure.play"),
        "local": Def(lib: "Local", w: 86, h: 60, fond: 0xEEF0ED, texte: 0x3A4640, symbole: "shippingbox"),
        "parking": Def(lib: "Parking", w: 116, h: 76, fond: 0xEEF0ED, texte: 0x3A4640, symbole: "parkingsign"),
        "zone": Def(lib: "Zone", w: 210, h: 150, fond: 0xDCE8DF, texte: 0x3A4640, symbole: nil, zone: true),
        "eau": Def(lib: "Plan d’eau", w: 180, h: 120, fond: 0xCFE6EF, texte: 0x3A4640, symbole: nil, zone: true),
    ]

    static func hex(_ v: Int) -> Color {
        Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
    /// Couleur choisie sur le site (« #RRGGBB »).
    static func hex(_ s: String) -> Color? {
        let t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "")
        guard t.count == 6, let v = Int(t, radix: 16) else { return nil }
        return hex(v)
    }
}

/// Une parcelle (pastille, app.js) : pleine taille, numero et initiales sur
/// deux lignes ; retrecie, une seule ligne a la police ajustee.
private struct Pastille_: View {
    let emp: DonneesCarte.Empl
    let etat: EtatEmpl
    var taille = CGSize(width: 42, height: 30)

    private var ini: String {
        guard let r = emp.resident else { return "" }
        let p = (r.prenom ?? "").trimmingCharacters(in: .whitespaces).prefix(1)
        let n = (r.nom ?? "").trimmingCharacters(in: .whitespaces).prefix(1)
        return (p + n).uppercased()
    }

    var body: some View {
        let w = taille.width, h = taille.height
        Group {
            if h >= 26 && w >= 34 {
                VStack(spacing: 0) {
                    Text(emp.num).font(.system(size: 10.5, weight: .bold))
                    if !ini.isEmpty { Text(ini).font(.system(size: 8.5, weight: .medium)).opacity(0.88) }
                }
            } else {
                let ligne = !ini.isEmpty && w >= 34 ? "\(emp.num) \(ini)" : emp.num
                let fs = max(6.5, min(10, h - 6, (w - 4) / (CGFloat(max(ligne.count, 1)) * 0.62)))
                Text(ligne).font(.system(size: fs, weight: .bold)).lineLimit(1).fixedSize()
            }
        }
        .foregroundStyle(etat.texte)
        .frame(width: w, height: h)
        .background(etat.fond, in: .rect(cornerRadius: min(7, h / 3)))
        .overlay(RoundedRectangle(cornerRadius: min(7, h / 3)).strokeBorder(etat.trait, style: StrokeStyle(lineWidth: etat == .libre ? 1.5 : 1, dash: etat == .libre ? [4, 3] : [])))
        .contentShape(.rect)
        .accessibilityLabel("Emplacement \(emp.num), \(etat.titre)")
    }
}

// MARK: - Par secteur

private struct GrilleSecteurs: View {
    let emplacements: [DonneesCarte.Empl]
    let etat: (DonneesCarte.Empl) -> EtatEmpl
    let visible: (DonneesCarte.Empl) -> Bool
    let choisir: (DonneesCarte.Empl) -> Void

    var body: some View {
        let groupes = Dictionary(grouping: emplacements) { ($0.secteur ?? "").isEmpty ? "Sans secteur" : $0.secteur! }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                ForEach(groupes.keys.sorted(), id: \.self) { s in
                    let liste = groupes[s]!.sorted { $0.num.localizedStandardCompare($1.num) == .orderedAscending }
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(s).font(.headline)
                            Spacer()
                            Text("\(liste.filter { $0.resident != nil }.count) occupés sur \(liste.count)").font(.footnote).foregroundStyle(.secondary)
                        }
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 46), spacing: 6)], spacing: 6) {
                            ForEach(liste) { e in
                                Button { choisir(e) } label: { Pastille_(emp: e, etat: etat(e)).frame(maxWidth: .infinity) }
                                    .buttonStyle(.plain)
                                    .opacity(visible(e) ? 1 : 0.18)
                            }
                        }
                    }
                }
            }
            .padding(16)
        }
    }
}

// MARK: - Fiche d'un emplacement

private struct FicheEmplacement: View {
    let emplacement: DonneesCarte.Empl
    let etat: EtatEmpl
    @Environment(\.dismiss) private var fermer
    @State private var fiche: ResidentCible?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("État") { Pastille(texte: etat.titre, couleur: etat == .libre ? .secondary : etat.trait) }
                    if let s = emplacement.secteur, !s.isEmpty { LabeledContent("Secteur", value: s) }
                    if let t = emplacement.type, !t.isEmpty { LabeledContent("Type", value: t) }
                }
                if let r = emplacement.resident {
                    Section("Occupant") {
                        NavigationLink(value: ResidentCible(id: r.id)) {
                            HStack(spacing: 12) {
                                Avatar(nom: emplacement.occupant, taille: 36)
                                Text(emplacement.occupant)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Emplacement \(emplacement.num)")
            .toolbarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("OK", systemImage: "checkmark") { fermer() } } }
            .navigationDestination(for: ResidentCible.self) { FicheResidentView(residentId: $0.id) }
        }
        .presentationDetents([.medium, .large])
    }
}
