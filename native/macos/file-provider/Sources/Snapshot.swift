import FileProvider

/// Nettoie un nom distant comme `sanitizeSegment` du portail (aucun `/`, ni nom vide, `.` ou `..`).
func sanitizeName(_ raw: String?) -> String? {
    guard var s = raw?.precomposedStringWithCanonicalMapping else { return nil }
    s = s.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        .filter { !($0.unicodeScalars.first.map { $0.value < 0x20 } ?? false) }
        .trimmingCharacters(in: .whitespaces)
    while s.hasSuffix(".") || s.hasSuffix(" ") { s.removeLast() }
    guard !s.isEmpty, s != ".", s != ".." else { return nil }
    if s.count > 200 { s = String(s.prefix(200)) }
    return s
}

private let isoFormatter: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()

/// Relevé complet de My Drive (parcours dossier par dossier) et son dernier état gardé.
struct Snapshot: Codable {
    var generation: Int
    var entries: [String: Entry]

    static let maxDepth = 32

    /// Parcourt My Drive depuis la racine. Un dossier illisible fait échouer tout le relevé.
    static func fetch(api: LascoAPI) async throws -> [String: Entry] {
        let rootId = try await api.rootFolderId()
        var out: [String: Entry] = [:]
        var seen = Set<String>()

        func walk(_ folderId: String, parent: String, depth: Int) async throws {
            guard depth <= maxDepth, seen.insert(folderId).inserted else { return }
            let contents = try await api.folder(folderId)
            var taken = Set<String>()
            func unique(_ name: String, _ id: String) -> String {
                var candidate = name
                if taken.contains(candidate.lowercased()) {
                    let ns = name as NSString
                    let ext = ns.pathExtension
                    let stem = ext.isEmpty ? name : ns.deletingPathExtension
                    let suffix = String(id.suffix(6))
                    candidate = ext.isEmpty ? "\(stem) (\(suffix))" : "\(stem) (\(suffix)).\(ext)"
                }
                taken.insert(candidate.lowercased())
                return candidate
            }
            for sub in contents.subfolders.sorted(by: { $0._id < $1._id }) {
                guard let name = sanitizeName(sub.name) else { continue }
                let id = "folder:\(sub._id)"
                out[id] = Entry(id: id, parent: parent, name: unique(name, sub._id), isFolder: true,
                                contentVersion: "folder", size: nil, modified: nil)
                try await walk(sub._id, parent: id, depth: depth + 1)
            }
            for file in contents.files.sorted(by: { $0._id < $1._id }) {
                guard let fileId = file.fileId, let name = sanitizeName(file.fileName) else { continue }
                let id = "file:\(file._id)"
                let modified = file.updatedAt.flatMap { isoFormatter.date(from: $0)?.timeIntervalSince1970 }
                out[id] = Entry(id: id, parent: parent, name: unique(name, file._id), isFolder: false,
                                contentVersion: fileId, size: file.size, modified: modified)
            }
        }
        try await walk(rootId, parent: NSFileProviderItemIdentifier.rootContainer.rawValue, depth: 0)
        return out
    }

    static func load(domainId: String) -> Snapshot? {
        guard let file = GroupContainer.file("snapshot", domainId: domainId),
              let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Snapshot.self, from: data)
    }

    func save(domainId: String) {
        guard let file = GroupContainer.file("snapshot", domainId: domainId),
              let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: file, options: [.atomic])
    }

    var anchor: NSFileProviderSyncAnchor { NSFileProviderSyncAnchor(Data(String(generation).utf8)) }
}
