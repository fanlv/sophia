import SwiftUI
import UIKit

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var presentsTaskList = false
    @State private var presentsSessionFavorites = false

    var body: some View {
        ZStack {
            SophiaTheme.canvas.ignoresSafeArea()

            switch model.canPresentDashboard ? .connected : model.phase {
            case .booting:
                LaunchView()
            case .disconnected, .connecting:
                ConnectionView()
            case .connected:
                if model.isChatOnly {
                    ChatOnlyHomeView().id(model.conversationHomeAccount)
                } else {
                    MainView(
                        presentsTaskList: $presentsTaskList,
                        presentsSessionFavorites: $presentsSessionFavorites,
                        taskPushDestination: model.taskPushDestination
                    )
                }
            }
        }
        .tint(SophiaTheme.accent)
        .background(SophiaKeyboardDismissInstaller())
        .task {
            await model.bootstrap()
        }
        .onOpenURL { url in
            guard !model.isChatOnly else { return }
            Task { await model.importChatFile(at: url) }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            model.handleScenePhaseChange(phase)
            if phase == .active && !model.isChatOnly {
                Task { await model.importSharedChatFiles() }
            }
        }
        .onChange(of: model.conversationHomeAccount, initial: true) { _, _ in
            model.claimImportedChatAttachments()
        }
        .onChange(of: model.canPresentDashboard) { _, canPresentDashboard in
            if !canPresentDashboard {
                presentsTaskList = false
                presentsSessionFavorites = false
            }
        }
        .sheet(item: Binding(
            get: {
                let showsJobList = presentsTaskList || presentsSessionFavorites
                return showsJobList && model.canPresentDashboard ? nil : model.presentedError
            },
            set: { model.presentedError = $0 }
        )) { error in
            ErrorDetailView(error: error)
        }
        .sheet(item: $model.presentedPushArchive) { archive in
            PushArchiveSheet(messageID: archive.messageID, archive: model.pushArchive)
                .id(archive.id)
                .sophiaSheetStyle()
        }
    }
}

private struct ChatOnlyHomeView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [ChatRoute] = []
    @State private var selectedAgentID = ""
    @State private var creationIntent: (agentID: String, messageID: String)?
    @State private var creating = false

    private var selectedAgent: AgentSummary? {
        model.agents.first { $0.id == selectedAgentID } ?? model.mainAgent ?? model.agents.first
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let selectedAgent {
                    Section {
                        if model.agents.count > 1 {
                            Picker("Agent", selection: Binding(
                                get: { self.selectedAgent?.id ?? "" }, set: { selectedAgentID = $0 }
                            )) {
                                ForEach(model.agents) { agent in
                                    Text(verbatim: agent.title).tag(agent.id)
                                }
                            }
                        }
                        Button("新建对话", systemImage: "square.and.pencil") {
                            Task { await createChat(agentID: selectedAgent.id) }
                        }
                        .disabled(creating || model.phase != .connected)
                        .accessibilityIdentifier("chat-only-new")
                    }
                } else {
                    Text("此账号还没有分配 Agent。")
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                ForEach(model.jobs) { job in
                    NavigationLink(value: ChatRoute(summary: job)) { Text(verbatim: job.title) }
                }
                if model.hasMoreJobs {
                    Button("加载更多") { Task { await model.loadMoreJobs() } }
                }
            }
            .navigationTitle("会话")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("退出") { model.logout() }
                        .accessibilityIdentifier("chat-only-logout")
                }
            }
            .navigationDestination(for: ChatRoute.self) { route in
                JobChatView(route: route)
            }
            .refreshable { await model.reloadJobs() }
            .task(id: scenePhase == .active && path.isEmpty) {
                guard scenePhase == .active, path.isEmpty else { return }
                await model.reloadJobs()
            }
        }
    }

    private func createChat(agentID: String) async {
        guard !creating, model.phase == .connected, let account = model.conversationHomeAccount else { return }
        creating = true
        defer { creating = false }
        if creationIntent?.agentID != agentID {
            creationIntent = (agentID, UUID().uuidString.lowercased())
        }
        guard let intent = creationIntent else { return }
        do {
            let client = try model.apiClient()
            let job = try await client.createJob(CreateJobRequest(
                modelId: "", aiProviderType: "", acpThoughtLevel: nil, workdir: nil,
                agentId: intent.agentID, clientMessageId: intent.messageID, groupChat: true
            ))
            let detail = try await model.jobDetail(id: job.jobId)
            guard !Task.isCancelled, model.conversationHomeAccount == account else { return }
            creationIntent = nil
            path.append(ChatRoute(summary: detail.summary, prefetchedDetail: detail))
        } catch {
            guard !Task.isCancelled, model.conversationHomeAccount == account else { return }
            model.present(error)
        }
    }
}

/// Installs one non-blocking tap recognizer on the app window so every current and
/// future text input follows the same keyboard-dismissal behavior. Taps inside a
/// text field or text view are left alone, including their internal UIKit subviews.
private struct SophiaKeyboardDismissInstaller: UIViewRepresentable {
    func makeUIView(context: Context) -> ResolverView {
        ResolverView()
    }

    func updateUIView(_ uiView: ResolverView, context: Context) {
        uiView.installGestureRecognizerIfPossible()
    }

    static func dismantleUIView(_ uiView: ResolverView, coordinator: Void) {
        uiView.removeGestureRecognizer()
    }

    final class ResolverView: UIView, UIGestureRecognizerDelegate {
        private weak var gestureContainer: UIWindow?
        private lazy var gestureRecognizer: UITapGestureRecognizer = {
            let recognizer = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
            recognizer.cancelsTouchesInView = false
            recognizer.delegate = self
            return recognizer
        }()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            installGestureRecognizerIfPossible()
        }

        fileprivate func installGestureRecognizerIfPossible() {
            guard gestureContainer !== window else { return }
            removeGestureRecognizer()
            window?.addGestureRecognizer(gestureRecognizer)
            gestureContainer = window
        }

        fileprivate func removeGestureRecognizer() {
            gestureContainer?.removeGestureRecognizer(gestureRecognizer)
            gestureContainer = nil
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var touchedView = touch.view
            while let view = touchedView {
                if view is UITextField || view is UITextView || view is TerminalInputWebView {
                    return false
                }
                touchedView = view.superview
            }
            return true
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }

        @objc private func dismissKeyboard() {
            gestureContainer?.endEditing(true)
        }
    }
}

struct ConversationAgentPickerRequest: Identifiable {
    let id = UUID()
    let selectedAgentID: String?
}

extension EnvironmentValues {
    @Entry var conversationAgentPickerRequest: Binding<ConversationAgentPickerRequest?>? = nil
}

private struct MainView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Binding var presentsTaskList: Bool
    @Binding var presentsSessionFavorites: Bool
    let taskPushDestination: TaskPushDestination?
    @State private var jobsPath: [JobsView.Destination]
    @State private var homeSelection: JobsView.HomeSelection?
    @State private var homeAgentOverride: JobsView.HomeScope?
    @State private var homeRestoreAttempt: UInt = 0
    @State private var agentPickerRequest: ConversationAgentPickerRequest?
    @State private var returningDirectlyHome = false
    @State private var taskListSelection: (job: JobSummary, connectionRevision: UInt64)?
    @State private var taskListChatID: String?
    @State private var showsOnlyActiveJobs = false
    @State private var topFavoriteID: String?
    @State private var selectedFavoriteRoute: (route: ChatRoute, connectionGeneration: UInt64)?

    init(
        presentsTaskList: Binding<Bool>,
        presentsSessionFavorites: Binding<Bool>,
        taskPushDestination: TaskPushDestination?
    ) {
        _presentsTaskList = presentsTaskList
        _presentsSessionFavorites = presentsSessionFavorites
        self.taskPushDestination = taskPushDestination
        _jobsPath = State(initialValue: taskPushDestination.map { [.taskPush($0)] } ?? [])
    }

    var body: some View {
        JobsView(
            path: $jobsPath,
            homeSelection: $homeSelection,
            presentsTaskList: $presentsTaskList,
            presentsSessionFavorites: $presentsSessionFavorites,
            returningDirectlyHome: $returningDirectlyHome,
            homeAgentOverride: $homeAgentOverride,
            homeRestoreAttempt: $homeRestoreAttempt,
            onOpenStatsAgent: openStatsAgent
        )
        .environment(\.taskListChatID, $taskListChatID)
        .environment(\.conversationAgentPickerRequest, canChooseConversationAgent ? $agentPickerRequest : nil)
        .onChange(of: taskListChatID) { _, jobID in
            if jobID != nil { presentsTaskList = true }
        }
        .sheet(item: $agentPickerRequest) { request in
            AgentLaunchPicker(
                agents: model.agents,
                selectedAgentID: request.selectedAgentID,
                accessibilityIdentifierPrefix: "home-agent-"
            ) { agentID in
                guard agentPickerRequest?.id == request.id, canChooseConversationAgent, let agentID,
                      !jobsPath.isEmpty || agentID != request.selectedAgentID else { return }
                openAgentHome(agentID)
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sheet(isPresented: $presentsTaskList, onDismiss: taskListDismissed) {
            TaskListSheet(
                showsOnlyActiveJobs: $showsOnlyActiveJobs,
                onSelectJob: { job in
                    if job.id == taskListChatID, job.mode != "graph" {
                        presentsTaskList = false
                    } else {
                        selectFromTaskList(job)
                    }
                },
                onJobDeleted: taskListJobDeleted
            )
        }
        .sheet(isPresented: $presentsSessionFavorites, onDismiss: sessionFavoritesDismissed) {
            SessionFavoritesSheet(topFavoriteID: $topFavoriteID) { route in
                guard presentsSessionFavorites, jobsPath.isEmpty else { return }
                selectedFavoriteRoute = (route, model.currentConnectionGeneration)
                presentsSessionFavorites = false
            }
        }
        .task(id: dashboardPollingConfiguration) {
            guard dashboardPollingConfiguration.isActive, !model.isRunningUITests else { return }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(AppModel.dashboardPollInterval))
                } catch {
                    return
                }
                guard !Task.isCancelled else { return }
                await model.pollDashboard()
            }
        }
        .onChange(of: taskPushDestination, initial: true) { _, destination in
            if let destination {
                taskListSelection = nil
                presentsTaskList = false
                selectedFavoriteRoute = nil
                presentsSessionFavorites = false
                topFavoriteID = nil
                agentPickerRequest = nil
                jobsPath = [.taskPush(destination)]
            } else if case .taskPush = jobsPath.first {
                jobsPath = []
            }
        }
        .onChange(of: model.connectionRevision) { _, _ in
            agentPickerRequest = nil
        }
        .onChange(of: model.conversationHomeAccount) { previous, current in
            guard previous != nil, previous != current else { return }
            selectedFavoriteRoute = nil
            presentsSessionFavorites = false
            topFavoriteID = nil
            if case .job = jobsPath.first { openJobsPath([]) }
        }
        .onChange(of: model.chatFileImportRevision, initial: true) { _, _ in
            guard !model.importedChatAttachments.isEmpty else { return }
            taskListSelection = nil
            presentsTaskList = false
            selectedFavoriteRoute = nil
            presentsSessionFavorites = false
            guard model.visibleChatComposers.isEmpty else { return }
            openJobsPath([])
        }
    }

    private var dashboardPollingConfiguration: DashboardPollingConfiguration {
        let showsJobs = switch jobsPath.first {
        case .scheduledTasks, .stats, .settings: false
        default: true
        }
        return DashboardPollingConfiguration(
            isActive: scenePhase == .active && (showsJobs || presentsTaskList),
            agentID: model.selectedAgentID,
            hidesScheduledJobs: model.hideScheduledJobs
        )
    }

    private var canChooseConversationAgent: Bool {
        guard let account = model.conversationHomeAccount,
              model.can("agent.read"), !model.agents.isEmpty else { return false }
        return homeSelection?.scope.account != account || homeSelection?.isCreating != true
    }

    private func openAgentHome(_ agentID: String) {
        guard let account = model.conversationHomeAccount,
              model.agents.contains(where: { $0.id == agentID }) else { return }
        let scope = JobsView.HomeScope(account: account, agentID: agentID)
        model.rememberConversationHomeAgent(agentID)
        homeAgentOverride = scope
        if homeSelection?.scope != scope { homeSelection = nil }
        openJobsPath([])
    }

    private func selectFromTaskList(_ job: JobSummary) {
        // Open the new destination after the sheet has dismissed.
        taskListSelection = (job, model.connectionRevision)
        presentsTaskList = false
    }

    private func taskListDismissed() {
        let selection = taskListSelection
        taskListSelection = nil
        taskListChatID = nil
        guard let selection else {
            Task { await model.reloadJobs() }
            return
        }
        guard selection.connectionRevision == model.connectionRevision else { return }
        let job = selection.job
        let route = JobsView.chatRoute(for: job)
        if (job.mode == "interactive" || job.mode == nil),
           let agentID = job.agentId, model.agents.contains(where: { $0.id == agentID }) {
            model.rememberConversationHomeAgent(agentID)
            if job.scheduleId?.isEmpty != false {
                model.rememberConversationHomeJob(job.id, in: agentID)
            }
        }
        openJobsPath([.job(route, returningTo: .taskList)])
    }

    private func sessionFavoritesDismissed() {
        let selection = selectedFavoriteRoute
        selectedFavoriteRoute = nil
        guard let selection,
              selection.connectionGeneration == model.currentConnectionGeneration,
              jobsPath.isEmpty else {
            topFavoriteID = nil
            return
        }
        openJobsPath([.job(selection.route, returningTo: .sessionFavorites)])
    }

    private func openJobsPath(_ path: [JobsView.Destination]) {
        let previous = jobsPath.first
        returningDirectlyHome = !jobsPath.isEmpty && path.isEmpty
        jobsPath = path
        if case .taskPush(let destination) = previous { model.dismissTaskPushDestination(destination) }
        if case .job(_, returningTo: .sessionFavorites) = previous { topFavoriteID = nil }
    }

    private func openStatsAgent(_ agentID: String) {
        openJobsPath([])
        presentsTaskList = true
        Task { await model.selectAgent(agentID) }
    }

    private func taskListJobDeleted(_ job: JobSummary) {
        if let agentID = job.agentId {
            model.forgetConversationHomeJob(job.id, in: agentID)
            if homeSelection?.scope.agentID == agentID, homeSelection?.jobID == job.id {
                homeSelection = nil
                homeRestoreAttempt &+= 1
            }
        }
        guard taskListChatID == job.id else { return }
        taskListChatID = nil
        if jobsPath.first == .scheduledTasks, jobsPath.count > 1 {
            jobsPath.removeLast()
        } else {
            openJobsPath([])
        }
    }
}

private struct DashboardPollingConfiguration: Equatable {
    let isActive: Bool
    let agentID: String?
    let hidesScheduledJobs: Bool
}

private struct LaunchView: View {
    var body: some View {
        ZStack {
            SophiaTheme.canvas.ignoresSafeArea()
            VStack(spacing: 16) {
                MainAgentLogoView(size: 48)
                Text("SOPHIA")
                    .font(.sophia(.control, weight: .semibold, design: .monospaced))
                    .tracking(4)
                    .foregroundStyle(SophiaTheme.secondaryText)
                ProgressView()
                    .tint(SophiaTheme.accent)
            }
        }
    }
}

struct ErrorDetailView: View {
    @Environment(\.dismiss) private var dismiss
    let error: PresentedError

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(error.detail)
                    .font(.sophia(.detail, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(error.title.localizedForApp)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("复制") { UIPasteboard.general.string = error.detail }
                }
                .sharedBackgroundVisibility(.hidden)
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .presentationDetents([.medium, .large])
        .sophiaSheetStyle()
    }
}

struct PresentedError: Identifiable {
    let id = UUID()
    let title: String
    let detail: String
}
