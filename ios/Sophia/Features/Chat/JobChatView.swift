import SwiftUI
import UIKit

private struct ChatAIProviderModelSelection: Hashable {
    let jobID: String
    let aiProviderType: String
    let modelID: String
    let environmentID: String
}

/// 聊天时间线只保留“跟随最新”和“浏览历史”两个互斥状态。
/// 浏览态记录进入时的内容版本，用于提示这期间是否又收到了新内容。
private enum ChatTimelineMode: Equatable {
    case following
    case browsing(anchor: Int)

    var isFollowing: Bool {
        if case .following = self { return true }
        return false
    }

    var browsingAnchor: Int? {
        if case .browsing(let anchor) = self { return anchor }
        return nil
    }
}

private enum ChatTimelineWindow {
    /// 默认非懒加载窗口有明确上限，避免长会话首次创建几百个 Markdown 视图。
    static let initialMessageCount = 80
    static let earlierTurnCount = 4
    static let automaticPageLimit = 8
    static let earlierControlHeight: CGFloat = 44
    /// 顶部翻页哨兵只负责可见性检测，保持固定的 1pt 高度，不把首条消息下推。
    /// 加载指示器放在 ScrollView 浮层中，状态切换不改变内容高度。
    static let earlierSentinelHeight: CGFloat = 1
}

private struct ChatHandoffEndpoint: View {
    let provider: (name: String, icon: String?)?
    let sessionID: String?

    private var shortSessionID: String? { sessionID.map { String($0.suffix(6)) } }

    var label: String {
        if let provider, let shortSessionID { return "\(provider.name) (\(shortSessionID))" }
        return provider?.name ?? shortSessionID ?? ""
    }

    var body: some View {
        HStack(spacing: 4) {
            if let provider {
                AIProviderIdentityIcon(iconUrl: provider.icon)
                Text(verbatim: provider.name).lineLimit(1)
            }
            if let shortSessionID {
                Text(verbatim: provider == nil ? shortSessionID : "(\(shortSessionID))")
                    .monospacedDigit()
                    .fixedSize()
            }
        }
    }
}

@MainActor
private final class ChatTimelineProjection {
    private var prefix: ArraySlice<ChatMessage> = []
    private var prefixRows: [ChatTimelineRow] = []
    private var prefixSessionID: String?
    private var openProcesses: Set<String> = []
    private var hasUnloadedEarlier = false

    func project(
        _ messages: [ChatMessage], openProcesses: Set<String>, hasUnloadedEarlier: Bool,
        isRunning: Bool, activeRoundStartedAt: Int64?
    ) -> (rows: [ChatTimelineRow], phase: ChatReplyProcess.Phase?, hasLiveProcess: Bool, lastSessionID: String?) {
        guard let boundary = messages.lastIndex(where: { $0.kind == .user }),
              boundary > 0, !messages[boundary].isRoundHeadPinned else {
            prefix = []
            prefixRows = []
            prefixSessionID = nil
            return ChatTimelineRow.project(messages, openProcesses: openProcesses, hasUnloadedEarlier: hasUnloadedEarlier,
                                           isRunning: isRunning, activeRoundStartedAt: activeRoundStartedAt)
        }
        let completed = messages[..<boundary]
        if completed != prefix || self.openProcesses != openProcesses || self.hasUnloadedEarlier != hasUnloadedEarlier {
            prefix = completed
            self.openProcesses = openProcesses
            self.hasUnloadedEarlier = hasUnloadedEarlier
            let projection = ChatTimelineRow.project(Array(completed), openProcesses: openProcesses,
                                                     hasUnloadedEarlier: hasUnloadedEarlier, isRunning: false,
                                                     activeRoundStartedAt: nil)
            prefixRows = projection.rows
            prefixSessionID = projection.lastSessionID
        }
        let tail = ChatTimelineRow.project(Array(messages[boundary...]), openProcesses: openProcesses, hasUnloadedEarlier: false,
                                           isRunning: isRunning, activeRoundStartedAt: activeRoundStartedAt,
                                           previousSessionID: prefixSessionID)
        return (prefixRows + tail.rows, tail.phase, tail.hasLiveProcess, tail.lastSessionID)
    }
}

struct JobChatView<HomeActions: View>: View {
    private struct StreamRequest: Equatable {
        let jobID: String
        let connectionRevision: UInt64
    }

    @EnvironmentObject private var appModel: AppModel
    @State private var remoteProviderCatalog: [AIProviderSummary] = []
    @State private var loadedProviderEnvironmentID: String?
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var draftEnvironment: String?
    @State private var resolvedWorkdirs: [AgentWorkdirLookup: AgentWorkdirResolution] = [:]
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.taskListChatID) private var taskListChatID
    @StateObject private var chat: ChatViewModel
    let route: ChatRoute
    private let homeActions: HomeActions
    private let isHomeConversation: Bool
    private let onJobUnavailable: ((APIError) -> Void)?
    @State private var initialDetail: JobDetail?

    @State private var draft = ""
    @State private var reply: ChatMessageReply?
    @FocusState private var chatOnlyComposerFocused: Bool
    @State private var restoredPersistentDraftJobID: String?
    @State private var attachmentsByScope: [String: [PendingUpload]] = [:]
    @State private var pendingAttachments: [PendingUpload] = []
    @State private var attachmentImportCount = 0
    @State private var confirmsStop = false
    @State private var showsMessageLibrary = false
    @State private var sentMessageHistory: [SentMessageHistoryItem] = []
    @State private var timelineMode: ChatTimelineMode = .following
    @State private var userIsScrollingTimeline = false
    @State private var timelineTopIsVisible = false
    @State private var timelineBottomIsVisible = true
    @State private var timelineScrollable: Bool?
    @State private var automaticHistoryPages = 0
    /// 渲染窗口的起点：body 开头要跳过多少条更早历史。
    ///
    /// 首次打开时从最新一页开始。浏览历史后，保留已展开的起点，流式追加和回到底部
    /// 都沿用这个窗口。向前翻页时按需扩大窗口。
    @State private var hiddenEarlierMessageCount: Int?
    /// 翻页期间的还原锚点：翻页前视口顶部那条消息，新内容进入视图树后把它重新对齐回顶部。
    @State private var pendingTimelineAnchorID: String?
    @State private var timelineAnchorRestoreRequests = 0
    @State private var earlierPageLoadInFlight = false
    @State private var earlierPageTask: Task<Void, Never>?
    @State private var followBottomRequests = 0
    @State private var navigatorTargetID: String?
    @State private var visibleUserMessageID: String?
    @State private var homeSessionReady = false
    @State private var homeSessionHighlight: (target: HomeSessionHighlightTarget, startedAt: Date)?
    /// 时间线内容区的实际宽度（已扣掉列表的水平内边距），气泡按它算宽度上限。
    @State private var timelineContentWidth: CGFloat = 0
    @State private var openReplyProcesses: Set<String> = []
    @State private var openToolGroups: Set<String> = []
    @State private var openToolCalls: Set<String> = []
    @State private var configuredModels: AIProviderModelState?
    @State private var configuredThoughtLevels: AIProviderThoughtLevelState?
    @State private var configuredThoughtLevelSelection: ChatAIProviderModelSelection?
    @State private var thoughtLevelRequestID: UUID?
    @State private var loadedAIProviderCatalog: StreamRequest?
    @State private var titleRetryVisit: StreamRequest?
    @State private var changingACPConfiguration = false
    @State private var showsConfiguration = false
    @State private var configurationError: PresentedError?
    @State private var gitBranch = ""
    @State private var linkOpener = ChatLinkOpener()
    @State private var webDestination: ChatWebDestination?
    @State private var composerFocused = false
    @State private var timelineProjection = ChatTimelineProjection()

    private enum HomeSessionHighlightTarget: Equatable {
        case message(String)
        case queuedMessage(String)
        case overview
    }

    private var draftAttachments: ChatDraftAttachments { ChatDraftAttachments(local: $pendingAttachments, model: appModel) }
    private var isImportingAttachments: Bool { attachmentImportCount > 0 || appModel.chatFileImportCount > 0 }

    init(
        route: ChatRoute,
        initialDetail: JobDetail? = nil,
        chat: ChatViewModel? = nil,
        isHomeConversation: Bool = false,
        onJobUnavailable: ((APIError) -> Void)? = nil,
        @ViewBuilder homeActions: () -> HomeActions = { EmptyView() }
    ) {
        self.route = route
        self.homeActions = homeActions()
        self.isHomeConversation = isHomeConversation
        self.onJobUnavailable = onJobUnavailable
        _chat = StateObject(wrappedValue: chat ?? ChatViewModel())
        _initialDetail = State(initialValue: initialDetail ?? route.prefetchedDetail?.detail)
    }

    var body: some View {
        let connectionRequest = appModel.phase == .connected
            ? StreamRequest(jobID: route.summary.id, connectionRevision: appModel.connectionRevision)
            : nil
        let streamRequest = scenePhase == .active ? connectionRequest : nil
        Group {
            if isHomeConversation {
                chatContent
                    .sophiaNavigationTitle(Text(verbatim: chatTitle), accessibilityIdentifier: "home-conversation-title")
            } else {
                chatContent
                    .ignoresSafeArea(.container, edges: .bottom)
                    .sophiaNavigationTitle(Text(verbatim: chatTitle), accessibilityIdentifier: "job-conversation-title")
                    .toolbar {
                        if !appModel.isChatOnly {
                            ToolbarItem(placement: .topBarTrailing) {
                                HStack(spacing: 0) { jobActions }
                            }
                            .sharedBackgroundVisibility(.hidden)
                        }
                    }
                    .sophiaPlainNavigationBackButton()
            }
        }
        .resolvingAgentWorkdirs(workdirLookup.map { [$0] } ?? [], model: appModel, results: $resolvedWorkdirs)
        .onAppear {
            restorePersistentDraft()
        }
        .onChange(of: route.summary.id) { _, _ in
            restorePersistentDraft()
            homeSessionReady = false
            homeSessionHighlight = nil
        }
        .onChange(of: selectedAIProvider?.id) { _, _ in
            configuredModels = nil
        }
        .onChange(of: draft) { _, content in
            guard restoredPersistentDraftJobID == route.summary.id else { return }
            appModel.saveJobConversationDraft(content, jobID: draftScope)
        }
        .task(id: streamRequest) {
            guard let streamRequest, !Task.isCancelled else { return }
            defer {
                if route.homeSessionFocus != nil, !Task.isCancelled { homeSessionReady = true }
            }
            if appModel.isRunningUITests {
                chat.startUITestPreview(
                    route: route,
                    includesLongTimeline: appModel.seedsLongChatUITestTimeline
                )
                return
            }
            do {
                let client = try appModel.apiClient()
                let detail = initialDetail
                initialDetail = nil
                let retryTitleOnOpen = titleRetryVisit != streamRequest
                titleRetryVisit = streamRequest
                await chat.start(
                    route: route,
                    client: client,
                    connectionRevision: streamRequest.connectionRevision,
                    initialDetail: detail,
                    retryTitleOnOpen: retryTitleOnOpen && !appModel.isChatOnly,
                    usesAssignedAgent: appModel.isChatOnly,
                    onJobUnavailable: onJobUnavailable
                )
            } catch {
                appModel.present(error)
            }
        }
        .task(id: connectionRequest) {
            guard connectionRequest != nil, appModel.can("job.read") else { return }
            do {
                let list = try await appModel.executionEnvironments()
                try Task.checkCancellation()
                environments = list
            } catch is CancellationError {
                return
            } catch {
                appModel.present(error)
            }
        }
        .task(id: [connectionRequest.map { String(reflecting: $0) }, composerEnvironmentID]) {
            guard let connectionRequest, appModel.can("ai-provider.read") else { return }
            let requestedEnvironment = composerEnvironmentID
            do {
                if requestedEnvironment != "local" {
                    let response = try await appModel.apiClient().aiProviders(environmentID: requestedEnvironment)
                    try Task.checkCancellation()
                    guard requestedEnvironment == composerEnvironmentID else { return }
                    remoteProviderCatalog = response.aiProviderList
                } else {
                    _ = try await appModel.aiProviderCatalog()
                }
                try Task.checkCancellation()
                guard requestedEnvironment == composerEnvironmentID else { return }
                loadedProviderEnvironmentID = requestedEnvironment
                loadedAIProviderCatalog = connectionRequest
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                appModel.present(error)
            }
        }
        .onChange(of: composerEnvironmentID) { _, _ in
            clearComposerConfiguration()
        }
        .task(id: thoughtLevelSelection) {
            await refreshThoughtLevels(for: thoughtLevelSelection)
        }
        .task(id: agentContextKey) {
            appModel.refreshMessagePresets()
            await loadGitBranch()
        }
        .onDisappear {
            titleRetryVisit = nil
            cancelEarlierPageLoad()
            chat.pauseStreaming()
        }
        .onChange(of: streamRequest) { _, request in
            guard request == nil else { return }
            cancelEarlierPageLoad()
            chat.pauseStreaming()
        }
        .onChange(of: chat.restoreDraftVersion) { _, _ in
            guard let restored = chat.restoreDraft else { return }
            if restored.focusedSessionID != chat.sessionView?.id {
                let key = draftKey(restored.focusedSessionID)
                appModel.saveJobConversationDraft(restored.text, jobID: key)
                attachmentsByScope[key] = restored.attachments
                return
            }
            draft = restored.text
            pendingAttachments = restored.attachments
            reply = restored.reply
        }
        .onChange(of: chat.authoritativeTitleVersion) { _, _ in
            appModel.synchronizeJobTitle(
                id: route.summary.id,
                title: chat.title,
                fallback: route.summary
            )
            Task { await appModel.reloadJobs() }
        }
        .onChange(of: chat.terminalStateVersion) { _, _ in
            guard route.summary.mode != "graph" else { return }
            Task { await appModel.reloadJobs() }
        }
        .onChange(of: chat.expectsExecution) { wasExpected, isExpected in
            if isExpected {
                // The dashboard stays mounted underneath this NavigationStack. Mirror every
                // execution-start signal back into its shared snapshot so a late JOB_STARTED /
                // RUN_STARTED can repair an earlier transient idle state while the POST, SSE and
                // history reconciliation race each other.
                appModel.beginOptimisticJobExecution(id: route.summary.id, fallback: route.summary)
                return
            }
            guard wasExpected else { return }
            appModel.cancelOptimisticJobExecution(id: route.summary.id)
            Task { await appModel.reloadJobs() }
        }
        .sophiaConfirmation("停止当前执行？", isPresented: $confirmsStop, confirmTitle: "停止",
                            tone: .destructive, identifier: "chat-stop", onConfirm: {
            Task {
                do {
                    try await appModel.stopJob(id: route.summary.id)
                    chat.markStopped()
                } catch {
                    appModel.present(error)
                }
            }
        }) {
            Text((chat.serverQueue.items.isEmpty
                ? "正在执行的 AI 提供商将收到停止请求。"
                : "正在执行的 AI 提供商将收到停止请求，后续排队消息会保留并暂停，需手动继续。").localizedForApp)
        }
        .sheet(isPresented: $showsMessageLibrary) {
            MessagePresetHistorySheet(
                currentMessage: $draft,
                history: sentMessageHistory,
                onApplyHistory: applyHistory,
                onApplyPreset: { preset, _ in
                    Task { await applyPresetConfiguration(preset) }
                }
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .fullScreenCover(item: $webDestination) { destination in
            ChatWebPreview(
                destination: destination,
                onError: { appModel.present($0) },
                usesSheetStyleForLinks: true
            )
        }
    }

    private var chatTitle: String {
        chat.title.isEmpty ? route.summary.displayTitle : chat.title
    }

    private var chatContent: some View {
        let showsAgentHeader = jobAgent != nil || route.summary.agentId != nil || agentWorkdir != nil
        return VStack(spacing: 0) {
            if isHomeConversation {
                HomeActionBar {
                    homeActions
                    jobActions
                }
            }
            if showsAgentHeader {
                ChatComposerAgentFooter(
                    agentID: jobAgent?.id ?? route.summary.agentId,
                    name: agentName ?? route.summary.agentId,
                    workdir: agentWorkdir,
                    avatarUrl: jobAgent?.avatarUrl,
                    color: jobAgent?.color,
                    isLoadingAgent: chat.loading && jobAgent == nil,
                    gitBranch: gitBranch,
                    isInHeader: true,
                    isDeletedAgent: jobAgent?.deleted == true,
                    dismissKeyboard: { composerFocused = false }
                )
                .background { homeSessionBackground(for: .overview) }
            }
            sessionBar
            sessionTimeline
                .background {
                    if !showsAgentHeader { homeSessionBackground(for: .overview) }
                }
                .task(id: chat.sessionView?.requestID) { await chat.loadSelectedSession() }
            if let sessionID = chat.sessionView?.id ?? chat.sessionID, visibleProvider == "manus",
               scenePhase == .active, appModel.phase == .connected {
                ManusChatPanel(jobID: route.summary.id, sessionID: sessionID, revision: chat.manusRevision)
                    .id("\(route.summary.id)/\(sessionID)/\(appModel.connectionRevision)")
            }
            if appModel.isChatOnly {
                chatOnlyComposer
            } else {
                composer.tracksChatComposerVisibility()
            }
        }
        .overlay {
            let entries = chat.userMessageLinks
            if !entries.isEmpty || chat.visibleHasMore {
                ChatUserMessageNavigator(
                    entries: entries,
                    currentID: navigatorTargetID ?? (timelineBottomIsVisible ? nil : visibleUserMessageID),
                    accessibilityPrefix: "chat",
                    loadingEarlier: earlierPageLoadInFlight,
                    onOpen: { composerFocused = false },
                    onLoadEarlier: chat.visibleHasMore ? { loadEarlierTimelineMessages(fromNavigator: true) } : nil,
                    onSelect: revealUserMessage
                )
                .id(route.summary.mode == "graph" ? chat.sessionID : draftScope)
            }
        }
        .background(SophiaTheme.canvas)
        .font(.chat(.regular))
    }

    private var visibleProvider: String? {
        guard let view = chat.sessionView else { return chat.aiProviderRuntimeType }
        return chat.sessionAIProviderReferences[view.id]
    }

    @ViewBuilder
    private var sessionTimeline: some View {
        if let view = chat.sessionView, let error = view.error {
            VStack(spacing: 12) {
                chatErrorButton(error, summary: "Session 消息加载失败".localizedForApp)
                Button("重试") { chat.selectSession(view.id) }
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("chat-session-retry")
            }
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if sessionPending {
            SophiaChatSkeleton(title: "正在同步对话…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            messageList
                .id(chat.sessionView?.id)
        }
    }

    @ViewBuilder
    private var sessionBar: some View {
        let ids = chat.interactiveSessionIDs
        if ids.count > 1 {
            HStack(spacing: 6) {
                sessionButton(nil)
                Divider().frame(height: 22)
                ScrollViewReader { reader in
                    ScrollView(.horizontal) {
                        LazyHStack(spacing: 4) {
                            ForEach(ids, id: \.self) { id in
                                sessionButton(id)
                                    .id(id)
                                    .task(id: id) { await chat.loadSessionLabel(id) }
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .fixedSize(horizontal: false, vertical: true)
                    .onChange(of: chat.sessionView?.id, initial: true) { _, id in
                        if let id { reader.scrollTo(id, anchor: .center) }
                    }
                }
            }
            .padding(.horizontal, SophiaChatMetrics.timelineHorizontalPadding)
            .disabled(isImportingAttachments || changingACPConfiguration)
            .overlay(alignment: .bottom) { Divider() }
        }
    }

    private func sessionButton(_ id: String?) -> some View {
        let active = id == chat.sessionView?.id
        let running = chat.isRunning && id != nil && id == chat.sessionID
        return Button { switchSession(id) } label: {
            HStack(spacing: 5) {
                if let id {
                    let provider = handoffEndpoint(sessionID: id, fallbackProviderID: nil).provider
                    if running {
                        RunningBreathDot(color: SophiaTheme.accentDeep)
                    } else if let provider { AIProviderIdentityIcon(iconUrl: provider.icon) }
                    Text(verbatim: provider?.name ?? "Session").lineLimit(1)
                    Text(verbatim: String(id.suffix(6))).font(.chat(.detail)).monospacedDigit()
                } else {
                    Image(systemName: "square.stack.3d.up")
                    Text("全部")
                }
            }
            .font(.chat(.control, weight: active ? .semibold : .regular))
            .foregroundStyle(active ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
            .padding(.horizontal, 10)
            .frame(minHeight: 28)
            .background(active ? SophiaTheme.accent.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 8))
            .overlay {
                if active { RoundedRectangle(cornerRadius: 8).strokeBorder(SophiaTheme.accentDeep, lineWidth: 1) }
            }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityValue(running ? "运行中".localizedForApp : "")
        .accessibilityIdentifier("chat-session-\(id ?? "all")")
    }

    private func draftKey(_ id: String?) -> String {
        guard let id else { return route.summary.id }
        return "\(route.summary.id):session:\(id)"
    }

    private var draftScope: String { draftKey(chat.sessionView?.id) }
    private var sessionPending: Bool { chat.sessionView != nil && chat.sessionView?.history == nil }
    private var resumeSessionID: String? { reply?.sessionID ?? chat.sessionView?.id }
    private var targetEnvironmentID: String { reply?.environmentID ?? chat.sessionView?.environmentID ?? composerEnvironmentID }

    private func switchSession(_ id: String?) {
        guard id != chat.sessionView?.id, !isImportingAttachments, !changingACPConfiguration else { return }
        composerFocused = false
        chatOnlyComposerFocused = false
        appModel.saveJobConversationDraft(draft, jobID: draftScope)
        attachmentsByScope[draftScope] = draftAttachments.all
        appModel.consumeImportedChatAttachments(appModel.importedChatAttachments)
        reply = nil
        cancelEarlierPageLoad()
        hiddenEarlierMessageCount = nil
        navigatorTargetID = nil
        visibleUserMessageID = nil
        timelineScrollable = nil
        timelineTopIsVisible = false
        timelineBottomIsVisible = true
        userIsScrollingTimeline = false
        automaticHistoryPages = 0
        timelineMode = .following
        openReplyProcesses.removeAll()
        openToolGroups.removeAll()
        openToolCalls.removeAll()
        chat.selectSession(id)
        draft = appModel.jobConversationDraft(jobID: draftScope)
        pendingAttachments = attachmentsByScope.removeValue(forKey: draftScope) ?? []
    }

    @ViewBuilder
    private var sessionDestination: some View {
        if let id = resumeSessionID, chat.interactiveSessionIDs.count > 1 {
            let provider = handoffEndpoint(sessionID: id, fallbackProviderID: nil).provider
            HStack(spacing: 5) {
                Image(systemName: "arrowshape.turn.up.left")
                Text(AppLanguage.localizedFormat("回复 %@", provider?.name ?? "Session")).lineLimit(1)
                Text(verbatim: String(id.suffix(6))).font(.chat(.detail)).monospacedDigit().fixedSize()
            }
            .font(.chat(.control))
            .foregroundStyle(SophiaTheme.accentDeep)
            .padding(.horizontal, 6)
            .frame(minHeight: 28)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("chat-session-destination")
        }
    }

    @ViewBuilder
    private var jobActions: some View {
        if !isHomeConversation, appModel.can("job.read"), let taskListChatID {
            TaskListToolbarButton { taskListChatID.wrappedValue = route.summary.id }
        }
        TerminalToolbarButton(target: .job(id: route.summary.id, environmentID: jobEnvironmentID), identifier: "chat-terminal")
        AgentDirectoryToolbarButton(
            agentTitle: agentName ?? route.summary.agentId ?? "Agent",
            agentRoot: agentWorkdir,
            identifier: "chat-agent-files",
            width: isHomeConversation ? 44 : 30,
            environmentID: jobEnvironmentID, jobID: route.summary.id
        )
        if !isHomeConversation {
            NavigationLink { JobDetailView(summary: currentJobSummary) } label: {
                Image(systemName: "info.circle")
                    .font(.sophia(.regular, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accent)
                    .frame(width: 30, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Job 详情")
        }
    }

    private var currentJobSummary: JobSummary {
        appModel.jobSummary(id: route.summary.id) ?? route.summary
    }

    /// 只渲染最近一段历史，确保非懒加载容器的工作量有界。
    ///
    /// 钉在最前面的轮首占位不占窗口配额：它代表的就是「已加载窗口之上那条用户消息」，
    /// 而窗口的跳过量是相对它之后那段算的，所以它总是被单独放回列表最前面。
    private var timelineMessages: [ChatMessage] {
        let pinnedCount = pinnedRoundHeadCount
        let body = chat.visibleMessages.dropFirst(pinnedCount + hiddenTimelineMessageCount)
        guard pinnedCount > 0 else { return Array(body) }
        return Array(chat.visibleMessages.prefix(pinnedCount)) + Array(body)
    }

    private var timeline: (rows: [ChatTimelineRow], phase: ChatReplyProcess.Phase?, hasLiveProcess: Bool, lastSessionID: String?) {
        timelineProjection.project(
            timelineMessages,
            openProcesses: openReplyProcesses,
            hasUnloadedEarlier: chat.visibleHasMore && hiddenTimelineMessageCount == 0,
            isRunning: chat.visibleReplyRunning,
            activeRoundStartedAt: chat.activeRoundStartedAt
        )
    }

    private var pinnedRoundHeadCount: Int {
        chat.visibleMessages.prefix(while: { $0.isRoundHeadPinned }).count
    }

    /// 轮首占位始终渲染，不参与窗口配额，所以窗口只在它之后的这段里挪动。
    private var timelineBodyCount: Int {
        max(0, chat.visibleMessages.count - pinnedRoundHeadCount)
    }

    private var initialTimelineSkip: Int {
        return max(0, timelineBodyCount - ChatTimelineWindow.initialMessageCount)
    }

    private func skipToTurnStart(_ skip: Int) -> Int {
        let pinnedCount = pinnedRoundHeadCount
        return ChatTimelineRow.startOfTurn(chat.visibleMessages, at: pinnedCount + skip, lowerBound: pinnedCount) - pinnedCount
    }

    /// 窗口之上、还没渲染出来的更早历史条数。
    ///
    /// 描述窗口的是「跳过多少条」而不是「渲染多少条」，这一点是位置稳定的关键：
    /// 尾部追加、历史折叠、翻页 prepend 都不改这个数，窗口起点对应的那条消息就不会变，
    /// 视口上方的内容高度也就不会凭空增减。
    private var hiddenTimelineMessageCount: Int {
        // 固化值不小于当前可用条数说明列表被整体换过（切会话 / 切 Graph 结点），
        // 这时固化的起点已经没有意义，回落到尾部对齐，免得渲染出一个空窗口。
        guard let fixed = hiddenEarlierMessageCount, fixed < timelineBodyCount else {
            return skipToTurnStart(initialTimelineSkip)
        }
        return max(0, fixed)
    }

    private var hasEarlierTimelineHistory: Bool {
        hiddenTimelineMessageCount > 0 || chat.visibleHasMore
    }

    private var showEarlierHistoryControl: Bool {
        hasEarlierTimelineHistory && (timelineScrollable == true || !timelineMode.isFollowing
            || (automaticHistoryPages >= ChatTimelineWindow.automaticPageLimit && !earlierPageLoadInFlight))
    }

    private var automaticHistoryStep: Int? {
        guard timelineScrollable == false, timelineMode.isFollowing, !chat.loading,
              hasEarlierTimelineHistory, !earlierPageLoadInFlight,
              automaticHistoryPages < ChatTimelineWindow.automaticPageLimit else { return nil }
        return automaticHistoryPages
    }

    private var timelineHasPendingUpdates: Bool {
        guard let anchor = timelineMode.browsingAnchor else { return false }
        return anchor != chat.scrollAnchor
    }

    private func beginTimelineBrowsing() {
        guard timelineMode.isFollowing else { return }
        cancelEarlierPageLoad()
        // 首次浏览时固定起点，以便后续在浏览和跟随之间切换时继续使用同一窗口。
        hiddenEarlierMessageCount = hiddenTimelineMessageCount
        timelineMode = .browsing(anchor: chat.scrollAnchor)
    }

    /// 非懒加载窗口里的底部位置是完整布局后的真实位置，不再经过离屏 cell 高度估算。
    private func scrollTimelineToBottom(_ proxy: ScrollViewProxy) {
        withTransaction(Transaction(animation: nil)) {
            proxy.scrollTo("chat-bottom", anchor: .bottom)
        }
    }

    /// 回到跟随最新时保留已展开的历史，并撤销还没完成的历史定位。
    private func enterTimelineFollow() {
        guard !timelineMode.isFollowing else { return }
        cancelEarlierPageLoad()
        hiddenEarlierMessageCount = nil
        timelineMode = .following
    }

    private func resumeTimelineFollow(_ proxy: ScrollViewProxy) {
        navigatorTargetID = nil
        enterTimelineFollow()
        scrollTimelineToBottom(proxy)
    }

    private func cancelEarlierPageLoad() {
        earlierPageTask?.cancel()
        earlierPageTask = nil
        earlierPageLoadInFlight = false
        pendingTimelineAnchorID = nil
    }

    /// 列表填满前逐页补齐。在顶部翻页时，合并够一批对话轮后再恢复阅读位置。
    private func loadEarlierTimelineMessages(automatically: Bool = false, fromNavigator: Bool = false) {
        guard !earlierPageLoadInFlight, pendingTimelineAnchorID == nil else { return }
        guard fromNavigator ? chat.visibleHasMore : hasEarlierTimelineHistory else { return }
        let anchorID = automatically ? nil : timelineMessages.first(where: { !$0.isRoundHeadPinned })?.id
        let hidden = hiddenTimelineMessageCount
        let pinnedCount = pinnedRoundHeadCount
        var nextIndex = pinnedCount + (fromNavigator ? 0 : hidden)
        var remainingTurns = automatically ? 1 : ChatTimelineWindow.earlierTurnCount
        while nextIndex > pinnedCount, remainingTurns > 0 {
            nextIndex -= 1
            if chat.visibleMessages[nextIndex].kind == .user { remainingTurns -= 1 }
        }
        let nextSkip = nextIndex - pinnedCount
        if automatically { automaticHistoryPages += 1 }

        if remainingTurns == 0 || !chat.visibleHasMore {
            if nextSkip < hidden { revealEarlierHistory(skipping: nextSkip, anchorID: anchorID) }
            return
        }

        earlierPageLoadInFlight = true
        earlierPageTask = Task {
            var loadedCount = 0
            do {
                loadedCount = try await chat.loadEarlierMessages(minimumTurns: remainingTurns, fillingViewport: automatically)
            } catch {
                if automatically, !Task.isCancelled { automaticHistoryPages = ChatTimelineWindow.automaticPageLimit }
            }
            guard !Task.isCancelled else { return }
            earlierPageTask = nil
            if fromNavigator {
                if loadedCount > 0, let anchorID, let index = chat.visibleMessages.firstIndex(where: { $0.id == anchorID }) {
                    hiddenEarlierMessageCount = max(0, index - pinnedRoundHeadCount)
                }
                earlierPageLoadInFlight = false
            } else if loadedCount > 0 || nextSkip < hidden {
                revealEarlierHistory(skipping: nextSkip, anchorID: anchorID)
            } else {
                earlierPageLoadInFlight = false
            }
        }
    }

    private func revealEarlierHistory(skipping count: Int, anchorID: String?) {
        hiddenEarlierMessageCount = count
        earlierPageLoadInFlight = anchorID != nil
        if let anchorID {
            requestTimelineAnchorRestore(anchorID)
        }
    }

    /// 内容变更和位置还原必须落在同一次视图更新里：先让新内容进入视图树，再把锚点
    /// 对齐回视口顶部。用专用的请求计数当触发信号，流式追加不会误触发它。
    private func requestTimelineAnchorRestore(_ anchorID: String) {
        pendingTimelineAnchorID = anchorID
        timelineAnchorRestoreRequests &+= 1
    }

    /// 显式把锚点滚回视口顶部。
    ///
    /// 翻页在视口上方插进来的整页内容全靠这一次还原抵掉，缺了它滚动条就会瞬间跑到
    /// 顶部附近。位置维持必须是这样一条显式命令：滚动容器只保证「内容尺寸变化时按
    /// `.sizeChanges` 锚点处理」，从不保证「插入内容时替你认住某一行」。
    private func restorePendingTimelineAnchor(_ proxy: ScrollViewProxy) {
        guard let anchorID = pendingTimelineAnchorID else { return }
        pendingTimelineAnchorID = nil
        earlierPageLoadInFlight = false
        // 锚点必须真的在渲染列表里，`scrollTo` 才有可对齐的目标。
        guard timelineMessages.contains(where: { $0.id == anchorID }) else { return }
        withTransaction(Transaction(animation: nil)) {
            // A folded process or tool group can represent the original message.
            let anchorID = timeline.rows.first { $0.contains(messageID: anchorID) }?.id ?? anchorID
            proxy.scrollTo(anchorID, anchor: .top)
        }
    }

    private func revealUserMessage(_ id: String) {
        guard let index = chat.visibleMessages.firstIndex(where: { $0.id == id && $0.kind == .user }) else { return }
        cancelEarlierPageLoad()
        composerFocused = false
        let skip = index - pinnedRoundHeadCount
        if timelineScrollable == true || (skip >= 0 && skip < hiddenTimelineMessageCount) {
            beginTimelineBrowsing()
        }
        if skip >= 0, skip < hiddenTimelineMessageCount { hiddenEarlierMessageCount = skip }
        navigatorTargetID = id
        requestTimelineAnchorRestore(id)
    }

    @ViewBuilder
    private func homeSessionBackground(for target: HomeSessionHighlightTarget) -> some View {
        if let homeSessionHighlight, homeSessionHighlight.target == target {
            SophiaBackgroundHighlight(startedAt: homeSessionHighlight.startedAt)
        }
    }

    private func focusHomeSession(_ proxy: ScrollViewProxy) {
        guard homeSessionReady, homeSessionHighlight == nil, let focus = route.homeSessionFocus else { return }
        let target: HomeSessionHighlightTarget
        switch focus {
        case .queue:
            target = chat.serverQueue.items.first.map { .queuedMessage($0.id) } ?? .overview
        case .message(let sessionID):
            let messages = timeline.rows.compactMap { row -> ChatMessage? in
                guard case .message(let message, _, _) = row, !message.isRoundHeadPinned,
                      message.kind == .user || message.kind == .assistant else { return nil }
                return message
            }
            let sessionMessage = sessionID.flatMap { id in messages.last { $0.sourceSessionID == id } }
            if let message = sessionMessage ?? messages.last {
                beginTimelineBrowsing()
                withTransaction(Transaction(animation: nil)) { proxy.scrollTo(message.id, anchor: .center) }
                target = .message(message.id)
            } else {
                target = .overview
            }
        }
        homeSessionHighlight = (target, Date())
    }

    private var messageList: some View {
        GeometryReader { viewport in
            messageList(viewportHeight: viewport.size.height)
        }
    }

    private func messageList(viewportHeight: CGFloat) -> some View {
        // 位置维持全程走单向命令：`proxy.scrollTo` 只在本文件明确调用时滚动。
        // 双向绑定的 `ScrollPosition` 会把滚动结果写回状态，容器何时拿这个值去重新
        // 定位内容并无契约保证，正是「滚动条偶发瞬间跳到顶部」这类问题的来源。
        ScrollViewReader { proxy in
            let timeline = self.timeline
            let showsSyncSkeleton = chat.loading && chat.visibleMessages.isEmpty && chat.outbox.isEmpty
            let rowSpacing: CGFloat = 10
            ScrollView {
                VStack(spacing: 0) {
                    // 顶部翻页哨兵：无条件渲染，高度恒定。
                    //
                    // 条件渲染过的哨兵被移除时收不到可见性回调，`timelineTopIsVisible` 会
                    // 一直停在旧值；加载动画若参与布局，又会在视口上方凭空增减高度，
                    // 把用户正在读的位置顶走。所以哨兵始终是一条透明细线，动画单独浮在列表顶部。
                    Color.clear
                        .frame(maxWidth: .infinity)
                        .frame(height: ChatTimelineWindow.earlierSentinelHeight)
                        .onScrollVisibilityChange { isVisible in
                            timelineTopIsVisible = isVisible
                            guard isVisible, userIsScrollingTimeline, timelineScrollable == true else { return }
                            loadEarlierTimelineMessages()
                        }

                    VStack(spacing: rowSpacing) {
                        if showEarlierHistoryControl {
                            Button {
                                beginTimelineBrowsing()
                                loadEarlierTimelineMessages()
                            } label: {
                                Text("查看更早消息".localizedForApp)
                                    .font(.chat(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                    .frame(height: ChatTimelineWindow.earlierControlHeight)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(earlierPageLoadInFlight)
                            .accessibilityIdentifier("chat-load-earlier-button")
                        }
                        if !timeline.rows.isEmpty {
                            chatTimelineStack(rowCount: timeline.rows.count, spacing: 0) {
                                ForEach(timeline.rows.enumerated(), id: \.element.id) { index, row in
                                    let nextIndex = index + 1
                                    let needsSpacing = nextIndex < timeline.rows.count
                                        && !(row.isExecutionActivity && timeline.rows[nextIndex].isExecutionActivity)
                                    Group {
                                        switch row {
                                        case .handoff(_, let sessions, let providers):
                                            providerHandoffDivider(sessions: sessions, providers: providers)
                                        case .message(let message, let showThinking, let showReplyFooter):
                                            VStack(spacing: rowSpacing) {
                                                if let handoff = message.environmentHandoff {
                                                    environmentHandoffDivider(handoff)
                                                }
                                                ChatBubble(
                                                    message: message,
                                                    showThinking: showThinking,
                                                    showReplyFooter: showReplyFooter,
                                                    contentWidth: timelineContentWidth,
                                                    showSessionID: chat.sessionView == nil,
                                                    selectSession: chat.interactiveSessionIDs.count > 1 ? switchSession : nil,
                                                    onReply: canReplyToMessage && (message.sessionOrder != nil || chat.sessionView != nil)
                                                        ? selectReply : nil
                                                )
                                                .equatable()
                                                .environment(\.chatMarkdownWorkdir, message.workdir ?? agentWorkdir)
                                                .environment(\.chatMarkdownEnvironmentID, message.environmentID ?? jobEnvironmentID)
                                                .environment(\.openURL, message.environmentID.map {
                                                    linkOpener.scopedAction(for: ChatExecutionTarget(environmentID: $0, workdir: message.workdir))
                                                } ?? linkOpener.action)
                                                .accessibilityIdentifier("chat-message-\(message.id)")
                                            }
                                        case .provider(_, let identity):
                                            replyProvider(identity)
                                        case .tools(let messages):
                                            ToolActivityGroup(messages: messages, openGroups: $openToolGroups, openCalls: $openToolCalls)
                                        case .process(let process, let expanded):
                                            ReplyProcessDisclosure(
                                                process: process, expanded: expanded, contentWidth: timelineContentWidth
                                            ) {
                                                beginTimelineBrowsing()
                                                if expanded {
                                                    openReplyProcesses.subtract(process.messageIDs)
                                                } else if let first = process.messageIDs.first {
                                                    openReplyProcesses.insert(first)
                                                }
                                            }
                                        }
                                    }
                                    .id(row.id)
                                    .background {
                                        if navigatorTargetID == row.id {
                                            RoundedRectangle(cornerRadius: 8).fill(SophiaTheme.accent.opacity(0.12))
                                        } else {
                                            homeSessionBackground(for: .message(row.id))
                                        }
                                    }
                                    .padding(.bottom, needsSpacing ? rowSpacing : 0)
                                }
                            }
                        }
                        ForEach(chat.timelineOutboxItems) { item in
                            OutboxBubble(item: item, contentWidth: timelineContentWidth)
                                .id(item.id)
                        }
                        if !showsSyncSkeleton && chat.visibleReplyRunning && !timeline.hasLiveProcess {
                            HStack(spacing: 9) {
                                Spacer(minLength: 0)
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(SophiaTheme.accent)
                                Text(timeline.phase?.title ?? "AI 正在思考...".localizedForApp)
                                    .font(.chat(.control, weight: .medium))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 4)
                            .padding(.vertical, 6)
                            .accessibilityElement(children: .combine)
                            .accessibilityLabel(timeline.phase?.title ?? "AI 正在思考".localizedForApp)
                        }
                        Color.clear
                            .frame(height: 1)
                            .id("chat-bottom")
                            .onScrollVisibilityChange { isVisible in
                                timelineBottomIsVisible = isVisible
                                guard !userIsScrollingTimeline, navigatorTargetID == nil else { return }
                                if isVisible {
                                    enterTimelineFollow()
                                }
                            }
                    }
                }
                .onGeometryChange(for: CGFloat.self) { geometry in
                    geometry.size.width
                } action: { width in
                    timelineContentWidth = width
                }
                .padding(.horizontal, SophiaChatMetrics.timelineHorizontalPadding)
                .padding(.vertical, 18)
                // 至少撑满可视区并把自然内容放在顶部。这样短会话不会被初始的底部滚动
                // 锚点整体下推；长会话仍可依靠该锚点打开在最新消息处。
                .frame(minHeight: viewportHeight, alignment: .top)
            }
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            // 跟随态由容器把内容尺寸变化锚到底部，流式输出不必每个 delta 都下滚动命令；
            // 浏览态交回默认行为（保持内容偏移），新内容不会把视口从阅读位置拽走。
            .defaultScrollAnchor(timelineMode.isFollowing ? .bottom : nil, for: .sizeChanges)
            .accessibilityIdentifier("chat-timeline")
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { ids in
                let visible = Set(ids)
                if let user = chat.userMessageLinks.first(where: { visible.contains($0.id) }) {
                    visibleUserMessageID = user.id
                }
            }
            .onScrollGeometryChange(for: Bool.self) { geometry in
                let controlHeight = showEarlierHistoryControl ? ChatTimelineWindow.earlierControlHeight + rowSpacing : 0
                let overflow = geometry.contentSize.height - geometry.containerSize.height
                return overflow > controlHeight + 1
            } action: { _, scrollable in
                timelineScrollable = scrollable
            }
            .overlay(alignment: .top) {
                if showsSyncSkeleton {
                    SophiaChatSkeleton(title: "正在同步对话…")
                } else if earlierPageLoadInFlight {
                    ProgressView()
                        .controlSize(.small)
                        .tint(SophiaTheme.accent)
                        .frame(height: 18)
                        .padding(.horizontal, 8)
                        .background(SophiaTheme.canvas.opacity(0.94), in: Capsule())
                        .accessibilityLabel("加载更多".localizedForApp)
                        .accessibilityIdentifier("chat-load-earlier")
                        .allowsHitTesting(false)
                }
            }
            .overlay(alignment: .bottom) { backToBottomButton(proxy) }
            // 链接拦截统一在列表这一层注入，动作由 `linkOpener` 持有、全程同一个值。
            .environment(\.openURL, linkOpener.action)
            .environment(\.chatMarkdownWorkdir, agentWorkdir)
            .environment(\.chatMarkdownEnvironmentID, jobEnvironmentID)
            .environment(\.chatMarkdownJobID, route.summary.id)
            .environment(\.chatServerClock, chat.serverClock)
            .onAppear {
                linkOpener.presentError = { [appModel] error in appModel.present(error) }
                linkOpener.presentDestination = { destination in webDestination = destination }
                configureLinkOpener()
            }
            .onChange(of: agentContextKey) { _, _ in configureLinkOpener() }
            .onChange(of: chat.sessionID) { _, _ in
                guard chat.sessionView == nil else { return }
                openReplyProcesses.removeAll()
                openToolGroups.removeAll()
                openToolCalls.removeAll()
                automaticHistoryPages = 0
                if route.summary.mode == "graph" {
                    navigatorTargetID = nil
                    visibleUserMessageID = nil
                    cancelEarlierPageLoad()
                    hiddenEarlierMessageCount = nil
                    timelineMode = .following
                }
            }
            .onChange(of: automaticHistoryStep, initial: true) { _, step in
                if step != nil { loadEarlierTimelineMessages(automatically: true) }
            }
            .simultaneousGesture(TapGesture().onEnded { composerFocused = false })
            .onScrollPhaseChange { oldPhase, newPhase in
                let wasUserScrolling = oldPhase.isScrolling && oldPhase != .animating
                let isUserScrolling = newPhase.isScrolling && newPhase != .animating
                userIsScrollingTimeline = isUserScrolling
                if isUserScrolling, timelineScrollable == true {
                    navigatorTargetID = nil
                    beginTimelineBrowsing()
                    // 可见性回调只在「变化」时触发，用户停在顶部再次起滑时不会重放，
                    // 所以这里按当前状态补一次。
                    if timelineTopIsVisible {
                        loadEarlierTimelineMessages()
                    }
                    return
                }
                if newPhase == .idle, wasUserScrolling, timelineBottomIsVisible {
                    enterTimelineFollow()
                }
            }
            .onChange(of: followBottomRequests) { _, _ in
                resumeTimelineFollow(proxy)
            }
            // 翻页的新内容已经进入这次视图树，把翻页前视口顶部那条重新对齐回顶部。
            .onChange(of: timelineAnchorRestoreRequests) { _, _ in
                restorePendingTimelineAnchor(proxy)
            }
            .onChange(of: homeSessionReady, initial: true) { _, _ in focusHomeSession(proxy) }
            .onChange(of: route.summary.id) { _, _ in
                cancelEarlierPageLoad()
                navigatorTargetID = nil
                visibleUserMessageID = nil
                timelineMode = .following
                hiddenEarlierMessageCount = nil
                automaticHistoryPages = 0
                userIsScrollingTimeline = false
                timelineTopIsVisible = false
                timelineBottomIsVisible = true
                scrollTimelineToBottom(proxy)
            }
        }
    }

    @ViewBuilder
    private func backToBottomButton(_ proxy: ScrollViewProxy) -> some View {
        if !timelineMode.isFollowing, !timelineBottomIsVisible || timelineHasPendingUpdates {
            ChatBackToBottomButton(hasPending: timelineHasPendingUpdates, accessibilityID: "chat-back-to-bottom") {
                composerFocused = false
                resumeTimelineFollow(proxy)
            }
        }
    }

    private var queuePauseTitle: LocalizedStringKey {
        switch chat.serverQueue.pauseReason {
        case "blocked": "队列已阻塞，请删除失败消息"
        case "run_failed": "上一条消息执行失败，队列已暂停"
        case "environment_waiting": "等待执行环境"
        default: "队列已暂停"
        }
    }

    private func queueWaitTitle(_ wait: QueuedMessageWait) -> LocalizedStringKey {
        switch wait.reason {
        case "quota_waiting": "等待额度"
        case "quota_account_waiting": "等待原账号"
        default: "等待发送"
        }
    }

    private func queueWaitTime(_ timestamp: Int64) -> String {
        let date = timestamp.sophiaDate
        return Calendar.current.isDateInToday(date) ? chatTimeLabel(timestamp) : date.formatted(date: .abbreviated, time: .shortened)
    }

    private func queueWaitHeader(_ wait: QueuedMessageWait) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                Image(systemName: "clock")
                    .font(.chat(.detail))
                    .accessibilityHidden(true)
                Text(queueWaitTitle(wait))
                    .font(.chat(.detail, weight: .semibold))
                if wait.reason != "quota_dispatch_waiting" {
                    Text(verbatim: "·").accessibilityHidden(true)
                    Text(AppLanguage.localizedFormat("下次检查 %@", queueWaitTime(wait.nextCheckAt)))
                        .monospacedDigit()
                    if let resetAt = wait.resetAt {
                        Text(verbatim: "·").accessibilityHidden(true)
                        Text(AppLanguage.localizedFormat("预计额度刷新 %@", queueWaitTime(resetAt)))
                            .monospacedDigit()
                    }
                }
            }
            .font(.chat(.compact))
            .foregroundStyle(SophiaTheme.secondaryText)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 4)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("chat-queue-wait")
        }
        .fixedSize(horizontal: false, vertical: true)
        .scrollBounceBehavior(.basedOnSize)
    }

    @ViewBuilder
    private var serverQueuePanel: some View {
        if !chat.serverQueue.items.isEmpty || chat.serverQueue.paused {
            VStack(spacing: 0) {
                if chat.serverQueue.paused {
                    HStack {
                        Text(queuePauseTitle)
                            .font(.chat(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.secondaryText)
                        Spacer()
                        if chat.serverQueue.pauseReason != "blocked", chat.serverQueue.pauseReason != "environment_waiting" {
                            Button("继续队列") { Task { await chat.continueQueue() } }
                                .font(.chat(.detail, weight: .semibold))
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                } else if let wait = chat.serverQueue.items.first?.wait {
                    queueWaitHeader(wait)
                }
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(Array(chat.serverQueue.items.enumerated()), id: \.element.id) { index, item in
                            ServerQueueRow(
                                index: index + 1, item: item,
                                providerName: item.sessionId.map { "sid: " + String($0.suffix(6)) }
                                    ?? (appModel.isChatOnly ? nil : queueProviderName(item.aiProviderId ?? item.aiProviderType)),
                                showsDivider: index < chat.serverQueue.items.count - 1,
                                deleting: chat.deletingQueueIDs.contains(item.id),
                                onShowError: { chat.showQueueError(item) },
                                onDelete: { Task { await chat.deleteQueuedMessage(id: item.id) } }
                            )
                            .background { homeSessionBackground(for: .queuedMessage(item.id)) }
                        }
                    }
                }
                // 队列面板必须按行数收缩：ScrollView 在竖直方向是贪心的，只写 maxHeight
                // 会让一条排队消息也撑满上限，在输入框上方留出一大片空白。fixedSize 让它
                // 先取内容理想高度，再由 maxHeight 截断成可滚动列表。
                .frame(maxHeight: 156)
                .fixedSize(horizontal: false, vertical: true)
                .scrollBounceBehavior(.basedOnSize)
            }
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(SophiaTheme.divider, lineWidth: 1)
            )
        }
    }

    private var chatOnlyComposer: some View {
        let disabled = chat.loading || sessionPending || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 10) {
            if let error = chat.errorDetail {
                chatErrorButton(error, summary: "对话错误")
            }
            serverQueuePanel
            ChatComposerCard {
                replyPreview
                sessionDestination
                HStack(alignment: .bottom, spacing: 10) {
                    TextField("输入消息", text: $draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                        .focused($chatOnlyComposerFocused)
                        .lineLimit(1...5)
                        .accessibilityIdentifier("chat-only-composer")
                    if chat.visibleRunning {
                        Button { confirmsStop = true } label: {
                            ChatComposerActionIcon(icon: "stop.fill", foreground: SophiaTheme.onAccent,
                                                   background: SophiaTheme.chatStop, weight: .bold)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("停止生成")
                        .accessibilityIdentifier("chat-stop")
                    } else {
                        Button {
                            guard chat.enqueueDraft(text: draft, attachments: [], reply: reply) != nil else { return }
                            followBottomRequests &+= 1
                            draft = ""
                            reply = nil
                        } label: {
                            ChatComposerActionIcon(icon: "arrow.up", foreground: SophiaTheme.onAccent,
                                                   background: disabled ? SophiaTheme.elevated : SophiaTheme.accent, weight: .bold)
                        }
                        .buttonStyle(.plain)
                        .disabled(disabled)
                        .accessibilityLabel("发送消息")
                        .accessibilityIdentifier("chat-send")
                    }
                }
                .padding(8)
            }
        }
        .chatComposerDock()
    }

    private var canReplyToMessage: Bool {
        route.summary.mode != "graph" && (appModel.isChatOnly || appModel.can("job.execute"))
    }

    private func selectReply(_ message: ChatMessage) {
        guard let sessionID = message.sourceSessionID else { return }
        let content = ChatComposerReferences(message.content).display.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = ChatMessageReply(
            messageID: message.id, sessionID: sessionID,
            quote: String(String.UnicodeScalarView(content.unicodeScalars.prefix(500))),
            environmentID: message.environmentID, workdir: message.workdir
        )
        reply = target
        Task { @MainActor in
            guard reply == target else { return }
            if appModel.isChatOnly { chatOnlyComposerFocused = true }
            else { composerFocused = true }
        }
    }

    @ViewBuilder
    private var replyPreview: some View {
        if let reply {
            ChatReplyPreview(
                avatar: AgentAvatarView(
                    name: agentName ?? "Agent".localizedForApp, url: jobAgent?.avatarUrl ?? agent?.avatarUrl,
                    tint: SophiaTheme.agentTint(jobAgent?.id ?? route.summary.agentId ?? "", color: jobAgent?.color ?? agent?.color),
                    size: 24
                ),
                title: chatTitle, workdir: appModel.isChatOnly ? nil : reply.workdir, quote: reply.quote,
                cancelIdentifier: "chat-cancel-reply",
                onCancel: { self.reply = nil }
            )
            .accessibilityIdentifier("chat-reply-preview")
        }
    }

    private var composer: some View {
        let uploads = draftAttachments.all
        let hasPendingAttachment = !uploads.isEmpty
        return VStack(spacing: 10) {
            if let error = chat.titleGenerationError {
                chatErrorButton(error, summary: "标题生成".localizedForApp)
                    .accessibilityIdentifier("chat-title-generation-error")
            }
            if let error = chat.errorDetail ?? composerConfigurationError {
                chatErrorButton(error, summary: "对话错误")
            }

            if !chat.composerOutboxItems.isEmpty {
                VStack(spacing: 8) {
                    ForEach(chat.composerOutboxItems) { item in
                        OutboxRow(
                            item: item,
                            providerName: queueProviderName(item.requestContext.aiProviderType),
                            retryDisabled: item.retryRequiresNewMessageID
                                ? aiProviderSendDisabled
                                : catalogProvider(item.requestContext.aiProviderType)?.available == false,
                            onCancel: { chat.cancelOutboxItem(id: item.id) },
                            onRetry: { chat.retryOutboxItem(id: item.id) },
                            onRestore: { chat.restoreOutboxItem(id: item.id) }
                        )
                    }
                }
            }

            serverQueuePanel

            ChatComposerCard {
                replyPreview
                ChatPendingAttachmentStrip(
                    uploads: uploads,
                    dismissKeyboard: { composerFocused = false },
                    replaceAttachment: draftAttachments.replace,
                    presentError: appModel.present
                )

                if isImportingAttachments {
                    ChatComposerAttachmentProgress()
                }

                ChatComposerInput(
                    placeholder: "输入消息，用 # 引用文件", text: $draft, focus: $composerFocused,
                    workdir: resumeSessionID == nil ? composerWorkdir : reply?.workdir ?? chat.sessionView?.workdir,
                    environmentID: targetEnvironmentID,
                    jobID: changesEnvironment && resumeSessionID == nil ? nil : route.summary.id
                ) {
                    ChatComposerAttachmentButton(
                        hasAttachments: hasPendingAttachment,
                        dismissKeyboard: { composerFocused = false },
                        uploads: $pendingAttachments,
                        importCount: $attachmentImportCount,
                        presentError: appModel.present
                    )

                    ChatVoiceInputButton(draft: $draft, dismissKeyboard: { composerFocused = false })
                        .id(route.summary.id)

                    Button {
                        composerFocused = false
                        enqueueDraft()
                    } label: {
                        ChatComposerActionIcon(
                            icon: "arrow.up",
                            foreground: sendDisabled ? SophiaTheme.secondaryText : SophiaTheme.onAccent,
                            background: sendDisabled ? SophiaTheme.elevated : SophiaTheme.accent,
                            weight: .bold
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(sendDisabled)
                    .opacity(chat.sending ? 0.55 : 1)
                    .accessibilityLabel("发送消息")
                    .accessibilityIdentifier("chat-send")
                }

                ChatComposerToolbar {
                    if resumeSessionID == nil { composerContext } else { sessionDestination }
                } machine: {
                    if resumeSessionID == nil, route.summary.mode != "graph", appModel.can("job.execute") {
                        ChatExecutionEnvironmentControls(
                            environments: environments,
                            selection: Binding(get: { composerEnvironmentID }, set: selectExecutionEnvironment),
                            identifier: "chat-execution-environment"
                        )
                        .disabled(chat.loading || changingACPConfiguration)
                    }
                    if appModel.can("stats.read") {
                        SystemResourcesCard(environmentID: targetEnvironmentID, placement: .composer)
                    }
                } usage: {
                    AIProviderUsageStrip(
                        command: resumeSessionID == nil && appModel.can("ai-provider.read") ? aiProviderRuntimeType : nil,
                        displayName: composerAIProviderLabel,
                        refreshKey: Int64(chat.terminalStateVersion),
                        allowsCodexAccountSwitch: route.summary.mode != "graph" && appModel.can("job.execute"),
                        environmentID: composerEnvironmentID,
                        environmentName: environments.first { $0.id == composerEnvironmentID }?.displayName
                    ) {
                        ChatComposerHistoryButton {
                            composerFocused = false
                            loadSentMessageHistory()
                            showsMessageLibrary = true
                        }
                        .disabled(chat.loading || changingACPConfiguration)

                        if chat.visibleRunning {
                            Button(role: .destructive) {
                                composerFocused = false
                                confirmsStop = true
                            } label: {
                                ChatComposerActionIcon(
                                    icon: "stop.fill",
                                    foreground: SophiaTheme.onAccent,
                                    background: SophiaTheme.chatStop,
                                    weight: .bold
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("停止生成")
                            .accessibilityIdentifier("chat-stop")
                        }
                    }
                }
                .simultaneousGesture(TapGesture().onEnded { composerFocused = false })
            }
        }
        .chatComposerDock()
    }

    private func chatErrorButton(_ error: String, summary: String) -> some View {
        Button {
            appModel.present(APIError(summary: summary, detail: error))
        } label: {
            HStack {
                Image(systemName: "exclamationmark.triangle.fill")
                Text(error).lineLimit(2)
                Spacer()
                Text("详情")
            }
            .font(.chat(.detail))
            .foregroundStyle(SophiaTheme.failed)
        }
    }

    private var composerContext: some View {
        let providerSection = ChatModelConfigurationPicker.Section(
            selection: selectedAIProvider?.id ?? "", name: composerAIProviderLabel,
            choices: providerChoices, allowsSelection: canSelectAIProvider, select: selectAIProvider
        )
        let modelSection = ChatModelConfigurationPicker.Section(
            selection: composerModelID ?? "", name: modelDisplayLabel,
            choices: availableModels.map(SophiaChoice.composerModel), allowsSelection: !aiProviderSendDisabled,
            select: { id in Task { await selectModel(id) } }
        )
        let thoughtSection = ChatModelConfigurationPicker.Section(
            selection: composerThoughtLevelID ?? "", name: thoughtLevelDisplayLabel,
            choices: availableThoughtLevels.map { SophiaChoice(id: $0.id, title: $0.name, detail: $0.description) },
            allowsSelection: !aiProviderSendDisabled, select: { id in Task { await selectThoughtLevel(id) } },
            isLoading: isRefreshingThoughtLevels
        )
        return Group {
            ChatModelConfigurationPicker(
                isPresented: $showsConfiguration, error: $configurationError,
                identifier: "chat-model-configuration",
                providerIconURL: selectedAIProvider?.iconUrl ?? (chat.draftAIProvider == nil ? chat.aiProviderDisplayIconUrl : nil),
                provider: providerSection, model: modelSection, thoughtLevel: thoughtSection,
                isUpdating: changingACPConfiguration, dismissKeyboard: { composerFocused = false }
            )
            if route.summary.mode == "graph" {
                if chat.isRunning && chat.showsDuration {
                    TimelineView(.periodic(from: .now, by: 1)) { timeline in
                        ChatComposerDurationChip(label: chat.durationLabel(at: timeline.date))
                    }
                } else {
                    ChatComposerDurationChip(label: chat.durationLabel(at: .now))
                }
            }
        }
    }

    private var composerConfigurationError: String? {
        guard resumeSessionID == nil else { return nil }
        return aiProviderAvailabilityError ?? workdirLookup.flatMap { resolvedWorkdirs[$0]?.error }
    }

    private var sendDisabled: Bool {
        chat.loading || sessionPending
            || (resumeSessionID == nil && (aiProviderSendDisabled || changingACPConfiguration || (workdirLookup != nil && composerWorkdir == nil)))
            || isImportingAttachments
            || (draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draftAttachments.all.isEmpty)
    }

    private func replyProvider(_ messageIdentity: ChatReplyIdentity?) -> some View {
        let current = chat.replyIdentity
        var identity = chat.resolvingReplyIdentity(messageIdentity ?? current)
        identity.environmentID = identity.environmentID ?? current.environmentID
        let sameModel = chat.draftAIProvider == nil
            && identity.aiProviderReference == current.aiProviderReference && identity.modelID == current.modelID
        return ChatReplyProvider(
            identity: identity,
            aiProviders: providerCatalog,
            agent: chat.jobAgent,
            environment: environments.first { $0.id == identity.environmentID },
            thoughtLevels: sameModel ? currentConfiguredThoughtLevels?.availableThoughtLevels ?? [] : []
        )
    }

    private func providerHandoffDivider(
        sessions: (from: String, to: String)?, providers: AIProviderHandoff?
    ) -> some View {
        let from = handoffEndpoint(sessionID: sessions?.from, fallbackProviderID: providers?.fromAIProviderId)
        let to = handoffEndpoint(sessionID: sessions?.to, fallbackProviderID: providers?.toAIProviderId)
        let description = sessions == nil ? "从 %@ 切换到 %@" : "Session 从 %@ 切换到 %@"
        return handoffDivider {
            from
            Image(systemName: "arrow.right").fixedSize()
            to.foregroundStyle(SophiaTheme.primaryText)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(AppLanguage.localizedFormat(description, from.label, to.label))
        .accessibilityIdentifier(sessions == nil ? "chat-provider-handoff" : "chat-session-switch")
    }

    private func handoffDivider<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 8) {
            Rectangle().fill(SophiaTheme.divider).frame(height: 1)
            content()
            Rectangle().fill(SophiaTheme.divider).frame(height: 1)
        }
        .font(.chat(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    }

    private func environmentHandoffDivider(_ handoff: ExecutionEnvironmentHandoff) -> some View {
        let source = environments.first { $0.id == handoff.fromEnvironmentId }
        let destination = environments.first { $0.id == handoff.toEnvironmentId }
        let from = ExecutionEnvironmentLabel.name(for: handoff.fromEnvironmentId, environment: source)
        let to = ExecutionEnvironmentLabel.name(for: handoff.toEnvironmentId, environment: destination)
        return HStack(spacing: 6) {
            ExecutionEnvironmentIcon(id: handoff.fromEnvironmentId, environment: source)
            Text(from).lineLimit(1)
            Image(systemName: "arrow.right")
            ExecutionEnvironmentIcon(id: handoff.toEnvironmentId, environment: destination)
            Text(to).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .font(.chat(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(AppLanguage.localizedFormat("执行环境从 %@ 切换到 %@", from, to))
        .accessibilityIdentifier("chat-environment-handoff")
    }

    private func handoffEndpoint(sessionID: String?, fallbackProviderID: String?) -> ChatHandoffEndpoint {
        let reference = sessionID.flatMap { chat.sessionAIProviderReferences[$0] } ?? fallbackProviderID
        guard let reference else { return ChatHandoffEndpoint(provider: nil, sessionID: sessionID) }
        let provider = catalogProvider(reference)
        let info = chat.aiProviderDisplayInfo(for: reference)
        let identity = (name: provider?.displayName ?? info?.displayName ?? reference,
                        icon: provider?.iconUrl ?? info?.iconUrl)
        return ChatHandoffEndpoint(provider: identity, sessionID: sessionID)
    }

    private var modelDisplayLabel: String {
        let configuredName = configuredModels?.availableModels.first { $0.modelId == composerModelID }?.name
        if let name = AIProviderConfigurationDisplay.modelLabel(configuredName) {
            return name
        }
        return AIProviderConfigurationDisplay.modelName(
            composerModelID,
            aiProviderReference: chat.draftAIProvider?.id ?? chat.aiProviderReferenceForDisplay,
            aiProviders: providerCatalog
        ) ?? "未指定 Model".localizedForApp
    }

    private var aiProviderRuntimeType: String? {
        selectedAIProvider?.type ?? (changesEnvironment ? nil : chat.aiProviderRuntimeType)
    }

    private func catalogProvider(_ reference: String?) -> AIProviderSummary? {
        guard let reference else { return nil }
        return providerCatalog.first { $0.aiProviderId == reference || $0.type == reference }
    }

    private func queueProviderName(_ reference: String?) -> String? {
        catalogProvider(reference)?.displayName ?? reference
    }

    private var thoughtLevelDisplayLabel: String? {
        if let thoughtLevelID = composerThoughtLevelID,
           configuredThoughtLevelSelection == thoughtLevelSelection,
           let name = configuredThoughtLevels?.availableThoughtLevels
            .first(where: { $0.id == thoughtLevelID })?.name,
           !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return name
        }
        if catalogThoughtLevelsMatchCurrentModel {
            return AIProviderConfigurationDisplay.thoughtLevelName(
                composerThoughtLevelID,
                aiProviderReference: chat.draftAIProvider?.id ?? chat.aiProviderReferenceForDisplay,
                aiProviders: providerCatalog
            )
        }
        return composerThoughtLevelID
    }

    private var thoughtLevelSelection: ChatAIProviderModelSelection? {
        guard !chat.loading,
              !aiProviderSendDisabled,
              let aiProvider = selectedAIProvider,
              let modelID = composerModelID,
              aiProvider.models != nil else {
            return nil
        }
        return ChatAIProviderModelSelection(
            jobID: route.summary.id,
            aiProviderType: aiProvider.type,
            modelID: modelID,
            environmentID: composerEnvironmentID
        )
    }

    private var catalogThoughtLevelsMatchCurrentModel: Bool {
        guard !chat.loading, let modelID = composerModelID else { return false }
        return selectedAIProvider?.models?.currentModelId == modelID
    }

    private var currentConfiguredThoughtLevels: AIProviderThoughtLevelState? {
        guard configuredThoughtLevelSelection == thoughtLevelSelection else { return nil }
        return configuredThoughtLevels
    }

    private var fallbackThoughtLevels: AIProviderThoughtLevelState? {
        guard catalogThoughtLevelsMatchCurrentModel else { return nil }
        return selectedAIProvider?.thoughtLevels
    }

    private var displayedThoughtLevels: AIProviderThoughtLevelState? {
        currentConfiguredThoughtLevels ?? fallbackThoughtLevels
    }

    private var isRefreshingThoughtLevels: Bool {
        thoughtLevelSelection != nil && configuredThoughtLevelSelection != thoughtLevelSelection
    }

    private var activeAIProvider: AIProviderSummary? {
        guard let reference = chat.aiProviderReferenceForDisplay else { return nil }
        return catalogProvider(chat.aiProviderDisplayInfo?.aiProviderId ?? reference) ?? catalogProvider(reference)
    }

    private var selectedAIProvider: AIProviderSummary? {
        guard aiProviderCatalogLoaded else { return nil }
        if let draftAIProvider = chat.draftAIProvider {
            return catalogProvider(draftAIProvider.id)
        }
        if changesEnvironment {
            if let activeAIProvider, activeAIProvider.available { return activeAIProvider }
            if let fallback = catalogProvider(agent?.defaultAIProvider), fallback.available { return fallback }
            return providerCatalog.first(where: \.available)
        }
        return activeAIProvider
    }

    private var canSelectAIProvider: Bool {
        chat.canSwitchAIProvider && aiProviderCatalogLoaded && appModel.can("job.execute")
            && providerCatalog.contains { $0.available && $0.id != selectedAIProvider?.id }
    }

    private var composerModelID: String? {
        if let draftAIProvider = chat.draftAIProvider { return draftAIProvider.modelID }
        return changesEnvironment ? selectedAIProvider?.models?.currentModelId ?? selectedAIProvider?.modelId : chat.modelIDForDisplay
    }

    private var composerThoughtLevelID: String? {
        if let draftAIProvider = chat.draftAIProvider { return draftAIProvider.thoughtLevelID }
        return changesEnvironment
            ? currentConfiguredThoughtLevels?.currentThoughtLevelId ?? selectedAIProvider?.thoughtLevels?.currentThoughtLevelId
            : chat.thoughtLevelIDForDisplay
    }

    private var aiProviderCatalogLoaded: Bool {
        loadedProviderEnvironmentID == composerEnvironmentID && loadedAIProviderCatalog == StreamRequest(
            jobID: route.summary.id,
            connectionRevision: appModel.connectionRevision
        )
    }

    private var aiProviderUnavailable: Bool {
        if let selectedAIProvider { return !selectedAIProvider.available }
        if changesEnvironment { return aiProviderCatalogLoaded }
        if chat.draftAIProvider != nil { return aiProviderCatalogLoaded }
        if chat.aiProviderDisplayInfo?.deleted == true { return true }
        return aiProviderCatalogLoaded && (
            chat.aiProviderReferenceForDisplay != nil || !providerCatalog.contains(where: \.available)
        )
    }

    private var aiProviderSendDisabled: Bool {
        aiProviderUnavailable || (appModel.can("ai-provider.read") && !aiProviderCatalogLoaded)
    }

    private var composerAIProviderLabel: String {
        let name = selectedAIProvider?.displayName ?? chat.draftAIProvider?.id ?? chat.aiProviderDisplayLabel
        if aiProviderUnavailable && (chat.draftAIProvider != nil || chat.aiProviderDisplayInfo?.deleted != true) {
            guard chat.aiProviderReferenceForDisplay != nil else { return "AI 提供商当前不可用".localizedForApp }
            return AppLanguage.localizedFormat("%@（不可用）", name)
        }
        return name
    }

    private var aiProviderAvailabilityError: String? {
        guard aiProviderUnavailable, let error = selectedAIProvider?.error, !error.isEmpty else { return nil }
        return error
    }

    private var availableModels: [AIProviderModel] {
        configuredModels?.availableModels ?? selectedAIProvider?.models?.availableModels ?? []
    }

    private var availableThoughtLevels: [AIProviderOption] {
        displayedThoughtLevels?.availableThoughtLevels ?? []
    }

    private var providerChoices: [SophiaChoice] {
        providerCatalog.map { provider in
            SophiaChoice(
                id: provider.id,
                title: provider.displayName.isEmpty ? provider.type : provider.displayName,
                detail: provider.available ? nil : provider.availabilityLabel,
                disabled: !provider.available
            )
        }
    }

    private var jobAgent: JobAgentIdentity? {
        chat.jobAgent ?? (initialDetail?.id == route.summary.id ? initialDetail?.agent : nil)
    }

    private var agentName: String? {
        jobAgent?.name ?? appModel.agents.first(where: { $0.id == route.summary.agentId })?.displayName
    }

    private var jobEnvironmentID: String? {
        chat.environmentID ?? initialDetail?.environmentId ?? route.summary.environmentId
    }

    private var agent: AgentSummary? {
        appModel.agents.first { $0.id == (jobAgent?.id ?? route.summary.agentId) }
    }

    private var defaultEnvironmentID: String {
        if let agent { return agent.environmentId ?? "local" }
        return jobEnvironmentID ?? "local"
    }

    private var composerEnvironmentID: String {
        draftEnvironment ?? jobEnvironmentID ?? "local"
    }

    private var composerWorkdir: String? {
        if let workdirLookup { return resolvedWorkdirs[workdirLookup]?.workdir }
        if changesEnvironment, composerEnvironmentID == defaultEnvironmentID, let agent, !agent.workdir.isEmpty {
            return agent.workdir
        }
        return agentWorkdir
    }

    private var workdirLookup: AgentWorkdirLookup? {
        guard changesEnvironment, appModel.phase == .connected, appModel.can("job.execute") else { return nil }
        return .forAgent(agent, environmentID: composerEnvironmentID, revision: appModel.connectionRevision)
    }

    private var changesEnvironment: Bool { composerEnvironmentID != (jobEnvironmentID ?? "local") }

    private var providerCatalog: [AIProviderSummary] {
        if composerEnvironmentID == "local" { return appModel.aiProviderCatalogSnapshot }
        return loadedProviderEnvironmentID == composerEnvironmentID ? remoteProviderCatalog : []
    }

    private var agentWorkdir: String? {
        let value = chat.sessionWorkdir ?? chat.jobWorkdir ?? route.summary.workdir
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
            return nil
        }
        return value
    }

    private var agentContextKey: String {
        [
            route.summary.agentId,
            agentWorkdir,
            appModel.can("file.read") ? "file.read" : "no-file.read"
        ]
        .compactMap { $0 }
        .joined(separator: "::")
    }

    private func configureLinkOpener() {
        linkOpener.configure(
            baseURL: try? appModel.apiClient().baseURL,
            workdir: agentWorkdir,
            jobID: route.summary.id,
            canReadFiles: appModel.can("file.read"),
            environmentID: jobEnvironmentID
        )
    }

    private func selectAIProvider(_ id: String) {
        guard canSelectAIProvider, id != selectedAIProvider?.id,
              let provider = providerCatalog.first(where: { $0.id == id && $0.available }) else { return }
        let defaultModel = provider.models?.currentModelId ?? provider.modelId
        let useCurrentConfiguration = !changesEnvironment && activeAIProvider?.id == id
        chat.draftAIProvider = useCurrentConfiguration ? nil : DraftAIProviderConfiguration(
            id: id, modelID: defaultModel.isEmpty ? nil : defaultModel, thoughtLevelID: provider.thoughtLevels?.currentThoughtLevelId
        )
        configuredModels = nil
        configuredThoughtLevels = nil
        configuredThoughtLevelSelection = nil
        thoughtLevelRequestID = nil
    }

    private func selectExecutionEnvironment(_ id: String) {
        composerFocused = false
        draftEnvironment = id
        clearComposerConfiguration()
    }

    private func clearComposerConfiguration() {
        chat.draftAIProvider = nil
        configuredModels = nil
        configuredThoughtLevels = nil
        configuredThoughtLevelSelection = nil
        thoughtLevelRequestID = nil
    }

    private func applyPresetConfiguration(_ preset: MessagePreset) async {
        guard resumeSessionID == nil, preset.hasConfiguration, chat.canSwitchAIProvider,
              appModel.can("job.execute"), !changingACPConfiguration else { return }
        let provider = preset.aiProviderId.flatMap { MessagePreset.aiProvider(in: providerCatalog, matching: $0) }
            ?? (preset.aiProviderId == nil ? selectedAIProvider : nil)
        guard let provider, provider.available else {
            reportPresetConfigurationError(AppLanguage.localizedFormat(
                "预置消息的 AI 提供商不可用（%@）。", preset.aiProviderId ?? "AI 提供商".localizedForApp
            ))
            return
        }
        if let id = preset.modelId, !MessagePreset.supportsModel(id, in: provider) {
            let name = AIProviderConfigurationDisplay.modelLabel(id) ?? ""
            reportPresetConfigurationError(AppLanguage.localizedFormat("%@ 不支持预置消息指定的模型 %@。", provider.displayName, name))
            return
        }
        let currentModelID = composerModelID ?? ""
        let defaultModelID = [provider.models?.currentModelId, provider.modelId, provider.models?.availableModels.first?.modelId]
            .compactMap { $0 }.first { !$0.isEmpty } ?? ""
        let modelID = preset.modelId ?? (MessagePreset.supportsModel(currentModelID, in: provider) ? currentModelID : defaultModelID)
        if let id = preset.thoughtLevel, modelID.isEmpty {
            reportPresetConfigurationError(AppLanguage.localizedFormat("请选择模型，以应用预置消息的思考等级 %@。", id))
            return
        }
        if provider.id == selectedAIProvider?.id, modelID == currentModelID, preset.thoughtLevel == nil { return }

        let previousThoughtLevelID = composerThoughtLevelID
        let connectionRevision = appModel.connectionRevision
        let targetEnvironment = composerEnvironmentID
        changingACPConfiguration = true
        defer { changingACPConfiguration = false }
        do {
            var models = provider.models
            var levels = provider.thoughtLevels
            if !modelID.isEmpty, models != nil || preset.thoughtLevel != nil {
                let response = try await appModel.setACPConfig(SetACPConfigRequest(
                    target: preset.thoughtLevel == nil ? .model : .thoughtLevel,
                    aiProviderType: provider.type,
                    model: modelID,
                    thoughtLevel: preset.thoughtLevel,
                    environmentId: targetEnvironment
                ))
                models = response.models ?? models
                levels = response.thoughtLevels
            }
            guard !Task.isCancelled, appModel.connectionRevision == connectionRevision,
                  targetEnvironment == composerEnvironmentID else { return }
            let previousLevel = levels?.availableThoughtLevels.first { $0.id == previousThoughtLevelID }
            let thoughtLevelID = preset.thoughtLevel ?? previousLevel?.id ?? levels?.currentThoughtLevelId
            chat.draftAIProvider = DraftAIProviderConfiguration(
                id: provider.id, modelID: modelID.isEmpty ? nil : modelID, thoughtLevelID: thoughtLevelID
            )
            configuredModels = models
            configuredThoughtLevels = levels
            configuredThoughtLevelSelection = thoughtLevelSelection
            thoughtLevelRequestID = nil
        } catch is CancellationError {
            return
        } catch {
            guard appModel.connectionRevision == connectionRevision else { return }
            appModel.present(error)
        }
    }

    private func reportPresetConfigurationError(_ detail: String) {
        appModel.present(APIError(summary: "无法应用预置消息的模型配置", detail: detail))
    }

    private func selectModel(_ modelID: String) async {
        guard modelID != composerModelID else { return }
        await applyACPConfiguration(target: .model, modelID: modelID, thoughtLevelID: nil)
    }

    private func selectThoughtLevel(_ thoughtLevelID: String) async {
        guard thoughtLevelID != composerThoughtLevelID, !isRefreshingThoughtLevels else { return }
        await applyACPConfiguration(
            target: .thoughtLevel,
            modelID: composerModelID,
            thoughtLevelID: thoughtLevelID
        )
    }

    private func refreshThoughtLevels(for selection: ChatAIProviderModelSelection?) async {
        guard let selection else {
            configuredThoughtLevels = nil
            configuredThoughtLevelSelection = nil
            thoughtLevelRequestID = nil
            return
        }
        guard configuredThoughtLevelSelection != selection else { return }

        configuredThoughtLevels = nil
        configuredThoughtLevelSelection = nil
        let requestID = UUID()
        thoughtLevelRequestID = requestID
        do {
            // AI 提供商目录只保存最近一次探测的模型联动结果；用无 session 的预览链路
            // 按当前聊天恢复出的 AI 提供商 + 模型重新关联，避免改动正在使用的 ACP 会话。
            let state = try await appModel.relinkACPThoughtLevels(
                aiProviderType: selection.aiProviderType,
                modelID: selection.modelID,
                environmentID: selection.environmentID
            )
            try Task.checkCancellation()
            guard thoughtLevelSelection == selection, thoughtLevelRequestID == requestID else { return }

            let availableIDs = Set(state.availableThoughtLevels.map(\.id))
            let currentThoughtLevelID = composerThoughtLevelID.flatMap {
                availableIDs.contains($0) ? $0 : nil
            } ?? state.currentThoughtLevelId
            let refreshed = AIProviderThoughtLevelState(
                availableThoughtLevels: state.availableThoughtLevels,
                currentThoughtLevelId: currentThoughtLevelID
            )
            configuredThoughtLevels = refreshed
            configuredThoughtLevelSelection = selection
            thoughtLevelRequestID = nil
            if chat.draftAIProvider != nil {
                chat.draftAIProvider?.thoughtLevelID = currentThoughtLevelID.isEmpty ? nil : currentThoughtLevelID
            } else if !changesEnvironment {
                chat.reconcileThoughtLevelID(currentThoughtLevelID)
            }
        } catch is CancellationError {
            return
        } catch {
            guard thoughtLevelSelection == selection, thoughtLevelRequestID == requestID else { return }
            configuredThoughtLevels = AIProviderThoughtLevelState(
                availableThoughtLevels: [],
                currentThoughtLevelId: ""
            )
            configuredThoughtLevelSelection = selection
            thoughtLevelRequestID = nil
            presentConfigurationError(error)
        }
    }

    private func applyACPConfiguration(
        target: ACPConfigTarget,
        modelID: String?,
        thoughtLevelID: String?
    ) async {
        guard !aiProviderSendDisabled, !changingACPConfiguration else { return }
        let provider = selectedAIProvider
        let targetEnvironment = composerEnvironmentID
        let draft = chat.draftAIProvider ?? (changesEnvironment ? provider.map {
            DraftAIProviderConfiguration(id: $0.id, modelID: composerModelID, thoughtLevelID: composerThoughtLevelID)
        } : nil)
        let sessionID = draft == nil ? chat.configurationSessionID : nil
        guard sessionID != nil || selectedAIProvider != nil else {
            appModel.present(APIError(
                summary: "无法切换 AI 提供商配置",
                detail: "当前会话没有可用的 sessionId，也无法从 AI 提供商列表解析 \(chat.aiProviderReferenceForDisplay ?? "<empty>")。"
            ))
            return
        }

        changingACPConfiguration = true
        defer { changingACPConfiguration = false }
        do {
            let response = try await appModel.setACPConfig(SetACPConfigRequest(
                target: target,
                sessionId: sessionID,
                aiProviderType: sessionID == nil ? provider?.type : nil,
                model: modelID,
                thoughtLevel: target == .model ? nil : thoughtLevelID,
                environmentId: targetEnvironment
            ))
            guard targetEnvironment == composerEnvironmentID, selectedAIProvider?.id == provider?.id else { return }
            if let models = response.models { configuredModels = models }
            if var draft {
                if target == .model {
                    draft.modelID = response.models?.currentModelId ?? modelID
                    draft.thoughtLevelID = response.thoughtLevels?.currentThoughtLevelId
                } else {
                    draft.thoughtLevelID = response.thoughtLevels?.currentThoughtLevelId ?? thoughtLevelID
                }
                chat.draftAIProvider = draft
            } else {
                chat.applyACPConfiguration(
                    response,
                    target: target,
                    selectedModelID: modelID,
                    selectedThoughtLevelID: thoughtLevelID
                )
            }
            if target == .model {
                configuredThoughtLevels = response.thoughtLevels ?? AIProviderThoughtLevelState(
                    availableThoughtLevels: [],
                    currentThoughtLevelId: ""
                )
            } else if let thoughtLevels = response.thoughtLevels {
                configuredThoughtLevels = thoughtLevels
            }
            configuredThoughtLevelSelection = thoughtLevelSelection
            thoughtLevelRequestID = nil
        } catch is CancellationError {
            return
        } catch {
            presentConfigurationError(error)
        }
    }

    private func presentConfigurationError(_ error: Error) {
        if showsConfiguration {
            configurationError = PresentedError(chatConfigurationError: error)
        } else {
            appModel.present(error)
        }
    }

    private func loadGitBranch() async {
        gitBranch = ""
        guard let agentWorkdir else { return }
        guard appModel.can("file.read") else { return }
        if appModel.isRunningUITests {
            gitBranch = "main"
            return
        }
        do {
            let response = try await appModel.apiClient().gitBranch(path: agentWorkdir, environmentID: jobEnvironmentID, jobID: route.summary.id)
            guard response.code == 0 else {
                throw APIError(
                    summary: "无法读取 Git 分支",
                    detail: "GET /api/v1/git-branch?path=\(agentWorkdir) 返回 code=\(response.code)。"
                )
            }
            guard !Task.isCancelled else { return }
            gitBranch = response.branch.trimmingCharacters(in: .whitespacesAndNewlines)
        } catch is CancellationError {
            return
        } catch {
            appModel.present(error)
        }
    }

    private func enqueueDraft() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let submittedImports = appModel.importedChatAttachments
        let attachments = pendingAttachments + submittedImports
        guard !sendDisabled else { return }
        let targetEnvironment = targetEnvironmentID
        guard !ChatComposerReferences(text).files.contains(where: { $0.environmentID != targetEnvironment }) else {
            appModel.present(APIError(summary: "请重新引用文件", detail: "文件来自其他执行环境，请重新引用或作为附件发送。".localizedForApp))
            return
        }
        do {
            try appModel.recordSentMessage(
                text,
                attachments: attachments,
                agentID: route.summary.agentId
            )
        } catch {
            appModel.present(error)
        }
        let execution = route.summary.mode == "graph" ? nil : ChatExecutionTarget(environmentID: composerEnvironmentID, workdir: composerWorkdir)
        let configuration = changesEnvironment ? selectedAIProvider.map {
            DraftAIProviderConfiguration(id: $0.id, modelID: composerModelID, thoughtLevelID: composerThoughtLevelID)
        } : nil
        guard chat.enqueueDraft(text: text, attachments: attachments, executionTarget: execution,
                                providerConfiguration: configuration, reply: reply) != nil else { return }
        appModel.consumeImportedChatAttachments(submittedImports)
        appModel.beginOptimisticJobExecution(id: route.summary.id, fallback: route.summary)
        appModel.clearJobConversationDraft(jobID: draftScope)
        // 发送就是“我不看历史了”，恢复跟随并回到底部。
        followBottomRequests &+= 1
        draft = ""
        reply = nil
        pendingAttachments = []
    }

    private func restorePersistentDraft() {
        let jobID = route.summary.id
        guard restoredPersistentDraftJobID != jobID else { return }
        draftEnvironment = nil
        reply = nil
        pendingAttachments = []
        attachmentsByScope = [:]
        draft = appModel.jobConversationDraft(jobID: draftScope)
        restoredPersistentDraftJobID = jobID
    }

    private func loadSentMessageHistory() {
        do {
            sentMessageHistory = try appModel.sentMessageHistory()
        } catch {
            appModel.present(error)
        }
    }

    private func applyHistory(_ item: SentMessageHistoryItem) -> Bool {
        do {
            let attachments = try appModel.sentMessageHistoryAttachments(for: item)
            draft = item.composerContent
            pendingAttachments = attachments
            return true
        } catch {
            appModel.present(error)
            return false
        }
    }
}

private struct ManusChatPanel: View {
    @EnvironmentObject private var appModel: AppModel
    let jobID: String
    let sessionID: String
    let revision: UInt64
    @State private var snapshot: ManusSessionState?
    @State private var refresh: UInt64 = 0
    @State private var contentHeight: CGFloat = 60
    @State private var expanded = false
    @State private var failed = false

    var body: some View {
        let steps = snapshot?.plan ?? []
        VStack(spacing: 0) {
            if !steps.isEmpty || snapshot?.pending != nil || failed {
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        if failed {
                            Button("重试") { refresh &+= 1 }
                                .accessibilityIdentifier("manus-retry")
                        }
                        if !steps.isEmpty { plan(steps) }
                        if let card = snapshot?.pending {
                            ManusConfirmationCard(card: card) { decision in
                                defer { refresh &+= 1 }
                                try await appModel.apiClient().answerManus(
                                    jobID: jobID, sessionID: sessionID, decision: decision
                                )
                            }
                            .id(card.id)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(contentHeight, 280))
                .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                .padding(.horizontal, 12)
                .font(.chat(.control))
            }
        }
        .task(id: [revision, refresh]) {
            do {
                let result = try await appModel.apiClient().manusState(jobID: jobID, sessionID: sessionID)
                guard !Task.isCancelled else { return }
                failed = false
                snapshot = result
            } catch {
                guard !Task.isCancelled else { return }
                failed = true
                appModel.present(error)
            }
        }
    }

    private func plan(_ steps: [ManusSessionState.Step]) -> some View {
        let done = steps.filter { $0.status == "completed" }.count
        return DisclosureGroup(isExpanded: $expanded) {
            ForEach(steps.indices, id: \.self) { index in
                let step = steps[index]
                let current = step.status == "in_progress"
                Label {
                    Text(verbatim: step.content)
                } icon: {
                    Image(systemName: step.status == "completed" ? "checkmark.circle.fill" :
                            current ? "circle.inset.filled" : "circle")
                }
                .foregroundStyle(current ? SophiaTheme.accent : SophiaTheme.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("执行计划").font(.chat(.control, weight: .semibold))
                    Text(verbatim: "\(done)/\(steps.count)").monospacedDigit()
                    ProgressView(value: Double(done), total: Double(steps.count))
                }
                if !expanded, let current = steps.first(where: { $0.status == "in_progress" }) {
                    Text(verbatim: current.content).lineLimit(2).foregroundStyle(SophiaTheme.secondaryText)
                }
            }
        }
        .accessibilityIdentifier("manus-plan")
    }
}

private struct ManusConfirmationCard: View {
    @EnvironmentObject private var appModel: AppModel
    let card: ManusSessionState.Confirmation
    let respond: (ManusDecision) async throws -> Void
    @State private var selected = Set<Int>()
    @State private var freeText = ""
    @State private var busy = false

    private var title: LocalizedStringKey {
        switch card.kind {
        case "question": "Manus 需要你的回答"
        case "terminalExecute": "确认执行命令"
        case "apiHighCreditNotice": "确认高积分操作"
        default: "请在 Manus 中处理"
        }
    }

    private var answer: String {
        let choices = selected.sorted().compactMap { card.options?[$0] }
        return (choices + [freeText.trimmingCharacters(in: .whitespacesAndNewlines)])
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(title, systemImage: "checkmark.shield").font(.chat(.control, weight: .semibold))
            if let detail = card.description { Text(verbatim: detail).textSelection(.enabled) }
            if let command = card.command {
                Text(verbatim: [card.directory, command].compactMap { $0 }.joined(separator: "\n"))
                    .font(.chat(.control).monospaced())
                    .environment(\.layoutDirection, .leftToRight)
                    .textSelection(.enabled)
            }
            if card.kind == "apiHighCreditNotice" {
                Text("本次操作可能消耗较多积分。Manus 未提供预计积分数。").foregroundStyle(SophiaTheme.failed)
            }
            if appModel.isChatOnly || appModel.can("job.execute") {
                controls.disabled(busy)
            }
            if card.url.hasPrefix("https://manus.im/app/"), let url = URL(string: card.url) {
                Link("在 Manus 中打开", destination: url).accessibilityIdentifier("manus-open")
            }
        }
    }

    @ViewBuilder
    private var controls: some View {
        switch card.kind {
        case "question":
            let options = card.options ?? []
            let multiple = card.multiple == true
            ForEach(options.indices, id: \.self) { index in
                let checked = selected.contains(index)
                Button {
                    if !multiple { selected = [index] }
                    else if checked { selected.remove(index) }
                    else { selected.insert(index) }
                } label: {
                    Label {
                        Text(verbatim: options[index]).multilineTextAlignment(.leading)
                    } icon: {
                        Image(systemName: multiple ? (checked ? "checkmark.square.fill" : "square")
                                : (checked ? "circle.inset.filled" : "circle"))
                    }
                }
                .accessibilityIdentifier("manus-choice-\(index)")
                .accessibilityAddTraits(checked ? .isSelected : [])
            }
            TextField("输入或补充回答", text: $freeText, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(1...5)
                .accessibilityIdentifier("manus-answer-text")
            Button("提交回答") { submit("answer") }
                .buttonStyle(.borderedProminent)
                .disabled(answer.isEmpty)
                .accessibilityIdentifier("manus-answer")
        case "terminalExecute", "apiHighCreditNotice":
            if let command = card.command, !command.isEmpty {
                HStack {
                    Button("拒绝") { submit("reject") }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("manus-reject")
                    Button("仅允许本次") { submit("accept") }
                        .buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("manus-accept")
                }
            }
        default:
            Button("已处理，刷新") { submit("sync") }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("manus-sync")
        }
    }

    private func submit(_ action: String) {
        guard !busy else { return }
        busy = true
        let revision = appModel.connectionRevision
        let decision = ManusDecision(id: card.id, action: action, text: action == "answer" ? answer : nil)
        Task {
            guard revision == appModel.connectionRevision else { return }
            do {
                try await respond(decision)
            } catch {
                guard revision == appModel.connectionRevision else { return }
                busy = false
                appModel.present(error)
            }
        }
    }
}
