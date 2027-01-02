import PhotosUI
import SwiftUI

private enum AgentEditorPicker: String, Identifiable {
    case directory
    case aiProvider
    case model
    case thoughtLevel
    case manusProject

    var id: String { rawValue }
}

@MainActor
struct AgentSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var agents: [AgentSummary] = []
    @State private var aiProviders: [AIProviderSummary] = []
    @State private var defaultWorkdir = ""
    @State private var isLoading = true
    @State private var isWorking = false
    @State private var loadError = ""
    @State private var supportError = ""
    @State private var agentWarnings: [String] = []
    @State private var message: AIProviderSettingsMessage?
    @State private var isCreating = false
    @State private var editingAgent: AgentDetails?
    @State private var deletingAgent: AgentSummary?

    private var canWrite: Bool { model.can("config.write") }

    var body: some View {
        Group {
            if isLoading && agents.isEmpty {
                AIProviderSettingsLoadingView(title: "正在加载 Agent…")
            } else if agents.isEmpty && !loadError.isEmpty {
                AIProviderSettingsLoadFailure(detail: loadError) { Task { await load() } }
            } else {
                content
            }
        }
        .background(SophiaTheme.canvas)
        .task { await initialLoad() }
        .onChange(of: model.connectionRevision) { _, _ in
            guard scenePhase == .active, !isLoading, !isWorking, editingAgent == nil, !isCreating else { return }
            Task { await load() }
        }
        .toolbar {
            if canWrite {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { isCreating = true } label: {
                        Image(systemName: "plus")
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(isWorking)
                    .accessibilityLabel("新建 Agent")
                    .accessibilityIdentifier("agent-settings-add")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .sophiaSheet(isPresented: $isCreating) {
            AgentEditorView(
                agent: nil,
                suggestedWorkdir: defaultWorkdir,
                onSaved: applySavedAgent
            )
            .presentationDetents([.large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(item: $editingAgent) { agent in
            AgentEditorView(
                agent: agent,
                suggestedWorkdir: defaultWorkdir,
                onSaved: applySavedAgent
            )
            .presentationDetents([.large])
            .sophiaSheetStyle()
        }
        .sophiaConfirmation("删除 Agent？", isPresented: deleteAlertBinding, presenting: deletingAgent,
                            confirmTitle: "删除", tone: .destructive, identifier: "agent-delete",
                            onConfirm: deleteAgent) { agent in
            Text(AppLanguage.localizedFormat("删除“%@”？已有对话将保留。", agent.displayName))
        }
    }

    private var content: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                if !canWrite {
                    AIProviderSettingsCard {
                        aiProviderSettingsHint("当前账号只能查看 Agent。")
                    }
                }

                if !loadError.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: loadError)
                }
                if !supportError.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: supportError)
                }
                if !agentWarnings.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: agentWarnings.joined(separator: "\n\n"))
                }
                if let message {
                    AIProviderSettingsMessageView(message)
                        .accessibilityIdentifier("agent-settings-feedback")
                }

                if agents.isEmpty {
                    emptyCard
                } else {
                    ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                        agentCard(agent, index: index)
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
    }

    private var emptyCard: some View {
        AIProviderSettingsCard {
            ContentUnavailableView {
                Label("暂无 Agent", systemImage: "folder")
                    .font(.sophia(.control, weight: .semibold))
            } actions: {
                if canWrite {
                    Button("新建 Agent") { isCreating = true }
                        .buttonStyle(SophiaPrimaryFormButtonStyle())
                }
            }
        }
    }

    private func agentCard(_ agent: AgentSummary, index: Int) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return Button {
            openAgent(agent.id)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                AgentAvatarView(name: agent.displayName, url: agent.avatarUrl, tint: SophiaTheme.agentTint(agent), size: 38)
                agentSummary(agent)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("agent-settings-row-\(agent.id)")
        .background {
            if agent.isMainAgent {
                shape.fill(LinearGradient(colors: [SophiaTheme.accent.opacity(0.09), .clear],
                                          startPoint: .topLeading, endPoint: .bottomTrailing))
            }
        }
        .background(SophiaTheme.surface, in: shape)
        .overlay {
            shape.strokeBorder(agent.isMainAgent ? SophiaTheme.accentDeep.opacity(0.45) : SophiaTheme.divider)
                .allowsHitTesting(false)
        }
        .overlay(alignment: .topTrailing) {
            if canWrite {
                HStack(spacing: 0) {
                    Button {
                        toggleFavorite(agent)
                    } label: {
                        agentActionIcon(
                            agent.favorite ? "star.fill" : "star",
                            tint: agent.favorite ? SophiaTheme.warning : SophiaTheme.secondaryText,
                            fill: agent.favorite ? SophiaTheme.warning.opacity(0.12) : .clear
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(LocalizedStringKey(agent.favorite ? "取消收藏" : "收藏")))
                    .accessibilityIdentifier("agent-settings-favorite-\(agent.id)")
                    agentActions(agent, index: index)
                }
                .padding(.trailing, 4)
                .padding(.top, 2)
            } else {
                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .padding(.top, 18)
                    .padding(.trailing, 14)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .disabled(isWorking)
    }

    private func agentSummary(_ agent: AgentSummary) -> some View {
        let workdir = agent.workdir.isEmpty ? agent.workdirTemplate ?? "未设置本机目录".localizedForApp : agent.workdir
        let defaults = agentDefaultSummary(agent)
        return VStack(alignment: .leading, spacing: 5) {
            WrappingHStack(spacing: 6, rowSpacing: 4, rowAlignment: .center) {
                Text(verbatim: agent.displayName)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                if agent.isMainAgent {
                    MainAgentBadge()
                }
            }
            .frame(minHeight: 30, alignment: .leading)
            .padding(.trailing, canWrite ? 84 : 22)

            if !agent.description.isEmpty {
                Text(verbatim: agent.description)
                    .font(.sophia(.detail))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
            }

            VStack(alignment: .leading, spacing: 3) {
                agentMetadata(workdir, icon: "folder", font: .sophia(.detail, design: .monospaced))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    .truncationMode(.middle)

                if !defaults.isEmpty {
                    agentMetadata(defaults, icon: "cpu", font: .sophia(.compact))
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(SophiaTheme.secondaryText)
        .multilineTextAlignment(.leading)
    }

    private func agentMetadata(_ text: String, icon: String, font: Font) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: icon)
                .font(.sophia(.compact))
                .frame(minWidth: 15)
                .accessibilityHidden(true)
            Text(verbatim: text)
                .font(font)
        }
    }

    private func agentActions(_ agent: AgentSummary, index: Int) -> some View {
        Menu {
            Button("编辑 Agent", systemImage: "pencil") { openAgent(agent.id) }
                .accessibilityIdentifier("agent-action-edit")
            if canMove(agent, at: index, offset: -1) {
                Button("上移", systemImage: "arrow.up") { moveAgent(agent.id, offset: -1) }
                    .accessibilityIdentifier("agent-settings-move-up-\(agent.id)")
            }
            if canMove(agent, at: index, offset: 1) {
                Button("下移", systemImage: "arrow.down") { moveAgent(agent.id, offset: 1) }
                    .accessibilityIdentifier("agent-settings-move-down-\(agent.id)")
            }
            if !agent.isMainAgent {
                Divider()
                Button("设为主 Agent", systemImage: "person.crop.circle.badge.checkmark") { setMainAgent(agent) }
                    .accessibilityIdentifier("agent-action-set-main")
                Button(role: .destructive) {
                    deletingAgent = agent
                } label: {
                    Label("删除", systemImage: "trash")
                }
                .accessibilityIdentifier("agent-action-delete")
            }
        } label: {
            agentActionIcon("ellipsis", tint: SophiaTheme.secondaryText, fill: SophiaTheme.elevated)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("更多操作")
        .accessibilityIdentifier("agent-settings-more-\(agent.id)")
    }

    private func agentActionIcon(_ symbol: String, tint: Color, fill: Color) -> some View {
        Image(systemName: symbol)
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(tint)
            .frame(minWidth: 30, minHeight: 30)
            .background(fill, in: RoundedRectangle(cornerRadius: 8))
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }

    private var deleteAlertBinding: Binding<Bool> {
        Binding(
            get: { deletingAgent != nil },
            set: { if !$0 { deletingAgent = nil } }
        )
    }

    private func initialLoad() async {
        guard agents.isEmpty else { return }
        await load()
    }

    private func load() async {
        guard !isWorking else { return }
        isLoading = true
        loadError = ""
        supportError = ""
        message = nil
        do {
            let client = try model.apiClient()
            let response = try await client.agents()
            applyAgentList(response)
            isLoading = false

            var supportFailures: [String] = []
            do {
                let response = try await client.defaultAgentWorkdir()
                defaultWorkdir = response.workdir
            } catch {
                supportFailures.append(aiProviderSettingsErrorDetail(error))
            }
            if model.can("ai-provider.read") {
                do {
                    aiProviders = try await client.aiProviders().aiProviderList.filter(\.available)
                } catch {
                    aiProviders = []
                    supportFailures.append(aiProviderSettingsErrorDetail(error))
                }
            }
            supportError = supportFailures.joined(separator: "\n\n")
        } catch is CancellationError {
            return
        } catch {
            loadError = aiProviderSettingsErrorDetail(error)
            isLoading = false
        }
    }

    private func applyAgentList(_ response: AgentsResponse) {
        agents = response.agents
        agentWarnings = response.warnings ?? []
        model.applyAgentSnapshot(response.agents)
    }

    private func applySavedAgent(_ saved: AgentSummary) {
        if let index = agents.firstIndex(where: { $0.id == saved.id }) {
            agents[index] = saved
        } else {
            agents.append(saved)
        }
        agents = sorted(agents)
        model.applyAgentSnapshot(agents)
        message = .success("Agent 已保存".localizedForApp)
    }

    private func openAgent(_ id: String) {
        performMutation { client in
            self.editingAgent = try await client.agent(id: id)
        }
    }

    private func toggleFavorite(_ agent: AgentSummary) {
        performMutation { client in
            let response = try await client.setAgentFavorite(id: agent.id, favorite: !agent.favorite)
            self.applyAgentList(response)
            self.message = .success((agent.favorite ? "已取消收藏" : "已收藏").localizedForApp)
        }
    }

    private func setMainAgent(_ agent: AgentSummary) {
        performMutation { client in
            let response = try await client.setMainAgent(id: agent.id)
            self.applyAgentList(response)
            self.message = .success("主 Agent 已更新".localizedForApp)
        }
    }

    private func canMove(_ agent: AgentSummary, at index: Int, offset: Int) -> Bool {
        let target = index + offset
        guard agents.indices.contains(target) else { return false }
        return !agent.isMainAgent && !agents[target].isMainAgent
            && agents[target].favorite == agent.favorite
    }

    private func moveAgent(_ id: String, offset: Int) {
        guard let index = agents.firstIndex(where: { $0.id == id }),
              canMove(agents[index], at: index, offset: offset) else { return }
        let target = index + offset
        var reordered = agents
        reordered.swapAt(index, target)
        performMutation { client in
            let response = try await client.reorderAgents(reordered.map(\.id))
            self.applyAgentList(response)
            self.message = .success("Agent 顺序已更新".localizedForApp)
        }
    }

    private func deleteAgent(_ agent: AgentSummary) {
        guard !agent.isMainAgent else { return }
        performMutation { client in
            try await client.deleteAgent(id: agent.id)
            let response = try await client.agents()
            self.applyAgentList(response)
            self.message = .success("Agent 已删除".localizedForApp)
            await self.model.refreshDashboard(
                userInitiated: false,
                presentFailure: false,
                disconnectOnFailure: false
            )
        }
    }

    private func performMutation(_ operation: @escaping @MainActor (APIClient) async throws -> Void) {
        guard !isWorking else { return }
        isWorking = true
        message = nil
        Task { @MainActor in
            defer { isWorking = false }
            do {
                try await operation(model.apiClient())
            } catch is CancellationError {
                return
            } catch {
                message = .failure(aiProviderSettingsErrorDetail(error))
            }
        }
    }

    private func agentDefaultSummary(_ agent: AgentSummary) -> String {
        let aiProvider = agent.defaultAIProvider?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let model = AIProviderConfigurationDisplay.modelLabel(agent.defaultModel)
        guard !aiProvider.isEmpty || model != nil else { return "" }
        let aiProviderName = aiProviders.first { $0.aiProviderId == aiProvider || $0.type == aiProvider }?.displayName
        return AppLanguage.localizedFormat(
            "默认：%@ / %@",
            aiProviderName.flatMap { $0.isEmpty ? nil : $0 } ?? (aiProvider.isEmpty ? "—" : aiProvider),
            model ?? "—"
        )
    }

    private func sorted(_ list: [AgentSummary]) -> [AgentSummary] {
        list.sorted { lhs, rhs in
            if lhs.isMainAgent != rhs.isMainAgent { return lhs.isMainAgent }
            if lhs.favorite != rhs.favorite { return lhs.favorite }
            if lhs.sortOrder != rhs.sortOrder { return lhs.sortOrder < rhs.sortOrder }
            if lhs.createdAt != rhs.createdAt { return lhs.createdAt < rhs.createdAt }
            return lhs.id < rhs.id
        }
    }
}

private struct MainAgentBadge: View {
    var body: some View {
        Text("主 Agent")
            .font(.sophia(.compact, weight: .bold))
            .foregroundStyle(SophiaTheme.accentDeep)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(SophiaTheme.accent.opacity(0.12), in: Capsule())
    }
}

@MainActor
private struct AgentEditorView: View {
    private enum Field: Hashable { case name, description, workdir }

    private struct ProviderCatalogRequest: Equatable {
        let environmentID: String
        let connectionRevision: UInt64
        let refresh: Int
    }

    private struct ProviderCatalog {
        let request: ProviderCatalogRequest
        let response: AIProviderListResponse?
        var validating = false
        var error: String? = nil
    }

    private struct ThoughtLevelRequest: Equatable {
        let catalog: ProviderCatalogRequest
        let providerType: String
        let modelID: String
    }

    private struct ManusProjectsRequest: Equatable {
        let environmentID: String
        let workdir: String
        let connectionRevision: UInt64
        let refresh: Int
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focusedField: Field?

    let agent: AgentSummary?
    let suggestedWorkdir: String
    let onSaved: (AgentSummary) -> Void

    @State private var title: String
    @State private var agentDescription: String
    @State private var workdir: String
    @State private var workdirPreview: (AgentWorkdirLookup, AgentWorkdirResolution)?
    @State private var environmentID: String
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var providerCatalog: ProviderCatalog?
    @State private var providerRefresh = 0
    @State private var defaultAIProviderID: String
    @State private var defaultModelID: String
    @State private var defaultThoughtLevel: String
    @State private var manusProjectID: String
    @State private var manusResult: (request: ManusProjectsRequest, projects: [ManusProjects.Project], error: String?)?
    @State private var manusRefresh = 0
    @State private var instructions: String
    @State private var avatarSelection: PhotosPickerItem?
    @State private var avatarData: Data?
    @State private var isLoadingAvatar = false
    @State private var thoughtResult: (request: ThoughtLevelRequest, state: AIProviderThoughtLevelState?, error: String?)?
    @State private var picker: AgentEditorPicker?
    @State private var isSaving = false
    @State private var message: AIProviderSettingsMessage?

    init(
        agent: AgentDetails?,
        suggestedWorkdir: String,
        onSaved: @escaping (AgentSummary) -> Void
    ) {
        let summary = agent?.summary
        self.agent = summary
        self.suggestedWorkdir = suggestedWorkdir
        self.onSaved = onSaved
        _title = State(initialValue: summary?.title ?? "")
        _agentDescription = State(initialValue: summary?.description ?? "")
        _workdir = State(initialValue: summary?.workdirTemplate ?? summary?.workdir ?? suggestedWorkdir)
        _environmentID = State(initialValue: summary?.environmentId ?? "local")
        _defaultAIProviderID = State(initialValue: summary?.defaultAIProvider ?? "")
        _defaultModelID = State(initialValue: summary?.defaultModel ?? "")
        _manusProjectID = State(initialValue: summary?.manusProjectId ?? "")
        _defaultThoughtLevel = State(initialValue: summary?.defaultThoughtLevel ?? "")
        _instructions = State(initialValue: agent?.instructions ?? "")
    }

    private var isEditing: Bool { agent != nil }
    private var canWrite: Bool { model.can("config.write") }
    private var canBrowseDirectories: Bool { model.can("file.read") }
    private var canReadProviders: Bool { model.can("ai-provider.read") }
    private var providerRequest: ProviderCatalogRequest? {
        guard canReadProviders else { return nil }
        return ProviderCatalogRequest(environmentID: environmentID, connectionRevision: model.connectionRevision, refresh: providerRefresh)
    }
    private var currentCatalog: ProviderCatalog? {
        guard let providerCatalog, providerCatalog.request == providerRequest else { return nil }
        return providerCatalog
    }
    private var isLoadingProviders: Bool { canReadProviders && (currentCatalog == nil || currentCatalog?.validating == true) }
    private var availableProviders: [AIProviderSummary] { currentCatalog?.response?.aiProviderList.filter(\.available) ?? [] }
    private var selectedEnvironment: ExecutionEnvironmentInfo? { environments.first { $0.id == environmentID } }
    private var selectedAIProvider: AIProviderSummary? {
        currentCatalog?.response?.aiProviderList.first { $0.aiProviderId == defaultAIProviderID || $0.type == defaultAIProviderID }
    }
    private var canSelectAIProviderDefaults: Bool { canReadProviders && (!isLoadingProviders || !availableProviders.isEmpty) }
    private var canSelectModelDefaults: Bool {
        canSelectAIProviderDefaults && !(currentCatalog?.validating == true && selectedAIProvider?.isValidationPending == true
            && selectedAIProvider?.available == false)
    }
    private var availableModels: [AIProviderModel] { selectedAIProvider?.models?.availableModels ?? [] }
    private var agentModelSections: [SophiaChoiceSheet.Section] {
        let defaultOption = SophiaChoice(id: "", title: "使用 AI 提供商默认")
        let mapped = availableModels.map(SophiaChoice.composerModel)
        if mapped.contains(where: { $0.group == "manus_custom" }) {
            let profiles = [defaultOption] + mapped.filter { $0.group != "manus_custom" }
            let custom = mapped.filter { $0.group == "manus_custom" }
            return [
                .init(title: "Manus 档位（自动路由）", choices: profiles),
                .init(title: "Manus 指定模型", choices: custom),
            ]
        }
        return [.init(title: nil, choices: [defaultOption] + mapped)]
    }
    private var providerDefaultModelID: String {
        selectedAIProvider?.models?.currentModelId ?? selectedAIProvider?.modelId ?? ""
    }
    private var thoughtRequest: ThoughtLevelRequest? {
        let modelID = defaultModelID.isEmpty ? providerDefaultModelID : defaultModelID
        guard canWrite, let catalog = currentCatalog, catalog.response?.jobEnable == true,
              let provider = selectedAIProvider, provider.available, !modelID.isEmpty else { return nil }
        return ThoughtLevelRequest(catalog: catalog.request, providerType: provider.type, modelID: modelID)
    }
    private var currentThoughtResult: (request: ThoughtLevelRequest, state: AIProviderThoughtLevelState?, error: String?)? {
        guard let thoughtResult, thoughtResult.request == thoughtRequest else { return nil }
        return thoughtResult
    }
    private var thoughtLevels: AIProviderThoughtLevelState? {
        if let state = currentThoughtResult?.state { return state }
        return defaultModelID.isEmpty || defaultModelID == providerDefaultModelID ? selectedAIProvider?.thoughtLevels : nil
    }
    private var isLoadingThoughtLevels: Bool { thoughtRequest != nil && currentThoughtResult == nil }
    private var usesManus: Bool { (selectedAIProvider?.aiProviderId ?? defaultAIProviderID) == "manus" }
    private var manusRequest: ManusProjectsRequest? {
        guard canWrite, usesManus else { return nil }
        return ManusProjectsRequest(environmentID: environmentID, workdir: environmentID == "local" ? "" : workdirInput,
                                    connectionRevision: model.connectionRevision, refresh: manusRefresh)
    }
    private var currentManusResult: (request: ManusProjectsRequest, projects: [ManusProjects.Project], error: String?)? {
        guard let manusResult, manusResult.request == manusRequest else { return nil }
        return manusResult
    }
    private var avatarURL: String? {
        avatarData == nil ? agent?.avatarUrl : nil
    }
    private var canSave: Bool {
        canWrite && !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !isSaving && !isLoadingAvatar
    }
    private var workdirInput: String { workdir.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var originalWorkdir: String? { agent.map { $0.workdirTemplate ?? $0.workdir } }
    private var dynamicWorkdir: Bool {
        workdirInput == originalWorkdir ? agent?.workdirTemplate != nil : AgentWorkdirLookup.isTemplate(workdirInput)
    }
    private var sameWorkdir: Bool {
        workdirInput == originalWorkdir && environmentID == (agent?.environmentId ?? "local")
    }
    private var workdirLookup: AgentWorkdirLookup? {
        guard canWrite, dynamicWorkdir, !sameWorkdir else { return nil }
        return AgentWorkdirLookup(environmentID: environmentID, source: .draft(workdirInput), connectionRevision: model.connectionRevision)
    }
    private var activeWorkdirPreview: AgentWorkdirResolution? {
        guard let workdirPreview, workdirLookup == workdirPreview.0 else { return nil }
        return workdirPreview.1
    }
    private var resolvedWorkdir: String? { sameWorkdir ? agent?.workdir : activeWorkdirPreview?.workdir }
    private var workdirError: String? { sameWorkdir ? agent?.workdirError : activeWorkdirPreview?.error }
    private var browseCandidate: String { dynamicWorkdir ? resolvedWorkdir ?? "" : workdirInput }
    private var browseStartPath: String {
        browseCandidate.isEmpty ? directoryStartRoot : browseCandidate
    }
    private var directoryStartRoot: String {
        if environmentID == "local" { return suggestedWorkdir.trimmingCharacters(in: .whitespacesAndNewlines) }
        let roots = selectedEnvironment?.roots ?? []
        return roots.first { browseCandidate == $0 || $0 == "/" || browseCandidate.hasPrefix($0 + "/") } ?? roots.first ?? ""
    }

    private var directoryBrowseRoot: String {
        let suggested = directoryStartRoot
        let current = browseStartPath
        guard !suggested.isEmpty else { return current }
        return current == suggested || current.hasPrefix(suggested + "/") ? suggested : current
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    profileCard
                        .disabled(!canWrite || isSaving)
                    executionCard
                        .disabled(!canWrite || isSaving)
                    defaultsCard
                        .disabled(!canWrite || isSaving)
                    instructionsCard
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(canWrite ? (isEditing ? "编辑 Agent" : "新建 Agent") : "Agent")
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if canWrite {
                    AIProviderSettingsSaveBar(
                        title: isEditing ? "保存 Agent" : "创建 Agent",
                        savingTitle: "正在保存…",
                        isSaving: isSaving,
                        isEnabled: canSave,
                        message: message,
                        identifier: "agent-editor-save",
                        backgroundColor: SophiaTheme.canvas,
                        contentWidth: 640,
                        action: save
                    )
                } else if let message {
                    AIProviderSettingsMessageView(message)
                        .padding(12)
                        .background(SophiaTheme.canvas)
                }
            }
        }
        .sophiaSheet(item: $picker) { target in
            pickerSheet(target)
        }
        .interactiveDismissDisabled(isSaving)
        .task {
            do { environments = try await model.executionEnvironments() }
            catch is CancellationError { return }
            catch { message = .failure(aiProviderSettingsErrorDetail(error)) }
            await loadSuggestedWorkdirIfNeeded()
        }
        .task(id: providerRequest) { [request = providerRequest] in
            if let request { await loadProviderCatalog(request) }
        }
        .task(id: manusRequest) { [request = manusRequest] in
            if let request { await loadManusProjects(request) }
        }
        .task(id: workdirLookup) {
            guard let lookup = workdirLookup else { return }
            do {
                try await Task.sleep(for: .milliseconds(300))
                guard let result = try await model.apiClient().resolveAgentWorkdirs([lookup])[lookup], !Task.isCancelled else { return }
                workdirPreview = (lookup, result)
            } catch is CancellationError {
                return
            } catch {
                workdirPreview = (lookup, AgentWorkdirResolution(error: aiProviderSettingsErrorDetail(error)))
            }
        }
        .task(id: avatarSelection) { await loadAvatar(avatarSelection) }
        .task(id: thoughtRequest) { [request = thoughtRequest] in
            if let request { await loadThoughtLevels(request) }
        }
    }

    private var profileCard: some View {
        AIProviderSettingsCard {
            WrappingHStack(spacing: 8, rowSpacing: 4, rowAlignment: .center) {
                Label("基本信息", systemImage: "person.crop.circle")
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .accessibilityAddTraits(.isHeader)
                if agent?.isMainAgent == true {
                    MainAgentBadge()
                }
            }

            let layout = dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                : AnyLayout(HStackLayout(alignment: .bottom, spacing: 12))
            layout {
                avatarField
                    .fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 6) {
                    aiProviderSettingsFieldLabel("名称")
                        .accessibilityHidden(true)
                    TextField("Agent 名称", text: $title)
                        .font(.sophia(.control))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .name)
                        .sophiaSettingsField(focused: focusedField == .name)
                        .accessibilityLabel("名称")
                        .accessibilityIdentifier("agent-editor-title")
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                aiProviderSettingsFieldLabel("描述")
                    .accessibilityHidden(true)
                TextField("可选描述".localizedForApp, text: $agentDescription, axis: .vertical)
                    .font(.sophia(.control))
                    .lineLimit(1...5)
                    .focused($focusedField, equals: .description)
                    .sophiaSettingsField(focused: focusedField == .description)
                    .accessibilityLabel("描述")
                    .accessibilityIdentifier("agent-editor-description")
            }
        }
    }

    private var executionCard: some View {
        AIProviderSettingsCard("执行配置", systemImage: "server.rack") {
            ExecutionEnvironmentPicker(
                environments: environments,
                selection: Binding(get: { environmentID }, set: { value in
                    guard value != environmentID else { return }
                    environmentID = value
                    providerCatalog = nil
                    thoughtResult = nil
                    manusProjectID = ""
                    manusRefresh = 0
                    manusResult = nil
                    if !dynamicWorkdir { workdir = value == "local" ? suggestedWorkdir : "" }
                    defaultAIProviderID = ""
                    defaultModelID = ""
                    defaultThoughtLevel = ""
                }),
                showsTitle: true,
                canSelect: { $0.id == "local" || $0.status == "online" },
                identifier: "agent-editor-environment"
            )

            workdirField
        }
    }

    private var workdirField: some View {
        let label = environmentID == "local" ? "本机工作目录" : "工作目录"
        let canBrowse = !browseStartPath.isEmpty && canBrowseDirectories
        return VStack(alignment: .leading, spacing: 6) {
            aiProviderSettingsFieldLabel(label)
                .accessibilityHidden(true)
            HStack(spacing: 0) {
                TextField("$HOME/projects", text: $workdir)
                    .font(.sophia(.control, design: .monospaced))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focusedField, equals: .workdir)
                    .padding(.leading, 14)
                    .padding(.vertical, 8)
                    .accessibilityLabel(label.localizedForApp)
                    .accessibilityIdentifier("agent-editor-workdir")
                Button {
                    sophiaDismissKeyboard()
                    picker = .directory
                } label: {
                    Image(systemName: "folder")
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .frame(minWidth: 48, minHeight: 48)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canBrowse)
                .opacity(canBrowse ? 1 : 0.45)
                .accessibilityLabel("浏览目录")
                .accessibilityIdentifier("agent-editor-browse")
                .overlay(alignment: .leading) {
                    Rectangle().fill(SophiaTheme.fieldBorder)
                        .frame(width: 1, height: 22)
                        .allowsHitTesting(false)
                }
            }
            .sophiaFieldSurface(focused: focusedField == .workdir)

            if dynamicWorkdir, let workdirError, !workdirError.isEmpty {
                Text(verbatim: workdirError)
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.failed)
                    .textSelection(.enabled)
            } else if dynamicWorkdir, let resolvedWorkdir, !resolvedWorkdir.isEmpty {
                Label {
                    Text(verbatim: resolvedWorkdir)
                        .font(.sophia(.detail, design: .monospaced))
                        .textSelection(.enabled)
                } icon: {
                    Image(systemName: "arrow.turn.down.right")
                        .font(.sophia(.compact, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .foregroundStyle(SophiaTheme.secondaryText)
            } else {
                aiProviderSettingsHint("可填写绝对路径或 $HOME/projects。变量取自所选执行环境。")
            }
        }
    }

    private var avatarField: some View {
        let avatar = AgentAvatarView(
            name: title, url: avatarURL, tint: agent.map { SophiaTheme.agentTint($0) } ?? SophiaTheme.accent,
            size: 48, preview: avatarData.flatMap { UIImage(data: $0) }
        )

        return VStack(alignment: .leading, spacing: 6) {
            aiProviderSettingsFieldLabel("头像")
                .accessibilityHidden(true)
            if canWrite {
                HStack(spacing: 2) {
                    PhotosPicker(selection: $avatarSelection, matching: .images) {
                        avatar
                            .overlay(alignment: .bottomTrailing) {
                                Image(systemName: "photo")
                                    .font(.sophia(.compact, weight: .semibold))
                                    .foregroundStyle(SophiaTheme.onAccent)
                                    .frame(width: 22, height: 22)
                                    .background(SophiaTheme.accent, in: Circle())
                                    .overlay { Circle().strokeBorder(SophiaTheme.surface, lineWidth: 2) }
                                    .offset(x: 3, y: 2)
                            }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(isLoadingAvatar)
                    .accessibilityLabel("选择头像")
                    .accessibilityIdentifier("agent-editor-avatar")

                    if avatarURL != nil || avatarData?.isEmpty == false {
                        Button(role: .destructive) {
                            avatarData = Data()
                        } label: {
                            Image(systemName: "trash")
                                .font(.sophia(.control, weight: .semibold))
                                .foregroundStyle(SophiaTheme.failed)
                                .frame(width: 30, height: 30)
                                .background(SophiaTheme.failed.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(isLoadingAvatar)
                        .accessibilityLabel("移除头像")
                        .accessibilityIdentifier("agent-editor-remove-avatar")
                    }
                }
            } else {
                avatar
            }
        }
    }

    private var defaultsCard: some View {
        AIProviderSettingsCard("默认运行参数", systemImage: "slider.horizontal.3") {
            AIProviderSettingsSelectionRow(
                title: "默认 AI 提供商",
                value: selectedAIProvider.map(aiProviderName) ?? (defaultAIProviderID.isEmpty ? "使用系统默认" : defaultAIProviderID),
                placeholder: defaultAIProviderID.isEmpty,
                identifier: "agent-editor-ai-provider"
            ) { picker = .aiProvider }
            .disabled(!canSelectAIProviderDefaults)
            .opacity(canSelectAIProviderDefaults ? 1 : 0.55)

            if !defaultModelID.isEmpty || !availableModels.isEmpty || (!defaultAIProviderID.isEmpty && isLoadingProviders) {
                AIProviderSettingsSelectionRow(
                    title: "默认模型",
                    value: modelName(defaultModelID),
                    placeholder: defaultModelID.isEmpty,
                    valueLineLimit: nil,
                    identifier: "agent-editor-model"
                ) { picker = .model }
                .disabled(!canSelectModelDefaults)
                .opacity(canSelectModelDefaults ? 1 : 0.55)
            }

            if !defaultAIProviderID.isEmpty {
                AIProviderSettingsSelectionRow(
                    title: "默认思考级别",
                    value: thoughtLevels?.availableThoughtLevels.first { $0.id == defaultThoughtLevel }?.name
                        ?? (defaultThoughtLevel.isEmpty ? "使用 AI 提供商默认" : defaultThoughtLevel),
                    placeholder: defaultThoughtLevel.isEmpty,
                    identifier: "agent-editor-thought-level"
                ) { picker = .thoughtLevel }
                .disabled(!canSelectModelDefaults || isLoadingThoughtLevels)
                if isLoadingThoughtLevels { aiProviderSettingsHint("正在刷新思考等级…") }
                if let error = currentThoughtResult?.error { aiProviderSettingsHint(error).textSelection(.enabled) }
            }

            if usesManus {
                AIProviderSettingsSelectionRow(
                    title: "Manus 项目",
                    value: currentManusResult?.projects.first { $0.id == manusProjectID }?.name
                        ?? (manusProjectID.isEmpty ? "使用适配器默认设置".localizedForApp : manusProjectID),
                    placeholder: manusProjectID.isEmpty,
                    identifier: "agent-editor-manus-project"
                ) { picker = .manusProject }
                .disabled(!canWrite || currentManusResult == nil)
                if canWrite && currentManusResult == nil { aiProviderSettingsHint("正在加载项目…") }
                aiProviderSettingsHint("新任务沿用所选项目的资料和指令，已有任务保持原绑定。")
                if let error = currentManusResult?.error {
                    aiProviderSettingsHint(error).textSelection(.enabled)
                    Button("重试") { manusRefresh += 1 }
                        .accessibilityIdentifier("agent-editor-manus-refresh")
                }
            }
            aiProviderSettingsHint("发送消息前可以改选 AI 提供商、模型和思考级别。")

            if !canReadProviders {
                aiProviderSettingsHint("当前账号缺少 ai-provider.read 权限，无法选择默认 AI 提供商；已有值会保持不变。")
            } else if isLoadingProviders {
                aiProviderSettingsHint("正在加载 AI 提供商和模型…")
            } else if let error = currentCatalog?.error {
                aiProviderSettingsHint(error).textSelection(.enabled)
                Button("重试") { providerRefresh += 1 }
                    .accessibilityIdentifier("agent-editor-provider-retry")
            } else if availableProviders.isEmpty {
                aiProviderSettingsHint("当前没有可用的 AI 提供商。")
            }
            if let error = selectedAIProvider?.error, !error.isEmpty {
                aiProviderSettingsHint(error).textSelection(.enabled)
            }
        }
    }

    private var instructionsCard: some View {
        AIProviderSettingsCard {
            if canWrite {
                AIProviderSettingsTextEditor(
                    title: "首条消息附加 Prompt",
                    text: $instructions,
                    identifier: "agent-editor-instructions",
                    minHeight: 140
                )
                .disabled(isSaving)
            } else {
                aiProviderSettingsFieldLabel("首条消息附加 Prompt")
                Text(instructions)
                    .font(.sophia(.control, design: .monospaced))
                    .textSelection(.enabled)
            }
        }
    }

    @ViewBuilder
    private func pickerSheet(_ target: AgentEditorPicker) -> some View {
        switch target {
        case .directory:
            DirectoryPathPickerView(
                variableName: "工作目录",
                rootDirectory: directoryBrowseRoot,
                initialPath: browseStartPath,
                allowsFileSelection: false,
                navigationTitle: "选择工作目录",
                rootLabel: "浏览根目录",
                accessibilityIdentifierPrefix: "agent-directory-picker",
                environmentID: environmentID
            ) { path in
                if dynamicWorkdir, path == resolvedWorkdir { return }
                workdir = AgentWorkdirLookup.isTemplate(path) ? path.replacingOccurrences(of: "$", with: "$$") : path
            }
            .presentationDetents([.large])
            .sophiaSheetStyle()
        case .aiProvider:
            SophiaChoiceSheet(
                title: "选择默认 AI 提供商",
                choices: [SophiaChoice(id: "", title: "使用系统默认")]
                    + availableProviders.map { SophiaChoice(id: $0.aiProviderId, title: aiProviderName($0), detail: $0.aiProviderId) },
                selection: Binding(
                    get: { selectedAIProvider?.aiProviderId ?? defaultAIProviderID },
                    set: { selection in
                        guard selection != (selectedAIProvider?.aiProviderId ?? defaultAIProviderID) else { return }
                        thoughtResult = nil
                        manusResult = nil
                        defaultModelID = ""
                        defaultThoughtLevel = ""
                        defaultAIProviderID = selection
                    }
                ),
                accessibilityPrefix: "agent-editor-ai-provider-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        case .model:
            SophiaChoiceSheet(
                title: "选择默认模型",
                sections: agentModelSections,
                selection: Binding(
                    get: { defaultModelID },
                    set: { selection in
                        guard selection != defaultModelID else { return }
                        thoughtResult = nil
                        defaultThoughtLevel = ""
                        defaultModelID = selection
                    }
                ),
                accessibilityPrefix: "agent-editor-model-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        case .manusProject:
            SophiaChoiceSheet(
                title: "Manus 项目",
                choices: [SophiaChoice(id: "", title: "使用适配器默认设置".localizedForApp)]
                    + (currentManusResult?.projects ?? []).map { SophiaChoice(id: $0.id, title: $0.name.isEmpty ? $0.id : $0.name, detail: $0.id) },
                selection: $manusProjectID,
                accessibilityPrefix: "agent-editor-manus-project-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        case .thoughtLevel:
            SophiaChoiceSheet(
                title: "默认思考级别",
                choices: [SophiaChoice(id: "", title: "使用 AI 提供商默认")]
                    + (thoughtLevels?.availableThoughtLevels ?? []).map { SophiaChoice(id: $0.id, title: $0.name, detail: $0.description) },
                selection: $defaultThoughtLevel,
                accessibilityPrefix: "agent-editor-thought-level-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private func save() {
        guard canSave else { return }
        isSaving = true
        message = nil
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanDescription = agentDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanWorkdir = workdir.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { @MainActor in
            do {
                let client = try model.apiClient()
                let saved = try await client.saveAgent(id: agent?.id, body: SaveAgentRequest(
                    expectedVersion: agent?.version,
                    title: cleanTitle,
                    description: cleanDescription,
                    workdir: cleanWorkdir,
                    defaultAIProvider: defaultAIProviderID,
                    defaultModel: defaultModelID,
                    defaultThoughtLevel: defaultThoughtLevel,
                    instructions: instructions,
                    avatarBase64: avatarData?.base64EncodedString(),
                    environmentId: environmentID,
                    manusProjectId: manusProjectID
                ))
                onSaved(saved.summary)
                dismiss()
            } catch is CancellationError {
                return
            } catch {
                message = .failure(aiProviderSettingsErrorDetail(error))
                isSaving = false
            }
        }
    }

    private func loadSuggestedWorkdirIfNeeded() async {
        guard environmentID == "local", agent == nil, workdir.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        do {
            let response = try await model.apiClient().defaultAgentWorkdir()
            guard environmentID == "local", workdir.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            workdir = response.workdir
        } catch is CancellationError {
            return
        } catch {
            message = .failure(aiProviderSettingsErrorDetail(error))
        }
    }

    private func loadAvatar(_ selection: PhotosPickerItem?) async {
        guard let selection else { return }
        isLoadingAvatar = true
        message = nil
        defer {
            isLoadingAvatar = false
            avatarSelection = nil
        }
        do {
            guard let data = try await selection.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
                throw APIError(summary: "图片数据无效", detail: "无法读取所选头像。".localizedForApp)
            }
            try Task.checkCancellation()
            avatarData = try ChatAttachmentProcessor.prepareImageUpload(image: image).data
        } catch is CancellationError {
            return
        } catch {
            message = .failure(aiProviderSettingsErrorDetail(error))
        }
    }

    private func loadProviderCatalog(_ request: ProviderCatalogRequest) async {
        do {
            for attempt in 1...15 {
                let response = try await model.aiProviderList(environmentID: request.environmentID)
                guard !Task.isCancelled, request == providerRequest else { return }
                let validating = attempt < 15 && response.aiProviderList.contains {
                    $0.availability == "pending_validation" || $0.availability == "validating"
                }
                providerCatalog = ProviderCatalog(request: request, response: response, validating: validating)
                guard validating else { return }
                try await Task.sleep(for: .seconds(2))
            }
        } catch {
            guard !Task.isCancelled, request == providerRequest else { return }
            providerCatalog = ProviderCatalog(request: request, response: nil, error: aiProviderSettingsErrorDetail(error))
        }
    }

    private func loadThoughtLevels(_ request: ThoughtLevelRequest) async {
        do {
            let state = try await model.relinkACPThoughtLevels(
                aiProviderType: request.providerType,
                modelID: request.modelID,
                environmentID: request.catalog.environmentID == "local" ? nil : request.catalog.environmentID
            )
            guard !Task.isCancelled, request == thoughtRequest else { return }
            thoughtResult = (request, state, nil)
        } catch {
            guard !Task.isCancelled, request == thoughtRequest else { return }
            thoughtResult = (request, nil, aiProviderSettingsErrorDetail(error))
        }
    }

    private func loadManusProjects(_ request: ManusProjectsRequest) async {
        do {
            try await Task.sleep(for: .milliseconds(250))
            let response = try await model.apiClient().manusProjects(environmentID: request.environmentID, workdir: request.workdir)
            guard !Task.isCancelled, request == manusRequest else { return }
            manusResult = (request, response.projects ?? [], nil)
        } catch {
            guard !Task.isCancelled, request == manusRequest else { return }
            manusResult = (request, [], aiProviderSettingsErrorDetail(error))
        }
    }

    private func aiProviderName(_ aiProvider: AIProviderSummary) -> String {
        aiProvider.displayName.isEmpty ? aiProvider.aiProviderId : aiProvider.displayName
    }

    private func modelName(_ id: String) -> String {
        guard !id.isEmpty else { return "使用 AI 提供商默认" }
        return availableModels.first { $0.modelId == id }.map(SophiaChoice.composerModel)?.title
            ?? AIProviderConfigurationDisplay.modelLabel(id) ?? ""
    }
}
