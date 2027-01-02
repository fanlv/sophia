import SwiftUI
import UIKit

private let groupChatPageRows = 80
// Each expanded reply can contain a long Markdown document. Start with a
// smaller layout window; paging and the navigator still see the whole head.
private let groupChatInitialRows = 20

enum GroupChatHomeActionPlacement {
    case shortcuts, pages, taskList, projectConventions, favorites, connectionStatus
}

struct GroupChatHomeView<HomeActions: View>: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.locale) private var locale
    @Environment(\.conversationAgentPickerRequest) private var agentPickerRequest
    @SceneStorage("group-chat-shows-sidebar") private var showsSidebar = true
    @State private var composerFocused = false
    let isVisible: Bool
    let onOpen: (ChatRoute) -> Void
    let onOpenSettings: () -> Void
    @ViewBuilder let homeActions: (GroupChatHomeActionPlacement) -> HomeActions

    @State private var history = History()
    @State private var livePages: [GroupChatPage] = []
    @State private var showingCachedHead = false
    @State private var providerLists: [String: AIProviderListResponse] = [:]
    @State private var providerCatalogResult: ChatProviderCatalogResult?
    @State private var providerCatalogAttempt: UInt = 0
    @State private var confirmsCopy = false
    @State private var copyRecipients = ""
    @State private var copyWaitsForIdle = false
    @State private var jobToDelete: GroupChatMessage?
    @State private var isDeletingJob = false
    @State private var attachmentCopies = GroupChatAttachmentCopies()
    @State private var draft = ""
    @State private var reply: GroupChatMessage?
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var homeEnvironment = ""
    @State private var manusDevice = ManusDeviceSelection()
    @State private var replyEnvironment = ""
    @State private var resolvedWorkdirs: [AgentWorkdirLookup: AgentWorkdirResolution] = [:]
    @State private var choicesByAgent: [String: ConfigurationChoices] = [:]
    @State private var toolAgentID = ""
    @State private var pendingAttachments: [PendingUpload] = []
    @State private var uploaded: [UUID: FileAttachment] = [:]
    @State private var attachmentImportCount = 0
    @State private var showsMessageLibrary = false
    @State private var sentMessageHistory: [SentMessageHistoryItem] = []
    @State private var showsConfiguration = false
    @State private var configurationError: PresentedError?
    @State private var linkedThoughtLevels: (selection: ThoughtLevelSelection, state: AIProviderThoughtLevelState?)?
    @State private var isSending = false
    @State private var localMessages: [LocalMessage] = []
    @State private var expandedMessageID: String?
    @State private var sendError: APIError?
    @State private var deletingHomeQueueIDs: Set<String> = []
    @State private var isLoadingOlder = false
    @State private var isFollowing = true
    @State private var timelineEdges = TimelineEdges()
    @State private var windowStart: WindowStart?
    @State private var followingRowCount = groupChatInitialRows
    @State private var automaticHistoryPages = 0
    @State private var failedHistoryCursor: String?
    @State private var earlierPageTask: Task<Void, Never>?
    @State private var loadError: Error?
    @State private var intents: [String: GroupChatSendIntent] = [:]
    @State private var timelineTracking = TimelineTracking()
    @State private var pendingScroll: TimelineScroll?
    @State private var scrollRequests = 0
    @State private var sessionMessageHighlight: SessionMessageHighlight?
    @State private var navigatorTargetID: String?
    @State private var visibleUserMessageID: String?
    @State private var webDestination: ChatWebDestination?
    @State private var serverClock = ChatServerClock()
    @State private var storedSessionCards: [ChatSessionCard] = []
    @State private var hidingSessionCards: [HidingSessionCard] = []
    @State private var sessionConfirmationError: PresentedError?
    @State private var sessionCardsAccount: AppModel.ConversationHomeAccount?
    @State private var showsRunningSessions = false
    @State private var previewedSessionJobID: String?
    @State private var isOpeningConversation = false

    private struct LoadContext: Equatable {
        let generation: UInt64
        let active: Bool
        let connected: Bool
    }

    private struct HidingSessionCard {
        let id = UUID()
        let card: ChatSessionCard
        let index: Int
        var showsIcon = false
    }

    private enum TimelineCardStatus {
        case disconnected
        case empty
    }

    private static var automaticPageLimit: Int { 3 }

    private struct WindowStart {
        let id: String
        let earlierRows: Int
    }

    private struct TimelineEdges: Equatable {
        var atTop = false
        var atBottom = true
        var scrollable: Bool?
        var rowCount = 0
    }

    private enum TimelineScroll {
        case bottom
        case row(String, UnitPoint, highlight: Bool = false)
    }

    private struct SessionMessageHighlight {
        let rowID: String
        let startedAt = Date()
    }

    private struct History {
        let pages: [GroupChatPage]
        let rows: [GroupChatMessage]
        let userLinks: [ChatUserMessageLink]
        let locatedMessage: GroupChatMessage?

        init(pages: [GroupChatPage] = [], locatedMessage: GroupChatMessage? = nil) {
            self.pages = pages
            self.locatedMessage = locatedMessage
            var unique: [String: GroupChatMessage] = [:]
            var seenJobs: Set<String> = []
            for page in pages {
                // Pages contain full job snapshots. Keep the newest snapshot for
                // a job, including when a queued row receives a session ID.
                for message in page.messages where !seenJobs.contains(message.jobId) {
                    unique[message.id] = message
                }
                if let versions = page.jobVersions {
                    seenJobs.formUnion(versions.keys)
                } else {
                    seenJobs.formUnion(page.messages.lazy.map(\.jobId))
                }
            }
            if let locatedMessage { unique[locatedMessage.id] = locatedMessage }
            rows = unique.values.sorted(by: GroupChatMessage.precedes)
            userLinks = Self.links(for: rows)
        }

        private init(pages: [GroupChatPage], rows: [GroupChatMessage], userLinks: [ChatUserMessageLink]) {
            self.pages = pages
            self.rows = rows
            self.userLinks = userLinks
            locatedMessage = nil
        }

        private static func links(for rows: [GroupChatMessage]) -> [ChatUserMessageLink] {
            rows.compactMap { row in
                guard row.role == "user" else { return nil }
                return ChatUserMessageLink(id: row.id, content: row.content, timestamp: row.timestamp,
                                           hasImages: row.imageUrls?.isEmpty == false, attachmentName: row.fileAttachments?.first?.name)
            }
        }

        func applying(_ update: GroupChatPage, to merged: [GroupChatPage]) -> History {
            guard locatedMessage == nil, let previous = pages.first, let oldVersions = previous.jobVersions,
                  let versions = update.jobVersions, Set(oldVersions.keys) == Set(versions.keys),
                  pages.count == merged.count, previous.nextCursor == update.nextCursor,
                  update.messages.count <= 16, update.deletedJobs?.isEmpty != false else {
                return History(pages: merged)
            }
            if update.jobChanges?.isEmpty != false, update.messages.isEmpty {
                return History(pages: merged, rows: rows, userLinks: userLinks)
            }
            let replaced = Self.updatedRowIDs(update)
            var usersChanged = update.messages.contains { $0.role == "user" }
            var ordered = rows.filter { row in
                let retain = update.jobChanges?[row.jobId]?.replace != true && !replaced.contains(row.id)
                if !retain && row.role == "user" { usersChanged = true }
                return retain
            }
            for row in update.messages {
                let position = ordered.firstIndex { GroupChatMessage.precedes(row, $0) } ?? ordered.endIndex
                ordered.insert(row, at: position)
            }
            return History(pages: merged, rows: ordered, userLinks: usersChanged ? Self.links(for: ordered) : userLinks)
        }

        static func replacingHead(in pages: [GroupChatPage], with update: GroupChatPage, fromCache: Bool) -> [GroupChatPage] {
            let page = mergeHead(pages.first, update: update)
            guard !fromCache, let previous = pages.first, !page.nextCursor.isEmpty else { return [page] }
            if previous.nextCursor == page.nextCursor { return [page] + pages.dropFirst() }

            let jobs = page.jobVersions.map { Set($0.keys) } ?? Set(page.messages.lazy.map(\.jobId))
            let overflow = previous.messages.filter { !jobs.contains($0.jobId) }
            // Without an overlapping job, start from the new cursor.
            if !previous.messages.isEmpty, overflow.count == previous.messages.count { return [page] }
            let overflowJobs = Set(overflow.lazy.map(\.jobId))
            let firstOlder = pages.dropFirst().first
            let older = GroupChatPage(
                messages: overflow + (firstOlder?.messages.filter { !overflowJobs.contains($0.jobId) } ?? []),
                nextCursor: firstOlder?.nextCursor ?? previous.nextCursor,
                revision: firstOlder?.revision ?? previous.revision, unchanged: nil, runningSessions: nil, serverTime: nil
            )
            return [page, older] + pages.dropFirst(2)
        }

        private static func mergeHead(_ previous: GroupChatPage?, update: GroupChatPage) -> GroupChatPage {
            guard let previous, let versions = update.jobVersions else { return update }
            let changed = updatedRowIDs(update)
            let retained = previous.messages.filter { row in
                versions[row.jobId] != nil && previous.jobVersions?[row.jobId] != ""
                    && update.jobChanges?[row.jobId]?.replace != true && !changed.contains(row.id)
            }
            return GroupChatPage(messages: retained + update.messages, nextCursor: update.nextCursor,
                                 revision: update.revision, unchanged: nil, runningSessions: update.runningSessions,
                                 serverTime: update.serverTime, endedSessions: update.endedSessions,
                                 jobVersions: versions, homeQueue: update.homeQueue)
        }

        private static func updatedRowIDs(_ update: GroupChatPage) -> Set<String> {
            removedRowIDs(update).union(update.messages.lazy.map(\.id))
        }

        static func removedRowIDs(_ update: GroupChatPage) -> Set<String> {
            var changed = Set<String>()
            for (jobID, change) in update.jobChanges ?? [:] {
                for row in change.removed ?? [] { changed.insert("\(jobID):\(row.sessionId):\(row.id)") }
            }
            return changed
        }

        static func removing(_ jobIDs: Set<String>, rows: Set<String>, from page: GroupChatPage) -> GroupChatPage {
            GroupChatPage(messages: page.messages.filter { !jobIDs.contains($0.jobId) && !rows.contains($0.id) }, nextCursor: page.nextCursor,
                          revision: page.revision, unchanged: page.unchanged,
                          runningSessions: page.runningSessions?.filter { !jobIDs.contains($0.jobId) }, serverTime: page.serverTime,
                          endedSessions: page.endedSessions?.filter { !jobIDs.contains($0.jobId) },
                          jobVersions: page.jobVersions?.filter { !jobIDs.contains($0.key) },
                          homeQueue: page.homeQueue?.filter { !jobIDs.contains($0.jobId) })
        }
    }

    // 滚动中的可见行和手势阶段不需要触发视图更新。
    @MainActor
    private final class TimelineTracking {
        var refreshGeneration: UInt = 0
        var earlierGeneration: UInt = 0
        var locateGeneration: UInt = 0
        var userIsScrolling = false
        var visibleIDs: [String] = []
    }

    private struct RowPresentation: Equatable {
        let providers: [AIProviderSummary]
        let canSend: Bool
        let canManageJobs: Bool
        let isSending: Bool
        let isDeletingJob: Bool
        let locale: Locale
        let dynamicTypeSize: DynamicTypeSize
        let loadContext: LoadContext
        let compactMessages: Bool
    }

    private struct LocalMessage: Identifiable {
        let intent: GroupChatSendIntent
        let agent: JobAgentIdentity
        let jobTitle: String
        var isSending = true

        var id: String { intent.id }
    }

    private struct MessageRow<Content: View>: View, Equatable {
        let message: GroupChatMessage
        let width: CGFloat
        let presentation: RowPresentation
        @ViewBuilder let content: () -> Content

        nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.width == rhs.width && lhs.presentation == rhs.presentation && lhs.message == rhs.message
        }

        var body: some View { content() }
    }

    private var loadContext: LoadContext {
        LoadContext(generation: model.currentConnectionGeneration, active: isVisible && scenePhase == .active,
                    connected: model.connectionState.isConnected)
    }

    private var providerCatalogRequest: ChatProviderCatalogRequest? {
        guard isVisible, model.connectionState.isConnected, !model.isRunningUITests,
              model.can("ai-provider.read") else { return nil }
        return ChatProviderCatalogRequest(environmentID: environmentID, connectionRevision: model.connectionRevision,
                                          attempt: providerCatalogAttempt)
    }

    private var currentProviderCatalog: ChatProviderCatalogResult? {
        guard providerCatalogResult?.request == providerCatalogRequest else { return nil }
        return providerCatalogResult
    }

    private var providerCatalogUnavailable: Bool {
        providerCatalogRequest != nil && (currentProviderCatalog == nil || currentProviderCatalog?.error != nil)
    }

    private var agents: [AgentSummary] { model.agents }
    private var mentionedIDs: [String] { reply == nil ? ChatComposerReferences(draft, includeAgents: true).agentIDs : [] }
    private var needsToolAgent: Bool { mentionedIDs.count > 1 }
    private var primaryID: String? {
        needsToolAgent ? mentionedIDs.first(where: { $0 == toolAgentID }) : mentionedIDs.first
    }
    private var target: AgentSummary? {
        guard let primaryID else { return needsToolAgent ? nil : model.mainAgent }
        return agents.first { $0.id == primaryID }
    }
    private var defaultEnvironmentID: String { reply.map { $0.environmentId ?? "local" } ?? target?.environmentId ?? "local" }
    private var environmentSelection: String { reply == nil ? homeEnvironment : replyEnvironment }
    private var environmentID: String { environmentSelection.isEmpty ? defaultEnvironmentID : environmentSelection }
    private var changesEnvironment: Bool { environmentID != defaultEnvironmentID }
    private var manusDeviceScope: ManusDeviceSelection.Scope {
        .init(connectionGeneration: model.currentConnectionGeneration, environmentID: environmentID, agentID: target?.id)
    }
    private func defaultManusDeviceID(for agent: AgentSummary?, provider: AIProviderSummary?) -> String? {
        guard let agent, let provider, let defaultProvider = agent.defaultAIProvider,
              provider.id == defaultProvider || provider.type == defaultProvider else { return nil }
        return agent.defaultAcpMode
    }
    private var destinationAgents: [AgentSummary] {
        if mentionedIDs.isEmpty { return target.map { [$0] } ?? [] }
        return agents.filter { mentionedIDs.contains($0.id) }
    }
    private var replyWorkdirLookup: AgentWorkdirLookup? {
        guard let reply, changesEnvironment else { return nil }
        return workdirLookup(for: agents.first { $0.id == reply.agentId }, environment: environmentID)
    }
    private var workdirLookups: [AgentWorkdirLookup] {
        guard isVisible, model.connectionState.isConnected, canSend else { return [] }
        if reply != nil { return replyWorkdirLookup.map { [$0] } ?? [] }
        guard !homeEnvironment.isEmpty else { return [] }
        return destinationAgents.compactMap { agent in
            guard homeEnvironment != (agent.environmentId ?? "local") else { return nil }
            return workdirLookup(for: agent, environment: homeEnvironment)
        }
    }
    private func workdirLookup(for agent: AgentSummary?, environment: String) -> AgentWorkdirLookup? {
        .forAgent(agent, environmentID: environment, revision: model.connectionRevision)
    }
    private func directory(for agent: AgentSummary, environment: String) -> String? {
        guard environment != (agent.environmentId ?? "local") else { return agent.workdir }
        if let lookup = workdirLookup(for: agent, environment: environment) { return resolvedWorkdirs[lookup]?.workdir }
        return agent.workdir
    }
    private var workdir: String? {
        if let reply {
            if let lookup = replyWorkdirLookup { return resolvedWorkdirs[lookup]?.workdir }
            return reply.workdir
        }
        return target.flatMap { directory(for: $0, environment: environmentID) }
    }
    private var workdirErrors: [String] {
        var errors = workdirLookups.compactMap { resolvedWorkdirs[$0]?.error }
        if reply == nil {
            errors += destinationAgents.compactMap { agent in
                homeEnvironment.isEmpty || homeEnvironment == (agent.environmentId ?? "local") ? agent.workdirError : nil
            }
        }
        return Array(Set(errors)).sorted()
    }
    private var statsEnvironmentID: String? {
        if reply != nil || !environmentSelection.isEmpty { return environmentID }
        if let firstID = mentionedIDs.first {
            return agents.first { $0.id == firstID }.map { $0.environmentId ?? "local" }
        }
        return model.mainAgent.map { $0.environmentId ?? "local" }
    }
    private var providerCatalog: [AIProviderSummary] { providers(in: environmentID) }

    private func providers(in id: String) -> [AIProviderSummary] {
        guard id != environmentID || !providerCatalogUnavailable else { return [] }
        return providerLists[id]?.aiProviderList ?? []
    }

    private var backgroundProviderIDs: [String] {
        guard providerCatalogRequest != nil else { return [] }
        let agentEnvironments = agents.map { $0.environmentId ?? "local" }
        return Set(["local"] + agentEnvironments).subtracting([environmentID]).sorted()
    }
    private var agentID: String? { reply?.agentId ?? target?.id }
    private var canSend: Bool { model.connectionState.isConnected && model.can("job.execute") }
    private var showsComposer: Bool { canSend || model.groupChatScope?.canCompose == true }
    private var homeQueue: [HomeQueuedMessage]? { livePages.first?.homeQueue }
    private var canRead: Bool { model.can("job.read") }
    private var canManageJobs: Bool { model.can("job.manage") }
    private var canFetchTimeline: Bool { canRead && (!model.isRunningUITests || model.seedsGroupChatUITestTimeline) }
    private var draftAttachments: ChatDraftAttachments { ChatDraftAttachments(local: $pendingAttachments, model: model) }
    private var isImportingAttachments: Bool { attachmentImportCount > 0 || model.chatFileImportCount > 0 }
    private var sendDisabled: Bool {
        let text = ChatComposerReferences(draft, includeAgents: reply == nil).withoutAgents
        let usesProviderCatalog = reply != nil ? changesEnvironment || replyProviderOverride != nil
            : destinationAgents.contains { (homeEnvironment.isEmpty ? $0.environmentId ?? "local" : homeEnvironment) == environmentID }
        return !canSend || isSending || isImportingAttachments || isLinkingThoughtLevels
            || (providerCatalogUnavailable && usesProviderCatalog)
            || (reply == nil && agents.isEmpty && model.isRefreshing)
            || workdirLookups.contains { resolvedWorkdirs[$0]?.workdir == nil }
            || (reply != nil && changesEnvironment && (replyProviderOverride == nil || workdir?.isEmpty != false))
            || (text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draftAttachments.all.isEmpty)
    }
    private var providers: [AIProviderSummary] { providerCatalog.filter(\.available) }
    private struct LaunchConfiguration {
        let provider: AIProviderSummary?
        let model: String
        let thought: String
    }

    private struct ConfigurationChoices {
        var primaryID: String?
        var aiProviderID: String?
        var modelID: String?
        var thoughtLevelID: String?
    }

    private struct ThoughtLevelSelection: Hashable {
        let generation: UInt64
        let environmentID: String
        let providerType: String
        let modelID: String
    }

    private var choices: ConfigurationChoices? { choicesByAgent[primaryID ?? ""] }

    private func setConfigurationChoices(_ choices: ConfigurationChoices) {
        choicesByAgent[choices.primaryID ?? ""] = choices
    }

    private func launchConfiguration(for agent: AgentSummary?, choices: ConfigurationChoices? = nil,
                                     useLinkedThoughtLevels: Bool = false) -> LaunchConfiguration {
        guard let agent else { return LaunchConfiguration(provider: nil, model: "", thought: "") }
        let targetEnvironmentID = homeEnvironment.isEmpty ? agent.environmentId ?? "local" : homeEnvironment
        let available = providers(in: targetEnvironmentID).filter(\.available)
        let defaultProvider = available.first { $0.id == agent.defaultAIProvider || $0.type == agent.defaultAIProvider }
        let chosenProvider = available.first { $0.id == choices?.aiProviderID }
        let provider = chosenProvider ?? defaultProvider ?? available.first
        let chosenModel = choices?.modelID
        let models = provider?.models?.availableModels ?? []
        let defaultModel = provider == defaultProvider ? agent.defaultModel : nil
        let model = chosenModel
            ?? defaultModel.flatMap { id in models.contains(where: { $0.modelId == id }) ? id : nil }
            ?? provider?.models?.currentModelId ?? provider?.modelId ?? ""
        let state = useLinkedThoughtLevels ? thoughtLevels(for: provider, modelID: model) : provider?.thoughtLevels
        let levels = state?.availableThoughtLevels ?? []
        let defaultThought = provider == defaultProvider && chosenModel == nil ? agent.defaultThoughtLevel : nil
        let thought = choices?.thoughtLevelID
            ?? defaultThought.flatMap { id in levels.contains(where: { $0.id == id }) ? id : nil }
            ?? state?.currentThoughtLevelId ?? ""
        return LaunchConfiguration(provider: provider, model: model, thought: thought)
    }

    private var originalReplyProvider: AIProviderSummary? {
        guard let reference = reply?.aiProviderId else { return nil }
        return providerCatalog.first { $0.id == reference || $0.type == reference }
    }

    private var replyProviderOverride: String? {
        guard let reply else { return nil }
        if changesEnvironment {
            return choices?.aiProviderID
                ?? originalReplyProvider.flatMap { $0.available ? $0.id : nil }
                ?? providers.first?.id
        }
        guard let selected = choices?.aiProviderID,
              selected != (originalReplyProvider?.id ?? reply.aiProviderId) else { return nil }
        return selected
    }

    private var configuration: LaunchConfiguration {
        guard let reply else { return launchConfiguration(for: target, choices: choices, useLinkedThoughtLevels: true) }
        let overrideID = replyProviderOverride
        let provider = if let overrideID {
            providerCatalog.first { $0.id == overrideID }
        } else {
            originalReplyProvider
        }
        let model = choices?.modelID ?? (!changesEnvironment && overrideID == nil ? reply.modelId : nil)
            ?? provider?.models?.currentModelId ?? provider?.modelId ?? ""
        let replyThought = !changesEnvironment && overrideID == nil && choices?.modelID == nil ? reply.thoughtLevel : nil
        let thought = choices?.thoughtLevelID ?? replyThought
            ?? thoughtLevels(for: provider, modelID: model)?.currentThoughtLevelId ?? ""
        return LaunchConfiguration(provider: provider, model: model, thought: thought)
    }

    private var provider: AIProviderSummary? { configuration.provider }
    private var availableModels: [AIProviderModel] { provider?.models?.availableModels ?? [] }
    private var availableLevels: [AIProviderOption] { thoughtLevels(for: provider, modelID: selectedModel)?.availableThoughtLevels ?? [] }
    private var selectedModel: String { configuration.model }
    private var selectedThought: String { configuration.thought }

    private var thoughtLevelSelection: ThoughtLevelSelection? {
        guard canSend, loadContext.active, loadContext.connected, let provider, provider.available,
              availableModels.contains(where: { $0.modelId == selectedModel }) else { return nil }
        return ThoughtLevelSelection(generation: loadContext.generation, environmentID: environmentID,
                                     providerType: provider.type, modelID: selectedModel)
    }

    private var isLinkingThoughtLevels: Bool {
        guard let selection = thoughtLevelSelection else { return false }
        return linkedThoughtLevels?.selection != selection
    }

    private func thoughtLevels(for provider: AIProviderSummary?, modelID: String) -> AIProviderThoughtLevelState? {
        guard let provider else { return nil }
        let selection = ThoughtLevelSelection(generation: loadContext.generation, environmentID: environmentID,
                                              providerType: provider.type, modelID: modelID)
        if let linkedThoughtLevels, linkedThoughtLevels.selection == selection { return linkedThoughtLevels.state }
        return provider.models == nil || provider.models?.currentModelId == modelID ? provider.thoughtLevels : nil
    }

    private func refreshThoughtLevels(for selection: ThoughtLevelSelection?) async {
        guard let selection, linkedThoughtLevels?.selection != selection else { return }
        let fallback = thoughtLevels(for: provider, modelID: selection.modelID)
        do {
            let state = try await model.relinkACPThoughtLevels(
                aiProviderType: selection.providerType, modelID: selection.modelID, environmentID: selection.environmentID
            )
            guard !Task.isCancelled, thoughtLevelSelection == selection else { return }
            linkedThoughtLevels = (selection, state)
        } catch {
            guard !Task.isCancelled, thoughtLevelSelection == selection else { return }
            linkedThoughtLevels = (selection, fallback)
            if showsConfiguration {
                configurationError = PresentedError(chatConfigurationError: error)
            } else {
                model.present(error)
            }
        }
    }

    private var nextCursor: String? {
        guard !showingCachedHead, let cursor = history.pages.last?.nextCursor, !cursor.isEmpty else { return nil }
        return cursor
    }

    private var hiddenRows: Int {
        if let windowStart, let index = history.rows.firstIndex(where: { $0.id == windowStart.id }) {
            return max(0, index - windowStart.earlierRows)
        }
        return max(0, history.rows.count - followingRowCount)
    }

    private var visibleRows: [GroupChatMessage] {
        let rows = history.rows.dropFirst(hiddenRows)
        guard let head = livePages.first, !isFollowing || livePages.count > 1,
              rows.contains(where: { $0.state == "streaming" || $0.state == "processing" }) else { return Array(rows) }
        // Keep the reading window fixed while syncing execution state from the latest page.
        let currentRows = Dictionary(head.messages.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        let jobs = head.jobVersions.map { Set($0.keys) } ?? Set(head.messages.lazy.map(\.jobId))
        let running = Dictionary(uniqueKeysWithValues: (head.runningSessions ?? []).map { ($0.jobId, $0) })
        return rows.map { row in
            guard row.state == "streaming" || row.state == "processing" else { return row }
            var snapshot = row
            if let current = currentRows[row.id] {
                guard current.state != row.state else { return row }
                snapshot.state = current.state
                snapshot.finishedAt = current.finishedAt
                snapshot.error = current.error
            } else {
                if row.state == "processing" {
                    guard jobs.contains(row.jobId) else { return row }
                } else if let session = running[row.jobId], !session.isPending, session.sessionId == row.sessionId,
                          session.startedAt <= (row.startedAt ?? row.timestamp) {
                    return row
                }
                snapshot.state = nil
            }
            return snapshot
        }
    }

    private var hasEarlierHistory: Bool { hiddenRows > 0 || nextCursor != nil }

    private var showEarlierButton: Bool {
        hasEarlierHistory && timelineEdges.atTop && !isLoadingOlder
            && (!isFollowing || timelineEdges.scrollable == false)
    }

    private var automaticHistoryStep: Int? {
        // A new page must use its own layout, especially after the empty initial frame.
        guard loadContext.active, loadContext.connected, timelineEdges.atTop, timelineEdges.scrollable == false,
              isFollowing, hasEarlierHistory, !isLoadingOlder, automaticHistoryPages < Self.automaticPageLimit,
              timelineEdges.rowCount == history.rows.count - hiddenRows,
              failedHistoryCursor == nil || failedHistoryCursor != nextCursor else { return nil }
        return automaticHistoryPages
    }

    private var sessionCards: [ChatSessionCard] {
        guard model.can("job.read"), model.conversationHomeAccount == sessionCardsAccount else { return [] }
        return storedSessionCards
    }

    private var visibleSessionCards: [ChatSessionCard] {
        guard model.can("job.read"), model.conversationHomeAccount == sessionCardsAccount else { return [] }
        var cards = sessionCards
        for item in hidingSessionCards.sorted(by: { $0.index < $1.index })
            where !cards.contains(where: { $0.session.jobId == item.card.session.jobId }) {
            cards.insert(item.card, at: min(item.index, cards.count))
        }
        return cards
    }

    private var runningSessionsStale: Bool {
        showingCachedHead || livePages.isEmpty || loadError != nil || !model.connectionState.isConnected
    }

    private func sessionSummary(_ cards: [ChatSessionCard]) -> Text {
        let running = cards.filter { !$0.ended && !$0.session.isPending }.count
        if runningSessionsStale { return Text("上次运行中 \(running)") }
        if running > 0 { return Text("\(running) 个运行中") }
        let pending = cards.filter { !$0.ended }.count
        if pending > 0 { return Text("\(pending) 个排队中") }
        return Text("\(cards.count) 个已结束")
    }

    var body: some View {
        chatContent
    }

    private var agentTitle: Text {
        model.mainAgent.map { Text(verbatim: $0.displayName) } ?? Text("对话")
    }

    @ViewBuilder
    private var agentTitleLabel: some View {
        if let agentPickerRequest {
            Button {
                composerFocused = false
                agentPickerRequest.wrappedValue = ConversationAgentPickerRequest(selectedAgentID: model.mainAgent?.id)
            } label: {
                HStack(spacing: 6) {
                    agentTitle
                    Image(systemName: "chevron.down")
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("切换 Agent")
        } else {
            agentTitle.accessibilityAddTraits(.isHeader)
        }
    }

    private var compactModeButton: some View {
        let selected = model.usesCompactHomeMessages
        return Button {
            let anchor = isFollowing ? nil : firstVisibleRowID()
            expandedMessageID = nil
            model.setCompactHomeMessages(!selected)
            if let anchor { requestTimelineScroll(.row(anchor, .top)) }
        } label: {
            GroupChatCompactModeIcon()
                .stroke(SophiaTheme.accent, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                .frame(width: 18, height: 18)
                .padding(6)
                .background(selected ? SophiaTheme.accent.opacity(0.10) : .clear, in: .rect(cornerRadius: 8))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("简洁浏览")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("home-compact-messages")
    }

    @ViewBuilder
    private var conversationTerminalButton: some View {
        if let terminalTarget {
            TerminalToolbarButton(target: terminalTarget, identifier: "chat-terminal")
        }
    }

    @ViewBuilder
    private var conversationFilesButton: some View {
        if reply != nil || !needsToolAgent || target != nil {
            AgentDirectoryToolbarButton(
                agentTitle: reply?.agent.name ?? target?.displayName ?? "查看目录".localizedForApp,
                agentRoot: workdir,
                identifier: "chat-agent-files",
                width: 44,
                directoryAccessibilityLabel: "查看目录".localizedForApp,
                remembersHomeDirectory: reply == nil, environmentID: environmentID, jobID: changesEnvironment ? nil : reply?.jobId
            )
        }
    }

    private var terminalTarget: TerminalTarget? {
        if changesEnvironment || reply != nil {
            let needsResolvedWorkdir = changesEnvironment && (reply != nil ? replyWorkdirLookup != nil : target?.workdirTemplate != nil)
            if needsResolvedWorkdir && workdir?.isEmpty != false { return nil }
            return .environment(id: environmentID, workdir: workdir)
        }
        return target.map { .agent(id: $0.id, environmentID: environmentID) }
    }

    private var canLoadEarlierFromNavigator: Bool { nextCursor != nil && loadContext.connected }

    private var showsMessageNavigator: Bool {
        isVisible && canRead && (!history.userLinks.isEmpty || canLoadEarlierFromNavigator)
    }

    private var chatContent: some View {
        let connection = model.connectionState
        let cards = visibleSessionCards
        let localIDs = Set(localMessages.map(\.id))
        let confirmedIDs = localIDs.isEmpty ? [] : Set(history.rows.lazy.compactMap { row in
            row.role == "user" && localIDs.contains(row.referenceID) ? row.referenceID : nil
        })
        let previews = localMessages.filter { !confirmedIDs.contains($0.id) }
        let rowPresentation = RowPresentation(
            providers: providerCatalog, canSend: canSend, canManageJobs: canManageJobs,
            isSending: isSending, isDeletingJob: isDeletingJob,
            locale: locale, dynamicTypeSize: dynamicTypeSize, loadContext: loadContext,
            compactMessages: model.usesCompactHomeMessages
        )
        return GeometryReader { geometry in
            let usesWorkspace = UIDevice.current.userInterfaceIdiom == .pad
                && geometry.size.width >= 780 && !dynamicTypeSize.isAccessibilitySize
            HStack(spacing: 0) {
                if usesWorkspace {
                    workspaceSidebar(cards)
                        .frame(width: showsSidebar ? 216 : 64)
                    Divider().overlay(SophiaTheme.divider)
                }
                VStack(spacing: 0) {
                    if usesWorkspace {
                        workspaceHeader
                    } else {
                        HomeActionBar {
                            homeActions(.shortcuts)
                            conversationTerminalButton
                            conversationFilesButton
                        }
                    }
                    chatPane(
                        isConnected: connection.isConnected,
                        isConnecting: connection.phase == .booting || connection.isReconnecting,
                        cards: cards, usesWorkspace: usesWorkspace, presentation: rowPresentation, previews: previews
                    )
                }
            }
            .sophiaNavigationTitle(agentTitle, accessibilityIdentifier: "home-agent-title") { agentTitleLabel }
            .toolbar {
                if isVisible && !usesWorkspace {
                    ToolbarItem(placement: .topBarLeading) {
                        homeActions(.connectionStatus)
                    }
                    .sharedBackgroundVisibility(.hidden)
                    ToolbarItem(placement: .topBarTrailing) {
                        HStack(spacing: 0) {
                            if canRead || canSend { compactModeButton }
                            toolbarButton("设置", icon: "gearshape", identifier: "home-settings-button", action: onOpenSettings)
                        }
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
            .toolbarVisibility(usesWorkspace ? .hidden : .visible, for: .navigationBar)
        }
        .onChange(of: confirmedIDs) { _, ids in
            if !ids.isEmpty { localMessages.removeAll { ids.contains($0.id) } }
        }
        .background(SophiaTheme.canvas)
        .fullScreenCover(item: $webDestination) { destination in
            ChatWebPreview(destination: destination, onError: { model.present($0) })
        }
        .resolvingAgentWorkdirs(workdirLookups, model: model, results: $resolvedWorkdirs)
        .task(id: loadContext) {
            let context = loadContext
            guard context.active, context.connected, canSend || canRead else { return }
            do {
                let list = try await model.executionEnvironments()
                guard !Task.isCancelled, loadContext == context else { return }
                environments = list
            } catch is CancellationError {
                return
            } catch {
                if !Task.isCancelled, loadContext == context { model.present(error) }
            }
        }
        .task(id: providerCatalogRequest) {
            guard let request = providerCatalogRequest, !Task.isCancelled else { return }
            providerCatalogResult = nil
            do {
                let response = try await model.apiClient().aiProviders(environmentID: request.environmentID)
                guard !Task.isCancelled, providerCatalogRequest == request else { return }
                try request.checkProbeErrors(in: response.aiProviderList)
                providerLists[request.environmentID] = response
                providerCatalogResult = ChatProviderCatalogResult(request: request)
            } catch {
                guard !Task.isCancelled, providerCatalogRequest == request else { return }
                providerCatalogResult = ChatProviderCatalogResult(request: request, error: error)
            }
        }
        .task(id: backgroundProviderIDs + [String(model.connectionRevision)]) {
            let revision = model.connectionRevision
            for id in backgroundProviderIDs {
                guard !Task.isCancelled else { return }
                do {
                    let list = try await model.apiClient().aiProviders(environmentID: id)
                    guard !Task.isCancelled, model.connectionRevision == revision, id != environmentID else { return }
                    providerLists[id] = list
                } catch is CancellationError { return }
                catch {
                    guard !Task.isCancelled, model.connectionRevision == revision, id != environmentID else { return }
                    providerLists[id] = nil
                }
            }
        }
        .confirmationDialog("复制文件为附件".localizedForApp, isPresented: $confirmsCopy, titleVisibility: .visible) {
            Button("复制并发送".localizedForApp) { Task { await send(confirmedCopy: true, waitForIdle: copyWaitsForIdle) } }
        } message: {
            Text(copyRecipients)
        }
        .sophiaSheet(item: $jobToDelete) { row in
            let generation = loadContext.generation
            let title = row.title.trimmingCharacters(in: .whitespacesAndNewlines)
            JobDeleteConfirmationPanel(
                jobTitle: title.isEmpty ? "未命名 Job".localizedForApp : title,
                onCancel: { jobToDelete = nil },
                onConfirm: {
                    jobToDelete = nil
                    Task { await deleteJob(row, generation: generation) }
                }
            )
            .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(290), .large])
            .sophiaSheetStyle()
        }
        .onReceive(model.jobDeletions, perform: removeDeletedJob)
        .task(id: loadContext) {
            let context = loadContext
            guard context.active else { return }
            if livePages.isEmpty, let cached = await model.cachedGroupChat(),
               !Task.isCancelled, loadContext == context, livePages.isEmpty {
                showingCachedHead = true
                livePages = [cached]
                history = History(pages: livePages)
            }
            guard !Task.isCancelled, loadContext == context, context.connected, canFetchTimeline else { return }
            while !Task.isCancelled && loadContext == context {
                await refresh(context)
                let hasRunningSession = sessionCards.contains { !$0.ended && !$0.session.isPending }
                do { try await Task.sleep(for: .milliseconds(hasRunningSession ? 1200 : 5000)) }
                catch { return }
            }
        }
        .onChange(of: loadContext) { _, context in
            if !context.active || !context.connected {
                timelineTracking.locateGeneration &+= 1
                cancelEarlierPage()
                timelineTracking.userIsScrolling = false
            }
        }
        .onDisappear {
            timelineTracking.locateGeneration &+= 1
            cancelEarlierPage()
            sessionMessageHighlight = nil
        }
        .onChange(of: model.conversationHomeAccount, initial: true) { _, account in
            guard account != sessionCardsAccount else { return }
            sessionCardsAccount = account
            storedSessionCards = model.restoreHomeSessionCards()
        }
        .onChange(of: model.groupChatReset) { _, _ in
            timelineTracking.refreshGeneration &+= 1
            timelineTracking.locateGeneration &+= 1
            cancelEarlierPage()
            jobToDelete = nil
            expandedMessageID = nil
            showingCachedHead = false
            history = History()
            livePages = []
            isFollowing = true
            timelineEdges = TimelineEdges()
            windowStart = nil
            followingRowCount = groupChatInitialRows
            automaticHistoryPages = 0
            failedHistoryCursor = nil
            timelineTracking.userIsScrolling = false
            timelineTracking.visibleIDs = []
            sessionMessageHighlight = nil
            navigatorTargetID = nil
            visibleUserMessageID = nil
            updateSessionCards([])
            resetTarget()
            let context = loadContext
            Task { await refresh(context) }
        }
        .onChange(of: loadContext.generation) { _, _ in
            cancelEarlierPage()
            jobToDelete = nil
            providerLists = [:]
            providerCatalogResult = nil
            environments = []
            homeEnvironment = ""
            resetTarget()
            loadError = nil
            serverClock.reset()
            showsRunningSessions = false
            previewedSessionJobID = nil
            hidingSessionCards = []
            sessionConfirmationError = nil
        }
        .onChange(of: cards.map(\.session.jobId)) { previousIDs, jobIDs in
            guard let previewedSessionJobID, !jobIDs.contains(previewedSessionJobID) else { return }
            let previousIndex = previousIDs.firstIndex(of: previewedSessionJobID) ?? 0
            self.previewedSessionJobID = jobIDs.prefix(previousIndex + 1).last
        }
        .sophiaSheet(isPresented: $showsRunningSessions) {
            runningSessionsSheet
        }
        .sophiaSheet(isPresented: $showsMessageLibrary) {
            MessagePresetHistorySheet(
                currentMessage: $draft,
                history: sentMessageHistory,
                onApplyHistory: applyHistory,
                onApplyPreset: applyPresetConfiguration
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .task(id: thoughtLevelSelection) {
            await refreshThoughtLevels(for: thoughtLevelSelection)
        }
    }

    private func chatPane(
        isConnected: Bool, isConnecting: Bool, cards: [ChatSessionCard], usesWorkspace: Bool,
        presentation: RowPresentation, previews: [LocalMessage]
    ) -> some View {
        let horizontalPadding = usesWorkspace ? SophiaChatMetrics.workspaceHorizontalPadding : SophiaChatMetrics.timelineHorizontalPadding
        let maxWidth = usesWorkspace ? CGFloat.infinity : SophiaChatMetrics.readingColumnMaxWidth
        return GeometryReader { geometry in
            let compact = geometry.size.height < 400
            VStack(spacing: 0) {
                if !usesWorkspace && !cards.isEmpty {
                    runningSessionsBar(cards)
                        .chatReadingColumn()
                }
                GeometryReader { viewport in
                    timelineView(viewportSize: viewport.size, presentation: presentation, previews: previews,
                                 usesWorkspace: usesWorkspace, horizontalPadding: horizontalPadding, maxWidth: maxWidth)
                }
                .overlay {
                    if history.rows.isEmpty, previews.isEmpty, !hasEarlierHistory, loadError == nil, !compact || !composerFocused {
                        Group {
                            if !isConnected && isConnecting {
                                SophiaChatSkeleton(title: "正在连接", alignment: .bottom)
                            } else if !isConnected || !canRead || !history.pages.isEmpty {
                                GeometryReader { timeline in
                                    timelineStatusCard(isConnected ? .empty : .disconnected, compact: compact)
                                        .padding(.horizontal, 16)
                                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                                        .padding(.bottom, timeline.size.height * 0.24)
                                }
                            } else if canFetchTimeline, loadContext.active {
                                SophiaChatSkeleton(title: "正在加载消息…", alignment: .bottom)
                            }
                        }
                        .chatReadingColumn(maxWidth: maxWidth)
                        .allowsHitTesting(false)
                    }
                }
                if let loadError {
                    SophiaErrorRow(
                        title: "消息加载失败", preview: (loadError as? APIError)?.summary.localized(in: locale),
                        identifier: "group-chat-load-error"
                    ) { model.present(loadError) }
                    .padding(.horizontal, horizontalPadding)
                    .padding(.vertical, 4)
                    .chatReadingColumn(maxWidth: maxWidth)
                }
                if showsComposer {
                    if let sendError {
                        SophiaErrorRow(
                            title: "未能确认发送", preview: "原稿和附件已保留，可以重试。".localized(in: locale),
                            identifier: "group-chat-send-error"
                        ) { model.present(sendError) }
                        .padding(.horizontal, horizontalPadding)
                        .padding(.vertical, 4)
                        .chatReadingColumn(maxWidth: maxWidth)
                    }
                    VStack(spacing: 8) {
                        homeQueuePanel
                        composer
                    }
                    .tracksChatComposerVisibility()
                    .chatComposerDock(horizontalPadding: usesWorkspace ? horizontalPadding : nil, maxWidth: maxWidth)
                }
            }
        }
        .overlay {
            if !usesWorkspace && showsMessageNavigator {
                messageNavigator()
            }
        }
    }

    private func messageNavigator(usesToolbar: Bool = false) -> some View {
        ChatUserMessageNavigator(
            entries: history.userLinks,
            currentID: navigatorTargetID ?? (timelineEdges.atBottom ? nil : visibleUserMessageID),
            accessibilityPrefix: "group-chat",
            loadingEarlier: isLoadingOlder,
            usesToolbar: usesToolbar,
            onOpen: { composerFocused = false },
            onLoadEarlier: canLoadEarlierFromNavigator ? { loadEarlier(fromNavigator: true) } : nil,
            onSelect: revealUserMessage
        )
        .id(loadContext.generation)
    }

    private func timelineView(
        viewportSize: CGSize, presentation: RowPresentation, previews: [LocalMessage],
        usesWorkspace: Bool, horizontalPadding: CGFloat, maxWidth: CGFloat
    ) -> some View {
        let compactMessages = presentation.compactMessages
        let reservesNavigatorSpace = compactMessages && !usesWorkspace && showsMessageNavigator
        let trailingPadding = reservesNavigatorSpace ? ChatUserMessageNavigator.handleWidth + 2 : horizontalPadding
        let width = max(0, min(viewportSize.width, maxWidth) - horizontalPadding - trailingPadding)
        let rows = visibleRows.filter { row in
            row.role == "user" || row.state == "streaming" || row.content.contains { !$0.isWhitespace }
                || row.activity?.isEmpty == false || row.error?.isEmpty == false
        }
        let turns = compactMessages ? GroupChatCompactTurn.grouping(rows) : []
        return ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: 0) {
                    chatTimelineStack(rowCount: (compactMessages ? turns.count : rows.count) + previews.count,
                                      spacing: compactMessages ? 0 : 12) {
                        if compactMessages {
                            ForEach(turns) { turn in
                                VStack(spacing: 8) {
                                    compactTurnRow(turn)
                                    if expandedMessageID == turn.id {
                                        ForEach(turn.messages) { row in
                                            messageRow(row, width: width)
                                        }
                                    }
                                    Divider().overlay(SophiaTheme.divider)
                                }
                                .padding(.top, 8)
                                .id(turn.id)
                                .background { timelineHighlight(for: turn.messages.map(\.id)) }
                            }
                        } else {
                            ForEach(rows) { row in
                                MessageRow(message: row, width: width, presentation: presentation) {
                                    messageRow(row, width: width)
                                }
                                .equatable()
                                .id(row.id)
                                .background { timelineHighlight(for: [row.id]) }
                            }
                        }
                        ForEach(previews) { message in
                            if compactMessages {
                                VStack(spacing: 8) {
                                    compactLocalMessageRow(message)
                                    if expandedMessageID == message.id { localMessageRow(message, width: width) }
                                    Divider().overlay(SophiaTheme.divider)
                                }
                                .padding(.top, 8)
                                .id(message.id)
                            } else {
                                localMessageRow(message, width: width)
                            }
                        }
                    }
                    .padding(.leading, horizontalPadding)
                    .padding(.trailing, trailingPadding)
                    .padding(.top, compactMessages ? 0 : 14)
                    .padding(.bottom, 14)
                    .chatReadingColumn(maxWidth: maxWidth)

                    Color.clear.frame(height: 1).id("group-chat-bottom").accessibilityHidden(true)
                }
                // Size short histories explicitly so keyboard changes use the measured viewport.
                .frame(minHeight: viewportSize.height, alignment: compactMessages || usesWorkspace ? .top : .bottom)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(isFollowing ? .bottom : nil, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("group-chat-timeline")
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { ids in
                timelineTracking.visibleIDs = ids
                let visible = Set(ids)
                if let user = rows.first(where: { $0.role == "user" && visible.contains(compactMessages ? $0.compactTurnID : $0.id) }) {
                    visibleUserMessageID = user.id
                }
            }
            .onScrollGeometryChange(for: TimelineEdges.self) { geometry in
                let range = max(0, geometry.contentSize.height - geometry.containerSize.height)
                return TimelineEdges(
                    atTop: geometry.visibleRect.minY <= 1,
                    atBottom: geometry.contentSize.height - geometry.visibleRect.maxY <= min(16, range / 2) + 1,
                    scrollable: range > 1,
                    rowCount: rows.count
                )
            } action: { previous, edges in
                timelineEdges = edges
                if previous.atTop, !edges.atTop { automaticHistoryPages = 0 }
                if edges.atBottom, !previous.atBottom, timelineTracking.userIsScrolling, !isFollowing {
                    followLatest()
                } else if edges.atTop, edges.scrollable == true, timelineTracking.userIsScrolling {
                    loadEarlier()
                }
            }
            .onScrollPhaseChange { _, phase in
                let wasScrolling = timelineTracking.userIsScrolling
                // Keyboard dismissal can start a deceleration while the timeline is idle.
                timelineTracking.userIsScrolling = phase == .interacting || (phase == .decelerating && wasScrolling)
                if timelineTracking.userIsScrolling, timelineEdges.scrollable == true {
                    navigatorTargetID = nil
                    beginBrowsing()
                    if timelineEdges.atTop { loadEarlier() }
                } else if phase == .idle, wasScrolling, timelineEdges.atBottom, !isFollowing {
                    followLatest()
                }
            }
            .onChange(of: automaticHistoryStep, initial: true) { _, step in
                if step != nil { loadEarlier(fillingViewport: true) }
            }
            .onChange(of: scrollRequests) { _, _ in
                restoreTimelineScroll(reader)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
                guard loadContext.active, isFollowing, !timelineTracking.userIsScrolling, pendingScroll == nil else { return }
                requestTimelineScroll(.bottom)
            }
            .overlay(alignment: .top) { earlierHistoryControl }
            .overlay(alignment: .bottom) {
                let hasPending = livePages.first?.messages != history.pages.first?.messages
                if !isFollowing, !timelineEdges.atBottom || hasPending || history.locatedMessage != nil {
                    ChatBackToBottomButton(
                        hasPending: hasPending,
                        accessibilityID: "group-chat-back-to-bottom"
                    ) {
                        composerFocused = false
                        followLatest()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func timelineHighlight(for rowIDs: [String]) -> some View {
        if let navigatorTargetID, rowIDs.contains(navigatorTargetID) {
            RoundedRectangle(cornerRadius: 8).fill(SophiaTheme.accent.opacity(0.12))
        } else if let sessionMessageHighlight, rowIDs.contains(sessionMessageHighlight.rowID) {
            SophiaBackgroundHighlight(startedAt: sessionMessageHighlight.startedAt)
        }
    }

    @ViewBuilder
    private var earlierHistoryControl: some View {
        if isLoadingOlder {
            ProgressView()
                .controlSize(.small)
                .tint(SophiaTheme.accent)
                .frame(height: 18)
                .padding(.horizontal, 8)
                .background(SophiaTheme.canvas.opacity(0.94), in: Capsule())
                .accessibilityLabel("加载更多".localizedForApp)
                .accessibilityIdentifier("group-chat-loading-earlier")
                .allowsHitTesting(false)
        } else if showEarlierButton {
            Button("查看更早的消息") { loadEarlier(manually: true) }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .accessibilityIdentifier("group-chat-older")
        }
    }

    private func revealReference(_ reference: String, for row: GroupChatMessage) {
        let sessionID = row.replyToSessionId ?? row.sessionId
        guard let index = history.rows.firstIndex(where: { candidate in
            candidate.jobId == row.jobId && candidate.sessionId == sessionID &&
                (candidate.referenceID == reference || candidate.references?.contains(reference) == true)
        }) else {
            Task { await openConversation(jobID: row.jobId, sessionID: sessionID) }
            return
        }
        navigatorTargetID = nil
        revealTimelineRow(at: index, alignment: .center)
    }

    private func revealUserMessage(_ id: String) {
        guard let index = history.rows.firstIndex(where: { $0.id == id && $0.role == "user" }) else { return }
        composerFocused = false
        navigatorTargetID = id
        revealTimelineRow(at: index, alignment: .top)
    }

    private func revealTimelineRow(at index: Int, alignment: UnitPoint) {
        timelineTracking.locateGeneration &+= 1
        cancelEarlierPage()
        beginBrowsing()
        let id = history.rows[index].id
        if index < hiddenRows { windowStart = WindowStart(id: id, earlierRows: 0) }
        requestTimelineScroll(.row(id, alignment))
    }

    private func timelineStatusCard(_ status: TimelineCardStatus, compact: Bool) -> some View {
        let title: LocalizedStringKey
        switch status {
        case .disconnected: title = "连接失败"
        case .empty: title = canSend ? "开始一段对话" : "暂无群聊消息"
        }
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
        return HStack(spacing: 14) {
            if !compact && !dynamicTypeSize.isAccessibilitySize {
                if status == .empty, let agent = model.mainAgent, let avatarURL = agent.avatarUrl {
                    AgentAvatarView(name: agent.displayName, url: avatarURL, tint: SophiaTheme.agentTint(agent), size: 46)
                } else {
                    timelineStatusMark(status)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.sophia(.large, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .accessibilityAddTraits(.isHeader)
                if status == .empty, canRead, !canSend {
                    Text("新消息会自动显示")
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background {
            shape.fill(SophiaTheme.surface)
                .overlay {
                    shape.fill(LinearGradient(
                        colors: [SophiaTheme.accent.opacity(0.09), .clear],
                        startPoint: .topLeading, endPoint: .trailing
                    ))
                }
        }
        .overlay { shape.strokeBorder(SophiaTheme.divider) }
        .shadow(color: SophiaTheme.accentDeep.opacity(0.08), radius: 14, y: 5)
        .frame(maxWidth: 348)
    }

    private func timelineStatusMark(_ status: TimelineCardStatus) -> some View {
        let back = UnevenRoundedRectangle(
            topLeadingRadius: 11, bottomLeadingRadius: 4, bottomTrailingRadius: 11, topTrailingRadius: 11
        )
        let front = UnevenRoundedRectangle(
            topLeadingRadius: 11, bottomLeadingRadius: 11, bottomTrailingRadius: 4, topTrailingRadius: 11
        )
        return ZStack(alignment: .topLeading) {
            Capsule()
                .fill(SophiaTheme.accentDeep.opacity(0.28))
                .frame(width: 15, height: 2)
                .frame(width: 40, height: 28)
                .background(SophiaTheme.surface, in: back)
                .overlay { back.strokeBorder(SophiaTheme.accentDeep.opacity(0.30)) }

            Group {
                switch status {
                case .disconnected:
                    Image(systemName: "exclamationmark")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.failed)
                case .empty:
                    VStack(alignment: .leading, spacing: 3) {
                        Capsule().frame(width: 17, height: 2)
                        Capsule().frame(width: 10, height: 2)
                    }
                    .foregroundStyle(SophiaTheme.accentDeep.opacity(0.65))
                }
            }
            .frame(width: 40, height: 28)
            .background(SophiaTheme.accent.opacity(0.12), in: front)
            .background(SophiaTheme.surface, in: front)
            .overlay { front.strokeBorder(SophiaTheme.accentDeep.opacity(0.30)) }
            .padding(.leading, 16)
            .padding(.top, 18)
        }
        .accessibilityHidden(true)
    }

    private func localMessageRow(_ preview: LocalMessage, width: CGFloat) -> some View {
        let payload = preview.intent.payload
        return VStack(alignment: .trailing, spacing: 5) {
            userRecipient(preview.agent, title: preview.jobTitle)
            if let quote = payload.quote { quoteLabel(quote) }
            UserMessageBubble(message: ChatMessage(
                id: preview.id, kind: .user, content: payload.content, detail: nil,
                isFinished: !preview.isSending, isFailed: false, timestamp: preview.intent.timestamp,
                imagePaths: payload.imagePaths, fileAttachments: payload.files
            ), contentWidth: width) {
                if preview.isSending {
                    HStack(spacing: 4) {
                        ProgressView().controlSize(.mini).accessibilityHidden(true)
                        Text("发送中…").font(.chat(.compact))
                    }
                    .accessibilityIdentifier("group-chat-sending-message")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .environment(\.chatMarkdownWorkdir, payload.workdir)
        .environment(\.chatMarkdownEnvironmentID, payload.executionTarget?.environmentID)
        .environment(\.openURL, messageLinks(workdir: payload.workdir, jobID: payload.jobID ?? "", environmentID: payload.executionTarget?.environmentID))
    }

    private func userRecipient(_ agent: JobAgentIdentity, title: String, state: String? = nil) -> some View {
        HStack(spacing: 6) {
            AgentAvatarView(name: agent.name, url: agent.avatarUrl,
                            tint: SophiaTheme.agentTint(agent.id, color: agent.color), size: 22)
            Text("@\(agent.name)").font(.chat(.detail, weight: .semibold))
            if agent.deleted == true { Text("已删除") }
            Text(verbatim: "·").accessibilityHidden(true)
            jobTitleLabel(title)
            if let state {
                Text(statusLabel(state))
                    .font(.chat(.compact, weight: .medium))
                    .foregroundStyle(isWaitingInQueue(state) ? SophiaTheme.warning : SophiaTheme.secondaryText)
                    .layoutPriority(1)
            }
        }
        .font(.chat(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    }

    private func jobTitleLabel(_ title: String) -> some View {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return Text(verbatim: title.isEmpty ? "未命名会话".localizedForApp : title)
            .font(.chat(.detail, weight: .medium))
            .foregroundStyle(SophiaTheme.secondaryText)
            .lineLimit(1)
    }

    private func quoteLabel(_ quote: String) -> some View {
        Text(ChatComposerReferences(quote).display)
            .lineLimit(1).font(.chat(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(.leading, 9)
            .overlay(alignment: .leading) { Rectangle().fill(SophiaTheme.accent.opacity(0.4)).frame(width: 2) }
    }

    private func messageLinks(workdir: String, jobID: String, environmentID: String?) -> OpenURLAction {
        OpenURLAction { url in
            let opener = ChatLinkOpener()
            opener.configure(baseURL: try? model.apiClient().baseURL, workdir: workdir, jobID: jobID,
                             canReadFiles: model.can("file.read"), environmentID: environmentID)
            opener.presentError = { model.present($0) }
            opener.presentDestination = { webDestination = $0 }
            opener.action(url)
            return .handled
        }
    }

    private func compactTurnRow(_ turn: GroupChatCompactTurn) -> some View {
        let row = turn.reply ?? turn.first
        let state = row.state ?? turn.prompt?.state
        let status: String
        let color: Color
        if state == "failed" || (!isWaitingInQueue(state) && turn.messages.contains { $0.error?.isEmpty == false }) {
            status = "执行失败".localizedForApp
            color = SophiaTheme.failed
        } else if state == "processing" || state == "streaming" {
            status = "运行中".localizedForApp
            color = SophiaTheme.accentDeep
        } else if let state {
            status = statusLabel(state)
            color = isWaitingInQueue(state) || state == "queued" || state == "pending" ? SophiaTheme.warning : SophiaTheme.secondaryText
        } else {
            status = "已结束".localizedForApp
            color = SophiaTheme.secondaryText
        }
        let prompt = turn.prompt.map(GroupChatCompactPreview.Excerpt.init)
            ?? turn.reply?.question.flatMap { $0.isEmpty ? nil : .init(content: $0, isUser: true) }
        return GroupChatCompactPreview(
            id: turn.id, agent: row.agent, title: row.title, timestamp: turn.first.timestamp,
            prompt: prompt, response: turn.reply.map(GroupChatCompactPreview.Excerpt.init),
            metadata: compactMetadata(agent: row.agent, environmentID: row.environmentId, manusEnvironment: row.manusEnvironment,
                                      providerID: row.aiProviderId, modelID: row.modelId, thoughtLevelID: row.thoughtLevel),
            status: status, statusColor: color, expanded: expandedMessageID == turn.id
        ) { toggleMessageDetails(turn.id) }
    }

    private func compactLocalMessageRow(_ message: LocalMessage) -> some View {
        let payload = message.intent.payload
        let environmentID = payload.executionTarget?.environmentID ?? agents.first { $0.id == payload.agentID }?.environmentId
        return GroupChatCompactPreview(
            id: message.id, agent: message.agent, title: message.jobTitle, timestamp: message.intent.timestamp,
            prompt: .init(content: payload.content, isUser: true, imageCount: payload.imagePaths.count, fileCount: payload.files.count),
            response: nil,
            metadata: compactMetadata(agent: message.agent, environmentID: environmentID, providerID: payload.provider,
                                      modelID: payload.model, thoughtLevelID: payload.thought),
            status: message.isSending ? "发送中…".localizedForApp : nil,
            statusColor: SophiaTheme.accentDeep,
            expanded: expandedMessageID == message.id
        ) { toggleMessageDetails(message.id) }
    }

    private func compactMetadata(agent: JobAgentIdentity, environmentID: String?, manusEnvironment: String? = nil,
                                 providerID: String?, modelID: String?, thoughtLevelID: String?) -> String {
        let id = environmentID ?? "local"
        let providers = providers(in: id)
        let provider = providers.first { $0.id == providerID || $0.type == providerID }
        let manus = manusEnvironment ?? (providerID == "manus" ? "" : nil)
        let name = manus.map { $0.isEmpty ? "未知环境".localizedForApp : $0 }
            ?? environments.first { $0.id == id }?.displayName
            ?? (id == "local" ? "本机" : "未知环境").localizedForApp
        return [agent.name, name, provider?.displayName ?? providerID,
                AIProviderConfigurationDisplay.modelName(modelID, aiProviderReference: providerID, aiProviders: providers),
                AIProviderConfigurationDisplay.thoughtLevelName(thoughtLevelID, aiProviderReference: providerID, aiProviders: providers)]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func messageRow(_ row: GroupChatMessage, width: CGFloat) -> some View {
        let isUser = row.role == "user"
        let provider = providerCatalog.first { $0.id == row.aiProviderId || $0.type == row.aiProviderId }
        let environmentID = row.environmentId ?? "local"
        return VStack(alignment: isUser ? .trailing : .leading, spacing: 5) {
            if isUser {
                userRecipient(row.agent, title: row.title, state: row.state)
            } else {
                ChatReplyProvider(
                    identity: ChatReplyIdentity(aiProviderReference: row.aiProviderId,
                                                aiProviderName: provider?.displayName ?? row.aiProviderId,
                                                iconUrl: provider?.iconUrl, modelID: row.modelId, thoughtLevelID: row.thoughtLevel,
                                                environmentID: environmentID, manusEnvironment: row.manusEnvironment),
                    aiProviders: providerCatalog,
                    agent: row.agent,
                    environment: environments.first { $0.id == environmentID },
                    labelWeight: .semibold
                )
                jobTitleLabel(row.title)
            }
            if isUser, let reference = row.replyTo {
                Button {
                    revealReference(reference, for: row)
                } label: {
                    quoteLabel(row.quote ?? "引用的消息".localizedForApp)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("group-chat-reference-\(row.id)")
            }
            Group {
                if isUser {
                    UserMessageBubble(message: ChatMessage(
                        id: row.id, kind: .user, content: row.content, detail: nil,
                        isFinished: true, isFailed: row.error != nil && !isWaitingInQueue(row.state), timestamp: row.timestamp,
                        imagePaths: row.imageUrls ?? [], fileAttachments: row.fileAttachments ?? [], handoffPrompt: row.handoffPrompt
                    ), contentWidth: width) { messageActions(row) }
                } else {
                    GroupChatReplyContent(row: row, width: width, onBrowse: { beginBrowsing() }) {
                        messageActions(row)
                    }
                }
            }
            .environment(\.chatMarkdownWorkdir, row.workdir)
            .environment(\.chatMarkdownEnvironmentID, row.environmentId)
            .environment(\.chatMarkdownJobID, row.jobId)
            .environment(\.openURL, messageLinks(workdir: row.workdir, jobID: row.jobId, environmentID: row.environmentId))
            if let error = row.error, !error.isEmpty {
                SophiaErrorRow(title: "执行失败", preview: error, identifier: "group-chat-error-\(row.id)") {
                    model.present(APIError(summary: "执行失败", detail: error))
                }
                .frame(maxWidth: isUser ? SophiaChatMetrics.userBubbleMaxWidth(contentWidth: width) : .infinity)
            }
        }
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
        .contextMenu {
            if canSend, !row.sessionId.isEmpty {
                Button("回复", systemImage: "arrowshape.turn.up.left") {
                    startReply(row)
                }
                .disabled(isSending)
            }
        }
    }

    @ViewBuilder
    private func messageActions(_ row: GroupChatMessage) -> some View {
        if canSend, !row.sessionId.isEmpty {
            ChatMessageReplyButton(identifier: "group-chat-reply-\(row.id)") {
                startReply(row)
            }
            .disabled(isSending)
        }
        if !row.jobId.isEmpty, !row.sessionId.isEmpty || isWaitingInQueue(row.state) {
            let title = row.title.trimmingCharacters(in: .whitespacesAndNewlines)
            Button {
                Task { await openConversation(jobID: row.jobId, sessionID: row.sessionId) }
            } label: {
                ChatFooterIcon(systemName: "arrow.up.right.square")
            }
            .buttonStyle(.plain)
            .help(title.isEmpty ? "未命名会话".localizedForApp : title)
            .disabled(!loadContext.connected || !canRead)
            .accessibilityLabel("查看会话")
            .accessibilityIdentifier("group-chat-open-\(row.id)")
        }
        if !row.sessionId.isEmpty { GroupChatFavoriteButton(row: row) }
        messageExecutionActions(row)
        if canManageJobs, !row.jobId.isEmpty {
            Button {
                composerFocused = false
                jobToDelete = row
            } label: {
                ChatFooterIcon(systemName: "trash")
                    .foregroundStyle(SophiaTheme.failed)
            }
            .buttonStyle(.plain)
            .disabled(isDeletingJob || !loadContext.connected)
            .accessibilityLabel("删除任务")
            .accessibilityIdentifier("group-chat-delete-\(row.id)")
        }
    }

    @ViewBuilder
    private func messageExecutionActions(_ row: GroupChatMessage) -> some View {
        if canSend, row.state == "processing" || row.state == "streaming" {
            Button { Task { await stop(row) } } label: {
                ChatFooterIcon(systemName: "stop.fill")
                    .foregroundStyle(SophiaTheme.failed)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("停止")
            .accessibilityIdentifier("group-chat-stop-\(row.id)")
        }
        if canSend, row.state == "paused" || row.state == "blocked" {
            Button { Task { await continueQueue(row) } } label: {
                if row.role == "assistant" {
                    ChatFooterIcon(systemName: "play.fill")
                } else {
                    Text("继续").font(.chat(.detail)).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
            }
            .accessibilityLabel("继续")
            .accessibilityIdentifier("group-chat-continue-\(row.id)")
        }
    }

    @ViewBuilder
    private var homeQueuePanel: some View {
        if let homeQueue, !homeQueue.isEmpty {
            ServerQueuePanel {
                Label("等待发送", systemImage: "clock")
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.top, 8)
            } rows: {
                ForEach(Array(homeQueue.enumerated()), id: \.element.id) { index, entry in
                    let item = entry.message
                    let providers = providerLists[item.targetEnvironmentId ?? "local"]?.aiProviderList ?? providerCatalog
                    ServerQueueRow(
                        index: index + 1, item: item, aiProviders: providers, statusLabel: homeQueueStatus(entry),
                        showsDivider: index < homeQueue.count - 1, deleting: deletingHomeQueueIDs.contains(entry.id),
                        allowsDelete: canSend, deleteIdentifier: "group-chat-queue-delete-\(entry.id)",
                        onShowError: { model.present(APIError(summary: "发送失败", detail: item.error ?? "")) },
                        onDelete: { Task { await cancelHomeQueueMessage(entry) } }
                    )
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("group-chat-queued-list")
        }
    }

    private func homeQueueStatus(_ entry: HomeQueuedMessage) -> String {
        if entry.paused == true {
            return statusLabel(entry.pauseReason == "environment_waiting" ? "environment_waiting" : "paused")
        }
        if let wait = entry.message.wait { return statusLabel(wait.reason) }
        return "等待所有 Job 结束".localizedForApp
    }

    private func cancelHomeQueueMessage(_ entry: HomeQueuedMessage) async {
        guard canSend, deletingHomeQueueIDs.insert(entry.id).inserted else { return }
        let context = loadContext
        defer { deletingHomeQueueIDs.remove(entry.id) }
        do {
            _ = try await model.apiClient().deleteQueuedMessage(jobID: entry.jobId, messageID: entry.message.id)
        } catch {
            if loadContext == context { model.present(error) }
        }
        if loadContext == context { await refresh(context) }
    }

    private var composer: some View {
        ChatComposerCard {
            ForEach(workdirErrors, id: \.self) { detail in
                ChatWorkdirErrorButton(detail: detail)
            }
            if let reply {
                ChatReplyPreview(
                    avatar: AgentAvatarView(name: reply.agent.name, url: reply.agent.avatarUrl,
                                            tint: SophiaTheme.agentTint(reply.agent.id, color: reply.agent.color), size: 24),
                    title: reply.title,
                    workdir: reply.workdir,
                    quote: ChatComposerReferences(reply.content).display,
                    cancelIdentifier: "group-chat-clear-target",
                    onCancel: resetTarget
                )
                .disabled(isSending)
            }
            if needsToolAgent {
                Picker("工具目标", selection: $toolAgentID) {
                    Text("选择一个 Agent").tag("")
                    ForEach(agents.filter { mentionedIDs.contains($0.id) }) { agent in
                        Text(agent.displayName).tag(agent.id)
                    }
                }
                .pickerStyle(.menu)
                .disabled(isSending)
                .accessibilityIdentifier("group-chat-tool-agent")
            }
            ChatPendingAttachmentStrip(
                uploads: draftAttachments.all,
                dismissKeyboard: { composerFocused = false },
                replaceAttachment: replaceAttachment,
                presentError: model.present,
                accessibilityPrefix: "group-chat"
            )
            .disabled(isSending)
            if isImportingAttachments {
                ChatComposerAttachmentProgress()
            }
            ChatComposerInput(
                placeholder: reply != nil ? "输入消息，用 # 引用文件"
                    : primaryID == nil ? "发给主 Agent，或用 @ 提及 Agent" : "用 @ 提及 Agent，用 # 引用文件",
                text: $draft, focus: $composerFocused, identifier: "group-chat-composer", workdir: workdir,
                environmentID: environmentID, jobID: changesEnvironment ? nil : reply?.jobId,
                agents: reply == nil ? agents : nil
            )
            .disabled(isSending)
            composerToolbar
                .disabled(!canSend)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("group-chat-composer-card")
    }

    private var composerToolbar: some View {
        let quotaProvider = provider
        let quotaCommand = quotaProvider?.type ?? replyProviderOverride ?? reply?.aiProviderId
        let quotaReference = quotaProvider?.id ?? quotaCommand
        let lastQuotaTurn = history.pages.first?.messages.lazy.filter {
            $0.role == "assistant" && $0.aiProviderId != nil && ($0.aiProviderId == quotaReference || $0.aiProviderId == quotaCommand)
        }
            .compactMap(\.finishedAt).max()
        return ChatComposerToolbar {
            ChatExecutionEnvironmentControls(
                environments: environments,
                selection: Binding(get: { environmentSelection }, set: selectEnvironment),
                defaultEnvironmentID: defaultEnvironmentID, identifier: "group-chat-execution-environment",
                usesReplyDefault: reply != nil
            )
            .disabled(isSending)
            if model.can("stats.read") {
                SystemResourcesCard(environmentID: statsEnvironmentID, placement: .composer)
                    .layoutValue(key: ChatComposerToolbarControl.self, value: .resources)
            }
        } actions: {
            ChatComposerHistoryButton(identifier: "group-chat-message-history") {
                composerFocused = false
                loadSentMessageHistory()
                showsMessageLibrary = true
            }
            .disabled(isImportingAttachments || isSending)

            ChatVoiceInputButton(draft: $draft, dismissKeyboard: { composerFocused = false })
                .disabled(isSending)

            ChatComposerAttachmentButton(
                hasAttachments: !draftAttachments.all.isEmpty,
                dismissKeyboard: { composerFocused = false },
                uploads: $pendingAttachments,
                importCount: $attachmentImportCount,
                presentError: model.present,
                identifier: "group-chat-attachment"
            )
            .disabled(isSending)
        } send: {
            composerSendButton
        } details: {
            AIProviderUsageStrip(
                command: model.can("ai-provider.read") && !providerCatalogUnavailable ? quotaCommand : nil,
                displayName: quotaProvider?.displayName ?? quotaCommand ?? "",
                refreshKey: lastQuotaTurn, allowsCodexAccountSwitch: true, environmentID: environmentID,
                environmentName: environments.first { $0.id == environmentID }?.displayName
            ) {
                composerConfiguration.disabled(isSending)
            }
        }
    }

    private var composerSendButton: some View {
        let button = Button {
            submitDraft()
        } label: {
            ChatComposerActionIcon.send(disabled: sendDisabled, loading: isSending)
        }
        .buttonStyle(.plain)
        return Group {
            if homeQueue != nil, !sendDisabled {
                button
                    .contextMenu {
                        Button("立即发送", systemImage: "arrow.up") { submitDraft() }
                            .accessibilityIdentifier("group-chat-send-now")
                        Button("所有 Job 结束后发送", systemImage: "clock") { submitDraft(waitForIdle: true) }
                            .accessibilityIdentifier("group-chat-send-when-idle")
                    }
                    .accessibilityHint("长按查看发送选项")
                    .accessibilityAction(named: Text("所有 Job 结束后发送")) { submitDraft(waitForIdle: true) }
            } else {
                button
            }
        }
        .disabled(sendDisabled)
        .accessibilityLabel("发送消息")
        .accessibilityIdentifier("group-chat-send")
    }

    private func submitDraft(waitForIdle: Bool = false) {
        composerFocused = false
        Task { await send(waitForIdle: waitForIdle) }
    }

    @ViewBuilder
    private var composerConfiguration: some View {
        if providerCatalogUnavailable {
            ChatProviderCatalogStatus(error: currentProviderCatalog?.error, identifier: "group-chat-provider-catalog") {
                providerCatalogAttempt &+= 1
            }
        } else if reply != nil || (target != nil && provider != nil) {
            let providerID = provider?.id ?? replyProviderOverride ?? reply?.aiProviderId ?? ""
            let modelID = selectedModel
            let thoughtID = selectedThought
            let thoughtChoices = availableLevels.isEmpty ? [] : [SophiaChoice(id: "", title: "默认")]
                + availableLevels.map { SophiaChoice(id: $0.id, title: $0.name, detail: $0.description) }
            ChatModelConfigurationPicker(
                isPresented: $showsConfiguration, error: $configurationError,
                identifier: "group-chat-model-configuration", providerIconURL: provider?.iconUrl,
                provider: .init(selection: providerID, name: provider?.displayName ?? providerID,
                                choices: providers.map { SophiaChoice(id: $0.id, title: $0.displayName) },
                                select: { setConfigurationChoices(ConfigurationChoices(primaryID: primaryID, aiProviderID: $0)) }),
                model: .init(selection: modelID,
                             name: AIProviderConfigurationDisplay.modelName(modelID, aiProviderReference: providerID, aiProviders: providerCatalog),
                             choices: availableModels.map(SophiaChoice.composerModel),
                             select: { setConfigurationChoices(ConfigurationChoices(primaryID: primaryID, aiProviderID: choices?.aiProviderID, modelID: $0)) },
                             providerDefaultModel: provider?.models?.currentModelId ?? provider?.modelId),
                thoughtLevel: .init(selection: thoughtID,
                                    name: thoughtChoices.first { $0.id == thoughtID }?.title.localizedForApp ?? (thoughtID.isEmpty ? nil : thoughtID),
                                    choices: thoughtChoices,
                                    select: { setConfigurationChoices(ConfigurationChoices(primaryID: primaryID, aiProviderID: choices?.aiProviderID,
                                                                                            modelID: choices?.modelID, thoughtLevelID: $0)) },
                                    isLoading: isLinkingThoughtLevels),
                device: reply == nil
                    ? ChatModelConfigurationPicker.manusDevice(provider, selection: $manusDevice, scope: manusDeviceScope,
                                                               defaultModeID: defaultManusDeviceID(for: target, provider: provider))
                    : nil,
                manusEnvironment: !changesEnvironment && replyProviderOverride == nil ? reply?.manusEnvironment : nil,
                dismissKeyboard: { composerFocused = false }
            )
        }
    }

    private func applyPresetConfiguration(_ preset: MessagePreset, to text: String) {
        guard (provider?.id ?? replyProviderOverride ?? reply?.aiProviderId) != "manus" else { return }
        let nextPrimaryID = reply == nil
            ? ChatComposerReferences(text, includeAgents: true).agentIDs.first
            : primaryID
        guard preset.hasConfiguration || nextPrimaryID != primaryID else { return }
        let presetAgent = nextPrimaryID.flatMap { id in agents.first { $0.id == id } } ?? model.mainAgent
        let current = reply != nil ? configuration : launchConfiguration(for: presetAgent, choices: choicesByAgent[nextPrimaryID ?? ""])
        let options = reply != nil ? providerCatalog : providers(in: homeEnvironment.isEmpty ? presetAgent?.environmentId ?? "local" : homeEnvironment)
        let selected = preset.aiProviderId.flatMap { MessagePreset.aiProvider(in: options, matching: $0) }
            ?? (preset.aiProviderId == nil ? current.provider : nil)
        guard let selected, selected.available else {
            if preset.hasConfiguration {
                reportPresetConfigurationError(AppLanguage.localizedFormat(
                    "预置消息的 AI 提供商不可用（%@）。", preset.aiProviderId ?? "AI 提供商".localizedForApp
                ))
            }
            return
        }
        if let id = preset.modelId, !MessagePreset.supportsModel(id, in: selected) {
            let name = AIProviderConfigurationDisplay.modelLabel(id) ?? ""
            reportPresetConfigurationError(AppLanguage.localizedFormat("%@ 不支持预置消息指定的模型 %@。", selected.displayName, name))
            return
        }
        let nextModel = preset.modelId ?? (MessagePreset.supportsModel(current.model, in: selected) ? current.model : nil)
        let sameModel = selected.id == current.provider?.id && (nextModel ?? "") == current.model
        let keepThought = sameModel || selected.thoughtLevels?.availableThoughtLevels.contains { $0.id == current.thought } == true
        setConfigurationChoices(ConfigurationChoices(
            primaryID: nextPrimaryID,
            aiProviderID: selected.id,
            modelID: nextModel,
            thoughtLevelID: preset.thoughtLevel ?? (keepThought ? current.thought : nil)
        ))
    }

    private func reportPresetConfigurationError(_ detail: String) {
        model.present(APIError(summary: "无法应用预置消息的模型配置", detail: detail))
    }

    private func loadSentMessageHistory() {
        sentMessageHistory = []
        do {
            sentMessageHistory = try model.sentMessageHistory()
        } catch {
            model.present(error)
        }
    }

    private func replaceAttachment(_ id: PendingUpload.ID, with replacement: PendingUpload?) -> Bool {
        guard draftAttachments.replace(id: id, with: replacement) else { return false }
        uploaded.removeValue(forKey: id)
        return true
    }

    private func applyHistory(_ item: SentMessageHistoryItem) -> Bool {
        do {
            pendingAttachments = try model.sentMessageHistoryAttachments(for: item)
            uploaded = [:]
            draft = item.composerContent
            return true
        } catch {
            model.present(error)
            return false
        }
    }

    private func startReply(_ row: GroupChatMessage) {
        draft = ChatComposerReferences(draft, includeAgents: true).withoutAgents
        resetTarget()
        reply = row
        composerFocused = true
    }

    private func resetTarget() {
        reply = nil
        replyEnvironment = ""
        choicesByAgent = [:]
        toolAgentID = ""
    }

    private func selectEnvironment(_ id: String) {
        composerFocused = false
        choicesByAgent = [:]
        if reply != nil {
            replyEnvironment = id
        } else {
            homeEnvironment = id
        }
    }

    private var workspaceHeader: some View {
        HStack(spacing: 0) {
            agentTitleLabel
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .lineLimit(1)
                .accessibilityIdentifier("home-agent-title")
            Spacer(minLength: 8)
            if showsMessageNavigator {
                messageNavigator(usesToolbar: true)
            }
        }
        .padding(.horizontal, SophiaChatMetrics.workspaceHorizontalPadding)
        .frame(height: 60)
        .background(SophiaTheme.canvas)
        .overlay(alignment: .bottom) { Divider().overlay(SophiaTheme.divider).allowsHitTesting(false) }
    }

    private func workspaceSidebar(_ cards: [ChatSessionCard]) -> some View {
        let homeControls = showsSidebar ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 2))
        return VStack(spacing: 0) {
            HStack(spacing: 9) {
                if showsSidebar {
                    MainAgentLogoView(size: 32)
                    Text(verbatim: "Sophia")
                        .font(.sophia(.reading, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                }
                toolbarButton(showsSidebar ? "收起侧栏" : "展开侧栏", icon: "sidebar.left",
                              identifier: "group-chat-sidebar-toggle") {
                    showsSidebar.toggle()
                }
            }
            .padding(.leading, showsSidebar ? 14 : 0)
            .padding(.trailing, showsSidebar ? 8 : 0)
            .frame(maxWidth: .infinity)
            .frame(height: 60)

            ScrollView {
                VStack(spacing: 10) {
                    VStack(spacing: 2) {
                        homeControls {
                            toolbarButton("群聊", icon: "bubble.left.and.bubble.right", identifier: "group-chat-home-button", caption: "群聊") {
                                composerFocused = false
                                if !isFollowing { followLatest() }
                            }
                            .background(SophiaTheme.accent.opacity(0.10), in: .rect(cornerRadius: 8))
                            .accessibilityAddTraits(.isSelected)
                            if canRead || canSend { compactModeButton }
                        }
                        homeActions(.pages)
                    }

                    if canRead || model.can("file.read") || (model.can("terminal.open") && terminalTarget != nil) {
                        Divider().overlay(SophiaTheme.divider)
                        VStack(spacing: 2) {
                            if showsSidebar {
                                Text("工具")
                                    .font(.sophia(.compact, weight: .semibold))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.horizontal, 8)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            homeActions(.taskList)
                            if model.can("file.read") { conversationFilesButton }
                            homeActions(.projectConventions)
                            conversationTerminalButton
                        }
                    }

                    if canRead {
                        Divider().overlay(SophiaTheme.divider)
                        VStack(spacing: 2) {
                            homeActions(.favorites)
                            if showsSidebar {
                                sidebarSessionActivity(cards)
                            } else if !cards.isEmpty {
                                toolbarButton("全部会话", icon: "clock", identifier: "running-chat-sessions-view-all",
                                              action: showSessions)
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 10)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicators(.hidden)

            if showsSidebar, let buildTime = model.health?.formattedBuildTime {
                HStack(spacing: 5) {
                    Text("服务端编译时间")
                    Text(verbatim: buildTime).monospacedDigit()
                }
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18)
                .padding(.bottom, 6)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("sidebar-server-build-time")
            }
            Divider().overlay(SophiaTheme.divider)
            VStack(spacing: 2) {
                homeActions(.connectionStatus)
                toolbarButton("设置", icon: "gearshape", identifier: "home-settings-button", caption: "设置", action: onOpenSettings)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
        .environment(\.homeActionLabelStyle, showsSidebar ? .sidebar : .iconOnly)
        .background {
            SophiaTheme.elevated.opacity(0.72).ignoresSafeArea(.container, edges: [.top, .leading, .bottom])
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("group-chat-sidebar")
    }

    private func sidebarSessionActivity(_ cards: [ChatSessionCard]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text("会话动态")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if cards.count > 1 {
                    viewAllSessionsButton
                }
            }
            .frame(minHeight: 44)
            .padding(.horizontal, 8)

            if cards.isEmpty {
                Text("暂无运行中的会话")
                    .font(.sophia(.compact))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .padding(.horizontal, 8)
            } else {
                sessionRows(Array(cards.prefix(5)), inSidebar: true)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityValue(cards.isEmpty ? Text("") : sessionSummary(cards))
        .accessibilityIdentifier("running-chat-sessions")
    }

    private func showSessions() {
        sophiaDismissKeyboard()
        showsRunningSessions = true
    }

    private var viewAllSessionsButton: some View {
        Button(action: showSessions) {
            HStack(spacing: 3) {
                Text("查看全部")
                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .font(.sophia(.compact, weight: .semibold))
            .foregroundStyle(SophiaTheme.accentDeep)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("running-chat-sessions-view-all")
    }

    private func runningSessionsBar(_ cards: [ChatSessionCard]) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 8))
        return VStack(spacing: 0) {
            layout {
                if cards.count > 1 {
                    runningSessionsPreview(cards)
                    viewAllSessionsButton.fixedSize()
                } else if let card = cards.first {
                    runningSessionCard(card, preview: true)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 3)
            .background(SophiaTheme.accent.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
            .padding(.vertical, 6)

            if cards.count > 1 {
                runningSessionsPageIndicator(cards)
                    .padding(.bottom, 4)
            }
        }
        .padding(.horizontal, SophiaChatMetrics.timelineHorizontalPadding)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(sessionSummary(cards))
        .accessibilityIdentifier("running-chat-sessions")
    }

    private func runningSessionsPreview(_ cards: [ChatSessionCard]) -> some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 0) {
                ForEach(cards, id: \.session.jobId) { card in
                    runningSessionCard(card, preview: true)
                        .containerRelativeFrame(.horizontal)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned(limitBehavior: .alwaysByOne))
        .scrollPosition(id: $previewedSessionJobID, anchor: .leading)
        .scrollIndicators(.hidden)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("running-chat-sessions-preview")
    }

    private func runningSessionsPageIndicator(_ cards: [ChatSessionCard]) -> some View {
        let page = cards.firstIndex { $0.session.jobId == previewedSessionJobID } ?? 0
        return GeometryReader { geometry in
            let slotWidth = min(11, geometry.size.width / CGFloat(cards.count))
            let dotSize = min(7, slotWidth * 0.65)
            HStack(spacing: 0) {
                ForEach(cards.indices, id: \.self) { index in
                    let isCurrent = index == page
                    Circle()
                        .fill(isCurrent ? SophiaTheme.accentDeep : SophiaTheme.secondaryText.opacity(0.55))
                        .frame(width: dotSize, height: dotSize)
                        .scaleEffect(isCurrent ? 1 : 0.7)
                        .frame(width: slotWidth)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(height: 7)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("第 \(page + 1) 页，共 \(cards.count) 页"))
        .accessibilityAdjustableAction { direction in
            let nextPage: Int
            switch direction {
            case .increment: nextPage = page + 1
            case .decrement: nextPage = page - 1
            @unknown default: return
            }
            guard cards.indices.contains(nextPage) else { return }
            withAnimation(.easeInOut(duration: 0.25)) {
                previewedSessionJobID = cards[nextPage].session.jobId
            }
        }
        .accessibilityIdentifier("running-chat-sessions-page-indicator")
    }

    private var runningSessionsSheet: some View {
        let cards = visibleSessionCards
        let runningCards = cards.filter { !$0.ended && !$0.session.isPending }
        let queuedCards = cards.filter { !$0.ended && $0.session.isPending }
        let endedCards = cards.filter(\.ended)
        let hidingIDs = Set(hidingSessionCards.map(\.card.id))
        let canConfirm = endedCards.contains { $0.session.completionVersion != nil && !hidingIDs.contains($0.id) }
        return NavigationStack {
            ScrollView {
                if cards.isEmpty {
                    Text("暂无运行中的会话")
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        if runningSessionsStale {
                            Text("上次运行中 \(runningCards.count)")
                                .font(.sophia(.detail))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                        sessionSection("运行中", cards: runningCards)
                        sessionSection("排队中", cards: queuedCards)
                        sessionSection("已结束", cards: endedCards, canConfirm: canConfirm)
                        if !endedCards.isEmpty {
                            Text("标为已读后，任务和历史对话仍会保留。")
                                .font(.sophia(.compact))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                    .padding(.horizontal, SophiaChatMetrics.timelineHorizontalPadding)
                    .padding(.vertical, 12)
                }
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(Text("全部会话"))
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton("关闭", icon: "xmark", identifier: "running-chat-sessions-close") {
                        showsRunningSessions = false
                    }
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("running-chat-sessions-list")
            .accessibilityAction(.escape) { showsRunningSessions = false }
        }
        .sophiaResizableSheetStyle()
        .sophiaSheet(item: $sessionConfirmationError) { error in
            ErrorDetailView(error: error)
        }
    }

    @ViewBuilder
    private func sessionSection(_ title: LocalizedStringKey, cards: [ChatSessionCard], canConfirm: Bool? = nil) -> some View {
        if !cards.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(title)
                    Text(verbatim: "· \(cards.count)")
                    Spacer()
                    if let canConfirm {
                        Button("全部标为已读") { hideSessionCards(Set(cards.map(\.id))) }
                            .buttonStyle(.plain)
                            .foregroundStyle(canConfirm ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                            .frame(minHeight: 44)
                            .disabled(!canConfirm)
                            .accessibilityIdentifier("running-chat-confirm-all")
                    }
                }
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .padding(.horizontal, 6)
                sessionRows(cards, inSidebar: false)
            }
        }
    }

    private func sessionRows(_ cards: [ChatSessionCard], inSidebar: Bool) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(cards) { card in
                if card.id != cards.first?.id {
                    Divider().overlay(SophiaTheme.divider)
                        .padding(.leading, inSidebar ? 32 : 48)
                        .padding(.trailing, 8)
                }
                runningSessionCard(card, preview: inSidebar, inSidebar: inSidebar)
                    .padding(.leading, inSidebar ? 8 : 12)
                    .padding(.trailing, inSidebar ? 2 : 8)
                    .padding(.vertical, inSidebar ? 5 : 8)
            }
        }
        .sophiaRecordListStyle(cornerRadius: inSidebar ? 10 : 14)
    }

    private func runningSessionCard(_ card: ChatSessionCard, preview: Bool, inSidebar: Bool = false) -> some View {
        let session = card.session
        let hiding = card.ended ? hidingSessionCards.first { $0.card.id == card.id } : nil
        let trimmedTitle = session.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = trimmedTitle.isEmpty ? "未命名会话".localizedForApp : trimmedTitle
        let agentName = session.agent.name.isEmpty ? "Agent" : session.agent.name
        let titleLabel = Text(verbatim: title)
            .font(.sophia(preview ? .detail : .regular, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
        let agentLabel = Text(verbatim: agentName)
            .font(.sophia(.compact))
            .foregroundStyle(SophiaTheme.secondaryText)
            .lineLimit(1)
        let statusColor = card.ended ? SophiaTheme.secondaryText
            : session.isPending ? SophiaTheme.statusColor("pending")
            : runningSessionsStale ? SophiaTheme.secondaryText : SophiaTheme.success
        let detailLabel = Group {
            if card.ended {
                Text("已结束")
                    .foregroundStyle(SophiaTheme.secondaryText)
            } else if session.isPending {
                let label = switch session.waitReason {
                case "quota_waiting": "排队等待 Codex 额度"
                case "quota_account_waiting": "排队等待原 Codex 账号"
                case "quota_dispatch_waiting": "排队等待发送"
                default: "排队中"
                }
                Text(label.localizedForApp)
                    .foregroundStyle(SophiaTheme.statusColor("pending"))
            } else {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let duration = ChatViewModel.formatDuration(max(0, serverClock.now() - session.startedAt))
                    Text(runningSessionsStale ? "上次运行中".localizedForApp + " " + duration : AppLanguage.localizedFormat("运行中 %@", duration))
                        .monospacedDigit()
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
        }
        .font(.sophia(.compact))
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)

        let open = Button {
            showsRunningSessions = false
            composerFocused = false
            Task {
                let opensConversation = session.mode == "graph" || (card.ended
                    ? session.sessionId.isEmpty
                    : session.isPending || session.scheduleId?.isEmpty == false)
                if opensConversation {
                    await openSessionJob(session)
                } else {
                    await revealSessionMessage(session)
                }
            }
        } label: {
            HStack(spacing: 6) {
                if inSidebar || !preview || session.agent.avatarUrl?.isEmpty == false {
                    AgentAvatarView(name: agentName, url: session.agent.avatarUrl,
                                    tint: SophiaTheme.agentTint(session.agent.id, color: session.agent.color),
                                    size: preview ? 18 : 24)
                } else if !card.ended && !session.isPending {
                    RunningBreathDot(color: SophiaTheme.success, active: !runningSessionsStale)
                        .frame(width: 14)
                } else {
                    Image(systemName: card.ended ? "checkmark.circle" : "clock")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(session.isPending && !card.ended ? SophiaTheme.warning : SophiaTheme.accentDeep)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    titleLabel
                        .lineLimit(preview && !dynamicTypeSize.isAccessibilitySize ? (inSidebar ? 2 : 1) : nil)
                    HStack(spacing: 4) {
                        agentLabel
                        if inSidebar || !preview {
                            Circle()
                                .fill(statusColor)
                                .frame(width: 5, height: 5)
                                .accessibilityHidden(true)
                        } else {
                            Text(verbatim: "·")
                                .foregroundStyle(SophiaTheme.secondaryText)
                                .accessibilityHidden(true)
                        }
                        detailLabel.layoutPriority(1)
                    }
                    .font(.sophia(.compact))
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !preview && !card.ended {
                    Image(systemName: "chevron.right")
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("running-chat-session-\(session.sessionId.isEmpty ? session.jobId : session.sessionId)")

        return HStack(spacing: inSidebar ? 2 : 0) {
            open.disabled(hiding != nil)
            if card.ended {
                let confirmLabel = AppLanguage.localizedFormat("确认已阅「%@」", title)
                Button {
                    hideSessionCards([card.id])
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark.circle")
                            .font(.sophia(.detail, weight: .semibold))
                        if !preview && !dynamicTypeSize.isAccessibilitySize {
                            Text("标为已读")
                                .font(.sophia(.compact, weight: .semibold))
                        }
                    }
                    .foregroundStyle(session.completionVersion == nil ? SophiaTheme.secondaryText : SophiaTheme.accentDeep)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(.hoverEffect, .rect(cornerRadius: 8))
                    .contentShape(Rectangle())
                    .hoverEffect(.highlight)
                }
                .buttonStyle(.plain)
                .fixedSize()
                .opacity(hiding?.showsIcon == true ? 0 : 1)
                .disabled(hiding != nil || session.completionVersion == nil)
                .overlay {
                    if hiding?.showsIcon == true {
                        Image(systemName: "eye.slash")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .accessibilityHidden(true)
                            .transition(.opacity)
                    }
                }
                .accessibilityLabel(Text(verbatim: confirmLabel))
                .accessibilityIdentifier("running-chat-confirm-\(card.id)")
            }
        }
        .transition(.opacity.combined(with: .offset(y: -4)))
    }

    private func hideSessionCards(_ cardIDs: Set<String>) {
        let hidingIDs = Set(hidingSessionCards.map(\.card.id))
        let items = visibleSessionCards.enumerated().compactMap { index, card -> (item: HidingSessionCard, version: Int64)? in
            guard card.ended, let version = card.session.completionVersion,
                  cardIDs.contains(card.id), !hidingIDs.contains(card.id) else { return nil }
            return (HidingSessionCard(card: card, index: index), version)
        }
        guard !items.isEmpty else { return }
        let client: APIClient
        do {
            client = try model.apiClient()
        } catch {
            presentSessionConfirmationError(error)
            return
        }
        hidingSessionCards.append(contentsOf: items.map { $0.item })
        let generation = model.currentConnectionGeneration
        Task {
            var results: [String: Result<Void, Error>] = [:]
            let batchSize = 6
            for offset in stride(from: 0, to: items.count, by: batchSize) {
                guard model.currentConnectionGeneration == generation else { return }
                let batch = items[offset..<min(offset + batchSize, items.count)]
                await withTaskGroup(of: (String, Result<Void, Error>).self) { group in
                    for (item, version) in batch {
                        let cardID = item.card.id
                        let jobID = item.card.session.jobId
                        group.addTask {
                            do {
                                try await client.confirmHomeChatSession(jobID: jobID, version: version)
                                return (cardID, .success(()))
                            } catch {
                                return (cardID, .failure(error))
                            }
                        }
                    }
                    for await (id, result) in group { results[id] = result }
                }
            }
            guard model.currentConnectionGeneration == generation else { return }
            let saved: Set<String> = Set(results.compactMap { id, result in
                if case .success = result { return id }
                return nil
            })
            let submitted = Set(items.map { $0.item.id })
            hidingSessionCards.removeAll { submitted.contains($0.id) && !saved.contains($0.card.id) }
            let errors = items.compactMap { item, _ -> Error? in
                if case .failure(let error)? = results[item.card.id] { return error }
                return nil
            }
            if let error = errors.first {
                presentSessionConfirmationError(errors.count == 1 ? error : APIError(
                    summary: "操作失败", detail: errors.map(errorDetails).joined(separator: "\n\n")
                ))
            }
            if !saved.isEmpty {
                // Discard any poll that started before the confirmations were saved.
                timelineTracking.refreshGeneration &+= 1
                updateSessionCards(sessionCards.filter { !saved.contains($0.id) })
                try? await Task.sleep(for: .milliseconds(95))
                withAnimation(.easeOut(duration: 0.075)) {
                    for index in hidingSessionCards.indices where submitted.contains(hidingSessionCards[index].id) {
                        hidingSessionCards[index].showsIcon = true
                    }
                }
                try? await Task.sleep(for: .milliseconds(135))
                withAnimation(.easeIn(duration: 0.13)) {
                    hidingSessionCards.removeAll { submitted.contains($0.id) }
                }
            }
            if model.currentConnectionGeneration == generation { await refresh(loadContext) }
        }
    }

    private func presentSessionConfirmationError(_ error: Error) {
        if showsRunningSessions {
            let apiError = error as? APIError
            sessionConfirmationError = PresentedError(title: apiError?.summary ?? "操作失败",
                                                       detail: apiError?.detail ?? String(describing: error))
        } else {
            model.present(error)
        }
    }

    private func revealSessionMessage(_ session: RunningChatSession) async {
        let context = loadContext
        guard context.active, model.can("job.read") else { return }
        timelineTracking.locateGeneration &+= 1
        let generation = timelineTracking.locateGeneration
        let ended = session.completionVersion != nil
        func matches(_ row: GroupChatMessage) -> Bool {
            row.jobId == session.jobId && row.sessionId == session.sessionId &&
                row.role == "assistant" && row.state == "streaming"
        }
        func liveReply() -> GroupChatMessage? {
            guard !ended else { return nil }
            return livePages.first { $0.messages.contains { $0.jobId == session.jobId } }?.messages.first(where: matches)
        }
        do {
            var locatedMessage: GroupChatMessage?
            if liveReply() == nil {
                let page = try await model.apiClient().groupChat(locating: session)
                guard !Task.isCancelled, loadContext == context, generation == timelineTracking.locateGeneration else { return }
                locatedMessage = ended ? page.locatedMessage : page.messages.first(where: matches)
            }
            let latest = liveReply()
            guard let row = latest ?? locatedMessage else {
                await openSessionJob(session)
                return
            }
            cancelEarlierPage()
            navigatorTargetID = nil
            isFollowing = false
            history = History(pages: livePages, locatedMessage: latest == nil ? locatedMessage : nil)
            windowStart = WindowStart(id: row.id, earlierRows: groupChatPageRows - 1)
            requestTimelineScroll(.row(row.id, .top, highlight: true))
        } catch {
            if !Task.isCancelled, loadContext == context, generation == timelineTracking.locateGeneration {
                model.present(error)
            }
        }
    }

    private func isWaitingInQueue(_ state: String?) -> Bool {
        switch state {
        case "quota_waiting", "quota_account_waiting", "quota_dispatch_waiting", "environment_waiting": true
        default: false
        }
    }

    private func statusLabel(_ state: String) -> String {
        switch state {
        case "pending", "queued": "排队中".localizedForApp
        case "quota_waiting": "等待额度".localizedForApp
        case "quota_account_waiting": "等待原账号".localizedForApp
        case "quota_dispatch_waiting": "等待发送".localizedForApp
        case "environment_waiting": "等待执行环境".localizedForApp
        case "processing": "处理中".localizedForApp
        case "blocked", "paused": "已暂停".localizedForApp
        case "streaming": "正在回复".localizedForApp
        case "failed": "执行失败".localizedForApp
        default: state
        }
    }

    private func refresh(_ context: LoadContext) async {
        guard context.active, context.connected, model.can("job.read") else { return }
        timelineTracking.refreshGeneration &+= 1
        let generation = timelineTracking.refreshGeneration
        do {
            let head = livePages.first
            let revision = showingCachedHead ? nil : head?.revision
            let page = try await model.groupChat(revision: revision == "" ? nil : revision, knownJobs: head?.jobVersions ?? [:])
            guard !Task.isCancelled, loadContext == context, generation == timelineTracking.refreshGeneration else { return }
            serverClock.update(page.serverTime)
            if loadError != nil { loadError = nil }
            let fromCache = showingCachedHead
            if fromCache { showingCachedHead = false }
            guard page.unchanged != true else { return }
            syncSessionCards(page)
            reconcileDeletions(page)
            livePages = History.replacingHead(in: livePages, with: page, fromCache: fromCache)
            if isFollowing {
                history = fromCache ? History(pages: livePages) : history.applying(page, to: livePages)
            }
            if let head = livePages.first {
                model.cacheGroupChat(head, generation: context.generation)
            }
        } catch {
            if !Task.isCancelled, loadContext == context, generation == timelineTracking.refreshGeneration { loadError = error }
        }
    }

    private func syncSessionCards(_ page: GroupChatPage) {
        let sessions = (page.runningSessions ?? []) + (page.endedSessions ?? [])
        updateSessionCards(sessions.map { ChatSessionCard(session: $0, ended: $0.completionVersion != nil) })
    }

    private func updateSessionCards(_ cards: [ChatSessionCard]) {
        let account = model.conversationHomeAccount
        guard sessionCardsAccount != account || storedSessionCards != cards else { return }
        sessionCardsAccount = account
        storedSessionCards = cards
        model.saveHomeSessionCards(cards)
    }

    private func toggleMessageDetails(_ id: String) {
        beginBrowsing(allowShortTimeline: true)
        expandedMessageID = expandedMessageID == id ? nil : id
        requestTimelineScroll(.row(id, .top))
    }

    private func beginBrowsing(allowShortTimeline: Bool = false) {
        guard isFollowing, allowShortTimeline || timelineEdges.scrollable == true else { return }
        cancelEarlierPage()
        isFollowing = false
    }

    private func followLatest() {
        timelineTracking.locateGeneration &+= 1
        cancelEarlierPage()
        navigatorTargetID = nil
        if !isFollowing {
            followingRowCount = groupChatInitialRows
            windowStart = nil
            isFollowing = true
            history = History(pages: livePages)
        }
        requestTimelineScroll(.bottom)
    }

    private func cancelEarlierPage() {
        timelineTracking.earlierGeneration &+= 1
        earlierPageTask?.cancel()
        earlierPageTask = nil
        isLoadingOlder = false
        pendingScroll = nil
    }

    private func requestTimelineScroll(_ scroll: TimelineScroll) {
        pendingScroll = scroll
        scrollRequests &+= 1
    }

    private func restoreTimelineScroll(_ reader: ScrollViewProxy) {
        guard let pendingScroll else { return }
        self.pendingScroll = nil
        withTransaction(Transaction(animation: nil)) {
            switch pendingScroll {
            case .bottom: reader.scrollTo("group-chat-bottom", anchor: .bottom)
            case .row(let id, let alignment, let highlight):
                let target = model.usesCompactHomeMessages ? history.rows.first { $0.id == id }?.compactTurnID ?? id : id
                reader.scrollTo(target, anchor: alignment)
                if highlight { sessionMessageHighlight = SessionMessageHighlight(rowID: id) }
            }
        }
    }

    private func firstVisibleRowID() -> String? {
        let rows = history.rows.dropFirst(hiddenRows)
        if timelineEdges.atTop { return rows.first?.id }
        let visible = Set(timelineTracking.visibleIDs)
        return rows.first { visible.contains(model.usesCompactHomeMessages ? $0.compactTurnID : $0.id) }?.id
    }

    private func loadEarlier(manually: Bool = false, fillingViewport: Bool = false, fromNavigator: Bool = false) {
        let context = loadContext
        guard context.active, canRead || model.groupChatScope?.canRead == true,
              !isLoadingOlder, pendingScroll == nil else { return }
        let hidden = hiddenRows
        guard nextCursor != nil || (!fromNavigator && hidden > 0) else { return }
        if manually, timelineEdges.scrollable == true { beginBrowsing() }
        if fillingViewport { automaticHistoryPages += 1 }

        if hidden > 0, !fromNavigator {
            if isFollowing {
                followingRowCount += groupChatPageRows
            } else {
                let anchor = firstVisibleRowID()
                let id = history.rows[max(0, hidden - groupChatPageRows)].id
                windowStart = WindowStart(id: id, earlierRows: 0)
                if let anchor { requestTimelineScroll(.row(anchor, .top)) }
            }
            return
        }

        guard context.connected, canRead, let before = nextCursor,
              manually || fromNavigator || failedHistoryCursor != before else { return }
        timelineTracking.earlierGeneration &+= 1
        let generation = timelineTracking.earlierGeneration
        isLoadingOlder = true
        failedHistoryCursor = nil
        earlierPageTask = Task {
            defer {
                if generation == timelineTracking.earlierGeneration {
                    isLoadingOlder = false
                    earlierPageTask = nil
                }
            }
            do {
                let page = try await model.groupChat(before: before)
                guard !Task.isCancelled, loadContext == context, generation == timelineTracking.earlierGeneration,
                      nextCursor == before else { return }
                guard page.nextCursor != before else {
                    throw APIError(summary: "加载更多", detail: "GET /api/v1/job/group-chat?before=\(before)\nnextCursor: \(page.nextCursor)")
                }
                let anchor = isFollowing || page.messages.isEmpty ? nil : firstVisibleRowID()
                let previousWindow = history.rows.dropFirst(hiddenRows)
                let first = fromNavigator ? previousWindow.first : history.rows.first
                if !isFollowing, let first, !page.messages.isEmpty {
                    windowStart = WindowStart(id: first.id, earlierRows: fromNavigator ? 0 : groupChatPageRows)
                }
                if livePages.last?.nextCursor == before { livePages.append(page) }
                history = History(pages: history.pages + [page], locatedMessage: history.locatedMessage)
                if let anchor {
                    let rowsAbove = previousWindow.prefix { $0.id != anchor }.count
                    let updatedRowsAbove = history.rows.dropFirst(hiddenRows).prefix { $0.id != anchor }.count
                    if !fromNavigator || rowsAbove != updatedRowsAbove {
                        requestTimelineScroll(.row(anchor, .top))
                    }
                }
            } catch {
                guard !Task.isCancelled, loadContext == context, generation == timelineTracking.earlierGeneration,
                      nextCursor == before else { return }
                failedHistoryCursor = before
                model.present(error)
            }
        }
    }

    private func openSessionJob(_ session: RunningChatSession) async {
        let sessionID = session.sessionId.isEmpty ? nil : session.sessionId
        await openConversation(jobID: session.jobId, sessionID: sessionID,
                               homeSessionFocus: session.isPending ? .queue : .message(sessionID: sessionID))
    }

    private func openConversation(jobID: String, sessionID: String?, homeSessionFocus: ChatRoute.HomeSessionFocus? = nil) async {
        guard isVisible, loadContext.connected, canRead, !isOpeningConversation else { return }
        if let summary = model.jobSummary(id: jobID) {
            onOpen(ChatRoute(summary: summary, targetSessionID: summary.mode == "graph" ? sessionID : nil,
                             homeSessionFocus: homeSessionFocus))
            return
        }
        await withJobDetail(jobID) { detail in
            onOpen(ChatRoute(summary: detail.summary, targetSessionID: detail.mode == "graph" ? sessionID : nil,
                             homeSessionFocus: homeSessionFocus, prefetchedDetail: detail))
        }
    }

    private func withJobDetail(_ jobID: String, action: (JobDetail) -> Void) async {
        guard !isOpeningConversation else { return }
        let context = loadContext
        isOpeningConversation = true
        defer { isOpeningConversation = false }
        do {
            let detail = try await model.jobDetail(id: jobID)
            guard !Task.isCancelled, loadContext == context else { return }
            action(detail)
        } catch {
            if !Task.isCancelled, loadContext == context { model.present(error) }
        }
    }

    private func stop(_ row: GroupChatMessage) async {
        let context = loadContext
        do {
            try await model.stopJob(id: row.jobId)
            if loadContext == context { await refresh(context) }
        } catch {
            if loadContext == context { model.present(error) }
        }
    }

    private func continueQueue(_ row: GroupChatMessage) async {
        let context = loadContext
        do {
            _ = try await model.apiClient().continueMessageQueue(jobID: row.jobId)
            if loadContext == context { await refresh(context) }
        } catch {
            if loadContext == context { model.present(error) }
        }
    }

    private func deleteJob(_ row: GroupChatMessage, generation: UInt64) async {
        guard generation == model.currentConnectionGeneration, model.connectionState.isConnected,
              canManageJobs, !isDeletingJob else { return }
        isDeletingJob = true
        defer { isDeletingJob = false }
        do {
            try await model.deleteJob(id: row.jobId)
            guard generation == model.currentConnectionGeneration else { return }
            model.forgetConversationHomeJob(row.jobId, in: row.agentId)
        } catch {
            if generation == model.currentConnectionGeneration { model.present(error) }
        }
    }

    private func removeDeletedJob(_ jobID: String) {
        timelineTracking.refreshGeneration &+= 1
        if sessionCards.contains(where: { $0.session.jobId == jobID }) {
            updateSessionCards(sessionCards.filter { $0.session.jobId != jobID })
        }
        removeMessages(jobs: [jobID], rows: [])
        if isFollowing { history = History(pages: livePages) }
        let context = loadContext
        Task { await refresh(context) }
    }

    // Browsing freezes incoming content, but a deletion must also remove rows
    // from that frozen window and from any open reply or located message.
    private func reconcileDeletions(_ update: GroupChatPage) {
        var jobs = Set(update.deletedJobs ?? [])
        var rows = History.removedRowIDs(update)
        var replacements = Set((update.jobChanges ?? [:]).compactMap { $0.value.replace == true ? $0.key : nil })
        for (job, version) in livePages.first?.jobVersions ?? [:] where version.isEmpty && update.jobVersions?[job] != nil {
            replacements.insert(job)
        }
        if !replacements.isEmpty {
            let current = Set(update.messages.lazy.map(\.id))
            for row in history.rows where replacements.contains(row.jobId) && !current.contains(row.id) {
                rows.insert(row.id)
            }
        }
        if update.nextCursor.isEmpty {
            let remaining = update.jobVersions.map { Set($0.keys) } ?? Set(update.messages.lazy.map(\.jobId))
            for page in history.pages {
                jobs.formUnion(page.messages.lazy.map(\.jobId).filter { !remaining.contains($0) })
            }
        }
        if !jobs.isEmpty || !rows.isEmpty { removeMessages(jobs: jobs, rows: rows) }
    }

    private func removeMessages(jobs: Set<String>, rows: Set<String>) {
        func removed(_ row: GroupChatMessage) -> Bool { jobs.contains(row.jobId) || rows.contains(row.id) }
        func filtered(_ page: GroupChatPage) -> GroupChatPage { History.removing(jobs, rows: rows, from: page) }
        timelineTracking.locateGeneration &+= 1
        cancelEarlierPage()
        if let jobToDelete, removed(jobToDelete) { self.jobToDelete = nil }
        if let reply, removed(reply) { resetTarget() }
        let removedIDs = Set(history.rows.lazy.filter { removed($0) && $0.role == "user" }.map(\.referenceID))
        localMessages.removeAll { $0.intent.payload.jobID.map(jobs.contains) == true || removedIDs.contains($0.id) }
        for jobID in jobs { intents.removeValue(forKey: "job:\(jobID)") }
        livePages = livePages.map(filtered)

        if !isFollowing {
            let remainingRows = history.rows.dropFirst(hiddenRows).filter { !removed($0) }
            let visibleIDs = Set(timelineTracking.visibleIDs)
            windowStart = remainingRows.first.map { WindowStart(id: $0.id, earlierRows: 0) }
            if let anchor = remainingRows.first(where: { visibleIDs.contains($0.id) }) {
                requestTimelineScroll(.row(anchor.id, .top))
            }
            let located = history.locatedMessage.flatMap { removed($0) ? nil : $0 }
            history = History(pages: history.pages.map(filtered), locatedMessage: located)
            if history.rows.isEmpty { followLatest() }
        }
    }

    private func send(confirmedCopy: Bool = false, waitForIdle: Bool = false) async {
        guard canSend, !sendDisabled, !waitForIdle || homeQueue != nil else { return }
        let currentReply = reply
        let replyTarget = ChatExecutionTarget(environmentID: environmentID, workdir: workdir)
        let replyProviderID = replyProviderOverride
        let replyConfiguration = configuration
        if let replyProviderID, replyConfiguration.provider?.available != true {
            model.present(APIError(
                summary: "AI 提供商当前不可用",
                detail: replyConfiguration.provider?.error ?? replyProviderID
            ))
            return
        }
        let references = ChatComposerReferences(draft, includeAgents: currentReply == nil)
        let content = references.prompt().trimmingCharacters(in: .whitespacesAndNewlines)
        let mentioned = references.agentIDs
        let ids = mentioned.isEmpty ? [target?.id ?? ""] : mentioned
        let recipients: [(agent: JobAgentIdentity, directory: String, environmentID: String, overrideDirectory: Bool,
                          version: UInt64?, configuration: LaunchConfiguration, acpMode: String?)]
        recipients = currentReply == nil ? ids.map { id in
            let agent = agents.first { $0.id == id }
            let identity = JobAgentIdentity(id: id, name: agent?.displayName ?? id, avatarUrl: agent?.avatarUrl,
                                            color: agent?.color, deleted: nil)
            let agentEnvironment = agent?.environmentId ?? "local"
            let targetEnvironment = homeEnvironment.isEmpty ? agentEnvironment : homeEnvironment
            let override = targetEnvironment != agentEnvironment
            let isPrimary = id == target?.id
            let config = isPrimary ? configuration
                : launchConfiguration(for: agent, choices: choicesByAgent[mentioned.isEmpty ? "" : id])
            let defaultModeID = defaultManusDeviceID(for: agent, provider: config.provider)
            let acpMode = isPrimary
                ? config.provider?.manusDeviceID(manusDevice.selectedID(in: manusDeviceScope), defaultID: defaultModeID)
                : config.provider?.manusDeviceID("", defaultID: defaultModeID)
            return (agent: identity, directory: agent.flatMap { directory(for: $0, environment: targetEnvironment) } ?? "",
                    environmentID: targetEnvironment, overrideDirectory: override, version: agent?.bindingVersion,
                    configuration: config, acpMode: acpMode)
        } : []
        if currentReply == nil, ids.first?.isEmpty == true {
            model.present(APIError(summary: "Agent 不可用", detail: "请在设置中选择主 Agent，或用 @ 选择本次对话的 Agent。".localizedForApp))
            return
        }
        let unavailable = recipients.filter {
            $0.directory.isEmpty || $0.configuration.provider == nil || providerLists[$0.environmentID]?.jobEnable != true
        }
        if !unavailable.isEmpty {
            let detail = unavailable.map { $0.agent.name + "\n" + "当前 Agent 缺少可用的工作目录或 AI 提供商。".localizedForApp }
            model.present(APIError(summary: "Agent 不可用", detail: detail.joined(separator: "\n\n")))
            return
        }
        func filesToCopy(_ directory: String, environment: String) -> [ChatComposerReferences.ScopedFile] {
            let prefix = directory.hasSuffix("/") ? directory : directory + "/"
            return references.files.filter { $0.environmentID != environment || directory.isEmpty || !$0.path.hasPrefix(prefix) }
        }
        let copyingTo: [String]
        if let currentReply {
            copyingTo = filesToCopy(replyTarget.workdir ?? "", environment: replyTarget.environmentID).isEmpty ? [] : [currentReply.agent.name]
        } else {
            copyingTo = recipients.filter { !filesToCopy($0.directory, environment: $0.environmentID).isEmpty }.map { $0.agent.name }
        }
        if !copyingTo.isEmpty {
            guard model.can("file.read"), model.can("file.write") else {
                model.present(APIError(summary: "请重新引用文件", detail: "复制附件需要文件读写权限。".localizedForApp))
                return
            }
            if !confirmedCopy {
                copyRecipients = copyingTo.joined(separator: ", ")
                copyWaitsForIdle = waitForIdle
                confirmsCopy = true
                return
            }
        }

        let generation = loadContext.generation
        let account = model.conversationHomeAccount
        let submittedImports = model.importedChatAttachments
        let pendingUploads = pendingAttachments + submittedImports
        isSending = true
        sendError = nil
        defer {
            localMessages.removeAll(where: \.isSending)
            isSending = false
        }
        do {
            let client = try model.apiClient()
            var images: [String] = []
            var files: [FileAttachment] = []
            for upload in pendingUploads {
                let file: FileAttachment
                if let existing = uploaded[upload.id] { file = existing } else {
                    file = try await client.uploadFile(data: upload.data, filename: upload.filename, mimeType: upload.mimeType)
                    guard generation == model.currentConnectionGeneration else { throw CancellationError() }
                    uploaded[upload.id] = file
                }
                if upload.isImage { images.append(file.path) } else { files.append(file) }
            }

            let quote = currentReply.map { String(ChatComposerReferences($0.content).display.unicodeScalars.prefix(500)) }
            let deliveries: [(address: String, agent: JobAgentIdentity, payload: GroupChatSendPayload)]
            if let currentReply {
                let copies = filesToCopy(replyTarget.workdir ?? "", environment: replyTarget.environmentID)
                deliveries = [("job:\(currentReply.jobId)", currentReply.agent, GroupChatSendPayload(
                    agentID: currentReply.agentId, workdir: replyTarget.workdir ?? "", jobID: currentReply.jobId,
                    sessionID: replyProviderID == nil ? currentReply.sessionId : nil,
                    provider: replyProviderID, model: replyConfiguration.model.isEmpty ? nil : replyConfiguration.model,
                    thought: replyConfiguration.thought.isEmpty ? nil : replyConfiguration.thought,
                    content: references.prompt(asAttachments: Set(copies)).trimmingCharacters(in: .whitespacesAndNewlines),
                    imagePaths: images, files: files, replyTo: currentReply.referenceID,
                    replyToSessionID: replyProviderID == nil ? nil : currentReply.sessionId, quote: quote,
                    executionTarget: replyTarget, fileCopies: copies, waitForIdle: waitForIdle
                ))]
            } else {
                deliveries = recipients.map { recipient in
                    let config = recipient.configuration
                    let copies = filesToCopy(recipient.directory, environment: recipient.environmentID)
                    return ("agent:\(recipient.agent.id)", recipient.agent, GroupChatSendPayload(
                        agentID: recipient.agent.id, workdir: recipient.directory, jobID: nil, sessionID: nil,
                        provider: config.provider?.id, model: config.model, thought: config.thought,
                        content: references.prompt(asAttachments: Set(copies)).trimmingCharacters(in: .whitespacesAndNewlines),
                        imagePaths: images, files: files, replyTo: nil, replyToSessionID: nil, quote: nil,
                        acpMode: recipient.acpMode,
                        bindingVersion: recipient.version,
                        executionTarget: homeEnvironment.isEmpty ? nil : ChatExecutionTarget(
                            environmentID: recipient.environmentID, workdir: recipient.overrideDirectory ? recipient.directory : nil
                        ),
                        fileCopies: copies, waitForIdle: waitForIdle
                    ))
                }
            }

            let pending = deliveries.compactMap { delivery -> (address: String, preview: LocalMessage)? in
                let intent: GroupChatSendIntent
                if let existing = intents[delivery.address], existing.payload == delivery.payload {
                    intent = existing
                } else {
                    intent = GroupChatSendIntent(payload: delivery.payload, id: UUID().uuidString.lowercased(),
                                                 timestamp: Int64(Date().timeIntervalSince1970 * 1000))
                    intents[delivery.address] = intent
                }
                let preview = LocalMessage(intent: intent, agent: delivery.agent, jobTitle: currentReply?.title ?? "")
                return intent.accepted ? nil : (delivery.address, preview)
            }
            if !waitForIdle {
                followLatest()
                localMessages.append(contentsOf: pending.map { $0.preview })
            }

            let alreadyAccepted = pending.count < deliveries.count
            let results = await withTaskGroup(of: (String, Result<Void, Error>).self) { group in
                for (address, preview) in pending {
                    let intent = preview.intent
                    group.addTask { [model, attachmentCopies] in
                        do {
                            try await intent.deliver(client: client, model: model, generation: generation, copies: attachmentCopies)
                            return (address, .success(()))
                        } catch {
                            return (address, .failure(error))
                        }
                    }
                }
                var results: [String: Result<Void, Error>] = [:]
                for await (address, result) in group {
                    results[address] = result
                    guard generation == model.currentConnectionGeneration, let id = intents[address]?.id else { continue }
                    switch result {
                    case .success:
                        intents[address]?.accepted = true
                        if let index = localMessages.firstIndex(where: { $0.id == id }) {
                            localMessages[index].isSending = false
                        }
                    case .failure:
                        localMessages.removeAll { $0.id == id }
                    }
                }
                return results
            }
            guard model.conversationHomeAccount == account else { return }
            let errors = deliveries.compactMap { delivery -> String? in
                guard case let .failure(error)? = results[delivery.address] else { return nil }
                return delivery.agent.name + "\n" + errorDetails(error)
            }
            guard generation == model.currentConnectionGeneration else {
                throw APIError(summary: "连接已中断", detail: errors.joined(separator: "\n\n"))
            }
            var historyErrors: [String] = []
            let acceptedAgentID = deliveries.first { delivery in
                if case .success? = results[delivery.address] { return true }
                return false
            }?.payload.agentID
            if let acceptedAgentID, !alreadyAccepted {
                do {
                    try model.recordSentMessage(content, attachments: pendingUploads, agentID: acceptedAgentID)
                } catch {
                    historyErrors.append(errorDetails(error))
                }
            }
            if errors.isEmpty {
                intents = [:]
                attachmentCopies.values.removeAll()
                draft = ""
                resetTarget()
                pendingAttachments = []
                uploaded = [:]
                model.consumeImportedChatAttachments(submittedImports)
            }
            if !errors.isEmpty {
                sendError = APIError(summary: "未能确认发送。原稿和附件已保留，可以重试。",
                                     detail: (errors + historyErrors).joined(separator: "\n\n"))
            } else if !historyErrors.isEmpty {
                model.present(APIError(summary: "无法保存发送历史", detail: historyErrors.joined(separator: "\n\n")))
            }
            let context = loadContext
            Task { await refresh(context) }
        } catch {
            guard model.conversationHomeAccount == account else { return }
            sendError = error as? APIError ?? APIError(
                summary: "未能确认发送。原稿和附件已保留，可以重试。", detail: errorDetails(error)
            )
        }
    }

    private func errorDetails(_ error: Error) -> String {
        if let error = error as? APIError { return error.summary.localizedForApp + "\n" + error.detail }
        return String(describing: error)
    }

}

private extension GroupChatMessage {
    var compactTurnID: String {
        guard role == "assistant", let questionId, !questionId.isEmpty else { return id }
        return "\(jobId):\(sessionId):\(questionId)"
    }
}

private struct GroupChatCompactTurn: Identifiable {
    let id: String
    let first: GroupChatMessage
    let messages: [GroupChatMessage]

    var prompt: GroupChatMessage? { messages.first { $0.role == "user" } }
    var reply: GroupChatMessage? { messages.last { $0.role == "assistant" } }

    static func grouping(_ rows: [GroupChatMessage]) -> [Self] {
        let grouped = Dictionary(grouping: rows, by: \.compactTurnID)
        var seen: Set<String> = []
        return rows.compactMap { row in
            let id = row.compactTurnID
            guard seen.insert(id).inserted, let messages = grouped[id] else { return nil }
            return Self(id: id, first: row, messages: messages)
        }
    }
}

private struct GroupChatCompactModeIcon: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            for y in [0.16, 0.50, 0.84] {
                path.move(to: CGPoint(x: rect.width * 0.40, y: rect.height * y))
                path.addLine(to: CGPoint(x: rect.width * 0.93, y: rect.height * y))
            }
            for y in [0.27, 0.73] {
                path.move(to: CGPoint(x: rect.width * 0.07, y: rect.height * (y - 0.11)))
                path.addLine(to: CGPoint(x: rect.width * 0.20, y: rect.height * y))
                path.addLine(to: CGPoint(x: rect.width * 0.07, y: rect.height * (y + 0.11)))
            }
        }
    }
}

private struct GroupChatCompactPreview: View {
    struct Excerpt {
        let content: String
        let isUser: Bool
        let imageCount: Int
        let fileCount: Int

        init(content: String, isUser: Bool, imageCount: Int = 0, fileCount: Int = 0) {
            self.content = content
            self.isUser = isUser
            self.imageCount = imageCount
            self.fileCount = fileCount
        }

        init(_ row: GroupChatMessage) {
            self.init(content: row.content, isUser: row.role == "user",
                      imageCount: row.imageUrls?.count ?? 0, fileCount: row.fileAttachments?.count ?? 0)
        }

        var attachmentCount: Int { imageCount + fileCount }

        @MainActor var text: String {
            let source = content.trimmingCharacters(in: .whitespacesAndNewlines)
            if (source == "[image]" && imageCount > 0) || (source == "[file]" && fileCount > 0) { return "" }
            let text = ChatComposerReferences(String(source.prefix(4096)), includeAgents: isUser).display
                .replacingOccurrences(of: #"(?m)^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)[\s\S]*?(?:^ {0,3}\1[ \t]*\r?$|\z)"#,
                                      with: " ", options: .regularExpression)
                .replacingOccurrences(of: #"(?m)^[ \t]*\|[^\n]*\|[ \t]*\r?$"#, with: " ", options: .regularExpression)
                .replacingOccurrences(of: #"!?\[([^\]\n]*)\]\([^)\n]*\)"#, with: "$1", options: .regularExpression)
                .replacingOccurrences(of: #"(?m)^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|[-+*][ \t]+|\d+\.[ \t]+)"#,
                                      with: "", options: .regularExpression)
                .replacingOccurrences(of: #"(\*\*|__|~~|`)([^\n]+?)\1"#, with: "$2", options: .regularExpression)
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
            let preview = text.prefix(160)
            return String(preview) + (preview.endIndex < text.endIndex ? "…" : "")
        }
    }

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let id: String
    let agent: JobAgentIdentity
    let title: String
    let timestamp: Int64
    let prompt: Excerpt?
    let response: Excerpt?
    let metadata: String
    let status: String?
    let statusColor: Color
    let expanded: Bool
    let onToggle: () -> Void

    var body: some View {
        let promptText = expanded ? "" : prompt?.text ?? ""
        let responseText = expanded ? "" : response?.text ?? ""
        return Button(action: onToggle) {
            VStack(alignment: .leading, spacing: 8) {
                header
                if !expanded, let prompt, !promptText.isEmpty || prompt.attachmentCount > 0 {
                    excerpt(promptText, attachmentCount: prompt.attachmentCount)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(SophiaTheme.accent.opacity(0.08), in: .rect(cornerRadius: 12))
                }
                HStack(spacing: 8) {
                    if expanded {
                        Text("收起原文")
                    } else if let response, !responseText.isEmpty || response.attachmentCount > 0 {
                        excerpt(responseText, attachmentCount: response.attachmentCount)
                    } else {
                        Text("查看原文")
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.chat(.detail, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .font(.chat(.reading))
                if !expanded { footer }
            }
            .foregroundStyle(SophiaTheme.primaryText)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(expanded ? Text("收起原文") : Text("查看原文"))
        .accessibilityIdentifier("group-chat-preview-\(id)")
    }

    private var header: some View {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 8) {
            AgentAvatarView(name: agent.name, url: agent.avatarUrl,
                            tint: SophiaTheme.agentTint(agent.id, color: agent.color), size: 24)
                .accessibilityHidden(true)
            Text(verbatim: trimmedTitle.isEmpty ? "未命名会话".localizedForApp : trimmedTitle)
                .font(.sophia(.regular, weight: .semibold))
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if timestamp > 0 {
                Text(verbatim: chatTimeLabel(timestamp))
                    .font(.sophia(.compact))
                    .monospacedDigit()
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
    }

    private var footer: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Text(verbatim: metadata)
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let status {
                Text(verbatim: status)
                    .font(.sophia(.detail, weight: .medium))
                    .foregroundStyle(statusColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(statusColor.opacity(0.08), in: .rect(cornerRadius: 8))
                    .layoutPriority(1)
            }
        }
    }

    private func excerpt(_ text: String, attachmentCount: Int) -> some View {
        HStack(spacing: 6) {
            if !text.isEmpty {
                Text(verbatim: text).lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 2)
            }
            if attachmentCount > 0 {
                HStack(spacing: 3) {
                    Image(systemName: "paperclip")
                    Text(verbatim: String(attachmentCount))
                }
                .font(.chat(.detail))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("附件")
                .accessibilityValue(Text(verbatim: String(attachmentCount)))
            }
        }
        .font(.chat(.reading))
    }
}

private struct GroupChatFavoriteButton: View {
    @EnvironmentObject private var model: AppModel
    let row: GroupChatMessage

    var body: some View {
        let favorite = SessionFavorite(jobId: row.jobId, sessionId: row.sessionId, title: row.title,
                                       agentName: row.agent.name, updatedAt: row.timestamp)
        let state = model.sessionFavorites
        let isFavorite = state.items?.contains { $0.id == favorite.id } == true
        let label = isFavorite ? "取消收藏" : "收藏会话"
        Button {
            Task { await model.setSessionFavorite(favorite, saved: !isFavorite) }
        } label: {
            ChatFooterIcon(systemName: isFavorite ? "star.fill" : "star")
                .foregroundStyle(isFavorite ? SophiaTheme.accent : SophiaTheme.secondaryText)
        }
        .buttonStyle(.plain)
        .disabled(state.items == nil || state.isSaving || !model.connectionState.isConnected)
        .help(label.localizedForApp)
        .accessibilityLabel(Text(LocalizedStringKey(label)))
        .accessibilityAddTraits(isFavorite ? .isSelected : [])
        .accessibilityIdentifier("group-chat-favorite-\(row.id)")
    }
}

private struct GroupChatSendPayload: Equatable, Sendable {
    let agentID: String
    let workdir: String
    let jobID: String?
    let sessionID: String?
    let provider: String?
    let model: String?
    let thought: String?
    let content: String
    let imagePaths: [String]
    let files: [FileAttachment]
    let replyTo: String?
    let replyToSessionID: String?
    let quote: String?
    var acpMode: String? = nil
    var bindingVersion: UInt64? = nil
    var executionTarget: ChatExecutionTarget? = nil
    var fileCopies: [ChatComposerReferences.ScopedFile] = []
    var waitForIdle = false
}

@MainActor
private final class GroupChatAttachmentCopies {
    struct Key: Hashable {
        let intent: String
        let file: ChatComposerReferences.ScopedFile
    }
    var values: [Key: FileAttachment] = [:]
}

private struct GroupChatSendIntent: Sendable {
    let payload: GroupChatSendPayload
    let id: String
    let timestamp: Int64
    var accepted = false

    @MainActor
    func deliver(client: APIClient, model: AppModel, generation: UInt64, copies: GroupChatAttachmentCopies) async throws {
        guard generation == model.currentConnectionGeneration else { throw CancellationError() }
        let jobID: String
        if let existing = payload.jobID {
            jobID = existing
        } else if let provider = payload.provider {
            jobID = try await model.createJob(request: CreateJobRequest(
                modelId: payload.model ?? "", aiProviderType: provider, acpThoughtLevel: payload.thought,
                workdir: payload.executionTarget?.workdir, agentId: payload.agentID, clientMessageId: id, groupChat: true,
                bindingVersion: payload.bindingVersion, environmentId: payload.executionTarget?.environmentID, acpMode: payload.acpMode
            ))
        } else {
            throw APIError(summary: "Agent 不可用", detail: payload.agentID)
        }
        guard generation == model.currentConnectionGeneration else { throw CancellationError() }
        var files = payload.files
        for reference in payload.fileCopies {
            let key = GroupChatAttachmentCopies.Key(intent: id, file: reference)
            let file: FileAttachment
            if let previous = copies.values[key] {
                file = previous
            } else {
                file = try await client.copyEnvironmentAttachment(path: reference.path, sourceEnvironmentID: reference.environmentID,
                                                                  jobID: jobID, environmentID: payload.executionTarget?.environmentID)
                guard generation == model.currentConnectionGeneration else { throw CancellationError() }
                copies.values[key] = file
            }
            files.append(file)
        }
        let response = try await client.sendMessage(jobID: jobID, body: SendMessageRequest(
            messages: [.init(id: id, content: payload.content, timestamp: timestamp,
                             imageUrls: payload.imagePaths, fileAttachments: files,
                             replyTo: payload.replyTo, replyToSessionId: payload.replyToSessionID, quote: payload.quote)],
            modelId: payload.model, aiProviderType: payload.provider, sessionId: payload.sessionID,
            clientMessageId: id, acpThoughtLevel: payload.thought, bypassCommand: true,
            executionTarget: payload.jobID == nil ? nil : payload.executionTarget,
            waitForIdle: payload.waitForIdle ? true : nil
        ))
        guard response.clientMessageId == id, response.messageState != "deleted" else {
            throw APIError(summary: "发送失败", detail: "POST /api/v1/job/\(jobID)/message\n\(String(reflecting: response))")
        }
    }
}

private struct GroupChatReplyContent<FooterActions: View>: View {
    let row: GroupChatMessage
    let width: CGFloat
    let onBrowse: () -> Void
    @ViewBuilder let footerActions: () -> FooterActions
    @State private var showsProcess = false
    @State private var openToolGroups: Set<String> = []
    @State private var openToolCalls: Set<String> = []

    private var isRunning: Bool { row.state == "streaming" }

    private var messages: [ChatMessage] {
        var messages = (row.activity ?? []).map { activity in
            let id = "\(row.id):\(activity.kind):\(activity.id)"
            let timestamp = activity.startedAt ?? row.timestamp
            if activity.kind == "tool" {
                let reportedStatus = ChatMessage.ToolStatus(serverValue: activity.toolCallStatus)
                let status: ChatMessage.ToolStatus = !isRunning && reportedStatus == .processing ? .placeholder : reportedStatus
                var tool = ChatMessage(
                    id: id, kind: .tool, content: activity.content, detail: nil,
                    isFinished: status != .processing, isFailed: status == .error, timestamp: timestamp,
                    finishedAt: activity.finishedAt, toolCallID: activity.id,
                    toolName: activity.toolCallName == "undefined" ? nil : activity.toolCallName,
                    toolArguments: activity.toolCallArgs, toolStatus: status, placeholderReason: activity.placeholderReason
                )
                tool.toolStartedAt = activity.startedAt
                return tool
            }
            return ChatMessage(
                id: id, kind: .thought, content: activity.content, detail: nil, isFinished: !isRunning || activity.inProgress != true,
                isFailed: false, timestamp: timestamp, finishedAt: activity.finishedAt, thinkingStartedAt: activity.startedAt
            )
        }
        messages.append(answer)
        return messages
    }

    private var answer: ChatMessage {
        let usage = row.roundUsage ?? row.tokenUsage.map {
            RoundUsage(
                id: "\(row.id):usage", startedAt: row.startedAt, finishedAt: nil,
                totalTokens: $0.totalTokens, estimated: $0.estimated
            )
        }
        var message = ChatMessage(
            id: row.id + ":answer", kind: .assistant, content: row.content, detail: nil,
            isFinished: !isRunning || row.replying != true, isFailed: false,
            timestamp: row.timestamp, finishedAt: row.finishedAt, roundUsage: usage
        )
        if isRunning || row.finishedAt != nil {
            message.roundStartedAt = row.startedAt
            message.roundFinishedAt = row.finishedAt
        }
        return message
    }

    var body: some View {
        let answer = answer
        let messages = messages
        let timeline = ChatTimelineRow.project(
            messages, openProcesses: showsProcess ? Set(messages.map(\.id)) : [],
            hasUnloadedEarlier: false, isRunning: isRunning, activeRoundStartedAt: row.startedAt ?? row.timestamp
        )
        let activityRows = timeline.rows.filter(\.isExecutionActivity)
        let sectionSpacing: CGFloat = 4
        VStack(alignment: .leading, spacing: sectionSpacing) {
            if !activityRows.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(activityRows) { entry in
                        switch entry {
                        case .message(let message, let showThinking, let showReplyFooter):
                            ChatBubble(
                                message: message, showThinking: showThinking,
                                showReplyFooter: showReplyFooter, contentWidth: width
                            )
                            .equatable()
                        case .tools(let messages):
                            ToolActivityGroup(messages: messages, openGroups: $openToolGroups, openCalls: $openToolCalls)
                        case .process(let process, let expanded):
                            ReplyProcessDisclosure(process: process, expanded: expanded, contentWidth: width) {
                                onBrowse()
                                showsProcess.toggle()
                            }
                            .padding(.bottom, expanded ? sectionSpacing : 0)
                        case .provider, .handoff:
                            EmptyView()
                        }
                    }
                }
            }
            if isRunning && !timeline.hasLiveProcess && (row.content.isEmpty || row.replying != true) {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(timeline.phase?.title ?? ChatReplyProcess.Phase.waiting.title)
                }
                .font(.chat(.control))
                .foregroundStyle(SophiaTheme.secondaryText)
            }
            AssistantMessageCard(message: answer, showThinking: false, showsFooterWithoutBody: true) {
                footerActions()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
