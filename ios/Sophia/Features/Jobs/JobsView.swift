import SwiftUI
import UIKit

struct JobsView: View {
    enum JobList: Hashable {
        case taskList
        case sessionFavorites
    }

    enum Destination: Hashable {
        case scheduledTasks
        case stats
        case settings
        case graphLaunch
        case job(ChatRoute, returningTo: JobList? = nil)
        case taskPush(TaskPushDestination)
    }

    struct HomeScope: Equatable {
        let account: AppModel.ConversationHomeAccount
        let agentID: String
    }

    fileprivate struct HomeChat {
        let route: ChatRoute
        var initialDetail: JobDetail?
        let viewModel: ChatViewModel
    }

    struct HomeSelection {
        let scope: HomeScope
        fileprivate let id = UUID()
        fileprivate var chat: HomeChat?
        fileprivate(set) var isCreating = false
        fileprivate var createIntent: CreateJobIntent?

        var jobID: String? { chat?.route.summary.id }
    }

    private struct HomeRestoreRequest: Equatable {
        let scope: HomeScope
        let connectionRevision: UInt64
        let attempt: UInt
    }

    private struct TimerJobRequest: Equatable {
        let id = UUID()
        let jobID: String
        let originPath: [Destination]
        let originTab: ScheduledTasksTab
        let connectionRevision: UInt64
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Binding var path: [Destination]
    @Binding var homeSelection: HomeSelection?
    @Binding var presentsTaskList: Bool
    @Binding var presentsSessionFavorites: Bool
    @Binding var returningDirectlyHome: Bool
    @Binding var homeAgentOverride: HomeScope?
    @Binding var homeRestoreAttempt: UInt
    let onOpenStatsAgent: (String) -> Void

    @State private var homeRestoreFailure: (request: HomeRestoreRequest, error: Error)?
    @State private var presentsConnectionStatus = false
    @State private var presentsProjectConventions = false
    @State private var directoryAgent: AgentSummary?
    @State private var terminalAgent: AgentSummary?
    @State private var scheduledTasksSelection = ScheduledTasksView.Selection()
    @State private var timerJobRequest: TimerJobRequest?

    // Scroll views can consume a left-edge drag when the system back button is hidden.
    // Only pop the page that received the gesture, in case navigation already changed.
    private func homeReturnGesture(from destination: Destination) -> some Gesture {
        DragGesture(minimumDistance: 16)
            .onEnded { drag in
                guard drag.startLocation.x <= 24,
                      drag.translation.width >= 72,
                      drag.translation.width > abs(drag.translation.height),
                      path.last == destination else { return }
                path.removeLast()
            }
    }

    var body: some View {
        NavigationStack(path: $path) {
            homePage
                .navigationDestination(for: Destination.self) { destination in
                    switch destination {
                    case .scheduledTasks:
                        ScheduledTasksView(
                            selection: $scheduledTasksSelection,
                            openingJobID: timerJobRequest?.jobID,
                            openJob: requestTimerJob
                        )
                    case .stats:
                        StatsView(onOpenAgent: onOpenStatsAgent)
                            .simultaneousGesture(homeReturnGesture(from: .stats))
                    case .settings:
                        SettingsView()
                    case .graphLaunch:
                        GraphWorkflowLaunchView { route in
                            guard path.last == .graphLaunch else { return }
                            path = [.job(route)]
                        }
                        .sophiaNavigationTitle("创建 Graph Workflow 任务")
                        .sophiaPlainNavigationBackButton()
                        .simultaneousGesture(homeReturnGesture(from: .graphLaunch))
                    case .job(let route, _):
                        if route.summary.mode == "graph", route.targetSessionID == nil {
                            GraphRunView(summary: route.summary, highlightOnOpen: route.homeSessionFocus != nil)
                        } else {
                            JobChatView(route: route)
                        }
                    case .taskPush(let destination):
                        TaskPushJobView(destination: destination)
                            .id(destination.id)
                    }
                }
        }
        .toolbarBackground(SophiaTheme.canvas, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .sophiaSheet(isPresented: $presentsConnectionStatus) {
            DashboardConnectionView()
                .environmentObject(model)
        }
        .onChange(of: model.taskPushDestination?.id) { _, destinationID in
            guard destinationID != nil else { return }
            presentsConnectionStatus = false
        }
        .task(id: timerJobRequest) {
            if let request = timerJobRequest { await openTimerJob(request) }
        }
        .onChange(of: scheduledTasksSelection.tab) { _, _ in
            timerJobRequest = nil
        }
        .onChange(of: path) { previous, current in
            timerJobRequest = nil
            let shouldRestoreJobList = !returningDirectlyHome && current.isEmpty
            returningDirectlyHome = false
            guard previous.count > current.count else { return }
            switch previous.first {
            case .taskPush(let destination):
                model.dismissTaskPushDestination(destination)
            case .job(_, returningTo: .taskList) where shouldRestoreJobList:
                presentsTaskList = true
            case .job(_, returningTo: .sessionFavorites) where shouldRestoreJobList:
                presentsSessionFavorites = true
            default:
                break
            }
            Task { await model.reloadJobs() }
        }
    }

    private var homePage: some View {
        let request = homeRestoreRequest
        return homeContent
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if activeHomeSelection == nil, homeAgentOverride != nil, let agent = homeAgent {
                    ChatComposerCard {
                        ChatComposerAgentFooter(
                            agentID: agent.id,
                            name: agent.displayName,
                            workdir: agent.workdir,
                            avatarUrl: agent.avatarUrl,
                            color: agent.color,
                            dismissKeyboard: sophiaDismissKeyboard
                        )
                    }
                    .chatComposerDock()
                }
            }
            .ignoresSafeArea(.container, edges: .bottom)
            .background(SophiaTheme.canvas)
            .toolbar {
                if !showsGroupChatHome {
                    ToolbarItem(placement: .topBarLeading) {
                        connectionStatusButton
                    }
                    .sharedBackgroundVisibility(.hidden)
                    ToolbarItem(placement: .topBarTrailing) {
                        toolbarButton("新建对话", icon: "plus", identifier: "new-conversation-button") {
                            guard let scope = homeScope else { return }
                            sophiaDismissKeyboard()
                            homeSelection = HomeSelection(scope: scope)
                        }
                        .disabled(homeScope == nil || activeHomeSelection?.isCreating == true)
                    }
                    .sharedBackgroundVisibility(.hidden)
                    ToolbarItem(placement: .topBarTrailing) {
                        toolbarButton("设置", icon: "gearshape", identifier: "home-settings-button", action: openSettings)
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
            .sophiaSheet(item: $directoryAgent) { agent in
                AgentDirectoryBrowserView(
                    agentTitle: agent.displayName,
                    agentRoot: agent.workdir, environmentID: agent.environmentId
                )
            }
            .sophiaSheet(item: $terminalAgent) { agent in
                TerminalView(target: .agent(id: agent.id, environmentID: agent.environmentId ?? "local"))
            }
            .sophiaSheet(isPresented: $presentsProjectConventions) {
                ProjectConventionsEditorView()
            }
            .onChange(of: model.currentConnectionGeneration) { _, _ in
                presentsProjectConventions = false
            }
            .onChange(of: model.can("file.read")) { _, canRead in
                if !canRead { presentsProjectConventions = false }
            }
            .onChange(of: activeHomeSelection?.id) { _, _ in
                directoryAgent = nil
                terminalAgent = nil
            }
            .task(id: request) {
                guard let request else { return }
                await restoreHomeConversation(request)
            }
            .task(id: favoritesRefreshRevision) {
                guard favoritesRefreshRevision != nil else { return }
                await model.refreshSessionFavorites()
            }
    }

    private var favoritesRefreshRevision: UInt64? {
        guard path.isEmpty, !presentsSessionFavorites, scenePhase == .active, model.connectionState.isConnected else { return nil }
        return model.connectionRevision
    }

    private func openSettings() {
        sophiaDismissKeyboard()
        path.append(.settings)
    }

    @ViewBuilder
    private var homeContent: some View {
        if showsGroupChatHome {
            GroupChatHomeView(
                isVisible: path.isEmpty,
                onOpen: { route in
                    guard path.isEmpty else { return }
                    sophiaDismissKeyboard()
                    path.append(.job(route))
                },
                onOpenSettings: openSettings,
                homeActions: groupChatHomeActions
            )
            .id(model.groupChatScope)
        } else if let selection = activeHomeSelection, let chat = selection.chat {
            JobChatView(
                route: chat.route,
                initialDetail: chat.initialDetail,
                chat: chat.viewModel,
                isHomeConversation: true,
                onJobUnavailable: { error in
                    forgetHomeChat(jobID: chat.route.summary.id, in: selection.scope)
                    model.present(error)
                },
                homeActions: { homeActions }
            )
            .id(selection.id)
            .onAppear {
                if homeSelection?.id == selection.id {
                    homeSelection?.chat?.initialDetail = nil
                }
            }
        } else {
            VStack(spacing: 0) {
                HomeActionBar {
                    homeActions
                }
                homeWithoutConversation
            }
            .sophiaNavigationTitle(homeAgent.map { Text(verbatim: $0.displayName) } ?? Text("对话"),
                                    accessibilityIdentifier: "home-agent-title")
        }
    }

    @ViewBuilder
    private var homeWithoutConversation: some View {
        if let selection = activeHomeSelection {
            NewConversationView(
                agentID: selection.scope.agentID,
                creating: homeSelectionBinding(for: selection, at: \.isCreating),
                createIntent: homeSelectionBinding(for: selection, at: \.createIntent),
                onCreated: { route in
                    guard homeSelection?.id == selection.id,
                          model.conversationHomeAccount == selection.scope.account else { return }
                    homeSelection = Self.homeChatSelection(route, in: selection.scope, model: model)
                }
            )
            .id(selection.id)
        } else if let failure = homeRestoreFailure, failure.request == homeRestoreRequest {
            ContentUnavailableView {
                Label("无法打开对话", systemImage: "bubble.left")
            } actions: {
                Button("重试") { homeRestoreAttempt &+= 1 }
                    .accessibilityIdentifier("home-conversation-retry")
                Button("详情") { model.present(failure.error) }
                    .accessibilityIdentifier("home-conversation-error")
            }
        } else if homeAgent == nil, model.connectionState.isConnected, !model.isRefreshing {
            ContentUnavailableView("暂无Agent", systemImage: "square.stack.3d.up")
        } else {
            SophiaChatSkeleton(title: model.connectionState.isConnected ? "正在加载消息…" : "正在连接")
        }
    }

    private func homeSelectionBinding<Value>(for selection: HomeSelection, at keyPath: WritableKeyPath<HomeSelection, Value>) -> Binding<Value> {
        Binding {
            guard let homeSelection, homeSelection.id == selection.id else { return selection[keyPath: keyPath] }
            return homeSelection[keyPath: keyPath]
        } set: { value in
            guard homeSelection?.id == selection.id else { return }
            homeSelection?[keyPath: keyPath] = value
        }
    }

    private var homeAgent: AgentSummary? {
        let account = model.conversationHomeAccount
        let preferred = homeAgentOverride?.account == account ? homeAgentOverride?.agentID : nil
        let candidates = [preferred, model.lastConversationHomeAgentID, model.selectedAgentID, model.lastSentMessageAgentID]
        for id in candidates.compactMap({ $0 }) {
            if let agent = model.agents.first(where: { $0.id == id }) { return agent }
        }
        return model.mainAgent
    }

    private var homeScope: HomeScope? {
        guard let account = model.conversationHomeAccount, let agentID = homeAgent?.id else { return nil }
        return HomeScope(account: account, agentID: agentID)
    }

    private var activeHomeSelection: HomeSelection? {
        guard let homeSelection, homeSelection.scope == homeScope else { return nil }
        return homeSelection
    }

    private var showsGroupChatHome: Bool {
        activeHomeSelection == nil && homeAgentOverride == nil
    }

    private var homeRestoreRequest: HomeRestoreRequest? {
        guard homeAgentOverride != nil, path.isEmpty, scenePhase == .active, model.connectionState.isConnected,
              let scope = homeScope else { return nil }
        return HomeRestoreRequest(scope: scope, connectionRevision: model.connectionRevision, attempt: homeRestoreAttempt)
    }

    private func restoreHomeConversation(_ request: HomeRestoreRequest) async {
        guard request == homeRestoreRequest, activeHomeSelection == nil else { return }
        homeRestoreFailure = nil
        let scope = request.scope
        model.rememberConversationHomeAgent(scope.agentID)
        guard model.can("job.read") else {
            homeSelection = HomeSelection(scope: scope)
            return
        }

        func isCurrentRequest() -> Bool {
            !Task.isCancelled && request == homeRestoreRequest && activeHomeSelection == nil
        }
        func matchesConversation(_ detail: JobDetail, jobID: String) -> Bool {
            detail.id == jobID && detail.agentId == scope.agentID
                && detail.mode == "interactive" && detail.scheduleId?.isEmpty != false
        }

        let rememberedID = model.lastConversationHomeJobID(in: scope.agentID)
        do {
            if let rememberedID {
                do {
                    let detail = try await model.jobDetail(id: rememberedID)
                    guard isCurrentRequest() else { return }
                    if matchesConversation(detail, jobID: rememberedID) {
                        let summary = model.jobSummary(id: rememberedID) ?? detail.summary
                        homeSelection = Self.homeChatSelection(Self.chatRoute(for: summary), in: scope, model: model, initialDetail: detail)
                        return
                    }
                } catch let error as APIError where error.httpStatusCode == 404 {
                    guard isCurrentRequest() else { return }
                    model.present(error)
                }
                model.forgetConversationHomeJob(rememberedID, in: scope.agentID)
            }

            let latest = try await model.latestConversationJob(in: scope.agentID, excluding: rememberedID)
            guard isCurrentRequest() else { return }
            guard let latest else {
                homeSelection = HomeSelection(scope: scope)
                return
            }
            let detail = try await model.jobDetail(id: latest.id)
            guard isCurrentRequest() else { return }
            if matchesConversation(detail, jobID: latest.id), detail.sessionIds?.isEmpty == false {
                homeSelection = Self.homeChatSelection(Self.chatRoute(for: latest), in: scope, model: model, initialDetail: detail)
            } else {
                homeSelection = HomeSelection(scope: scope)
            }
        } catch {
            guard isCurrentRequest() else { return }
            homeRestoreFailure = (request, error)
        }
    }

    static func homeChatSelection(
        _ route: ChatRoute,
        in scope: HomeScope,
        model: AppModel,
        initialDetail: JobDetail? = nil
    ) -> HomeSelection {
        if route.summary.scheduleId?.isEmpty != false {
            model.rememberConversationHomeJob(route.summary.id, in: scope.agentID)
        }
        let chat = HomeChat(route: route, initialDetail: initialDetail, viewModel: ChatViewModel())
        return HomeSelection(scope: scope, chat: chat)
    }

    private func forgetHomeChat(jobID: String, in scope: HomeScope) {
        guard scope.account == model.conversationHomeAccount else { return }
        model.forgetConversationHomeJob(jobID, in: scope.agentID)
        guard scope == homeScope, activeHomeSelection?.chat?.route.summary.id == jobID else { return }
        homeSelection = nil
        homeRestoreAttempt &+= 1
    }

    static func chatRoute(for job: JobSummary) -> ChatRoute {
        ChatRoute(
            summary: job,
            aiProviderType: job.aiProviderId,
            modelID: job.modelId,
            thoughtLevelID: job.acpThoughtLevel
        )
    }

    private var connectionStatusButton: some View {
        DashboardConnectionButton(status: DashboardConnectionStatus(state: model.connectionState, isRefreshing: model.isRefreshing)) {
            sophiaDismissKeyboard()
            presentsConnectionStatus = true
        }
    }

    @ViewBuilder
    private func groupChatHomeActions(_ placement: GroupChatHomeActionPlacement) -> some View {
        switch placement {
        case .shortcuts:
            homeActions
        case .pages:
            workflowAction
            scheduledTasksAction
            statsAction
        case .taskList:
            if model.can("job.read") {
                TaskListToolbarButton { presentsTaskList = true }
            }
        case .projectConventions:
            projectConventionsAction
        case .favorites:
            favoritesAction
        case .connectionStatus:
            connectionStatusButton
        }
    }

    @ViewBuilder
    private var homeActions: some View {
        Group {
            TaskListToolbarButton { presentsTaskList = true }
            favoritesAction
            workflowAction
        }
        .disabled(activeHomeSelection?.isCreating == true)

        if activeHomeSelection != nil || homeAgentOverride != nil {
            toolbarButton("群聊", icon: "bubble.left.and.bubble.right", identifier: "group-chat-home-button", caption: "群聊") {
                sophiaDismissKeyboard()
                homeAgentOverride = nil
                homeSelection = nil
            }
            .disabled(activeHomeSelection?.isCreating == true)
        }

        if let selection = activeHomeSelection, selection.chat == nil, let agent = homeAgent {
            Group {
                if model.can("file.read") {
                    toolbarButton("查看目录", icon: "folder", identifier: "new-task-agent-files", caption: "文件") {
                        sophiaDismissKeyboard()
                        directoryAgent = agent
                    }
                }

                if model.can("terminal.open") {
                    toolbarButton("打开终端", icon: "terminal", identifier: "new-task-terminal", caption: "终端") {
                        sophiaDismissKeyboard()
                        terminalAgent = agent
                    }
                }
            }
            .disabled(selection.isCreating)
        }

        projectConventionsAction
        scheduledTasksAction
        statsAction
    }

    @ViewBuilder
    private var favoritesAction: some View {
        if model.can("job.read") {
            toolbarButton("收藏的会话", icon: "star", identifier: "session-favorites-button", caption: "收藏") {
                sophiaDismissKeyboard()
                presentsSessionFavorites = true
            }
        }
    }

    private var workflowAction: some View {
        toolbarButton("创建 Graph Workflow 任务", icon: "point.3.connected.trianglepath.dotted", identifier: "new-graph-workflow-button", caption: "工作流") {
            sophiaDismissKeyboard()
            path.append(.graphLaunch)
        }
    }

    @ViewBuilder
    private var projectConventionsAction: some View {
        if model.can("file.read") {
            toolbarButton("项目约定", icon: "doc.text", identifier: "home-project-conventions", caption: "约定") {
                sophiaDismissKeyboard()
                presentsProjectConventions = true
            }
        }
    }

    private var scheduledTasksAction: some View {
        toolbarButton("定时任务", icon: "calendar.badge.clock", identifier: "home-scheduled-tasks-button", caption: "定时") {
            sophiaDismissKeyboard()
            scheduledTasksSelection = ScheduledTasksView.Selection()
            path.append(.scheduledTasks)
        }
    }

    private var statsAction: some View {
        toolbarButton("使用统计", icon: "chart.xyaxis.line", identifier: "home-stats-button", caption: "统计") {
            sophiaDismissKeyboard()
            path.append(.stats)
        }
    }

    private func requestTimerJob(_ jobID: String) {
        guard timerJobRequest == nil else { return }
        timerJobRequest = TimerJobRequest(
            jobID: jobID,
            originPath: path,
            originTab: scheduledTasksSelection.tab,
            connectionRevision: model.connectionRevision
        )
    }

    private func openTimerJob(_ request: TimerJobRequest) async {
        defer {
            if timerJobRequest == request { timerJobRequest = nil }
        }
        func isCurrent() -> Bool {
            !Task.isCancelled && timerJobRequest == request && path == request.originPath
                && scheduledTasksSelection.tab == request.originTab && model.connectionRevision == request.connectionRevision
        }

        do {
            let summary: JobSummary
            if let cached = model.jobSummary(id: request.jobID) {
                summary = cached
            } else {
                summary = try await model.jobDetail(id: request.jobID).summary
            }
            guard isCurrent() else { return }
            path.append(.job(Self.chatRoute(for: summary)))
        } catch {
            guard isCurrent() else { return }
            model.present(error as? APIError ?? APIError(summary: "最近执行 Job 加载失败", detail: String(describing: error)))
        }
    }
}

struct SessionFavoritesSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var scenePhase
    @State private var opening: SessionFavorite?
    @Binding var topFavoriteID: String?
    let onOpen: (ChatRoute) -> Void

    private var refreshRevision: UInt64? {
        guard scenePhase == .active, model.connectionState.isConnected else { return nil }
        return model.connectionRevision
    }

    var body: some View {
        NavigationStack {
            favoritesPage
        }
        .sophiaResizableSheetStyle()
        .sophiaSheet(item: $model.presentedError) { error in
            ErrorDetailView(error: error)
        }
    }

    private var favoritesPage: some View {
        let state = model.sessionFavorites
        return VStack(spacing: 0) {
            summaryBar(state)

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let error = state.loadError {
                        SophiaErrorRow(title: "无法加载收藏的会话", identifier: "session-favorites-error") {
                            model.present(error)
                        }
                    }
                    if let items = state.items, !items.isEmpty {
                        LazyVStack(spacing: 0) {
                            ForEach(items) { favorite in
                                VStack(spacing: 0) {
                                    favoriteRow(favorite)
                                    if favorite.id != items.last?.id {
                                        Rectangle()
                                            .fill(SophiaTheme.divider)
                                            .frame(height: 1)
                                            .padding(.horizontal, 14)
                                    }
                                }
                            }
                        }
                        .scrollTargetLayout()
                        .sophiaRecordListStyle(cornerRadius: 18)
                    } else if state.loadError == nil {
                        if state.items == nil {
                            ProgressView("正在加载收藏…")
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 28)
                        } else {
                            ContentUnavailableView("暂无收藏的会话", systemImage: "star")
                        }
                    }
                    if state.items != nil {
                        Text("收藏的会话与当前账号同步。")
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .padding(.horizontal, 6)
                            .padding(.top, 10)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }
            .accessibilityIdentifier("session-favorites-list")
            .scrollPosition(id: $topFavoriteID, anchor: .top)
            .refreshable { await model.refreshSessionFavorites() }
        }
        .sophiaSheetRoot(Text("收藏的会话")) { dismiss() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                toolbarButton("关闭", icon: "xmark", identifier: "session-favorites-close",
                              iconColor: SophiaTheme.secondaryText) { dismiss() }
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .task(id: refreshRevision) {
            guard refreshRevision != nil else { return }
            await model.refreshSessionFavorites()
        }
        .task(id: opening) {
            if let favorite = opening { await openConversation(favorite) }
        }
    }

    private func summaryBar(_ state: AppModel.SessionFavoritesState) -> some View {
        let failed = state.loadError != nil
        return HStack(spacing: 8) {
            if let count = state.items?.count {
                Text(verbatim: String(format: "%lld 个会话".localized(in: locale), locale: locale, Int64(count)))
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            Spacer(minLength: 0)
            SophiaRefreshButton(title: failed ? "重试" : "刷新", systemImage: "arrow.triangle.2.circlepath",
                                isLoading: state.isRefreshing, showsTitle: failed, showsBackground: false) {
                Task { await model.refreshSessionFavorites() }
            }
            .disabled(state.isSaving || !model.connectionState.isConnected)
            .accessibilityIdentifier(failed ? "session-favorites-retry" : "session-favorites-refresh")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
    }

    private func favoriteRow(_ favorite: SessionFavorite) -> some View {
        let title = favorite.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let metadata = favoriteMetadata(favorite)
        return HStack(spacing: 0) {
            Button {
                opening = favorite
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "bubble.left")
                        .font(.sophia(.headline))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .frame(minWidth: 22)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: title.isEmpty ? "未命名会话".localized(in: locale) : title)
                            .font(.sophia(.regular))
                            .foregroundStyle(SophiaTheme.primaryText)
                        if !metadata.isEmpty {
                            Text(verbatim: metadata)
                                .font(.sophia(.detail))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    if opening?.id == favorite.id {
                        ProgressView().controlSize(.small).accessibilityHidden(true)
                    }
                }
                .padding(.leading, 16)
                .padding(.vertical, 12)
                .frame(minHeight: 68)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(opening != nil)
            .accessibilityIdentifier("session-favorite-item-\(favorite.jobId)-\(favorite.sessionId)")

            Button {
                Task { await model.setSessionFavorite(favorite, saved: false) }
            } label: {
                Image(systemName: "star")
                    .font(.sophia(.headline))
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(model.sessionFavorites.isSaving || !model.connectionState.isConnected)
            .accessibilityLabel("取消收藏")
            .accessibilityIdentifier("session-favorite-remove-\(favorite.jobId)-\(favorite.sessionId)")
        }
        .padding(.trailing, 2)
    }

    private func favoriteMetadata(_ favorite: SessionFavorite) -> String {
        let agent = favorite.agentName.trimmingCharacters(in: .whitespacesAndNewlines)
        let updatedAt = favorite.updatedAt ?? model.jobSummary(id: favorite.jobId)?.updatedAt
        guard let updatedAt, updatedAt > 0 else { return agent }
        let date = updatedAt.sophiaDate
        let calendar = Calendar.autoupdatingCurrent
        let time = date.formatted(.dateTime.hour().minute().locale(locale))
        let timestamp: String
        if calendar.isDateInToday(date) {
            timestamp = String(format: "今天 %@".localized(in: locale), time)
        } else if calendar.isDateInYesterday(date) {
            timestamp = String(format: "昨天 %@".localized(in: locale), time)
        } else {
            timestamp = date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
        }
        return agent.isEmpty ? timestamp : "\(agent) · \(timestamp)"
    }

    private func openConversation(_ favorite: SessionFavorite) async {
        let connection = model.currentConnectionGeneration
        defer {
            if opening == favorite { opening = nil }
        }
        do {
            let detail = try await model.jobDetail(id: favorite.jobId)
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            var route = JobsView.chatRoute(for: detail.summary)
            route.prefetchedDetail = ChatRoute.PrefetchedDetail(detail: detail)
            if detail.mode == "graph" { route.targetSessionID = favorite.sessionId }
            onOpen(route)
        } catch {
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            model.present(error)
            await model.refreshSessionFavorites()
        }
    }
}

struct TaskListToolbarButton: View {
    let action: () -> Void

    var body: some View {
        toolbarButton("任务列表", icon: "list.bullet", identifier: "task-list-button", caption: "任务") {
            sophiaDismissKeyboard()
            action()
        }
    }
}

struct TaskListSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Binding var showsOnlyActiveJobs: Bool
    let onSelectJob: (JobSummary) -> Void
    let onJobDeleted: (JobSummary) -> Void

    @State private var actionPresentation: JobActionPresentation?
    @State private var presentsListAgentSelector = false
    @State private var referenceDate = Date()

    var body: some View {
        NavigationStack {
            taskListPage
        }
        .sophiaResizableSheetStyle()
        .sophiaSheet(item: $model.presentedError) { error in
            ErrorDetailView(error: error)
        }
        .sophiaSheet(isPresented: $presentsListAgentSelector) {
            AgentLaunchPicker(
                agents: model.agents,
                selectedAgentID: model.selectedAgentID,
                includesAllOption: true,
                accessibilityIdentifierPrefix: "agent-filter-",
                onSelect: { agentID in
                    Task { await model.selectAgent(agentID) }
                }
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(item: $actionPresentation) { presentation in
            let job = presentation.job
            JobActionsSheet(
                job: job,
                initialContent: presentation.initialContent,
                onTogglePinned: {
                    actionPresentation = nil
                    togglePinned(job)
                },
                onRename: { title in
                    actionPresentation = nil
                    Task {
                        do {
                            try await model.renameJob(id: job.id, title: title)
                        } catch { model.present(error) }
                    }
                },
                onDelete: {
                    actionPresentation = nil
                    let generation = model.currentConnectionGeneration
                    Task {
                        do {
                            try await model.deleteJob(id: job.id)
                            guard generation == model.currentConnectionGeneration else { return }
                            onJobDeleted(job)
                        } catch {
                            if generation == model.currentConnectionGeneration { model.present(error) }
                        }
                    }
                }
            )
            .presentationDetents([.medium])
            .sophiaSheetStyle()
        }
    }

    private var taskListPage: some View {
        let activeJobs = model.activeJobs
        let jobs = showsOnlyActiveJobs ? activeJobs : model.jobs
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                activeJobsFilter(count: activeJobs.count)
                if jobs.isEmpty {
                    emptyJobList
                } else {
                    jobRecords(jobs)
                }
            }
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .accessibilityIdentifier("task-list-scroll")
        .sophiaSheetRoot(Text("任务列表")) { dismiss() }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                listAgentSelector
            }
            .sharedBackgroundVisibility(.hidden)

            ToolbarItem(placement: .topBarTrailing) {
                toolbarButton(
                    model.hideScheduledJobs ? "显示定时任务" : "隐藏定时任务",
                    icon: model.hideScheduledJobs ? "eye" : "eye.slash",
                    identifier: "hide-scheduled-jobs-toggle"
                ) {
                    Task { await model.setHideScheduledJobs(!model.hideScheduledJobs) }
                }
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .refreshable { await model.refreshDashboard() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
            referenceDate = .now
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in
            referenceDate = .now
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { referenceDate = .now }
        }
        .task(id: model.connectionState.isConnected) {
            guard model.connectionState.isConnected else { return }
            await model.refreshAIProviderCatalog()
        }
    }

    @ViewBuilder
    private var emptyJobList: some View {
        if model.isRefreshing {
            HStack { Spacer(); ProgressView(); Spacer() }
                .padding(.top, 80)
        } else {
            ContentUnavailableView {
                Label(
                    LocalizedStringKey(showsOnlyActiveJobs ? "暂无进行中的 Job" : "暂无 Job"),
                    systemImage: showsOnlyActiveJobs ? "line.3.horizontal.decrease.circle" : "waveform.path"
                )
            } description: {
                Text((showsOnlyActiveJobs
                    ? "当前没有进行中的任务。"
                    : model.selectedAgent == nil
                        ? "当前筛选下还没有任务。"
                        : "这个Agent在当前筛选下还没有任务。").localizedForApp)
            } actions: {
                if showsOnlyActiveJobs {
                    Button("查看全部任务") {
                        withAnimation(.snappy(duration: 0.24)) {
                            showsOnlyActiveJobs = false
                        }
                    }
                } else {
                    if model.selectedAgent != nil {
                        Button("查看全部Agent") {
                            Task { await model.selectAgent(nil) }
                        }
                    }
                    if model.hideScheduledJobs {
                        Button("显示定时任务") {
                            Task { await model.setHideScheduledJobs(false) }
                        }
                    }
                }
            }
            // The enclosing LazyVStack is leading-aligned, so without this the empty state hugs the
            // left edge instead of centering the way `ContentUnavailableView` is meant to.
            .frame(maxWidth: .infinity)
            .padding(.top, 54)
        }
    }

    @ViewBuilder
    private func jobRecords(_ jobs: [JobSummary]) -> some View {
        let agentsByID = Dictionary(model.agents.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let firstJobID = jobs.first?.id
        let lastJobID = jobs.last?.id
        // The server cursor applies to the full list, before the local active-only filter.
        let showsLoadMore = model.hasMoreJobs && !showsOnlyActiveJobs
        let showsLoadingFooter = model.isLoadingMore && !showsOnlyActiveJobs
        ForEach(jobs) { job in
            let isLastJob = job.id == lastJobID
            jobRow(job, agent: job.agentId.flatMap { agentsByID[$0] })
                .modifier(TaskListRecordSurface(isFirst: job.id == firstJobID, isLast: isLastJob && !showsLoadingFooter))
                .padding(.horizontal, 16)
                .onAppear {
                    guard isLastJob, showsLoadMore else { return }
                    Task { await model.loadMoreJobs() }
                }
        }
        if showsLoadingFooter {
            ProgressView()
                .frame(maxWidth: .infinity, minHeight: 60)
                .modifier(TaskListRecordSurface(isFirst: false, isLast: true))
                .padding(.horizontal, 16)
                .accessibilityLabel("加载更多")
        }
    }

    private func jobRow(_ job: JobSummary, agent: AgentSummary?) -> some View {
        HStack(spacing: 0) {
            Button {
                onSelectJob(job)
            } label: {
                JobRowLabel(
                    job: job,
                    agent: agent,
                    displayedStatus: model.displayedStatus(for: job),
                    statusLabel: model.displayedStatusLabel(for: job),
                    aiProviders: model.aiProviderCatalogSnapshot,
                    referenceDate: referenceDate
                )
                .equatable()
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("job-\(job.id)")

            Button {
                presentActions(for: job)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(job.displayTitle) 的任务操作")
            .accessibilityIdentifier("job-more-\(job.id)")
        }
        .padding(.trailing, 4)
        .accessibilityAction(named: (job.pinnedAt ?? 0) > 0 ? "取消置顶" : "置顶") {
            togglePinned(job)
        }
        .accessibilityAction(named: "重命名") {
            presentActions(for: job, initialContent: .rename)
        }
        .accessibilityAction(named: "删除任务") {
            presentActions(for: job, initialContent: .deleteConfirmation)
        }
        .background {
            // Completed workflows already have the same status in the Job list response.
            if job.mode == "graph", job.graphStatus == nil, job.status != "completed", model.connectionState.isConnected {
                Color.clear.task(id: GraphStatusRefreshKey(
                    jobUpdatedAt: job.updatedAt,
                    connectionRevision: model.connectionRevision
                )) {
                    await model.refreshGraphStatusIfNeeded(for: job)
                }
            }
        }
    }

    private var listAgentSelector: some View {
        Button {
            presentsListAgentSelector = true
        } label: {
            HStack(spacing: 6) {
                Text(selectedAgentTitle)
                    .font(.sophia(.regular, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            .frame(minWidth: 44, maxWidth: 120, minHeight: 44, alignment: .leading)
            .fixedSize(horizontal: true, vertical: false)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Agent，当前为\(selectedAgentTitle)")
        .accessibilityHint("点按选择其他Agent")
        .accessibilityIdentifier("agent-selector")
    }

    @ViewBuilder
    private func activeJobsFilter(count: Int) -> some View {
        if count > 0 || showsOnlyActiveJobs {
            Button {
                withAnimation(.snappy(duration: 0.24)) {
                    showsOnlyActiveJobs.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    RunningBreathDot(color: SophiaTheme.chartBlue)
                    Text("\(count) 个进行中")
                    if showsOnlyActiveJobs {
                        Image(systemName: "checkmark")
                            .font(.sophia(.compact, weight: .bold))
                    }
                }
                .font(.sophia(.detail, weight: .medium))
                .foregroundStyle(showsOnlyActiveJobs ? SophiaTheme.chartBlue : SophiaTheme.secondaryText)
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .background(
                    showsOnlyActiveJobs ? SophiaTheme.chartBlue.opacity(0.1) : Color.clear,
                    in: Capsule()
                )
                .contentShape(Capsule())
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44)
            .accessibilityLabel(Text("\(count) 个进行中"))
            .accessibilityValue(Text((showsOnlyActiveJobs ? "筛选已开启" : "筛选未开启").localizedForApp))
            .accessibilityHint(Text((showsOnlyActiveJobs ? "点按查看全部任务" : "点按只看进行中的任务").localizedForApp))
            .accessibilityAddTraits(showsOnlyActiveJobs ? .isSelected : [])
            .accessibilityIdentifier("active-jobs-filter")
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.horizontal, 16)
        }
    }

    private var selectedAgentTitle: String {
        model.selectedAgent?.displayName ?? "ALL"
    }

    private func togglePinned(_ job: JobSummary) {
        Task {
            do {
                try await model.setJobPinned(id: job.id, pinned: (job.pinnedAt ?? 0) == 0)
            } catch { model.present(error) }
        }
    }

    private func presentActions(
        for job: JobSummary,
        initialContent: JobActionSheetContent = .actions
    ) {
        actionPresentation = JobActionPresentation(job: job, initialContent: initialContent)
    }
}

private struct TaskListRecordSurface: ViewModifier {
    let isFirst: Bool
    let isLast: Bool

    func body(content: Content) -> some View {
        let topRadius: CGFloat = isFirst ? 14 : 0
        let bottomRadius: CGFloat = isLast ? 14 : 0
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: topRadius,
            bottomLeadingRadius: bottomRadius,
            bottomTrailingRadius: bottomRadius,
            topTrailingRadius: topRadius
        )
        content
            .padding(.bottom, isLast ? 0 : 1)
            .background(SophiaTheme.surface, in: shape)
            .overlay {
                // Each shared edge is drawn by the previous row's bottom border.
                shape.strokeBorder(SophiaTheme.divider)
                    .padding(.top, isFirst ? 0 : -1)
                    .clipped()
                    .allowsHitTesting(false)
            }
    }
}

private struct TaskPushJobView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    let destination: TaskPushDestination

    @State private var job: (route: ChatRoute, detail: JobDetail)?
    @State private var loadError: Error?
    @State private var retryCount = 0

    private struct LoadRequest: Equatable {
        let connectionRevision: UInt64
        let retryCount: Int
    }

    var body: some View {
        let request = scenePhase == .active && model.phase == .connected
            ? LoadRequest(connectionRevision: model.connectionRevision, retryCount: retryCount)
            : nil
        Group {
            if let job, model.isTaskPushAccountCurrent(destination) {
                if job.route.summary.mode == "graph", job.route.targetSessionID == nil {
                    GraphRunView(summary: job.route.summary)
                } else {
                    JobChatView(route: job.route, initialDetail: job.detail)
                }
            } else {
                connectionStatus
                    .sophiaNavigationTitle(model.cachedTaskPushJobTitle(destination) ?? "Job 详情".localizedForApp)
                    .sophiaPlainNavigationBackButton()
            }
        }
        .task(id: request) {
            guard request != nil, job == nil || !model.isTaskPushAccountCurrent(destination) else { return }
            loadError = nil
            do {
                job = try await model.loadTaskPushJob(destination)
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                loadError = error
            }
        }
    }

    private var connectionStatus: some View {
        Group {
            if loadError != nil || model.phase == .disconnected {
                let error = loadError ?? model.lastSyncFailureMessage.map { APIError(summary: "连接中断", detail: $0) }
                VStack(spacing: 12) {
                    Label(
                        ((error as? APIError)?.summary ?? (model.phase == .disconnected ? "连接中断" : "操作失败")).localizedForApp,
                        systemImage: "exclamationmark.circle"
                    )
                    .font(.sophia(.control, weight: .semibold))
                    if let error {
                        Button("查看错误详情") { model.present(error) }
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("task-push-job-error")
                    }
                    Button("重试") {
                        if model.phase == .connected {
                            retryCount &+= 1
                        } else {
                            Task { await model.prepareTaskPushConnection(destination) }
                        }
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("task-push-job-retry")
                }
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                SophiaChatSkeleton(title: model.phase == .connected ? "正在加载 Job 详情…" : "正在重新连接")
                    .accessibilityIdentifier("task-push-job-loading")
            }
        }
        .background(SophiaTheme.canvas)
    }
}

private struct GraphStatusRefreshKey: Equatable {
    let jobUpdatedAt: Int64
    let connectionRevision: UInt64
}

private struct JobActionPresentation: Identifiable {
    let job: JobSummary
    let initialContent: JobActionSheetContent

    var id: String {
        "\(job.id)-\(initialContent.id)"
    }
}

private enum JobActionSheetContent: Equatable {
    case actions
    case rename
    case deleteConfirmation

    var id: String {
        switch self {
        case .actions: "actions"
        case .rename: "rename"
        case .deleteConfirmation: "delete"
        }
    }
}

private struct JobActionsSheet: View {
    @FocusState private var renameFieldFocused: Bool

    let job: JobSummary
    let onTogglePinned: () -> Void
    let onRename: (String) -> Void
    let onDelete: () -> Void

    @State private var content: JobActionSheetContent
    @State private var renameDraft: String

    init(
        job: JobSummary,
        initialContent: JobActionSheetContent = .actions,
        onTogglePinned: @escaping () -> Void,
        onRename: @escaping (String) -> Void,
        onDelete: @escaping () -> Void
    ) {
        self.job = job
        self.onTogglePinned = onTogglePinned
        self.onRename = onRename
        self.onDelete = onDelete
        _content = State(initialValue: initialContent)
        _renameDraft = State(initialValue: job.displayTitle)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Group {
                    switch content {
                    case .actions:
                        actions
                    case .rename:
                        renameForm
                    case .deleteConfirmation:
                        deleteConfirmation
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .background(SophiaTheme.canvas)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(job.displayTitle)
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
        .animation(.snappy(duration: 0.28), value: content)
    }

    private var actions: some View {
        VStack(spacing: 12) {
            VStack(spacing: 0) {
                actionRow(
                    title: isPinned ? "取消置顶" : "置顶任务",
                    detail: isPinned ? "恢复按最近更新时间排序" : "固定显示在最近任务顶部",
                    systemImage: isPinned ? "pin.slash.fill" : "pin.fill",
                    tint: SophiaTheme.accent,
                    accessibilityIdentifier: "job-action-pin",
                    showsDisclosure: false
                ) {
                    onTogglePinned()
                }

                Divider()
                    .overlay(SophiaTheme.divider)
                    .padding(.leading, 62)

                actionRow(
                    title: "重命名",
                    detail: "使用更容易识别的任务名称",
                    systemImage: "pencil",
                    tint: SophiaTheme.accentDeep,
                    accessibilityIdentifier: "job-action-rename"
                ) {
                    content = .rename
                }
            }
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(SophiaTheme.divider.opacity(0.8), lineWidth: 1)
            }

            actionRow(
                title: "删除任务",
                detail: "同时删除与任务关联的会话",
                systemImage: "trash.fill",
                tint: SophiaTheme.failed,
                isDestructive: true,
                accessibilityIdentifier: "job-action-delete"
            ) {
                content = .deleteConfirmation
            }
            .background(SophiaTheme.failed.opacity(0.07), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(SophiaTheme.failed.opacity(0.18), lineWidth: 1)
            }
        }
    }

    private var renameForm: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                Text("任务名称")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)

                TextField("输入任务名称", text: $renameDraft)
                    .font(.sophia(.regular, weight: .medium))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .textInputAutocapitalization(.sentences)
                    .submitLabel(.done)
                    .focused($renameFieldFocused)
                    .onSubmit(saveRename)
                    .padding(.horizontal, 15)
                    .frame(minHeight: 52)
                    .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(renameFieldFocused ? SophiaTheme.accent : SophiaTheme.divider, lineWidth: 1)
                    }
                    .accessibilityIdentifier("job-rename-field")
                    .task { renameFieldFocused = true }
                    .onChange(of: renameDraft) { _, value in
                        if value.count > 200 {
                            renameDraft = String(value.prefix(200))
                        }
                    }

                Text("\(renameDraft.count) / 200")
                    .font(.sophia(.compact, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }

            HStack(spacing: 10) {
                secondaryButton("返回") {
                    renameFieldFocused = false
                    content = .actions
                }

                Button("保存名称", action: saveRename)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.onAccent)
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
                    .background(SophiaTheme.accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .disabled(preparedTitle.isEmpty || preparedTitle == job.displayTitle)
                    .opacity(preparedTitle.isEmpty || preparedTitle == job.displayTitle ? 0.45 : 1)
                    .accessibilityIdentifier("job-rename-save")
            }
        }
    }

    private var deleteConfirmation: some View {
        JobDeleteConfirmationPanel(
            onCancel: { content = .actions }, onConfirm: onDelete
        )
        .clipShape(.rect(cornerRadius: 18))
    }

    private func actionRow(
        title: String,
        detail: String,
        systemImage: String,
        tint: Color,
        isDestructive: Bool = false,
        accessibilityIdentifier: String,
        showsDisclosure: Bool = true,
        action: @escaping () -> Void
    ) -> some View {
        Button(role: isDestructive ? .destructive : nil, action: action) {
            HStack(spacing: 12) {
                Image(systemName: systemImage)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 38, height: 38)
                    .background(tint.opacity(0.11), in: Circle())

                VStack(alignment: .leading, spacing: 3) {
                    Text(title.localizedForApp)
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(isDestructive ? SophiaTheme.failed : SophiaTheme.primaryText)
                    Text(detail.localizedForApp)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                if showsDisclosure {
                    Image(systemName: "chevron.right")
                        .font(.sophia(.compact, weight: .bold))
                        .foregroundStyle(SophiaTheme.secondaryText.opacity(0.7))
                }
            }
            .padding(.horizontal, 13)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(accessibilityIdentifier)
    }

    private func secondaryButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
            .frame(maxWidth: .infinity)
            .frame(height: 50)
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func saveRename() {
        guard !preparedTitle.isEmpty, preparedTitle != job.displayTitle else { return }
        onRename(preparedTitle)
    }

    private var preparedTitle: String {
        String(renameDraft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    }

    private var isPinned: Bool {
        (job.pinnedAt ?? 0) > 0
    }
}

struct JobDeleteConfirmationPanel: View {
    var jobTitle: String? = nil
    let onCancel: () -> Void
    let onConfirm: () -> Void

    var body: some View {
        SophiaConfirmationPanel(
            title: Text("确定删除这个任务？"), confirmTitle: Text("确认删除"), cancelTitle: Text("保留任务"),
            tone: .destructive, confirmIdentifier: "job-delete-confirm", cancelIdentifier: "job-delete-cancel",
            onCancel: onCancel, onConfirm: onConfirm
        ) {
            if let jobTitle {
                Text(verbatim: jobTitle)
                    .font(.sophia(.detail, weight: .semibold))
            }
            Text("运行中的任务会先停止，随后删除相关会话。此操作无法撤销。")
        }
    }
}

private struct JobRowLabel: View, Equatable {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let job: JobSummary
    let agent: AgentSummary?
    let displayedStatus: String
    let statusLabel: String
    let aiProviders: [AIProviderSummary]
    let referenceDate: Date

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.job == rhs.job && lhs.agent == rhs.agent && lhs.displayedStatus == rhs.displayedStatus
            && lhs.statusLabel == rhs.statusLabel && lhs.aiProviders == rhs.aiProviders
            && lhs.referenceDate == rhs.referenceDate
    }

    var body: some View {
        HStack(spacing: 8) {
            HStack(alignment: .top, spacing: 11) {
                JobModeIcon(mode: job.mode, isRunning: isRunning)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(modeText))

                VStack(alignment: .leading, spacing: 4) {
                    title
                    metadata
                    statusAndTime
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            Image(systemName: "chevron.right")
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityHidden(true)
        }
        .padding(.leading, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var title: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(job.displayTitle)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)

            if isPinned {
                Image(systemName: "pin.fill")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.accent)
                    .accessibilityHidden(true)
            }
        }
    }

    private var metadata: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    agentMetadata
                    aiProviderMetadata(showSeparator: false)
                    metadataBottomLine
                }
            } else {
                HStack(spacing: 6) {
                    agentMetadata
                    aiProviderMetadata(showSeparator: true)
                    metadataSeparator
                    metadataBottomLine
                }
            }
        }
        .font(.sophia(.compact))
        .foregroundStyle(SophiaTheme.secondaryText)
    }

    private var statusAndTime: some View {
        let label = updatedTimeLabel
        let time = Text(label)
            .font(.sophia(.compact).monospacedDigit())
            .foregroundStyle(SophiaTheme.secondaryText)
            .accessibilityLabel("更新于 \(label)")
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                statusBadge
                time
            }
            .fixedSize(horizontal: true, vertical: false)

            VStack(alignment: .leading, spacing: 3) {
                statusBadge
                time
            }
        }
    }

    private var statusBadge: some View {
        SophiaRecordStatus(
            title: statusLabel,
            tint: isRunning ? SophiaTheme.chartBlue : SophiaTheme.statusColor(displayedStatus),
            isRunning: isRunning
        )
    }

    private var agentMetadata: some View {
        JobMetadataLabel(
            text: agentName,
            systemImage: nil,
            color: agentColor,
            accessibilityLabel: "Agent，\(agentName)"
        )
    }

    @ViewBuilder
    private func aiProviderMetadata(showSeparator: Bool) -> some View {
        if let aiProviderDisplayName {
            if showSeparator { metadataSeparator }
            JobMetadataLabel(
                text: aiProviderDisplayName,
                systemImage: "command",
                color: SophiaTheme.secondaryText,
                accessibilityLabel: "AIProvider，\(aiProviderDisplayName)"
            )
        }
    }

    private var metadataBottomLine: some View {
        let modelName = AIProviderConfigurationDisplay.modelName(
            job.modelId,
            aiProviderReference: job.aiProviderId,
            aiProviders: aiProviders
        ) ?? fallbackModelName
        return HStack(spacing: 6) {
            JobMetadataLabel(
                text: modelName,
                systemImage: "cpu",
                color: SophiaTheme.secondaryText,
                accessibilityLabel: "模型，\(modelName)"
            )
            .layoutPriority(1)

            if job.scheduleId != nil {
                Image(systemName: "calendar.badge.clock")
                    .font(.sophia(.compact, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityLabel("定时任务")
            }
        }
    }

    private var metadataSeparator: some View {
        Text("·")
            .foregroundStyle(SophiaTheme.secondaryText.opacity(0.72))
            .accessibilityHidden(true)
    }

    private var modeText: LocalizedStringKey {
        job.mode == "graph" ? "图工作流" : "交互任务"
    }

    private var agentName: String {
        if let agent {
            return agent.displayName
        }
        if let agentID = job.agentId, !agentID.isEmpty {
            return agentID
        }
        if let workdir = job.workdir, !workdir.isEmpty {
            return URL(fileURLWithPath: workdir).lastPathComponent
        }
        return "未关联Agent"
    }

    private var fallbackModelName: String {
        displayValue(job.aiProviderId) ?? (job.mode == "graph" ? "按节点配置" : "未记录模型")
    }

    private var aiProviderDisplayName: String? {
        guard let reference = displayValue(job.aiProviderId) else { return nil }
        let provider = aiProviders.first { $0.aiProviderId == reference || $0.type == reference }
        return displayValue(provider?.displayName) ?? displayValue(provider?.type)
            ?? displayValue(provider?.aiProviderId) ?? reference
    }

    private func displayValue(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    private var agentColor: Color {
        agent.map(SophiaTheme.agentTint) ?? SophiaTheme.accent
    }

    private var isRunning: Bool {
        displayedStatus == "running" || displayedStatus == "stepStopping" || displayedStatus == "sessionStopping"
    }

    private var isPinned: Bool {
        (job.pinnedAt ?? 0) > 0
    }

    private var updatedTimeLabel: String {
        guard job.updatedAt > 0 else { return "—" }
        let updatedAt = job.updatedAt.sophiaDate
        let calendar = Calendar.autoupdatingCurrent
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: updatedAt)
        let clock = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        if calendar.isDate(updatedAt, inSameDayAs: referenceDate) { return clock }
        let date = String(format: "%02d-%02d", parts.month ?? 0, parts.day ?? 0)
        return "\(date) \(clock)"
    }
}

private struct JobMetadataLabel: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .caption2) private var iconWidth: CGFloat = 12
    let text: String
    let systemImage: String?
    let color: Color
    let accessibilityLabel: String

    var body: some View {
        HStack(spacing: 4) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.sophia(.compact, weight: .semibold))
                    .foregroundStyle(color)
                    .frame(minWidth: iconWidth)
            } else {
                Circle()
                    .fill(color)
                    .frame(width: 6, height: 6)
            }
            Text(text)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .truncationMode(.tail)
                .minimumScaleFactor(dynamicTypeSize.isAccessibilitySize ? 1 : 0.82)
        }
        .frame(minWidth: 0, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityLabel)
    }
}

private struct JobModeIcon: View {
    let mode: String?
    let isRunning: Bool

    var body: some View {
        let tint = isRunning ? SophiaTheme.chartBlue : SophiaTheme.accentDeep
        let border = tint.opacity(0.28)
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)

        JobModeGlyph(mode: mode)
            .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            .frame(width: 18, height: 18)
            .frame(width: 34, height: 34)
            .background(tint.opacity(0.11), in: shape)
            .overlay {
                if isRunning {
                    RunningBorderSweep(color: tint, track: border, cornerRadius: 8)
                } else {
                    shape.strokeBorder(border)
                }
            }
    }
}

private struct JobModeGlyph: Shape {
    let mode: String?

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 24
        let origin = CGPoint(
            x: rect.midX - 12 * scale,
            y: rect.midY - 12 * scale
        )
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: origin.x + x * scale, y: origin.y + y * scale)
        }

        var path = Path()
        if mode == "graph" {
            let radius = 2.5 * scale
            for center in [point(6, 6), point(18, 6), point(12, 18)] {
                path.addEllipse(in: CGRect(
                    x: center.x - radius,
                    y: center.y - radius,
                    width: radius * 2,
                    height: radius * 2
                ))
            }
            path.move(to: point(8.2, 7.5))
            path.addLine(to: point(11, 15.7))
            path.move(to: point(15.8, 7.5))
            path.addLine(to: point(13, 15.7))
            path.move(to: point(8.5, 6))
            path.addLine(to: point(15.5, 6))
        } else {
            path.move(to: point(21, 15))
            path.addCurve(
                to: point(19, 17),
                control1: point(21, 16.1),
                control2: point(20.1, 17)
            )
            path.addLine(to: point(7, 17))
            path.addLine(to: point(3, 21))
            path.addLine(to: point(3, 5))
            path.addCurve(
                to: point(5, 3),
                control1: point(3, 3.9),
                control2: point(3.9, 3)
            )
            path.addLine(to: point(19, 3))
            path.addCurve(
                to: point(21, 5),
                control1: point(20.1, 3),
                control2: point(21, 3.9)
            )
            path.closeSubpath()
        }
        return path
    }
}

private struct DashboardConnectionButton: View {
    @Environment(\.homeActionLabelStyle) private var style
    let status: DashboardConnectionStatus
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if style == .sidebar {
                HStack(spacing: 10) {
                    ConnectionStatusIcon(status: status.connection, size: 18)
                        .frame(width: 24)
                    Text(verbatim: status.connection.label)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.primaryText)
                }
                .padding(.horizontal, 8)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            } else {
                ConnectionStatusIcon(status: status.connection)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("连接状态")
        .accessibilityValue(status.accessibilityValue)
        .accessibilityIdentifier("connection-status-button")
    }
}

private struct DashboardConnectionStatus {
    let state: AppModel.ConnectionState
    let isRefreshing: Bool

    private var usesCache: Bool { state.isStale || state.hasPendingSync }
    var connection: ConnectionStatus { ConnectionStatus(state) }

    var cacheLabel: String {
        if isRefreshing { return "正在同步".localizedForApp }
        if usesCache { return "数据待同步".localizedForApp }
        return (state.lastSuccessfulSyncAt == nil ? "尚未完成首次同步" : "数据已同步").localizedForApp
    }

    var accessibilityValue: String {
        usesCache ? "\(connection.label) · \(cacheLabel)" : connection.label
    }
}

private struct DashboardConnectionView: View {
    @EnvironmentObject private var model: AppModel
    @State private var lastSync: Date?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    statusCard
                    connectionDetails

                    if let failure = model.connectionState.lastFailureMessage, !failure.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Label("最近一次错误", systemImage: "exclamationmark.triangle.fill")
                                    .font(.sophia(.control, weight: .semibold))
                                    .foregroundStyle(SophiaTheme.failed)
                                Spacer()
                                Button("复制") { UIPasteboard.general.string = failure }
                                    .font(.sophia(.detail, weight: .semibold))
                                    .frame(minWidth: 44, minHeight: 44)
                                    .accessibilityLabel("复制完整错误")
                                    .accessibilityIdentifier("connection-copy-error")
                            }
                            Text(failure)
                                .font(.sophia(.detail, design: .monospaced))
                                .foregroundStyle(SophiaTheme.primaryText)
                                .textSelection(.enabled)
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(SophiaTheme.failed.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                        .overlay(RoundedRectangle(cornerRadius: 16).stroke(SophiaTheme.failed.opacity(0.24)))
                    }
                }
                .padding(20)
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("连接状态".localizedForApp)
        }
        .presentationDetents([.medium, .large])
        .sophiaSheetStyle()
        .onReceive(model.syncTimestamps) { lastSync = $0 }
    }

    private var connectionDetails: some View {
        let date = lastSync ?? model.connectionState.lastSuccessfulSyncAt
        return VStack(spacing: 0) {
            connectionDetail(
                "最后成功同步",
                value: date?.formatted(date: .abbreviated, time: .shortened) ?? "尚未同步".localizedForApp
            )
            Divider().overlay(SophiaTheme.divider)
            connectionDetail("服务端编译时间", value: model.health?.formattedBuildTime ?? "未知".localizedForApp)
                .accessibilityIdentifier("connection-server-build-time")
            Divider().overlay(SophiaTheme.divider)
            connectionDetail("代码提交时间", value: model.health?.formattedBuildCommitTime ?? "未知".localizedForApp)
                .accessibilityIdentifier("connection-build-commit-time")
            Divider().overlay(SophiaTheme.divider)
            connectionDetail("服务地址", value: model.serverAddress)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 4)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(SophiaTheme.divider))
    }

    private func connectionDetail(_ title: LocalizedStringKey, value: String) -> some View {
        LabeledContent(title) {
            Text(verbatim: value)
                .foregroundStyle(SophiaTheme.primaryText)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .font(.sophia(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private var statusCard: some View {
        let state = model.connectionState
        let status = DashboardConnectionStatus(state: state, isRefreshing: model.isRefreshing)
        return HStack(spacing: 14) {
            ConnectionStatusIcon(status: status.connection, size: 40)

            VStack(alignment: .leading, spacing: 4) {
                Text(status.connection.label)
                    .font(.sophia(.regular, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Text(status.cacheLabel)
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(SophiaTheme.divider))
    }
}
