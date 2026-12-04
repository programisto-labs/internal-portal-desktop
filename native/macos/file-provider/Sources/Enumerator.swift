import FileProvider

/// Partagé par les énumérateurs d'un domaine : un seul relevé à la fois, dernier état en mémoire.
actor DriveState {
    let domainId: String
    private var snapshot: Snapshot?

    init(domainId: String) { self.domainId = domainId }

    func current() -> Snapshot {
        if let s = snapshot { return s }
        let s = Snapshot.load(domainId: domainId) ?? Snapshot(generation: 0, entries: [:])
        snapshot = s
        return s
    }

    /// Nouveau relevé ; renvoie les éléments changés et retirés depuis l'ancien.
    func refresh() async throws -> (previous: Snapshot, next: Snapshot, updated: [Entry], deleted: [String]) {
        let previous = current()
        let api = try LascoAPI.forDomain(domainId)
        let entries = try await Snapshot.fetch(api: api)
        let updated = entries.values.filter { previous.entries[$0.id] != $0 }
        let deleted = previous.entries.keys.filter { entries[$0] == nil }
        var next = previous
        if !updated.isEmpty || !deleted.isEmpty || previous.generation == 0 {
            next = Snapshot(generation: previous.generation + 1, entries: entries)
            next.save(domainId: domainId)
            snapshot = next
        }
        return (previous, next, updated, deleted)
    }

    func entry(_ id: String) -> Entry? { current().entries[id] }
}

final class Enumerator: NSObject, NSFileProviderEnumerator {
    private let container: NSFileProviderItemIdentifier
    private let state: DriveState

    init(container: NSFileProviderItemIdentifier, state: DriveState) {
        self.container = container
        self.state = state
    }

    func invalidate() {}

    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        Task<Void, Never> {
            do {
                // Toujours un relevé frais à l'ouverture d'un dossier : le Finder montre l'état réel.
                let snap = try await state.refresh().next
                let items: [Entry]
                if container == .workingSet {
                    items = Array(snap.entries.values)
                } else {
                    let parent = container.rawValue
                    if container != .rootContainer, snap.entries[parent] == nil {
                        throw NSFileProviderError(.noSuchItem)
                    }
                    items = snap.entries.values.filter { $0.parent == parent }
                }
                observer.didEnumerate(items.map(Item.init))
                observer.finishEnumerating(upTo: nil)
            } catch {
                observer.finishEnumeratingWithError(error)
            }
        }
    }

    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        Task<Void, Never> {
            // Seul l'ensemble de travail remonte les changements (extension répliquée).
            guard container == .workingSet else {
                let current = await state.current().anchor
                observer.finishEnumeratingChanges(upTo: current, moreComing: false)
                return
            }
            let known = await state.current()
            guard anchor == known.anchor else {
                observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
                return
            }
            do {
                let result = try await state.refresh()
                if !result.updated.isEmpty { observer.didUpdate(result.updated.map(Item.init)) }
                if !result.deleted.isEmpty { observer.didDeleteItems(withIdentifiers: result.deleted.map { NSFileProviderItemIdentifier($0) }) }
                observer.finishEnumeratingChanges(upTo: result.next.anchor, moreComing: false)
            } catch {
                observer.finishEnumeratingWithError(error)
            }
        }
    }

    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        Task { completionHandler(await state.current().anchor) }
    }
}
