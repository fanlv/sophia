import SwiftUI
import UIKit

@MainActor
struct ManusAPIKeySettingsView: View {
    private let provider = AIProviderAccountEntry(
        id: "manus", name: "Manus", hasRuntime: true, profiles: nil, loginSync: nil,
        loginImportFile: nil, usage: true, credentialKind: "api_key", regions: nil, website: nil
    )

    var body: some View {
        ScrollView {
            AIProviderAccountsView(provider: provider)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
        }
        .background(SophiaTheme.canvas)
    }
}

@MainActor
struct AIProviderAccountsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.aiProviderSettingsEnvironment) private var environment
    let provider: AIProviderAccountEntry
    var installed = false
    var availability = ""
    var refreshKey = 0
    var onChanged: () async -> Void = {}

    @State private var snapshot: AIProviderAccountSnapshot?
    @State private var usage: AIProviderAccountUsageSnapshot?
    @State private var usageAccount: String?
    @State private var pending = false
    @State private var loadError = ""
    @State private var usageError = ""
    @State private var manusModels: [AIProviderAccountModelsSnapshot.ModelCandidate]?
    @State private var manusModelsCheckedAt: Int64 = 0
    @State private var manusModelsError = ""
    @State private var copiedModelID = ""
    @State private var filter = ""
    @State private var profileForm: ProfileForm?
    @State private var deleting: AIProviderSavedAccount?
    @State private var profileLogin: ProfileLogin?
    @State private var secret = ""
    @State private var sessionJwt = ""
    @State private var region = ""
    @State private var workspace = ""
    @State private var clearingCredential = false
    @State private var clearingSessionJwt = false
    @State private var showsConnection = false
    @State private var loadSequence = 0
    @State private var didSaveManusKey = false
    @State private var didSaveManusJwt = false
    @FocusState private var manusKeyFocused: Bool
    @FocusState private var manusJwtFocused: Bool

    private var shared: Bool { provider.profiles == "shared" }
    private var isManus: Bool { provider.id == "manus" }

    private struct ProfileForm {
        var account: AIProviderSavedAccount?
        var name: String
    }

    private struct ProfileLogin {
        let name: String
        let command: String
        let identity: AIProviderAccountIdentity
    }

    var body: some View {
        Group {
            if isManus {
                manusContent
            } else {
                accountContent
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: model.currentConnectionGeneration) {
            snapshot = nil
            usage = nil
            usageAccount = nil
            manusModels = nil
            manusModelsCheckedAt = 0
            manusModelsError = ""
            copiedModelID = ""
            secret = ""
            sessionJwt = ""
            didSaveManusKey = false
            didSaveManusJwt = false
            await load()
        }
        .onChange(of: refreshKey) { _, _ in Task { await load() } }
        .sophiaSheet(isPresented: $showsConnection) {
            NavigationStack {
                AIProviderAccountConnectionView(provider: provider.id) {
                    await load()
                    await model.refreshAIProviderCatalog()
                }
                .sophiaNavigationTitle("连接状态")
            }
            .sophiaSheetStyle()
        }
        .sophiaConfirmation("删除账号", isPresented: Binding(
            get: { deleting != nil }, set: { if !$0 { deleting = nil } }
        ), presenting: deleting, confirmTitle: "删除账号", tone: .destructive, identifier: "ai-provider-account-delete",
                            onConfirm: { account in Task { await mutate("delete", account: account.id) } }) { account in
            Text(shared
                ? AppLanguage.localizedFormat("删除“%@”的已保存登录？服务端当前的 agy 登录会保留。", account.name)
                : AppLanguage.localizedFormat("删除账号“%@”及其独立目录内的登录和 CLI 会话？删除当前账号后，新会话使用服务端默认账号。", account.name))
        }
        .sophiaConfirmation(isManus ? "移除此执行环境保存的 Manus API Key？" : "移除保存的凭据？",
                            isPresented: $clearingCredential, confirmTitle: "移除凭据",
                            tone: .destructive, identifier: "ai-provider-credential-clear",
                            onConfirm: { Task { await mutate("clear_credential") } }) {
            EmptyView()
        }
        .sophiaConfirmation("移除此执行环境保存的 Manus 会话 JWT？",
                            isPresented: $clearingSessionJwt, confirmTitle: "移除 JWT",
                            tone: .destructive, identifier: "manus-jwt-clear",
                            onConfirm: { Task { await mutate("clear_session_jwt") } }) {
            EmptyView()
        }
    }

    private var manusContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            AIProviderSettingsCard {
                manusStatusRow
                accountErrors
                if let snapshot {
                    aiProviderSettingsDivider()
                    manusKeyForm(configured: snapshot.configured)
                }
            }
            if let snapshot {
                AIProviderSettingsCard {
                    manusJwtStatusRow(snapshot: snapshot)
                    aiProviderSettingsDivider()
                    manusJwtForm(configured: snapshot.sessionJwtConfigured == true)
                }
            }
            if let snapshot {
                AIProviderSettingsCard {
                    manusModelsSection(snapshot: snapshot)
                }
                .accessibilityIdentifier("manus-models-card")
            }
            if usage != nil || !usageError.isEmpty {
                AIProviderSettingsCard { usageSection }
            }
            VStack(alignment: .leading, spacing: 0) {
                Link(destination: URL(string: "https://manus.im/app#settings/developers")!) {
                    HStack(spacing: 10) {
                        Text("在 Manus 创建 API Key")
                            .font(.sophia(.control))
                            .foregroundStyle(SophiaTheme.primaryText)
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.up.right")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .accessibilityHidden(true)
                    }
                    .padding(.vertical, 6)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("ai-provider-account-website")
                aiProviderSettingsDivider()
                DisclosureGroup {
                    aiProviderSettingsHint("如果设置了 MANUS_API_KEY_FILE 或 MANUS_API_KEY，Manus 会优先使用它们。")
                        .padding(.bottom, 12)
                } label: {
                    Text("环境变量优先级")
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .padding(.vertical, 6)
                        .frame(minHeight: 44)
                }
                .tint(SophiaTheme.secondaryText)
                .accessibilityIdentifier("manus-key-environment-priority")
                aiProviderSettingsDivider()
                DisclosureGroup {
                    aiProviderSettingsHint("建议在浏览器无痕窗口登录 manus.im 并切到 Manus 团队空间，打开开发者工具 → Application → Cookies，复制 session_id 的值后直接关闭无痕窗口（不要点退出登录）。单枚约 90 天有效，若执行退出登录或切换账号会提前失效。")
                        .padding(.bottom, 12)
                } label: {
                    Text("如何获取会话 JWT")
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .padding(.vertical, 6)
                        .frame(minHeight: 44)
                }
                .tint(SophiaTheme.secondaryText)
                .accessibilityIdentifier("manus-jwt-guide")
            }
            .padding(.horizontal, 14)
            .sophiaRecordListStyle()
        }
    }

    private var manusStatusRow: some View {
        let configured = snapshot?.configured == true
        let jwtConfigured = snapshot?.sessionJwtConfigured == true
        let title = snapshot.map { $0.configured ? "已保存 API Key" : "尚未在 Sophia 保存 API Key" }
            ?? (loadError.isEmpty ? "正在读取密钥状态…" : "读取失败")
        return HStack(spacing: 10) {
            Image(systemName: "key.fill")
                .font(.sophia(.headline, weight: .semibold))
                .foregroundStyle(configured ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                .frame(width: 40, height: 40)
                .background(configured ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated, in: .rect(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title.localizedForApp)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                aiProviderSettingsHint("密钥保存在所选执行环境。")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if provider.usage == true && (configured || jwtConfigured) {
                Button {
                    Task { await loadUsage() }
                } label: {
                    Label("查看用量", systemImage: "chart.bar")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 36)
                        .background(SophiaTheme.accent.opacity(0.12), in: .rect(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .disabled(pending)
                .accessibilityIdentifier("manus-view-usage-button")
            }
            Menu {
                Button {
                    Task {
                        guard !pending else { return }
                        pending = true
                        defer { pending = false }
                        await load()
                    }
                } label: {
                    Label("刷新密钥状态", systemImage: "arrow.clockwise")
                }
                .accessibilityIdentifier("ai-provider-account-refresh")
                if provider.usage == true {
                    Button { Task { await loadUsage() } } label: {
                        Label("查看用量", systemImage: "chart.bar")
                    }
                    .accessibilityIdentifier("ai-provider-account-usage")
                }
                if configured {
                    Divider()
                    Button(role: .destructive) { clearingCredential = true } label: {
                        Label("移除凭据", systemImage: "trash")
                    }
                    .accessibilityIdentifier("ai-provider-account-clear-credential")
                }
            } label: {
                if pending {
                    ProgressView()
                        .controlSize(.small)
                        .frame(width: 44, height: 44)
                } else {
                    accountIcon("ellipsis")
                }
            }
            .buttonStyle(.plain)
            .disabled(pending)
            .accessibilityLabel("密钥操作")
            .accessibilityIdentifier("manus-key-actions")
        }
    }

    private func manusKeyForm(configured: Bool) -> some View {
        let fieldLabel = (configured ? "更换密钥" : "添加密钥").localizedForApp
        let placeholder = (configured ? "粘贴新 API Key" : "粘贴 API Key").localizedForApp
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                aiProviderSettingsFieldLabel(configured ? "更换密钥" : "添加密钥")
                    .accessibilityHidden(true)
                HStack(spacing: 9) {
                    Image(systemName: "lock")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                    SecureField(fieldLabel, text: $secret, prompt: Text(placeholder).foregroundStyle(SophiaTheme.secondaryText))
                        .textFieldStyle(.plain)
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($manusKeyFocused)
                        .submitLabel(.done)
                        .onSubmit(saveManusKey)
                        .disabled(pending)
                        .accessibilityLabel(fieldLabel)
                        .accessibilityIdentifier("ai-provider-account-secret")
                }
                .sophiaSettingsField(focused: manusKeyFocused)
            }
            Button(action: saveManusKey) {
                Text("保存密钥")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SophiaPrimaryFormButtonStyle())
            .disabled(!canSaveManusKey)
            .accessibilityIdentifier("ai-provider-account-save-credential")
            if didSaveManusKey && loadError.isEmpty {
                Label("密钥已保存，可以返回对话重新发送消息。", systemImage: "checkmark.circle")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.accentDeep)
            }
        }
        .onChange(of: secret) { _, value in
            if !value.isEmpty { didSaveManusKey = false }
        }
    }

    private var canSaveManusKey: Bool {
        !pending && !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func saveManusKey() {
        guard canSaveManusKey else { return }
        let key = secret
        manusKeyFocused = false
        Task { await mutate("save_credential", secret: key) }
    }

    private func manusJwtStatusRow(snapshot: AIProviderAccountSnapshot) -> some View {
        let jwtConfigured = snapshot.sessionJwtConfigured == true
        let expiresAt = snapshot.sessionJwtExpiresAt ?? 0
        let now = Date().timeIntervalSince1970
        let expired = jwtConfigured && expiresAt > 0 && Double(expiresAt) <= now
        let expiryDateText = expiresAt > 0
            ? Date(timeIntervalSince1970: TimeInterval(expiresAt)).formatted(date: .abbreviated, time: .omitted)
            : ""
        let daysLeft = expiresAt > 0 ? max(1, Int(ceil((Double(expiresAt) - now) / 86_400))) : 0
        let subtitle: String = if !jwtConfigured {
            "配置 Manus 登录态 session_id JWT 后，可查看当前用户消耗并获取可用模型列表。".localizedForApp
        } else if expired {
            AppLanguage.localizedFormat("会话 JWT 已于 %@ 过期，请重新获取并保存。", expiryDateText)
        } else if expiresAt > 0 {
            AppLanguage.localizedFormat("有效期至 %@（约剩余 %@ 天）。", expiryDateText, String(daysLeft))
        } else {
            "会话 JWT 保存在所选执行环境，用于查询当前用户消耗与可用模型列表。".localizedForApp
        }
        let iconColor = expired ? SophiaTheme.failed : (jwtConfigured ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
        let iconBg = expired ? SophiaTheme.failed.opacity(0.12) : (jwtConfigured ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated)
        return HStack(spacing: 10) {
            Image(systemName: "checkmark.shield.fill")
                .font(.sophia(.headline, weight: .semibold))
                .foregroundStyle(iconColor)
                .frame(width: 40, height: 40)
                .background(iconBg, in: .rect(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text((jwtConfigured ? "已保存会话 JWT" : "尚未配置会话 JWT").localizedForApp)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Text(subtitle)
                    .font(.sophia(.detail))
                    .foregroundStyle(expired ? SophiaTheme.failed : SophiaTheme.secondaryText)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if jwtConfigured {
                Menu {
                    if provider.usage == true {
                        Button { Task { await loadUsage() } } label: {
                            Label("查看用量", systemImage: "chart.bar")
                        }
                        .accessibilityIdentifier("manus-jwt-view-usage")
                    }
                    Button { Task { await loadManusModels() } } label: {
                        Label("获取模型列表", systemImage: "cpu")
                    }
                    .accessibilityIdentifier("manus-jwt-fetch-models")
                    Divider()
                    Button(role: .destructive) { clearingSessionJwt = true } label: {
                        Label("移除 JWT", systemImage: "trash")
                    }
                    .accessibilityIdentifier("manus-jwt-clear-action")
                } label: {
                    accountIcon("ellipsis")
                }
                .buttonStyle(.plain)
                .disabled(pending)
                .accessibilityLabel("会话 JWT 操作")
                .accessibilityIdentifier("manus-jwt-actions")
            }
        }
    }

    private func manusJwtForm(configured: Bool) -> some View {
        let fieldLabel = (configured ? "更换会话 JWT" : "添加会话 JWT").localizedForApp
        let placeholder = (configured ? "粘贴新的 session_id JWT" : "粘贴 session_id JWT").localizedForApp
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                aiProviderSettingsFieldLabel(configured ? "更换会话 JWT" : "添加会话 JWT")
                    .accessibilityHidden(true)
                HStack(spacing: 9) {
                    Image(systemName: "lock")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                    SecureField(fieldLabel, text: $sessionJwt, prompt: Text(placeholder).foregroundStyle(SophiaTheme.secondaryText))
                        .textFieldStyle(.plain)
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($manusJwtFocused)
                        .submitLabel(.done)
                        .onSubmit(saveManusJwt)
                        .disabled(pending)
                        .accessibilityLabel(fieldLabel)
                        .accessibilityIdentifier("manus-session-jwt-field")
                }
                .sophiaSettingsField(focused: manusJwtFocused)
            }
            Button(action: saveManusJwt) {
                Text("保存 JWT")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SophiaPrimaryFormButtonStyle())
            .disabled(!canSaveManusJwt)
            .accessibilityIdentifier("manus-session-jwt-save")
            if didSaveManusJwt && loadError.isEmpty {
                Label("会话 JWT 已保存，可点击「查看用量」或「获取模型列表」。", systemImage: "checkmark.circle")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.accentDeep)
            }
        }
        .onChange(of: sessionJwt) { _, value in
            if !value.isEmpty { didSaveManusJwt = false }
        }
    }

    private var canSaveManusJwt: Bool {
        !pending && !sessionJwt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func saveManusJwt() {
        guard canSaveManusJwt else { return }
        let token = sessionJwt
        manusJwtFocused = false
        Task { await mutate("save_session_jwt", secret: token) }
    }

    private func formatApproxUSD(_ value: Double) -> String {
        let formatted = value.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
        return "≈ \(formatted)"
    }

    private func manusInternalCostView(_ cost: AIProviderAccountUsageSnapshot.Manus.InternalCost) -> some View {
        let items: [(id: String, title: String, value: Double?)] = [
            ("day", "今天", cost.dayCostUSD),
            ("week", "本周", cost.weekCostUSD),
            ("month", "本月", cost.monthCostUSD),
        ]
        return VStack(alignment: .leading, spacing: 8) {
            Text(AppLanguage.localizedFormat("当前用户消耗 · %@", cost.month))
                .font(.sophia(.detail, weight: .medium))
                .foregroundStyle(SophiaTheme.secondaryText)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 100), spacing: 8, alignment: .topLeading)], alignment: .leading, spacing: 8) {
                ForEach(items, id: \.id) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title.localizedForApp)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                        if let value = item.value {
                            Text(verbatim: formatApproxUSD(value))
                                .font(.sophia(.control, weight: .semibold))
                                .monospacedDigit()
                                .foregroundStyle(SophiaTheme.primaryText)
                        } else {
                            Text("暂无数据")
                                .font(.sophia(.detail, weight: .medium))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(SophiaTheme.elevated, in: .rect(cornerRadius: 10))
                }
            }
        }
        .accessibilityIdentifier("manus-internal-cost")
    }

    private func manusModelsSection(snapshot: AIProviderAccountSnapshot) -> some View {
        let jwtConfigured = snapshot.sessionJwtConfigured == true
        let loaded = manusModels
        let hasModels = (loaded?.isEmpty == false)
        let updatedText: String? = manusModelsCheckedAt > 0
            ? AppLanguage.localizedFormat(
                "上次更新 %@",
                Date(timeIntervalSince1970: Double(manusModelsCheckedAt) / 1000.0).formatted(date: .abbreviated, time: .shortened)
            )
            : nil
        let subtitle: String = if let loaded {
            if loaded.isEmpty {
                "当前账号暂无可选模型。".localizedForApp
            } else {
                [
                    AppLanguage.localizedFormat("已缓存 %d 个候选模型，可在对话模型配置中选择，点击模型 ID 可复制。", loaded.count),
                    updatedText,
                ].compactMap { $0 }.joined(separator: " · ")
            }
        } else if !jwtConfigured {
            "配置会话 JWT 后，可获取当前账号可用的 Manus 模型列表。".localizedForApp
        } else {
            "通过已保存的会话 JWT 获取当前账号可选的主模型与子模型列表。".localizedForApp
        }
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: "cpu")
                    .font(.sophia(.headline, weight: .semibold))
                    .foregroundStyle(hasModels ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                    .frame(width: 40, height: 40)
                    .background(hasModels ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated, in: .rect(cornerRadius: 12))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text("可用模型列表")
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                    Text(subtitle)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    Task { await loadManusModels() }
                } label: {
                    Label((loaded == nil ? "获取模型列表" : "刷新模型列表").localizedForApp, systemImage: "arrow.clockwise")
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(jwtConfigured ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 36)
                        .background(jwtConfigured ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated, in: .rect(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .disabled(pending || !jwtConfigured)
                .accessibilityIdentifier("manus-fetch-models-button")
            }
            if !manusModelsError.isEmpty {
                AIProviderSettingsMessageView(kind: .failure, text: manusModelsError)
                    .textSelection(.enabled)
            }
            if let loaded {
                aiProviderSettingsDivider()
                if loaded.isEmpty {
                    aiProviderSettingsHint("接口未返回可用模型候选，可能当前账号尚未开通模型选择或会话 JWT 不在团队空间。")
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(loaded) { item in
                            manusModelRow(item)
                        }
                    }
                }
            }
        }
    }

    private func manusModelRow(_ item: AIProviderAccountModelsSnapshot.ModelCandidate) -> some View {
        let tierScore = [
            item.codingTier?.isEmpty == false ? item.codingTier : nil,
            item.codingScore.map { $0.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en_US"))) },
        ].compactMap { $0 }.joined(separator: " · ")
        let priceText: String? = if let input = item.inputPrice, let output = item.outputPrice {
            "\(formatModelPrice(input)) / \(formatModelPrice(output))"
        } else {
            nil
        }
        let contextText: String? = if let tokens = item.contextTokens, tokens > 0 {
            AppLanguage.localizedFormat("上下文 %@", formatContextTokens(tokens))
        } else {
            nil
        }
        let speedModes = item.speedModes ?? []
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: item.displayName)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Spacer(minLength: 4)
                if !tierScore.isEmpty {
                    Text(verbatim: tierScore)
                        .font(.sophia(.detail, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(SophiaTheme.accent.opacity(0.12), in: Capsule())
                }
            }
            if item.subModelSelectable || !speedModes.isEmpty {
                HStack(spacing: 6) {
                    if item.subModelSelectable {
                        Text("可作子模型")
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(SophiaTheme.surface, in: Capsule())
                    }
                    ForEach(speedModes, id: \.self) { mode in
                        Text(verbatim: formatSpeedBadge(item, mode: mode))
                            .font(.sophia(.detail))
                            .monospacedDigit()
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(SophiaTheme.surface, in: Capsule())
                    }
                }
            }
            HStack(alignment: .center, spacing: 8) {
                Button {
                    UIPasteboard.general.string = item.id
                    copiedModelID = item.id
                } label: {
                    HStack(spacing: 5) {
                        Text(verbatim: item.id)
                            .font(.sophia(.detail, design: .monospaced))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .lineLimit(1)
                        Text((copiedModelID == item.id ? "已复制" : "复制").localizedForApp)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(SophiaTheme.surface, in: .rect(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("manus-model-copy-\(item.id)")
                Spacer(minLength: 4)
                let meta = [contextText, priceText].compactMap { $0 }.joined(separator: " · ")
                if !meta.isEmpty {
                    Text(verbatim: meta)
                        .font(.sophia(.detail))
                        .monospacedDigit()
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(SophiaTheme.elevated, in: .rect(cornerRadius: 10))
    }

    private func formatContextTokens(_ tokens: Int64) -> String {
        if tokens >= 1_000_000 {
            let millions = Double(tokens) / 1_000_000.0
            if millions.rounded() == millions {
                return "\(Int(millions))M"
            }
            return String(format: "%.1fM", millions)
        }
        if tokens >= 1_000 {
            return "\(Int((Double(tokens) / 1_000.0).rounded()))K"
        }
        return String(tokens)
    }

    private func formatModelPrice(_ value: Double) -> String {
        let formatted = value.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en_US")))
        return "$\(formatted)"
    }

    private func formatSpeedBadge(_ item: AIProviderAccountModelsSnapshot.ModelCandidate, mode: String) -> String {
        let formatMult: (Double) -> String = {
            $0.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en_US"))) + "x"
        }
        if mode == "ultrafast" {
            if let mult = item.ultrafastMultiplier { return "Ultra Fast \(formatMult(mult))" }
            return "Ultra Fast"
        }
        if mode == "fast" {
            if let mult = item.fastMultiplier { return "Fast \(formatMult(mult))" }
            return "Fast"
        }
        return mode
    }

    private var accountContent: some View {
        VStack(alignment: .leading, spacing: 6) {
            identityRow
            if let snapshot {
                if usageAccount == nil && (usage != nil || !usageError.isEmpty) {
                    usageSection
                }
                if provider.profiles == "isolated" || (shared && snapshot.sharedStorage == true) {
                    profilesSection(snapshot)
                }
                if let command = snapshot.signInCommand {
                    DisclosureGroup {
                        commandRow(command)
                    } label: {
                        Text("服务端登录命令")
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .frame(minHeight: 44)
                    }
                    .tint(SophiaTheme.secondaryText)
                    .accessibilityIdentifier("ai-provider-account-sign-in-command")
                }
                if provider.credentialKind != nil {
                    credentialsSection(snapshot)
                }
                if usageAccount != nil && (usage != nil || !usageError.isEmpty) {
                    usageSection
                }
            }
            aiProviderAccountWebsite(provider.website)
        }
    }

    private var identityRow: some View {
        let currentUsageIdentity = usageAccount == nil ? usage?.identity : nil
        let name = snapshot?.current.email ?? snapshot?.current.username ?? currentUsageIdentity?.email ?? currentUsageIdentity?.username
        let details = [snapshot?.current.plan ?? currentUsageIdentity?.plan, snapshot?.current.method]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let connected = snapshot?.current.status == "connected" || (snapshot?.current.status != "signed_out" && availability == "available")
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
                Image(systemName: "person")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(connected ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                    .frame(width: 29, height: 29)
                    .background(connected ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    if let snapshot {
                        Text(name ?? accountStatus(snapshot))
                            .font(.sophia(.control, weight: .semibold))
                            .textSelection(.enabled)
                        if !details.isEmpty || name != nil {
                            aiProviderSettingsHint(details.isEmpty ? accountStatus(snapshot) : details)
                        }
                    } else {
                        Text((loadError.isEmpty ? "正在加载账号…" : "账号信息").localizedForApp)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if installed {
                    if snapshot?.current.status == "signed_out" || availability == "needs_authentication" {
                        action("登录", id: "ai-provider-account-connect") { showsConnection = true }
                    } else {
                        Button { showsConnection = true } label: { accountIcon("person") }
                            .buttonStyle(.plain)
                            .accessibilityLabel("连接状态")
                            .accessibilityIdentifier("ai-provider-account-connect")
                    }
                }
                if provider.usage == true {
                    readAction("刷新用量", symbol: "chart.bar", id: "ai-provider-account-usage") { await loadUsage() }
                        .disabled(provider.credentialKind != nil && snapshot?.configured != true && provider.id != "opencode")
                }
                readAction("刷新账号", symbol: "arrow.clockwise", id: "ai-provider-account-refresh") { await load() }
            }
            accountErrors
            if provider.id == "agy", let snapshot {
                aiProviderSettingsHint("Antigravity 的 ACP 服务和 agy CLI 分别登录。")
                if snapshot.sharedStorage != true {
                    aiProviderSettingsHint("服务端 agy CLI 和 Sophia 使用 AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 时可管理这些账号。")
                }
            }
        }
    }

    @ViewBuilder
    private var accountErrors: some View {
        if let error = snapshot?.currentError, !error.isEmpty {
            AIProviderSettingsMessageView(kind: .failure, text: error)
                .textSelection(.enabled)
        }
        if !loadError.isEmpty {
            AIProviderSettingsMessageView(kind: .failure, text: loadError)
                .textSelection(.enabled)
        }
    }

    private func accountStatus(_ snapshot: AIProviderAccountSnapshot) -> String {
        if snapshot.current.status == "signed_out" || availability == "needs_authentication" {
            return "需要登录".localizedForApp
        }
        if snapshot.current.status == "connected" || availability == "available" {
            return "已连接".localizedForApp
        }
        if snapshot.configured { return "已配置凭据".localizedForApp }
        return "服务器默认账号".localizedForApp
    }

    private func profilesSection(_ snapshot: AIProviderAccountSnapshot) -> some View {
        let filtersAccounts = snapshot.accounts.count > 4
        return VStack(alignment: .leading, spacing: 5) {
            aiProviderDirectoryDivider()
            HStack(spacing: 8) {
                Text("已保存账号")
                    .font(.sophia(.control, weight: .semibold))
                Spacer(minLength: 0)
                if profileForm == nil {
                    Button {
                        profileForm = ProfileForm(name: "")
                    } label: {
                        Label((shared ? "保存当前 agy 账号" : "添加账号").localizedForApp, systemImage: "plus")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(pending || (shared && snapshot.activeId != nil))
                    .accessibilityIdentifier("ai-provider-account-add")
                }
            }
            .frame(minHeight: 38)
            if shared {
                aiProviderSettingsHint("在服务端 agy CLI 切换登录后，刷新账号即可保存新的登录。")
            }
            if filtersAccounts {
                TextField("搜索账号", text: $filter)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("ai-provider-account-search")
            }
            if snapshot.activeId != nil && (!shared || snapshot.systemAccountSaved == true) {
                action("使用系统默认账号", id: "ai-provider-account-system") {
                    Task { await mutate("select") }
                }
            }
            ForEach(snapshot.accounts.filter { !filtersAccounts || filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) }) { account in
                profileRow(account, active: account.id == snapshot.activeId)
            }
            if let profileLogin {
                Divider()
                Text(AppLanguage.localizedFormat("在 Sophia 服务端登录“%@”", profileLogin.name))
                    .font(.sophia(.control, weight: .semibold))
                if let email = profileLogin.identity.email {
                    aiProviderSettingsHint(email).textSelection(.enabled)
                }
                commandRow(profileLogin.command)
            }
            if let form = profileForm {
                TextField("账号名称", text: Binding(get: { profileForm?.name ?? "" }, set: { profileForm?.name = $0 }))
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("ai-provider-account-profile-name")
                HStack {
                    action("保存", id: "ai-provider-account-save-profile") {
                        Task {
                            await mutate(form.account == nil ? "add" : "rename", account: form.account?.id, name: form.name)
                        }
                    }
                    .disabled(form.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    action("取消", id: "ai-provider-account-cancel-profile") { profileForm = nil }
                }
            }
        }
    }

    private func profileRow(_ account: AIProviderSavedAccount, active: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            aiProviderDirectoryDivider()
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(account.name).font(.sophia(.control, weight: .semibold))
                    if active {
                        Label("当前账号", systemImage: "checkmark")
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.accentDeep)
                    }
                }
                Spacer(minLength: 0)
                if !active {
                    action("选择", id: "ai-provider-account-select-\(account.id)") {
                        Task { await mutate("select", account: account.id) }
                    }
                }
                if provider.id == "claude" {
                    action("查看用量", id: "ai-provider-account-usage-\(account.id)") {
                        Task { await loadUsage(account) }
                    }
                }
                Menu {
                    if !shared {
                        Button {
                            Task { await loadLogin(account) }
                        } label: {
                            Label("登录命令", systemImage: "terminal")
                        }
                        .accessibilityIdentifier("ai-provider-account-login-\(account.id)")
                    }
                    Button {
                        profileForm = ProfileForm(account: account, name: account.name)
                    } label: {
                        Label("编辑", systemImage: "pencil")
                    }
                    .accessibilityIdentifier("ai-provider-account-edit-\(account.id)")
                    Button(role: .destructive) {
                        deleting = account
                    } label: {
                        Label("删除", systemImage: "trash")
                    }
                    .accessibilityIdentifier("ai-provider-account-delete-\(account.id)")
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(pending)
                .accessibilityLabel(AppLanguage.localizedFormat("%@ 的账号操作", account.name))
                .accessibilityIdentifier("ai-provider-account-more-\(account.id)")
            }
            .frame(minHeight: 44)
        }
    }

    private func credentialsSection(_ snapshot: AIProviderAccountSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            aiProviderDirectoryDivider()
            Text("订阅凭据").font(.sophia(.control, weight: .semibold))
            if let regions = provider.regions, !regions.isEmpty {
                Picker("服务区域", selection: $region) {
                    ForEach(regions, id: \.self) { option in
                        Text(option == "china" ? "中国站" : "国际站").tag(option)
                    }
                }
                .accessibilityIdentifier("ai-provider-account-region")
            }
            let prompt = provider.credentialKind == "cookie" ? "OpenCode Go API 密钥或会话 Cookie" : "API 密钥"
            SecureField(prompt.localizedForApp, text: $secret)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .disabled(pending)
                .accessibilityIdentifier("ai-provider-account-secret")
            if provider.id == "opencode" {
                TextField("工作区 ID（选填）", text: $workspace, prompt: Text("wrk_…"))
                    .textFieldStyle(.roundedBorder)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("ai-provider-account-workspace")
            }
            HStack {
                action("保存", id: "ai-provider-account-save-credential") {
                    Task {
                        if secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            await mutate("set_workspace")
                        } else {
                            await mutate("save_credential", secret: secret)
                        }
                    }
                }
                .disabled(secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                    (provider.id != "opencode" || workspace.trimmingCharacters(in: .whitespacesAndNewlines) == (snapshot.workspaceId ?? "")))
                if snapshot.configured {
                    action("移除凭据", id: "ai-provider-account-clear-credential", tint: SophiaTheme.failed) {
                        clearingCredential = true
                    }
                }
            }
        }
    }

    private var usageSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !isManus { aiProviderDirectoryDivider() }
            if let usageAccount {
                Text(AppLanguage.localizedFormat("“%@”的用量", usageAccount))
                    .font(.sophia(.control, weight: .semibold))
            }
            if !usageError.isEmpty {
                AIProviderSettingsMessageView(kind: .failure, text: usageError)
                    .textSelection(.enabled)
            }
            if let usage {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 136), spacing: 12, alignment: .topLeading)], alignment: .leading, spacing: 8) {
                    ForEach(Array(usage.windows.enumerated()), id: \.offset) { _, window in
                        usageWindow(window)
                    }
                }
                ForEach(usage.balances ?? []) { balance in
                    aiProviderSettingsHint(AppLanguage.localizedFormat("可用余额 %@ %@", balance.total,
                        balance.currency == "credits" ? "积分".localizedForApp : balance.currency))
                }
                if isManus, let name = usage.identity.email ?? usage.identity.username {
                    aiProviderSettingsHint(name).textSelection(.enabled)
                }
                if let detail = usage.manus {
                    if let cost = detail.internalCost {
                        manusInternalCostView(cost)
                    }
                    if let id = detail.userID { aiProviderSettingsHint("Manus ID · " + id) }
                    if let warning = detail.warning {
                        AIProviderSettingsMessageView(kind: .failure, text: warning)
                    }
                    if let changes = detail.changes, !changes.isEmpty {
                        DisclosureGroup("最近的积分变动".localizedForApp) {
                            ForEach(Array(changes.enumerated()), id: \.offset) { _, item in
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.title ?? item.type)
                                        Text(Date(timeIntervalSince1970: TimeInterval(item.createdAt)), format: .dateTime.year().month().day().hour().minute())
                                            .foregroundStyle(SophiaTheme.secondaryText)
                                    }
                                    Spacer()
                                    Text(verbatim: (item.credits > 0 ? "+" : "") + item.credits.formatted())
                                        .monospacedDigit()
                                }
                                .font(.sophia(.detail))
                            }
                        }
                        .accessibilityIdentifier("manus-credit-history")
                    }
                }
                if let spend = usage.spendLimit, let used = spend.used {
                    aiProviderSettingsHint(spendText(used, limit: spend.limit, unit: spend.unit))
                }
                if let extra = usage.claudeExtra, extra.enabled, let used = extra.usedCredits {
                    aiProviderSettingsHint(spendText(used, limit: extra.monthlyLimit, unit: extra.currency))
                }
            }
        }
    }

    private func accountIcon(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(SophiaTheme.secondaryText)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private func readAction(_ title: String, symbol: String, id: String, run: @escaping () async -> Void) -> some View {
        Button {
            Task { await run() }
        } label: {
            accountIcon(symbol)
        }
        .buttonStyle(.plain)
        .disabled(pending)
        .accessibilityLabel(title.localizedForApp)
        .accessibilityIdentifier(id)
    }

    private func usageWindow(_ window: AIProviderAccountUsageSnapshot.Window) -> some View {
        let hours = window.limitWindowSeconds / 3600
        let period = hours >= 24 && hours % 24 == 0
            ? AppLanguage.localizedFormat("%d 天", hours / 24)
            : hours > 0 ? AppLanguage.localizedFormat("%d 小时", hours) : ""
        let windowLabel = [window.label ?? "", period].filter { !$0.isEmpty }.joined(separator: " · ")
        let label = windowLabel.isEmpty ? "订阅用量".localizedForApp : windowLabel
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(label)
                Spacer()
                Text(window.usedPercent / 100, format: .percent.precision(.fractionLength(0)))
            }
            ProgressView(value: min(100, max(0, window.usedPercent)), total: 100)
                .tint(SophiaTheme.accent)
                .accessibilityLabel(label)
            if window.resetAt > 0 {
                Text(Date(timeIntervalSince1970: Double(window.resetAt)).formatted(date: .abbreviated, time: .shortened))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
        }
        .font(.sophia(.detail))
    }

    private func spendText(_ used: Double, limit: Double?, unit: String?) -> String {
        let amount = [used.formatted(), limit?.formatted()].compactMap { $0 }.joined(separator: " / ")
        return AppLanguage.localizedFormat("已用 %@ %@", amount, unit ?? "")
    }

    private func commandRow(_ command: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(command)
                .font(.sophia(.detail, design: .monospaced))
                .textSelection(.enabled)
            action("复制", id: "ai-provider-account-copy-command") { UIPasteboard.general.string = command }
        }
    }

    private func action(_ title: String, id: String, tint: Color = SophiaTheme.accent, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title.localizedForApp)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(tint)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(pending)
        .accessibilityIdentifier(id)
    }

    private func load() async {
        let generation = model.currentConnectionGeneration
        loadSequence += 1
        let sequence = loadSequence
        loadError = ""
        do {
            let next = try await model.apiClient().forAIProviderSettings(in: environment?.id).aiProviderAccount(provider: provider.id)
            guard generation == model.currentConnectionGeneration, sequence == loadSequence, !Task.isCancelled else { return }
            if snapshot?.activeId != next.activeId || snapshot?.current.email != next.current.email ||
                snapshot?.current.username != next.current.username || snapshot?.revision != next.revision {
                usage = nil
                usageAccount = nil
                usageError = ""
                manusModelsError = ""
                copiedModelID = ""
                didSaveManusKey = false
                didSaveManusJwt = false
            }
            if isManus {
                if let checkedAt = next.manusModelsCheckedAt, checkedAt > 0 {
                    manusModels = next.manusModels ?? []
                    manusModelsCheckedAt = checkedAt
                } else if let cached = next.manusModels, !cached.isEmpty {
                    manusModels = cached
                    manusModelsCheckedAt = 0
                } else {
                    manusModels = nil
                    manusModelsCheckedAt = 0
                }
            }
            snapshot = next
            region = next.region ?? provider.regions?.first ?? ""
            workspace = next.workspaceId ?? ""
        } catch {
            guard generation == model.currentConnectionGeneration, sequence == loadSequence, !Task.isCancelled else { return }
            loadError = aiProviderSettingsErrorDetail(error)
        }
    }

    private func loadLogin(_ account: AIProviderSavedAccount) async {
        guard !pending else { return }
        pending = true
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environment?.id).aiProviderAccount(provider: provider.id, profile: account.id)
            guard generation == model.currentConnectionGeneration else { return }
            if let command = response.profileSignInCommand {
                profileLogin = ProfileLogin(name: account.name, command: command, identity: response.current)
            }
            loadError = response.currentError ?? ""
        } catch {
            if generation == model.currentConnectionGeneration { loadError = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func loadUsage(_ account: AIProviderSavedAccount? = nil) async {
        guard !pending else { return }
        pending = true
        usage = nil
        usageAccount = account?.name
        usageError = ""
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let next = try await model.apiClient().forAIProviderSettings(in: environment?.id).aiProviderAccountUsage(provider: provider.id, profile: account?.id)
            guard generation == model.currentConnectionGeneration else { return }
            usage = next
        } catch {
            guard generation == model.currentConnectionGeneration else { return }
            usage = nil
            usageError = aiProviderSettingsErrorDetail(error)
        }
    }

    private func loadManusModels() async {
        guard !pending else { return }
        pending = true
        manusModelsError = ""
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let next = try await model.apiClient().forAIProviderSettings(in: environment?.id).aiProviderAccountModels(provider: provider.id)
            guard generation == model.currentConnectionGeneration else { return }
            manusModels = next.models
            manusModelsCheckedAt = next.checkedAt
            await onChanged()
            await model.refreshAIProviderCatalog()
        } catch {
            guard generation == model.currentConnectionGeneration else { return }
            manusModelsError = aiProviderSettingsErrorDetail(error)
        }
    }

    private func mutate(_ action: String, account: String? = nil, name: String? = nil, secret: String? = nil) async {
        guard !pending, let snapshot else { return }
        pending = true
        didSaveManusKey = false
        didSaveManusJwt = false
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            try await model.apiClient().forAIProviderSettings(in: environment?.id).mutateAIProviderAccount(provider: provider.id, body: AIProviderAccountMutation(
                action: action, revision: snapshot.revision, accountId: account, name: name,
                region: action == "save_credential" ? region : nil, secret: secret,
                workspaceId: provider.id == "opencode" && ["save_credential", "set_workspace"].contains(action) ? workspace : nil
            ))
            guard generation == model.currentConnectionGeneration else { return }
            profileForm = nil
            profileLogin = nil
            usage = nil
            usageAccount = nil
            usageError = ""
            manusModelsError = ""
            copiedModelID = ""
            if action == "save_session_jwt" || action == "clear_session_jwt" {
                self.sessionJwt = ""
            } else {
                self.secret = ""
            }
            await load()
            guard generation == model.currentConnectionGeneration else { return }
            didSaveManusKey = isManus && action == "save_credential" && loadError.isEmpty && self.snapshot?.configured == true
            didSaveManusJwt = isManus && action == "save_session_jwt" && loadError.isEmpty && self.snapshot?.sessionJwtConfigured == true
            if isManus && (action == "save_session_jwt" || action == "clear_session_jwt") {
                model.manusUsageDidChange(in: environment?.id)
            }
            await onChanged()
            let deletedActiveProfile = action == "delete" && provider.profiles == "isolated" && account == snapshot.activeId
            let changedRuntimeKey = provider.hasRuntime && provider.credentialKind == "api_key"
                && (action == "save_credential" || action == "clear_credential")
            if action == "select" || deletedActiveProfile || changedRuntimeKey {
                await model.refreshAIProviderCatalog()
            }
        } catch {
            if generation == model.currentConnectionGeneration { loadError = aiProviderSettingsErrorDetail(error) }
        }
    }
}

@MainActor @ViewBuilder
func aiProviderAccountWebsite(_ website: URL?, title: LocalizedStringKey = "提供商网站") -> some View {
    if let website, website.scheme == "https" {
        Link(destination: website) {
            Label(title, systemImage: "arrow.up.right")
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(minHeight: 44)
        }
        .accessibilityIdentifier("ai-provider-account-website")
    }
}

@MainActor
private struct AIProviderAccountConnectionView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.aiProviderSettingsEnvironment) private var environment
    let provider: String
    let onChanged: @MainActor () async -> Void
    @State private var info: AIProviderAuthenticationInfo?
    @State private var attempt: AIProviderAuthenticationInfo.Attempt?
    @State private var feedback = ""
    @State private var failure = ""
    @State private var pending = false

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                AIProviderSettingsCard {
                    if pending { ProgressView() }
                    if !feedback.isEmpty { aiProviderSettingsHint(feedback) }
                    if !failure.isEmpty {
                        AIProviderSettingsMessageView(kind: .failure, text: failure).textSelection(.enabled)
                    }
                    ForEach(info?.methods ?? []) { method in
                        methodRow(method)
                    }
                    if let output = attempt?.output, !output.isEmpty {
                        Text(output).font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
                    }
                    ForEach(validLinks, id: \.self) { url in
                        Link("打开登录链接", destination: url)
                            .accessibilityIdentifier("ai-provider-account-auth-link")
                        Button("复制登录链接") { UIPasteboard.general.string = url.absoluteString }
                            .accessibilityIdentifier("ai-provider-account-auth-copy-link")
                    }
                    if let environment, validLinks.contains(where: Self.usesLocalCallback) {
                        aiProviderSettingsHint(AppLanguage.localizedFormat("登录链接使用本机回调，请在「%@」上打开。", environment.displayName))
                    }
                    if let attempt, attempt.running {
                        Button("取消登录") { Task { await cancel(attempt) } }
                            .accessibilityIdentifier("ai-provider-account-auth-cancel")
                    }
                    Button("检查可用性") { Task { await verify() } }
                        .disabled(pending || attempt?.running == true)
                        .accessibilityIdentifier("ai-provider-account-auth-verify")
                }
            }
            .padding(18)
        }
        .background(SophiaTheme.canvas)
        .task { await open() }
        .task(id: attempt?.id) {
            guard let attempt, attempt.running else { return }
            await observe(attempt.id)
        }
    }

    private var validLinks: [URL] {
        (attempt?.links ?? []).compactMap {
            guard let url = URL(string: $0.url), ["https", "http"].contains(url.scheme ?? ""), url.host != nil else { return nil }
            return url
        }
    }

    private static func usesLocalCallback(_ url: URL) -> Bool {
        func isLoopback(_ url: URL?) -> Bool {
            ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url?.host ?? "")
        }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        return isLoopback(url) || query.contains { isLoopback($0.value.flatMap(URL.init(string:))) }
    }

    private func methodRow(_ method: AIProviderAuthenticationInfo.Method) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if method.type == "aiProvider" {
                Button(method.name) { Task { await start(method.id) } }
                    .disabled(pending || attempt?.running == true)
                    .accessibilityIdentifier("ai-provider-account-auth-\(method.id)")
            } else {
                Text(method.name).font(.sophia(.control, weight: .semibold))
            }
            if let description = method.description { aiProviderSettingsHint(description) }
            if let command = method.command {
                Text(command).font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
            }
            if let variables = method.environment, !variables.isEmpty {
                Text(variables.joined(separator: ", ")).font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
            }
        }
    }

    private func open() async {
        pending = true
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environment?.id).aiProviderAuthentication(provider: provider)
            guard generation == model.currentConnectionGeneration, !Task.isCancelled else { return }
            info = response
            attempt = response.attempt
        } catch {
            if generation == model.currentConnectionGeneration, !Task.isCancelled { failure = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func start(_ method: String) async {
        guard let revision = info?.revision else { return }
        pending = true
        failure = ""
        feedback = ""
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environment?.id).startAIProviderAuthentication(provider: provider, revision: revision, method: method)
            guard generation == model.currentConnectionGeneration else { return }
            attempt = response.attempt
        } catch {
            if generation == model.currentConnectionGeneration { failure = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func observe(_ id: String) async {
        let generation = model.currentConnectionGeneration
        do {
            let client = try model.apiClient().forAIProviderSettings(in: environment?.id)
            while !Task.isCancelled && generation == model.currentConnectionGeneration {
                try await Task.sleep(for: .seconds(1))
                let response = try await client.aiProviderAuthentication(provider: provider, attempt: id)
                guard generation == model.currentConnectionGeneration, !Task.isCancelled,
                      let updated = response.attempt, updated.id == id else { return }
                attempt = updated
                if !updated.running {
                    failure = updated.error ?? ""
                    if updated.status == "available" {
                        feedback = "已连接".localizedForApp
                        await onChanged()
                    }
                    return
                }
            }
        } catch {
            if generation == model.currentConnectionGeneration, !Task.isCancelled { failure = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func cancel(_ attempt: AIProviderAuthenticationInfo.Attempt) async {
        let generation = model.currentConnectionGeneration
        do {
            try await model.apiClient().forAIProviderSettings(in: environment?.id).cancelAIProviderAuthentication(provider: provider, attempt: attempt.id)
        } catch {
            if generation == model.currentConnectionGeneration { failure = aiProviderSettingsErrorDetail(error) }
        }
    }

    private func verify() async {
        pending = true
        defer { pending = false }
        let generation = model.currentConnectionGeneration
        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environment?.id).revalidateAIProvider(aiProviderID: provider, revision: info?.revision)
            guard generation == model.currentConnectionGeneration else { return }
            feedback = response.validation?.success == true ? "已连接".localizedForApp : "需要登录".localizedForApp
            failure = response.validation?.error ?? response.warning ?? ""
            await onChanged()
        } catch {
            if generation == model.currentConnectionGeneration { failure = aiProviderSettingsErrorDetail(error) }
        }
    }
}
