import FileProvider
import UniformTypeIdentifiers

/// Élément du drive tel que gardé dans le relevé (docs/drive-on-demand.md, « Données lues »).
struct Entry: Codable, Equatable {
    /// `folder:<id>` ou `file:<refId>`.
    let id: String
    /// Identifiant du parent (`NSFileProviderItemIdentifier.rootContainer.rawValue` pour la racine).
    let parent: String
    let name: String
    let isFolder: Bool
    /// `fileId` EDRM : change à chaque nouvelle version.
    let contentVersion: String
    let size: Int64?
    let modified: Double?
}

final class Item: NSObject, NSFileProviderItem {
    let entry: Entry

    init(_ entry: Entry) { self.entry = entry }

    static func root() -> Item {
        Item(Entry(id: NSFileProviderItemIdentifier.rootContainer.rawValue, parent: NSFileProviderItemIdentifier.rootContainer.rawValue,
                   name: "Lasco", isFolder: true, contentVersion: "root", size: nil, modified: nil))
    }

    var itemIdentifier: NSFileProviderItemIdentifier { NSFileProviderItemIdentifier(entry.id) }
    var parentItemIdentifier: NSFileProviderItemIdentifier { NSFileProviderItemIdentifier(entry.parent) }
    var filename: String { entry.name }

    var contentType: UTType {
        if entry.isFolder { return .folder }
        let ext = (entry.name as NSString).pathExtension
        return UTType(filenameExtension: ext) ?? .data
    }

    /// Lecture seule en v1 : ni création, ni modification, ni renommage, ni suppression.
    var capabilities: NSFileProviderItemCapabilities {
        entry.isFolder ? [.allowsReading, .allowsContentEnumerating] : [.allowsReading]
    }

    var itemVersion: NSFileProviderItemVersion {
        NSFileProviderItemVersion(contentVersion: Data(entry.contentVersion.utf8),
                                  metadataVersion: Data("\(entry.parent)/\(entry.name)".utf8))
    }

    var documentSize: NSNumber? { entry.size.map { NSNumber(value: $0) } }
    var contentModificationDate: Date? { entry.modified.map { Date(timeIntervalSince1970: $0) } }

    /// Lecture seule pour le système de fichiers aussi.
    var fileSystemFlags: NSFileProviderFileSystemFlags {
        entry.isFolder ? [.userReadable, .userExecutable] : [.userReadable]
    }
}
