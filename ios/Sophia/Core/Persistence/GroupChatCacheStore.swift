import Foundation

/// The last verified home screen can be shown while reconnecting. This scope
/// never supplies credentials or grants access to a network operation.
struct GroupChatScope: Codable, Hashable, Sendable {
    let serverAddress: String
    let userID: String
    let credentialNamespace: String
    let canRead: Bool
    let canCompose: Bool
}

actor GroupChatCacheStore {
    enum Update: Sendable {
        case save(GroupChatPage)
        case removeJob(String)
        case clear
    }

    // Only the merged head is reusable. Deltas, local sends, clock samples and
    // older pages must never be replayed as a fresh response.
    private struct Snapshot: Codable {
        let scope: GroupChatScope
        var messages: [GroupChatMessage]
        var nextCursor: String
        var revision: String
        var jobVersions: [String: String]?

        mutating func trim(to count: Int) {
            let omitted = messages.count - count
            guard omitted > 0 else { return }
            // Preserve job IDs for deletion detection, but force the server to
            // resend any job for which we no longer have every row.
            for row in messages.prefix(omitted) { jobVersions?[row.jobId] = "" }
            messages.removeFirst(omitted)
            revision = ""
            nextCursor = ""
        }
    }

    private let url: URL
    private let maxRows = 160
    private let maxBytes = 2 * 1024 * 1024
    private var generation: UInt64 = 0

    init(directoryName: String = "Sophia") {
        url = URL.cachesDirectory.appending(path: directoryName, directoryHint: .isDirectory)
            .appending(path: "group-chat-v1.json")
    }

    func load(for scope: GroupChatScope) -> GroupChatPage? {
        guard let snapshot = read(for: scope) else { return nil }
        return GroupChatPage(messages: snapshot.messages, nextCursor: snapshot.nextCursor,
                             revision: snapshot.revision, unchanged: nil, runningSessions: nil,
                             serverTime: nil, jobVersions: snapshot.jobVersions)
    }

    private func read(for scope: GroupChatScope) -> Snapshot? {
        guard scope.canRead, let data = try? Data(contentsOf: url) else { return nil }
        guard data.count <= maxBytes, let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data),
              snapshot.scope == scope, snapshot.messages.count <= maxRows else { return nil }
        return snapshot
    }

    func apply(_ update: Update, for scope: GroupChatScope?, generation: UInt64) {
        guard generation > self.generation else { return }
        self.generation = generation
        do {
            var snapshot: Snapshot
            switch update {
            case .clear:
                try? FileManager.default.removeItem(at: url)
                return
            case .removeJob(let id):
                guard let scope, let previous = read(for: scope) else { return }
                snapshot = previous
                snapshot.messages.removeAll { $0.jobId == id }
                snapshot.jobVersions?[id] = nil
                snapshot.revision = ""
            case .save(let page):
                guard let scope, scope.canRead else { return }
                snapshot = Snapshot(scope: scope, messages: page.messages.sorted(by: GroupChatMessage.precedes),
                                    nextCursor: page.nextCursor, revision: page.revision, jobVersions: page.jobVersions)
                snapshot.trim(to: maxRows)
            }
            let encoder = JSONEncoder()
            var data = try encoder.encode(snapshot)
            while data.count > maxBytes, !snapshot.messages.isEmpty {
                snapshot.trim(to: snapshot.messages.count / 2)
                data = try encoder.encode(snapshot)
            }
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            // A failed replacement must not bring deleted messages back on launch.
            try? FileManager.default.removeItem(at: url)
            #if DEBUG
            print("Group chat cache update failed: \(error)")
            #endif
        }
    }
}
