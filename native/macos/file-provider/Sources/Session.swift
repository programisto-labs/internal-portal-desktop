import Foundation

/// Groupe d'apps partagé avec Lasco.app (docs/drive-on-demand.md, « Session »).
let lascoAppGroup = "48UZ7QZ7W5.fr.lasco.desktop"

/// Session écrite par Lasco Desktop pour un emplacement : jeton d'accès court, jamais le jeton de rafraîchissement.
struct OnDemandSession: Decodable {
    let userId: String
    let workspaceSlug: String
    let apiBase: String
    let accessToken: String
    /// Millisecondes depuis 1970.
    let expiresAt: Double

    var isValid: Bool { Date().timeIntervalSince1970 * 1000 < expiresAt - 15_000 }
}

enum GroupContainer {
    static var url: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: lascoAppGroup)
    }

    /// Nom de fichier sûr pour un identifiant de domaine (Desktop le construit, on le revérifie).
    static func safeName(_ domainId: String) -> String? {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        guard !domainId.isEmpty, domainId.count <= 128,
              domainId.unicodeScalars.allSatisfy({ allowed.contains($0) }),
              !domainId.hasPrefix(".") else { return nil }
        return domainId
    }

    static func file(_ prefix: String, domainId: String) -> URL? {
        guard let base = url, let name = safeName(domainId) else { return nil }
        return base.appendingPathComponent("\(prefix)-\(name).json")
    }

    static func readSession(domainId: String) -> OnDemandSession? {
        guard let file = file("session", domainId: domainId),
              let data = try? Data(contentsOf: file),
              let session = try? JSONDecoder().decode(OnDemandSession.self, from: data) else { return nil }
        return session
    }
}
