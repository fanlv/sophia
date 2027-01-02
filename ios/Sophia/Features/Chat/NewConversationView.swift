import SwiftUI
import UIKit

struct ChatRoute: Hashable {
    enum HomeSessionFocus: Hashable {
        case message(sessionID: String?)
        case queue
    }

    struct PrefetchedDetail: Hashable {
        let detail: JobDetail

        static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.detail.id == rhs.detail.id && lhs.detail.updatedAt == rhs.detail.updatedAt
                && lhs.detail.lastEventSeq == rhs.detail.lastEventSeq
        }

        func hash(into hasher: inout Hasher) {
            hasher.combine(detail.id)
            hasher.combine(detail.updatedAt)
            hasher.combine(detail.lastEventSeq)
        }
    }

    let summary: JobSummary
    var initialMessage: String?
    /// Stable across SwiftUI destination/view-model reconstruction so the
    /// server can deduplicate a replay of the one-shot initial message.
    var initialMessageID: String?
    var initialAttachments: [PendingUpload]?
    var aiProviderType: String?
    var modelID: String?
    var thoughtLevelID: String?
    var initialImagePaths: [String]?
    var initialFileAttachments: [FileAttachment]?
    var targetSessionID: String?
    var homeSessionFocus: HomeSessionFocus?
    var prefetchedDetail: PrefetchedDetail?

    init(
        summary: JobSummary,
        initialMessage: String? = nil,
        initialMessageID: String? = nil,
        initialAttachments: [PendingUpload]? = nil,
        aiProviderType: String? = nil,
        modelID: String? = nil,
        thoughtLevelID: String? = nil,
        initialImagePaths: [String]? = nil,
        initialFileAttachments: [FileAttachment]? = nil,
        targetSessionID: String? = nil,
        homeSessionFocus: HomeSessionFocus? = nil,
        prefetchedDetail: JobDetail? = nil
    ) {
        self.summary = summary
        self.initialMessage = initialMessage
        self.initialMessageID = initialMessageID
        self.initialAttachments = initialAttachments
        self.aiProviderType = aiProviderType
        self.modelID = modelID
        self.thoughtLevelID = thoughtLevelID
        self.initialImagePaths = initialImagePaths
        self.initialFileAttachments = initialFileAttachments
        self.targetSessionID = targetSessionID
        self.homeSessionFocus = homeSessionFocus
        self.prefetchedDetail = prefetchedDetail.map(PrefetchedDetail.init)
    }
}

struct CreateJobIntentPayload: Equatable {
    var acpMode: String? = nil
    let agentID: String
    let aiProviderType: String
    let modelID: String
    let thoughtLevelID: String?
    let workdir: String
    let bindingVersion: UInt64?
    let environmentID: String?
}

struct CreateJobIntent {
    let id: String
    let payload: CreateJobIntentPayload
}

private struct NewConversationAIProviderModelSelection: Hashable {
    let aiProviderID: String
    let aiProviderType: String
    let modelID: String
    let environmentID: String
}

struct NewConversationView: View {
    @EnvironmentObject private var model: AppModel
    let agentID: String
    @Binding var creating: Bool
    @Binding var createIntent: CreateJobIntent?
    let onCreated: (ChatRoute) -> Void

    /// “选择 AI 提供商”弹窗副标题要显示的版本号与用量。全局单例，跨弹窗复用缓存与节流。
    @ObservedObject private var aiProviderUsageSummaries = AIProviderUsageSummaryStore.shared

    @State private var aiProviders: [AIProviderSummary] = []
    @State private var aiProviderID = ""
    @State private var modelID = ""
    @State private var thoughtLevelID = ""
    @State private var manusDevice = ManusDeviceSelection()
    @State private var preferredThoughtLevelID: String?
    @State private var pendingPresetThoughtLevel: String?
    @State private var hasExplicitConfigurationSelection = false
    @State private var linkedThoughtLevels: AIProviderThoughtLevelState?
    @State private var linkedThoughtLevelSelection: NewConversationAIProviderModelSelection?
    @State private var thoughtLevelRequestID: UUID?
    @State private var message = ""
    @State private var restoredMessageDraft = false
    @State private var sentMessageHistory: [SentMessageHistoryItem] = []
    @State private var pendingAttachments: [PendingUpload] = []
    @State private var attachmentImportCount = 0
    @State private var showsMessageLibrary = false
    @State private var showsConfiguration = false
    @State private var configurationError: PresentedError?
    @State private var providerCatalogResult: ChatProviderCatalogResult?
    @State private var providerCatalogAttempt: UInt = 0
    @State private var waitingForValidation = false
    @State private var validationTimedOut = false
    @State private var localError: PresentedError?
    @State private var composerFocused = false
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var environmentSelection = ""
    @State private var resolvedWorkdirs: [AgentWorkdirLookup: AgentWorkdirResolution] = [:]
    @State private var providerEnvironmentID: String?

    private var agent: AgentSummary? { model.agents.first { $0.id == agentID } }
    private var defaultEnvironmentID: String { agent?.environmentId ?? "local" }
    private var environmentID: String { environmentSelection.isEmpty ? defaultEnvironmentID : environmentSelection }
    private var providerCatalogRequest: ChatProviderCatalogRequest {
        ChatProviderCatalogRequest(environmentID: environmentID, connectionRevision: model.connectionRevision,
                                   attempt: providerCatalogAttempt)
    }
    private var currentProviderCatalog: ChatProviderCatalogResult? {
        providerCatalogResult?.request == providerCatalogRequest ? providerCatalogResult : nil
    }
    private var providerUsageNamespace: String { environmentID == "local" ? model.serverAddress : model.serverAddress + "#" + environmentID }
    private var changesEnvironment: Bool { environmentID != defaultEnvironmentID }
    private var manusDeviceScope: ManusDeviceSelection.Scope {
        .init(connectionGeneration: model.currentConnectionGeneration, environmentID: environmentID, agentID: agentID)
    }
    private var workdirLookup: AgentWorkdirLookup? {
        guard changesEnvironment, model.connectionState.isConnected else { return nil }
        return .forAgent(agent, environmentID: environmentID, revision: model.connectionRevision)
    }
    private var workdir: String {
        if let workdirLookup { return resolvedWorkdirs[workdirLookup]?.workdir ?? "" }
        return agent?.workdir ?? ""
    }
    private var workdirError: String? {
        if let workdirLookup { return resolvedWorkdirs[workdirLookup]?.error }
        return changesEnvironment ? nil : agent?.workdirError
    }
    private var draftAttachments: ChatDraftAttachments { ChatDraftAttachments(local: $pendingAttachments, model: model) }
    private var isImportingAttachments: Bool { attachmentImportCount > 0 || model.chatFileImportCount > 0 }
    private var aiProvider: AIProviderSummary? {
        guard currentProviderCatalog != nil, currentProviderCatalog?.error == nil else { return nil }
        return aiProviders.first { $0.id == aiProviderID }
    }
    private var availableModels: [AIProviderModel] { aiProvider?.models?.availableModels ?? [] }
    private var aiProviderName: String {
        guard let aiProvider else { return "选择 AI 提供商" }
        return aiProvider.displayName.isEmpty ? aiProvider.type : aiProvider.displayName
    }
    private var thoughtLevelSelection: NewConversationAIProviderModelSelection? {
        guard let aiProvider, aiProvider.available, !modelID.isEmpty, aiProvider.models != nil else { return nil }
        return NewConversationAIProviderModelSelection(
            aiProviderID: aiProvider.aiProviderId, aiProviderType: aiProvider.type, modelID: modelID, environmentID: environmentID
        )
    }
    private var isLinkingThoughtLevels: Bool {
        guard let selection = thoughtLevelSelection else { return false }
        return linkedThoughtLevelSelection != selection
    }
    private var cannotCreate: Bool {
        creating
            || !model.connectionState.isConnected
            || isLinkingThoughtLevels
            || isImportingAttachments
            || agentID.isEmpty
            || workdir.isEmpty
            || aiProvider?.available != true
            || (message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draftAttachments.all.isEmpty)
    }
    private var currentCreatePayload: CreateJobIntentPayload? {
        guard let agent, let aiProvider else { return nil }
        return CreateJobIntentPayload(
            acpMode: aiProvider.manusDeviceID(manusDevice.selectedID(in: manusDeviceScope)),
            agentID: agent.id,
            aiProviderType: aiProvider.type,
            modelID: modelID,
            thoughtLevelID: thoughtLevelID.isEmpty ? nil : thoughtLevelID,
            workdir: workdir,
            bindingVersion: agent.bindingVersion, environmentID: environmentSelection.isEmpty ? nil : environmentID
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            if let agent, !composerFocused {
                conversationSummary(agent)
            } else {
                Spacer()
                    .contentShape(Rectangle())
                    .onTapGesture { composerFocused = false }
            }
            aiProviderStatusNotice
                .padding(.horizontal, 12)
            if let workdirError { ChatWorkdirErrorButton(detail: workdirError) }
            composer.tracksChatComposerVisibility()
        }
        .resolvingAgentWorkdirs(workdirLookup.map { [$0] } ?? [], model: model, results: $resolvedWorkdirs)
        .task(id: model.connectionRevision) {
            model.refreshMessagePresets()
            guard model.connectionState.isConnected else { return }
            do {
                environments = try await model.executionEnvironments()
            } catch is CancellationError {
                return
            } catch {
                present(error)
            }
        }
        .task(id: providerCatalogRequest) {
            guard model.connectionState.isConnected, !Task.isCancelled else { return }
            await load(providerCatalogRequest)
        }
        .task(id: thoughtLevelSelection) {
            await refreshThoughtLevels(for: thoughtLevelSelection)
        }
        .onAppear {
            guard !restoredMessageDraft else { return }
            restoredMessageDraft = true
            message = model.restoreNewConversationDraft(in: agentID)
            seedImageEditorUITestAttachmentIfNeeded()
        }
        .onChange(of: message) { _, content in
            guard restoredMessageDraft else { return }
            model.saveNewConversationDraft(content, in: agentID)
        }
        .sheet(item: $localError) { ErrorDetailView(error: $0) }
        .sheet(isPresented: $showsMessageLibrary) {
            MessagePresetHistorySheet(
                currentMessage: $message,
                history: sentMessageHistory,
                onApplyHistory: applyHistory,
                onApplyPreset: { preset, _ in applyPresetConfiguration(preset) }
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private func conversationSummary(_ agent: AgentSummary) -> some View {
        let environment = environments.first { $0.id == environmentID }?.name
            ?? (environmentID == "local" ? "本机".localizedForApp : environmentID)
        let modelName = AIProviderConfigurationDisplay.modelName(
            modelID, aiProviderReference: aiProviderID, aiProviders: aiProviders
        )
        let thought = thoughtLevelChoices.first { $0.id == thoughtLevelID }?.title.localizedForApp
        let configuration = [aiProviderName.localizedForApp, modelName, thought]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return ScrollView {
            VStack(spacing: 12) {
                AgentAvatarView(name: agent.displayName, url: agent.avatarUrl,
                                tint: SophiaTheme.agentTint(agent.id, color: agent.color), size: 48)
                Text("新建对话")
                    .font(.sophia(.headline, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Text(verbatim: "\(agent.displayName) · \(environment)")
                VStack(spacing: 0) {
                    LabeledContent("工作目录") {
                        Text(workdir.isEmpty ? "—" : workdir)
                            .multilineTextAlignment(.trailing)
                            .textSelection(.enabled)
                    }
                    .padding(.vertical, 12)
                    Divider()
                    Button {
                        showsConfiguration = true
                    } label: {
                        HStack {
                            Text("模型")
                            Spacer(minLength: 8)
                            Text(configuration).multilineTextAlignment(.trailing)
                            Image(systemName: "chevron.down").accessibilityHidden(true)
                        }
                        .foregroundStyle(SophiaTheme.primaryText)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(aiProviders.isEmpty || creating)
                    .accessibilityIdentifier("new-conversation-summary-configuration")
                }
                .padding(.horizontal, 14)
                .sophiaRecordListStyle()
                Text("输入第一条消息后创建新任务。")
            }
            .font(.sophia(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(16)
            .frame(maxWidth: 540)
        }
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.center, for: .alignment)
    }

    private var composer: some View {
        let uploads = draftAttachments.all
        return ChatComposerCard {
            if let agent {
                ChatComposerAgentFooter(
                    agentID: agent.id,
                    name: agent.displayName,
                    workdir: workdir,
                    avatarUrl: agent.avatarUrl,
                    color: agent.color, isInHeader: true,
                    dismissKeyboard: { composerFocused = false }
                )
            }
            Divider().overlay(SophiaTheme.divider).padding(.horizontal, 10)
            ChatPendingAttachmentStrip(
                uploads: uploads,
                dismissKeyboard: { composerFocused = false },
                replaceAttachment: draftAttachments.replace,
                presentError: present
            )

            if isImportingAttachments {
                ChatComposerAttachmentProgress()
            }

            ChatComposerInput(
                placeholder: "描述你想完成的事情…",
                text: $message,
                focus: $composerFocused,
                identifier: "new-conversation-message",
                workdir: workdir, environmentID: environmentID
            )

            ChatComposerToolbar {
                ChatExecutionEnvironmentControls(
                    environments: environments,
                    selection: Binding(get: { environmentSelection }, set: { id in
                        environmentSelection = id
                        hasExplicitConfigurationSelection = false
                        pendingPresetThoughtLevel = nil
                    }),
                    defaultEnvironmentID: defaultEnvironmentID, identifier: "new-task-execution-environment"
                )
                if model.can("stats.read") {
                    SystemResourcesCard(environmentID: environmentID, placement: .composer)
                        .layoutValue(key: ChatComposerToolbarControl.self, value: .resources)
                }
            } actions: {
                ChatComposerAttachmentButton(
                    hasAttachments: !uploads.isEmpty,
                    dismissKeyboard: { composerFocused = false },
                    uploads: $pendingAttachments,
                    importCount: $attachmentImportCount,
                    presentError: present,
                    identifier: "new-task-attachment-menu"
                )

                ChatVoiceInputButton(draft: $message, dismissKeyboard: { composerFocused = false })

                ChatComposerHistoryButton(identifier: "new-task-message-history") {
                    composerFocused = false
                    loadSentMessageHistory()
                    showsMessageLibrary = true
                }
            } send: {
                Button {
                    composerFocused = false
                    Task { await create() }
                } label: {
                    if creating {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 44, height: 44)
                    } else {
                        ChatComposerActionIcon(
                            icon: "arrow.up",
                            foreground: cannotCreate ? SophiaTheme.secondaryText : SophiaTheme.onAccent,
                            background: cannotCreate ? SophiaTheme.elevated : SophiaTheme.accent,
                            weight: .bold
                        )
                    }
                }
                .buttonStyle(.plain)
                .disabled(cannotCreate)
                .accessibilityLabel(creating ? Text("正在创建…") : Text("发送消息"))
                .accessibilityIdentifier("new-conversation-create")
            } details: {
                AIProviderUsageStrip(
                    command: aiProvider?.type, displayName: aiProviderName,
                    allowsCodexAccountSwitch: true, environmentID: environmentID,
                    environmentName: environments.first { $0.id == environmentID }?.displayName
                ) {
                    configurationControls
                    ChatComposerDurationChip(label: "0ms")
                    ChatComposerTokenChip(totalTokens: 0, tokenUsageEstimated: true)
                }
            }
            .simultaneousGesture(TapGesture().onEnded { composerFocused = false })
        }
        .disabled(creating)
        .chatComposerDock()
    }

    private var configurationControls: some View {
        Group {
            if currentProviderCatalog == nil || currentProviderCatalog?.error != nil {
                ChatProviderCatalogStatus(error: currentProviderCatalog?.error, identifier: "new-task-provider-catalog") {
                    providerCatalogAttempt &+= 1
                }
            } else {
                ChatModelConfigurationPicker(
                    isPresented: $showsConfiguration, error: $configurationError,
                    identifier: "new-task-model-configuration", providerIconURL: aiProvider?.iconUrl,
                    provider: .init(selection: aiProviderID, name: aiProviderName.localizedForApp,
                                    choices: providerChoices, select: selectAIProvider),
                    model: .init(selection: modelID,
                                 name: AIProviderConfigurationDisplay.modelName(modelID, aiProviderReference: aiProviderID, aiProviders: aiProviders),
                                 choices: availableModels.map(SophiaChoice.composerModel), select: selectModel,
                                 providerDefaultModel: aiProvider?.models?.currentModelId ?? aiProvider?.modelId),
                    thoughtLevel: .init(selection: thoughtLevelID,
                                        name: thoughtLevelChoices.first { $0.id == thoughtLevelID }?.title.localizedForApp,
                                        choices: thoughtLevelChoices, select: selectThoughtLevel, isLoading: isLinkingThoughtLevels),
                    device: ChatModelConfigurationPicker.manusDevice(aiProvider, selection: $manusDevice, scope: manusDeviceScope),
                    dismissKeyboard: { composerFocused = false },
                    loadProviderDetails: loadAIProviderUsageSummaries
                )
            }
        }
    }

    @ViewBuilder
    private var aiProviderStatusNotice: some View {
        if let aiProvider, !aiProvider.available {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if aiProvider.isValidationPending && waitingForValidation {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: aiProvider.isValidationPending ? "clock" : "exclamationmark.triangle.fill")
                    }
                    Text(aiProvider.isValidationPending
                        ? (validationTimedOut ? "AI 提供商验证尚未完成" : "AI 提供商 \(aiProvider.availabilityLabel)，正在自动重试")
                        : "AI 提供商当前不可用")
                        .font(.sophia(.control, weight: .semibold))
                }
                if let error = aiProvider.error, !error.isEmpty {
                    Text(error)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.failed)
                        .textSelection(.enabled)
                }
                if !waitingForValidation {
                    Button("重新检查") { providerCatalogAttempt &+= 1 }
                        .font(.sophia(.detail, weight: .semibold))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private var rowDivider: some View { Divider().overlay(SophiaTheme.divider) }

    private func load(_ request: ChatProviderCatalogRequest) async {
        let requestedEnvironment = request.environmentID
        let preserveSelection = providerEnvironmentID == requestedEnvironment
        providerCatalogResult = nil
        waitingForValidation = false
        validationTimedOut = false
        do {
            var didInitializeSelection = preserveSelection && !aiProviderID.isEmpty
            for attempt in 1...15 {
                try Task.checkCancellation()
                let snapshot = try await model.aiProviderCatalog(environmentID: requestedEnvironment)
                try Task.checkCancellation()
                guard request == providerCatalogRequest else { return }
                try request.checkProbeErrors(in: snapshot)
                guard !snapshot.isEmpty else {
                    throw APIError(summary: "没有可用的 AI 提供商", detail: "GET /api/v1/ai-provider/list 返回空列表。")
                }
                let selectedWasAvailable = aiProvider?.available == true
                aiProviders = snapshot
                providerEnvironmentID = requestedEnvironment
                providerCatalogResult = ChatProviderCatalogResult(request: request)
                if !didInitializeSelection || !snapshot.contains(where: { $0.id == aiProviderID }) {
                    applyAgentDefaults()
                    didInitializeSelection = true
                } else if !hasExplicitConfigurationSelection {
                    // Validation can make the remembered AI Provider available after the first snapshot.
                    applyAgentDefaults()
                } else if !selectedWasAvailable, aiProvider?.available == true {
                    applyInitialConfiguration(includeAgentDefault: true)
                }
                let hasPending = snapshot.contains(where: \.isValidationPending)
                if !hasPending {
                    waitingForValidation = false
                    return
                }
                waitingForValidation = true
                if attempt < 15 { try await Task.sleep(for: .seconds(2)) }
            }
            waitingForValidation = false
            validationTimedOut = true
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, request == providerCatalogRequest else { return }
            waitingForValidation = false
            if currentProviderCatalog == nil {
                providerCatalogResult = ChatProviderCatalogResult(request: request, error: error)
            } else {
                present(error)
            }
        }
    }

    private func applyAgentDefaults() {
        let requested = agent?.defaultAIProvider?.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasAgentDefault = !(requested ?? "").isEmpty
        let remembered = model.lastNewConversationConfiguration
        let rememberedAIProvider = remembered.flatMap { selection in
            aiProviders.first { $0.available && $0.aiProviderId == selection.aiProviderID }
        }
        let fallback = aiProviders.first(where: \.available) ?? aiProviders.first
        if hasAgentDefault, let requested {
            aiProviderID = aiProviders.first(where: {
                $0.available && ($0.type == requested || $0.aiProviderId == requested)
            })?.id ?? fallback?.id ?? ""
        } else if agent != nil {
            aiProviderID = fallback?.id ?? ""
        } else {
            aiProviderID = rememberedAIProvider?.id ?? fallback?.id ?? ""
        }
        let selectedRemembered = agent == nil && !hasAgentDefault && rememberedAIProvider?.id == aiProviderID
        applyInitialConfiguration(includeAgentDefault: true, remembered: selectedRemembered ? remembered : nil)
    }

    private func selectAIProvider(_ id: String) {
        guard aiProviderID != id else { return }
        hasExplicitConfigurationSelection = true
        pendingPresetThoughtLevel = nil
        let previousSelection = thoughtLevelSelection
        aiProviderID = id
        applyInitialConfiguration()
        if let selection = thoughtLevelSelection, selection == previousSelection {
            linkedThoughtLevels = nil
            linkedThoughtLevelSelection = nil
            thoughtLevelID = ""
            Task { await refreshThoughtLevels(for: selection) }
        }
        rememberCurrentConfiguration()
    }

    private func selectModel(_ id: String) {
        guard modelID != id else { return }
        hasExplicitConfigurationSelection = true
        pendingPresetThoughtLevel = nil
        modelID = id
        preferredThoughtLevelID = nil
        invalidateThoughtLevelsIfNeeded()
        rememberCurrentConfiguration()
    }

    private func applyPresetConfiguration(_ preset: MessagePreset) {
        guard preset.hasConfiguration else { return }
        let provider = preset.aiProviderId.flatMap { MessagePreset.aiProvider(in: aiProviders, matching: $0) }
            ?? (preset.aiProviderId == nil ? aiProvider : nil)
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
        if let id = preset.thoughtLevel, provider.models == nil {
            reportPresetConfigurationError(AppLanguage.localizedFormat("请选择模型，以应用预置消息的思考等级 %@。", id))
            return
        }
        let previousModel = modelID
        let previousThought = thoughtLevelID.isEmpty ? preferredThoughtLevelID : thoughtLevelID
        hasExplicitConfigurationSelection = true
        if provider.id != aiProviderID {
            aiProviderID = provider.id
            applyInitialConfiguration()
            if MessagePreset.supportsModel(previousModel, in: provider) {
                modelID = previousModel
            }
        }
        if let id = preset.modelId { modelID = id }

        if let selection = thoughtLevelSelection, linkedThoughtLevelSelection == selection {
            pendingPresetThoughtLevel = nil
            if let id = preset.thoughtLevel {
                guard linkedThoughtLevels?.availableThoughtLevels.contains(where: { $0.id == id }) == true else {
                    reportUnavailablePresetThoughtLevel(id, modelID: modelID)
                    return
                }
                thoughtLevelID = id
                preferredThoughtLevelID = id
            }
        } else {
            pendingPresetThoughtLevel = preset.thoughtLevel
            preferredThoughtLevelID = preset.thoughtLevel ?? previousThought
            invalidateThoughtLevelsIfNeeded()
        }
    }

    private func reportUnavailablePresetThoughtLevel(_ id: String, modelID: String) {
        let name = AIProviderConfigurationDisplay.modelLabel(modelID) ?? ""
        reportPresetConfigurationError(AppLanguage.localizedFormat("模型 %@ 不支持预置消息指定的思考等级 %@。", name, id))
    }

    private func reportPresetConfigurationError(_ detail: String) {
        present(APIError(summary: "无法应用预置消息的模型配置", detail: detail))
    }

    private func rememberCurrentConfiguration() {
        guard let aiProvider, aiProvider.available else { return }
        model.recordNewConversationConfiguration(NewConversationConfiguration(
            aiProviderID: aiProvider.aiProviderId,
            modelID: modelID,
            thoughtLevelID: thoughtLevelID
        ))
    }

    private func applyInitialConfiguration(
        includeAgentDefault: Bool = false,
        remembered: NewConversationConfiguration? = nil
    ) {
        guard let aiProvider else { return }
        let availableModelIDs = availableModels.map(\.modelId)
        let agentMatchesAIProvider = agent?.defaultAIProvider == aiProvider.type || agent?.defaultAIProvider == aiProvider.aiProviderId
        let agentModel = includeAgentDefault && agentMatchesAIProvider ? agent?.defaultModel : nil
        modelID = validID(agentModel, in: availableModelIDs)
            ?? validID(remembered?.modelID, in: availableModelIDs)
            ?? availableModels.first?.modelId
            ?? aiProvider.modelId

        let agentThoughtLevel = includeAgentDefault && agentMatchesAIProvider ? agent?.defaultThoughtLevel : nil
        preferredThoughtLevelID = agentThoughtLevel ?? (modelID == remembered?.modelID ? remembered?.thoughtLevelID : nil)
        invalidateThoughtLevelsIfNeeded()
    }

    private func invalidateThoughtLevelsIfNeeded() {
        guard linkedThoughtLevelSelection != thoughtLevelSelection else { return }
        linkedThoughtLevels = nil
        linkedThoughtLevelSelection = nil
        thoughtLevelID = ""
    }

    private func refreshThoughtLevels(for selection: NewConversationAIProviderModelSelection?) async {
        guard let selection else {
            linkedThoughtLevels = nil
            linkedThoughtLevelSelection = nil
            thoughtLevelRequestID = nil
            thoughtLevelID = ""
            return
        }
        invalidateThoughtLevelsIfNeeded()
        let requestID = UUID()
        thoughtLevelRequestID = requestID
        do {
            let state = try await model.relinkACPThoughtLevels(
                aiProviderType: selection.aiProviderType,
                modelID: selection.modelID,
                environmentID: selection.environmentID
            )
            try Task.checkCancellation()
            guard thoughtLevelSelection == selection, thoughtLevelRequestID == requestID else { return }
            let available = state.availableThoughtLevels.map(\.id)
            linkedThoughtLevels = state
            linkedThoughtLevelSelection = selection
            if let id = pendingPresetThoughtLevel {
                pendingPresetThoughtLevel = nil
                if !available.contains(id) {
                    reportUnavailablePresetThoughtLevel(id, modelID: selection.modelID)
                }
            }
            let rememberedThoughtLevel = preferredThoughtLevelID.flatMap { id in
                id.isEmpty ? "" : validID(id, in: available)
            }
            thoughtLevelID = rememberedThoughtLevel
                ?? validID(state.currentThoughtLevelId, in: available)
                ?? ""
            if hasExplicitConfigurationSelection {
                rememberCurrentConfiguration()
            }
        } catch is CancellationError {
            return
        } catch {
            guard thoughtLevelSelection == selection, thoughtLevelRequestID == requestID else { return }
            pendingPresetThoughtLevel = nil
            linkedThoughtLevels = AIProviderThoughtLevelState(
                availableThoughtLevels: [],
                currentThoughtLevelId: ""
            )
            linkedThoughtLevelSelection = selection
            thoughtLevelID = ""
            if showsConfiguration {
                configurationError = PresentedError(chatConfigurationError: error)
            } else {
                present(error)
            }
        }
    }

    private func validID(_ candidate: String?, in available: [String]) -> String? {
        guard let candidate, available.contains(candidate) else { return nil }
        return candidate
    }

    private var providerChoices: [SophiaChoice] {
        aiProviders.map { item in
            .aiProvider(
                id: item.id,
                title: item.displayName.isEmpty ? item.type : item.displayName,
                command: item.type,
                note: item.available ? nil : item.availabilityLabel,
                disabled: !item.available && item.id != aiProviderID,
                usage: aiProviderUsageSummaries.summary(aiProvider: item, namespace: providerUsageNamespace),
                retry: { Task { await loadAIProviderUsageSummaries() } }
            )
        }
    }

    private var thoughtLevelChoices: [SophiaChoice] {
        guard let levels = linkedThoughtLevels?.availableThoughtLevels, !levels.isEmpty else { return [] }
        return [SophiaChoice(id: "", title: "跟随 AI 提供商", detail: "使用 AI 提供商自身的默认思考等级")]
            + levels.map { SophiaChoice(id: $0.id, title: $0.name, detail: $0.description) }
    }

    /// 打开“选择 AI 提供商”弹窗时读取每个 AI 提供商的版本号与用量：先出缓存，再后台刷新。
    /// 失败不占用节流窗口，所以行内“重试”按钮直接再调一次。
    private func loadAIProviderUsageSummaries() async {
        await aiProviderUsageSummaries.load(aiProviders: aiProviders, model: model, environmentID: environmentID == "local" ? nil : environmentID)
    }

    private func selectThoughtLevel(_ id: String) {
        hasExplicitConfigurationSelection = true
        pendingPresetThoughtLevel = nil
        preferredThoughtLevelID = id
        thoughtLevelID = id
        rememberCurrentConfiguration()
    }

    private func create() async {
        guard !cannotCreate, let aiProvider, let payload = currentCreatePayload else { return }
        guard !ChatComposerReferences(message).files.contains(where: { $0.environmentID != environmentID }) else {
            present(APIError(summary: "请重新引用文件", detail: "文件来自其他执行环境，请重新引用或作为附件发送。".localizedForApp))
            return
        }
        let generation = model.currentConnectionGeneration
        let submittedMessage = message
        let submittedImports = model.importedChatAttachments
        let submittedAttachments = pendingAttachments + submittedImports
        creating = true
        defer { creating = false }
        do {
            if createIntent?.payload != payload {
                createIntent = CreateJobIntent(
                    id: UUID().uuidString.lowercased(),
                    payload: payload
                )
            }
            guard let createIntent else { return }
            let request = CreateJobRequest(
                modelId: payload.modelID,
                aiProviderType: payload.aiProviderType,
                acpThoughtLevel: payload.thoughtLevelID,
                workdir: changesEnvironment ? payload.workdir : nil,
                agentId: payload.agentID,
                clientMessageId: createIntent.id,
                bindingVersion: payload.bindingVersion,
                environmentId: payload.environmentID, acpMode: payload.acpMode
            )
            let jobID = try await model.createJob(request: request)
            guard generation == model.currentConnectionGeneration else { return }
            self.createIntent = nil
            model.recordNewConversationConfiguration(NewConversationConfiguration(
                aiProviderID: aiProvider.aiProviderId,
                modelID: payload.modelID,
                thoughtLevelID: payload.thoughtLevelID ?? ""
            ))
            model.saveNewConversationDraft("", in: agentID)
            model.consumeImportedChatAttachments(submittedImports)
            do {
                sentMessageHistory = try model.recordSentMessage(
                    submittedMessage,
                    attachments: submittedAttachments,
                    agentID: payload.agentID
                )
            } catch {
                model.present(error)
            }
            let now = Int64(Date().timeIntervalSince1970 * 1_000)
            let summary = JobSummary(
                id: jobID,
                title: "新任务",
                modelId: payload.modelID,
                status: "pending",
                mode: "interactive",
                agentId: payload.agentID,
                workdir: payload.workdir,
                createdAt: now,
                updatedAt: now,
                pinnedAt: nil,
                sessionCount: 0,
                scheduleId: nil,
                shareToken: nil,
                aiProviderId: payload.aiProviderType,
                acpMode: payload.acpMode,
                acpThoughtLevel: payload.thoughtLevelID,
                environmentId: payload.environmentID ?? defaultEnvironmentID, agentBindingVersion: payload.bindingVersion
            )
            model.beginOptimisticJobExecution(id: jobID, fallback: summary)
            onCreated(ChatRoute(
                summary: summary,
                initialMessage: submittedMessage.trimmingCharacters(in: .whitespacesAndNewlines),
                initialMessageID: "initial-\(createIntent.id)",
                initialAttachments: submittedAttachments,
                aiProviderType: payload.aiProviderType,
                modelID: payload.modelID,
                thoughtLevelID: payload.thoughtLevelID,
                initialImagePaths: nil,
                initialFileAttachments: nil,
                targetSessionID: nil
            ))
            await model.reloadJobs()
        } catch {
            guard generation == model.currentConnectionGeneration else { return }
            if isDefinitelyRejected(error) {
                createIntent = nil
            }
            present(error)
        }
    }

    private func isDefinitelyRejected(_ error: Error) -> Bool {
        (error as? APIError)?.requestWasRejected == true
    }

    private func loadSentMessageHistory() {
        do {
            sentMessageHistory = try model.sentMessageHistory()
        } catch {
            present(error)
        }
    }

    private func applyHistory(_ item: SentMessageHistoryItem) -> Bool {
        do {
            let attachments = try model.sentMessageHistoryAttachments(for: item)
            message = item.composerContent
            pendingAttachments = attachments
            return true
        } catch {
            present(error)
            return false
        }
    }

    private func seedImageEditorUITestAttachmentIfNeeded() {
#if DEBUG
        guard model.seedsImageEditorUITestAttachment, pendingAttachments.isEmpty else { return }
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 1_200, height: 800), format: format).image { context in
            UIColor(red: 0.12, green: 0.24, blue: 0.48, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 600, height: 800))
            UIColor(red: 0.92, green: 0.58, blue: 0.18, alpha: 1).setFill()
            context.fill(CGRect(x: 600, y: 0, width: 600, height: 800))
        }
        guard let data = image.jpegData(compressionQuality: 0.9) else { return }
        pendingAttachments = [PendingUpload(
            data: data,
            filename: "image-editor-e2e.jpg",
            mimeType: "image/jpeg",
            isImage: true
        )]
#endif
    }

    private func present(_ error: Error) {
        if let error = error as? APIError {
            localError = PresentedError(title: error.summary, detail: error.detail)
        } else {
            localError = PresentedError(title: "操作失败", detail: String(describing: error))
        }
    }
}

/// 对话、任务列表和启动页共用的 Agent 选择器。
struct AgentLaunchPicker: View {
    @Environment(\.dismiss) private var dismiss

    let agents: [AgentSummary]
    let selectedAgentID: String?
    /// 传 true 时在列表首位插入“全部Agent”一行，选中它会回调 nil。
    var includesAllOption: Bool = false
    let accessibilityIdentifierPrefix: String
    let onSelect: (String?) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if agents.isEmpty, !includesAllOption {
                    ContentUnavailableView(
                        "暂无 Agent",
                        systemImage: "square.stack.3d.up.slash"
                    )
                } else {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            if includesAllOption {
                                agentRow(
                                    id: nil,
                                    title: "全部 Agent",
                                    detail: "",
                                    tint: SophiaTheme.accent
                                )
                            }

                            ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                                if index > 0 || includesAllOption {
                                    Divider()
                                        .overlay(SophiaTheme.divider)
                                        .padding(.leading, 62)
                                }
                                agentRow(
                                    id: agent.id,
                                    title: agent.displayName,
                                    detail: agent.workdir.isEmpty ? "未设置本机目录".localizedForApp : agent.workdir,
                                    tint: SophiaTheme.agentTint(agent),
                                    avatarUrl: agent.avatarUrl
                                )
                            }
                        }
                        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .stroke(SophiaTheme.divider.opacity(0.8), lineWidth: 1)
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 8)
                        .padding(.bottom, 20)
                    }
                }
            }
            .background(SophiaTheme.canvas)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text("选择 Agent")
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
    }

    private func agentRow(
        id: String?,
        title: String,
        detail: String,
        tint: Color,
        avatarUrl: String? = nil
    ) -> some View {
        let selected = id == selectedAgentID
        return Button {
            onSelect(id)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                AgentAvatarView(name: title, url: avatarUrl, tint: tint, size: 38)

                VStack(alignment: .leading, spacing: 3) {
                    Text(title.localizedForApp)
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                    Text(detail.localizedForApp)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 8)

                if selected {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accent)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 13)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title)，\(detail)")
        .accessibilityValue(selected ? "已选择" : "")
        .accessibilityHint("选择此Agent并关闭弹窗")
        .accessibilityIdentifier("\(accessibilityIdentifierPrefix)\(id ?? "all")")
    }
}

struct MessagePresetHistorySheet: View {
    @Binding var currentMessage: String
    let history: [SentMessageHistoryItem]
    let onApplyHistory: (SentMessageHistoryItem) -> Bool
    var onApplyPreset: ((MessagePreset, String) -> Void)? = nil

    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss

    private struct RefreshRequest: Equatable {
        let connectionRevision: UInt64
        let canSync: Bool
    }

    private var refreshRequest: RefreshRequest? {
        guard scenePhase == .active, model.canLoadMessagePresets else { return nil }
        return RefreshRequest(connectionRevision: model.connectionRevision, canSync: model.phase == .connected)
    }

    var body: some View {
        let request = refreshRequest
        let snapshot = model.messagePresetSnapshot
        let presets = snapshot.messages ?? []
        let errors = snapshot.errors
        let loading = request?.canSync == true && snapshot.messages == nil && errors.isEmpty
        let hasContent = !presets.isEmpty || !history.isEmpty

        NavigationStack {
            Group {
                if loading && !hasContent {
                    VStack(spacing: 14) {
                        ProgressView()
                            .controlSize(.large)
                            .tint(SophiaTheme.accent)
                        Text("正在读取预置消息…")
                            .font(.sophia(.control))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if !hasContent, errors.isEmpty {
                    ContentUnavailableView("暂无预置消息或历史", systemImage: "text.badge.plus")
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if loading {
                                HStack(spacing: 10) {
                                    ProgressView().controlSize(.small)
                                    Text("正在刷新预置消息…")
                                        .font(.sophia(.detail))
                                }
                                .foregroundStyle(SophiaTheme.secondaryText)
                            }

                            if !errors.isEmpty {
                                messageGroup("加载错误") {
                                    ForEach(Array(errors.enumerated()), id: \.offset) { _, error in
                                        Text(error)
                                            .font(.sophia(.detail, design: .monospaced))
                                            .foregroundStyle(SophiaTheme.failed)
                                            .textSelection(.enabled)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .padding(12)
                                    }
                                }
                            }

                            if !presets.isEmpty {
                                messageGroup("配置消息") {
                                    ForEach(presets) { preset in
                                        presetRow(preset)
                                        if preset.id != presets.last?.id { rowDivider }
                                    }
                                }
                            }

                            if !history.isEmpty {
                                messageGroup("最近发送") {
                                    ForEach(history) { item in
                                        historyRow(item)
                                        if item.id != history.last?.id { rowDivider }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, 20)
                        .padding(.top, 8)
                        .padding(.bottom, 24)
                    }
                }
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("预置消息与历史")
        }
        .task(id: request) {
            guard let request else { return }
            model.refreshMessagePresets()
            while request.canSync && !Task.isCancelled {
                try? await Task.sleep(for: AppModel.messagePresetsRefreshInterval)
                if Task.isCancelled { break }
                model.refreshMessagePresets()
            }
        }
    }

    private func messageGroup<Content: View>(
        _ title: LocalizedStringKey,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)

            LazyVStack(spacing: 0, content: content)
                .sophiaRecordListStyle()
        }
    }

    private var rowDivider: some View {
        Divider()
            .overlay(SophiaTheme.divider)
            .padding(.leading, 50)
            .padding(.trailing, 12)
            .accessibilityHidden(true)
    }

    private func presetRow(_ preset: MessagePreset) -> some View {
        let preview = messagePreview(preset.content)
        let name = preset.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let title = name.isEmpty ? preview : name
        let detail = title == preview ? nil : preview
        let isCommand = preset.content.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")
        return Button { applyPreset(preset) } label: {
            MessageLibraryRow(title: title, subtitle: detail, icon: isCommand ? "terminal" : "text.bubble")
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(detail ?? "")
        .accessibilityHint(currentMessage.isEmpty ? "填入消息输入框" : "追加到当前输入内容")
        .accessibilityIdentifier("message-preset-\(preset.id)")
    }

    private func historyRow(_ item: SentMessageHistoryItem) -> some View {
        let title = historyPreview(item)
        let detail = historySubtitle(item)
        return Button { applyHistory(item) } label: {
            MessageLibraryRow(title: title, subtitle: detail, icon: "clock.arrow.circlepath", tint: SophiaTheme.secondaryText)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(detail)
        .accessibilityHint("替换当前输入内容")
        .accessibilityIdentifier("sent-message-history-item-\(item.id)")
    }

    private func applyPreset(_ preset: MessagePreset) {
        let text = currentMessage.isEmpty ? preset.content : currentMessage + "\n\n" + preset.content
        onApplyPreset?(preset, text)
        currentMessage = text
        dismiss()
    }

    private func applyHistory(_ item: SentMessageHistoryItem) {
        if onApplyHistory(item) { dismiss() }
    }

    private func historyPreview(_ item: SentMessageHistoryItem) -> String {
        let preview = messagePreview(item.composerContent)
        if preview != "（空）".localizedForApp { return preview }
        if item.imageAttachmentCount > 0 { return "[图片]".localizedForApp }
        if item.fileAttachmentCount > 0 { return "[文件]".localizedForApp }
        return preview
    }

    private func historySubtitle(_ item: SentMessageHistoryItem) -> String {
        var parts = [
            Date(timeIntervalSince1970: Double(item.createdAt) / 1_000)
                .formatted(date: .abbreviated, time: .shortened)
        ]
        if item.imageAttachmentCount > 0 {
            parts.append("\("[图片]".localizedForApp) ×\(item.imageAttachmentCount)")
        }
        if item.fileAttachmentCount > 0 {
            parts.append("\("[文件]".localizedForApp) ×\(item.fileAttachmentCount)")
        }
        return parts.joined(separator: " · ")
    }

    private func messagePreview(_ content: String) -> String {
        let value = content
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        guard !value.isEmpty else { return "（空）".localizedForApp }
        return value.count > 120 ? "\(value.prefix(120))…" : value
    }
}

private struct MessageLibraryRow: View {
    @ScaledMetric(relativeTo: .body) private var iconSize = 28.0

    let title: String
    let subtitle: String?
    let icon: String
    var tint = SophiaTheme.accentDeep

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: iconSize, height: iconSize)
                .background(tint.opacity(0.11), in: RoundedRectangle(cornerRadius: 7))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(3)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Image(systemName: "chevron.right")
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}
