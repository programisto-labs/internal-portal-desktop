import Foundation
import FileProvider

struct RemoteFolder: Decodable {
    let _id: String
    let name: String
}

struct RemoteFile: Decodable {
    let _id: String
    let fileId: String?
    let fileName: String?
    let size: Int64?
    let updatedAt: String?
}

/// Réponses du portail : `{ data: … }`.
private struct Envelope<D: Decodable>: Decodable { let data: D }

struct FolderContents: Decodable {
    let subfolders: [RemoteFolder]
    let files: [RemoteFile]
}

/// Lecture de My Drive avec la session de la personne (mêmes routes que la synchro complète).
struct LascoAPI {
    let session: OnDemandSession
    private static let urlSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config)
    }()

    static func forDomain(_ domainId: String) throws -> LascoAPI {
        guard let session = GroupContainer.readSession(domainId: domainId), session.isValid else {
            throw NSFileProviderError(.notAuthenticated)
        }
        guard let base = URL(string: session.apiBase), base.scheme == "https" || base.host == "localhost" || base.host == "127.0.0.1" else {
            throw NSFileProviderError(.notAuthenticated)
        }
        return LascoAPI(session: session)
    }

    private func request(_ path: String) throws -> URLRequest {
        guard let url = URL(string: session.apiBase.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path) else {
            throw NSFileProviderError(.serverUnreachable)
        }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue(session.workspaceSlug, forHTTPHeaderField: "X-Workspace-Slug")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        return req
    }

    private func json<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
        let (data, response) = try await send(request(path))
        guard let http = response as? HTTPURLResponse else { throw NSFileProviderError(.serverUnreachable) }
        switch http.statusCode {
        case 200..<300: break
        case 401: throw NSFileProviderError(.notAuthenticated)
        case 403, 404: throw NSFileProviderError(.noSuchItem)
        default: throw NSFileProviderError(.serverUnreachable)
        }
        if let env = try? JSONDecoder().decode(Envelope<T>.self, from: data) { return env.data }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func send(_ req: URLRequest) async throws -> (Data, URLResponse) {
        do { return try await Self.urlSession.data(for: req) } catch { throw NSFileProviderError(.serverUnreachable) }
    }

    func rootFolderId() async throws -> String {
        struct Overview: Decodable { struct Root: Decodable { let _id: String }; let root: Root }
        return try await json("/user-document-admin/overview", as: Overview.self).root._id
    }

    func folder(_ id: String) async throws -> FolderContents {
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id
        return try await json("/user-document-admin/folders/\(escaped)?withSizes=1", as: FolderContents.self)
    }

    /// Télécharge le contenu (URL présignée) vers `destination`.
    func download(fileId: String, to destination: URL, progress: Progress) async throws {
        struct Link: Decodable { let url: String }
        let escaped = fileId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? fileId
        let link = try await json("/edrm-storage/files/\(escaped)/download", as: Link.self)
        guard let url = URL(string: link.url), url.scheme == "https" || url.scheme == "http" else {
            throw NSFileProviderError(.serverUnreachable)
        }
        let tmp: URL
        let response: URLResponse
        do {
            (tmp, response) = try await Self.urlSession.download(from: url)
        } catch {
            throw NSFileProviderError(.serverUnreachable)
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw NSFileProviderError(.serverUnreachable)
        }
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: tmp, to: destination)
        progress.completedUnitCount = progress.totalUnitCount
    }
}
