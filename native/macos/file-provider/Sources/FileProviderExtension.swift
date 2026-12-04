import FileProvider

/// Lasco My Drive à la demande (docs/drive-on-demand.md). Lecture seule en v1.
@objc(FileProviderExtension)
final class FileProviderExtension: NSObject, NSFileProviderReplicatedExtension {
    private let domain: NSFileProviderDomain
    private let state: DriveState

    required init(domain: NSFileProviderDomain) {
        self.domain = domain
        self.state = DriveState(domainId: domain.identifier.rawValue)
        super.init()
    }

    func invalidate() {}

    private static func readOnly() -> NSError {
        NSError(domain: NSCocoaErrorDomain, code: NSFeatureUnsupportedError,
                userInfo: [NSLocalizedDescriptionKey: "Lasco My Drive est en lecture seule sur cet ordinateur."])
    }

    func item(for identifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest,
              completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void) -> Progress {
        let progress = Progress(totalUnitCount: 1)
        Task<Void, Never> {
            if identifier == .rootContainer {
                completionHandler(Item.root(), nil)
            } else if let entry = await state.entry(identifier.rawValue) {
                completionHandler(Item(entry), nil)
            } else {
                completionHandler(nil, NSFileProviderError(.noSuchItem))
            }
            progress.completedUnitCount = 1
        }
        return progress
    }

    func fetchContents(for itemIdentifier: NSFileProviderItemIdentifier, version requestedVersion: NSFileProviderItemVersion?,
                       request: NSFileProviderRequest,
                       completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void) -> Progress {
        let progress = Progress(totalUnitCount: 100)
        Task<Void, Never> {
            do {
                guard let entry = await state.entry(itemIdentifier.rawValue), !entry.isFolder else {
                    throw NSFileProviderError(.noSuchItem)
                }
                let api = try LascoAPI.forDomain(domain.identifier.rawValue)
                guard let manager = NSFileProviderManager(for: domain) else { throw NSFileProviderError(.providerNotFound) }
                let tmpDir = try manager.temporaryDirectoryURL()
                let destination = tmpDir.appendingPathComponent(UUID().uuidString)
                try await api.download(fileId: entry.contentVersion, to: destination, progress: progress)
                completionHandler(destination, Item(entry), nil)
            } catch {
                completionHandler(nil, nil, error)
            }
        }
        return progress
    }

    func createItem(basedOn itemTemplate: NSFileProviderItem, fields: NSFileProviderItemFields, contents url: URL?,
                    options: NSFileProviderCreateItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        completionHandler(nil, [], false, Self.readOnly())
        return Progress(totalUnitCount: 0)
    }

    func modifyItem(_ item: NSFileProviderItem, baseVersion version: NSFileProviderItemVersion, changedFields: NSFileProviderItemFields,
                    contents newContents: URL?, options: NSFileProviderModifyItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        completionHandler(nil, [], false, Self.readOnly())
        return Progress(totalUnitCount: 0)
    }

    func deleteItem(identifier: NSFileProviderItemIdentifier, baseVersion version: NSFileProviderItemVersion,
                    options: NSFileProviderDeleteItemOptions = [], request: NSFileProviderRequest,
                    completionHandler: @escaping (Error?) -> Void) -> Progress {
        completionHandler(Self.readOnly())
        return Progress(totalUnitCount: 0)
    }

    func enumerator(for containerItemIdentifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest) throws -> NSFileProviderEnumerator {
        Enumerator(container: containerItemIdentifier, state: state)
    }
}
