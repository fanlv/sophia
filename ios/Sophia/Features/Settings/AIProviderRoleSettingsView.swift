import SwiftUI

private enum AgentRole: String, CaseIterable, Identifiable {
    case titleGeneration
    case groupReply
    case imSession

    var id: String { rawValue }

    var title: String {
        switch self {
        case .titleGeneration: "标题生成"
        case .groupReply: "群聊回复"
        case .imSession: "IM 会话"
        }
    }
}

@MainActor
struct AIProviderRoleSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var agents: [AgentSummary] = []
    @State private var settings: AgentRoleSettingsResponse?
    @State private var updates: [String: String] = [:]
    @State private var isLoading = true
    @State private var loadError = ""
    @State private var isSaving = false
    @State private var message: AIProviderSettingsMessage?
    @State private var picker: AgentRole?

    private let legacySelection = ":legacy"
    private var canWrite: Bool { model.can("config.write") }

    var body: some View {
        Group {
            if isLoading {
                AIProviderSettingsLoadingView(title: "正在加载角色配置…")
            } else if !loadError.isEmpty {
                AIProviderSettingsLoadFailure(detail: loadError) { Task { await load() } }
            } else {
                editor
            }
        }
        .background(SophiaTheme.canvas)
        .task {
            if settings == nil { await load() }
        }
        .sophiaSheet(item: $picker) { role in
            SophiaChoiceSheet(
                title: role.title,
                choices: agentChoices(for: role),
                selection: Binding(
                    get: { selection(for: role) },
                    set: { select($0, for: role) }
                ),
                accessibilityPrefix: "ai-provider-role-\(role.id)-picker"
            )
        }
    }

    private var editor: some View {
        ScrollView {
            AIProviderSettingsCard("角色 Agent 配置", systemImage: "person.2.badge.gearshape") {
                aiProviderSettingsHint("各角色使用所选 Agent 的执行环境和默认 AI 配置。")
                ForEach(AgentRole.allCases) { role in
                    let id = selection(for: role)
                    AIProviderSettingsSelectionRow(
                        title: role.title,
                        value: agentName(id),
                        placeholder: id.isEmpty || id == legacySelection,
                        identifier: "ai-provider-role-\(role.id)-agent"
                    ) { picker = role }
                    .disabled(!canWrite || isSaving)
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if canWrite {
                AIProviderSettingsSaveBar(
                    title: "保存角色配置",
                    savingTitle: "正在保存…",
                    isSaving: isSaving,
                    isEnabled: !updates.isEmpty,
                    message: message,
                    identifier: "ai-provider-role-save",
                    action: { Task { await save() } }
                )
            }
        }
    }

    private func savedSelection(for role: AgentRole) -> String {
        settings?.agentIds[role.id] ?? (settings?.legacyRoles?.contains(role.id) == true ? legacySelection : "")
    }

    private func selection(for role: AgentRole) -> String {
        updates[role.id] ?? savedSelection(for: role)
    }

    private func select(_ value: String, for role: AgentRole) {
        updates[role.id] = value == savedSelection(for: role) ? nil : value
        message = nil
    }

    private func agentName(_ id: String) -> String {
        if id.isEmpty { return "未设置" }
        if id == legacySelection { return "沿用旧配置" }
        return agents.first { $0.id == id }?.displayName ??
            String(format: "Agent 不可用（%@）".localizedForApp, id)
    }

    private func agentChoices(for role: AgentRole) -> [SophiaChoice] {
        var choices = [SophiaChoice(id: "", title: "未设置")]
        if savedSelection(for: role) == legacySelection {
            choices.append(SophiaChoice(id: legacySelection, title: "沿用旧配置"))
        }
        let id = selection(for: role)
        if !id.isEmpty && id != legacySelection && !agents.contains(where: { $0.id == id }) {
            choices.append(SophiaChoice(id: id, title: agentName(id), disabled: true))
        }
        choices += agents.map { agent in
            let hasProvider = !(agent.defaultAIProvider ?? "").isEmpty
            return SophiaChoice(
                id: agent.id,
                title: agent.displayName,
                detail: hasProvider ? nil : "未设置默认 AI 提供商",
                disabled: !hasProvider,
                tint: SophiaTheme.agentTint(agent)
            )
        }
        return choices
    }

    private func load() async {
        isLoading = true
        loadError = ""
        defer { isLoading = false }
        do {
            if model.isRunningUITests {
                agents = model.agents
                settings = AgentRoleSettingsResponse(code: 0, agentIds: [:], legacyRoles: nil)
            } else {
                let client = try model.apiClient()
                async let agentList = client.agents()
                async let roles = client.agentRoleSettings()
                let (list, current) = try await (agentList, roles)
                guard !Task.isCancelled else { return }
                agents = list.agents
                settings = current
            }
        } catch {
            if !Task.isCancelled { loadError = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func save() async {
        guard canWrite, !isSaving, !updates.isEmpty else { return }
        isSaving = true
        message = nil
        defer { isSaving = false }
        do {
            if model.isRunningUITests {
                let saved = settings?.agentIds.merging(updates) { _, new in new } ?? updates
                settings = AgentRoleSettingsResponse(code: 0, agentIds: saved, legacyRoles: nil)
            } else {
                settings = try await model.apiClient().saveAgentRoleSettings(updates)
            }
            updates = [:]
            message = .success("已保存".localizedForApp)
        } catch {
            message = .failure(aiProviderSettingsErrorDetail(error))
        }
    }
}
