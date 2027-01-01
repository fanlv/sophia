import SwiftUI

struct CodexAccountSwitchSheet: View {
    let environmentID: String

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var loaded: (connection: Connection, response: CodexAccountsResponse)?
    @State private var usageReads: [UsageRequest: UsageRead] = [:]
    @State private var failure: PresentedError?
    @State private var loadAttempt = 0
    @State private var switching = false

    private struct Connection: Equatable {
        let serverAddress: String
        let revision: UInt64
    }

    private struct UsageRequest: Hashable {
        let accountID: String?
        let revision: String
        let attempt: Int
    }

    private struct UsageRead {
        var usage: CodexAIProviderUsage?
        var error: String?
    }

    private var connection: Connection {
        Connection(serverAddress: model.serverAddress, revision: model.connectionRevision)
    }

    private var snapshot: CodexAccountsResponse? {
        guard let loaded, loaded.connection == connection else { return nil }
        return loaded.response
    }

    private var alternatives: [CodexAccount] {
        guard let snapshot else { return [] }
        return snapshot.accounts.filter { $0.id != snapshot.current.managedId }
    }

    private var statusMessage: String? {
        if switching { return "正在切换账号…" }
        if failure != nil { return nil }
        guard let snapshot else { return "正在加载 Codex 账号…" }
        guard alternatives.isEmpty else { return nil }
        return snapshot.current.account == nil ? "还没有保存的账号" : "没有其他已保存的账号"
    }

    private var choices: [SophiaChoice] {
        var rows: [SophiaChoice] = []
        if let snapshot {
            rows = alternatives.map { choice(for: $0, current: false, in: snapshot) }
            if let current = snapshot.current.account {
                rows.insert(choice(for: current, current: true, in: snapshot), at: 0)
            }
        }
        if let failure {
            rows.insert(SophiaChoice(
                id: "error",
                title: failure.title,
                footnoteDetail: failure.detail,
                footnoteRetry: snapshot == nil ? { retry() } : nil,
                disabled: true
            ), at: 0)
        }
        return rows
    }

    var body: some View {
        SophiaChoiceSheet(
            title: "切换 Codex 账号",
            choices: choices,
            selection: Binding(get: { "current" }, set: { id in Task { await activate(id) } }),
            accessibilityPrefix: "codex-account-switch-option",
            statusMessage: statusMessage,
            dismissOnSelection: false,
            cardActionTitle: "切换".localized(in: locale)
        )
        .interactiveDismissDisabled(switching)
        .task(id: loadAttempt) { await load() }
        .onChange(of: connection) { _, _ in dismiss() }
    }

    private func choice(for account: CodexAccount, current: Bool, in snapshot: CodexAccountsResponse) -> SophiaChoice {
        let email = AIProviderUsageFormat.trimmed(account.email)
        let title = AIProviderUsageFormat.trimmed(account.name) ?? email
            ?? (account.authType == "api_key" ? "API Key 登录" : "ChatGPT 登录").localizedForApp
        let rowID = current ? "current" : account.id
        let hasSubscription = account.authType == "chatgpt"
        let blockedReason = current ? snapshot.current.blockedReason : nil
        let request = hasSubscription && blockedReason == nil ? UsageRequest(
            accountID: current ? nil : account.id,
            revision: current ? snapshot.liveRevision : snapshot.revision,
            attempt: loadAttempt
        ) : nil
        let read = request.flatMap { usageReads[$0] }
        let usageError = blockedReason ?? read?.error

        return SophiaChoice(
            id: rowID,
            title: title,
            detail: email,
            status: current ? SophiaStatusIndicator(text: "当前使用".localizedForApp, tint: SophiaTheme.accentDeep) : nil,
            footnoteDetail: usageError,
            footnoteRetry: usageError != nil && !switching ? { retry() } : nil,
            disabled: switching || current,
            detailTruncationMode: .middle,
            systemImage: hasSubscription ? "person.fill" : "key.fill",
            supplementaryContent: AnyView(
                usageSummary(read?.usage, rowID: rowID, hasSubscription: hasSubscription, failed: usageError != nil)
                    .task(id: request) {
                        if let request { await loadUsage(request) }
                    }
            )
        )
    }

    private func usageSummary(_ usage: CodexAIProviderUsage?, rowID: String, hasSubscription: Bool, failed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().overlay(SophiaTheme.divider.opacity(0.7))
            if let usage {
                CodexPlanLine(usage: usage, showsCredits: true)
                CodexQuotaBreakdown(usage: usage, compact: true, identifier: "codex-switch-quota-\(rowID)")
            } else if failed {
                Text("用量加载失败")
                    .foregroundStyle(SophiaTheme.failed)
            } else {
                Text(hasSubscription ? "正在读取 Codex 用量…".localized(in: locale) : "订阅用量适用于 ChatGPT 登录。".localized(in: locale))
            }
        }
        .font(.sophia(.compact))
        .foregroundStyle(SophiaTheme.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func retry() {
        guard !switching else { return }
        loaded = nil
        usageReads.removeAll()
        failure = nil
        loadAttempt += 1
    }

    private func load() async {
        let origin = connection
        let attempt = loadAttempt
        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environmentID).codexAccounts()
            guard !Task.isCancelled, origin == connection, attempt == loadAttempt else { return }
            loaded = (origin, response)
            if attempt > 0 { model.codexAccountDidChange(in: environmentID) }
        } catch {
            guard !Task.isCancelled, origin == connection, attempt == loadAttempt else { return }
            present(error, title: "Codex 账号加载失败")
        }
    }

    private func isCurrentUsageRequest(_ request: UsageRequest) -> Bool {
        guard let snapshot, request.attempt == loadAttempt else { return false }
        let revision = request.accountID == nil ? snapshot.liveRevision : snapshot.revision
        return revision == request.revision
    }

    private func loadUsage(_ request: UsageRequest) async {
        guard !Task.isCancelled, isCurrentUsageRequest(request), usageReads[request] == nil else { return }
        let origin = connection
        let read: UsageRead
        do {
            let client = try model.apiClient().forAIProviderSettings(in: environmentID)
            let response = if let accountID = request.accountID {
                try await client.savedCodexAccountUsage(accountID: accountID, revision: request.revision)
            } else {
                try await client.codexAccountUsage(liveRevision: request.revision)
            }
            read = UsageRead(usage: response.usage)
        } catch {
            read = UsageRead(error: (error as? APIError)?.detail ?? String(describing: error))
        }
        guard !Task.isCancelled, origin == connection, isCurrentUsageRequest(request) else { return }
        usageReads[request] = read
    }

    private func activate(_ id: String) async {
        guard !switching, let snapshot else { return }
        let origin = connection
        switching = true
        failure = nil
        defer { switching = false }

        do {
            let response = try await model.apiClient().forAIProviderSettings(in: environmentID).mutateCodexAccount(
                action: "activate",
                accountID: id,
                body: CodexAccountMutation(revision: snapshot.revision, liveRevision: snapshot.liveRevision)
            )
            guard origin == connection else { return }
            usageReads.removeAll()
            loaded = (origin, response)
            model.codexAccountDidChange(in: environmentID)
            if environmentID == "local" { Task { await model.refreshAIProviderCatalog() } }
            if let warning = response.warning, !warning.isEmpty {
                failure = PresentedError(title: "文件已应用，AI 提供商可用性将重新检查。", detail: warning)
            } else {
                dismiss()
            }
        } catch {
            guard origin == connection else { return }
            // The server may have committed a request whose response was lost.
            loaded = nil
            present(error, title: "Codex 账号切换失败")
        }
    }

    private func present(_ error: Error, title: String) {
        failure = PresentedError(title: title, detail: (error as? APIError)?.detail ?? String(describing: error))
    }
}

struct CodexUsageSheet: View {
    let usage: CodexAIProviderUsage
    let loading: Bool
    let error: APIError?
    let refresh: () -> Void
    let switchAccount: (() -> Void)?

    @State private var presentedError: PresentedError?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    CodexPlanLine(usage: usage, showsCredits: false)
                    CodexQuotaBreakdown(usage: usage, compact: false, identifier: "codex-overview")
                    if usage.showsResetCredits {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Label("重置卡", systemImage: "ticket")
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                Spacer()
                                Text("\(usage.resetCredits)").fontWeight(.semibold)
                            }
                            ForEach(Array((usage.resetCreditExpiries ?? []).enumerated()), id: \.offset) { _, expiry in
                                Text(AppLanguage.localizedFormat("%@ 到期", AIProviderUsageFormat.quotaDate(expiry, includesDate: true)))
                                    .font(.sophia(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                            }
                        }
                        .padding(14)
                        .background(SophiaTheme.surface, in: .rect(cornerRadius: 16))
                        .accessibilityElement(children: .combine)
                    }
                    if let error {
                        Button {
                            presentedError = PresentedError(title: error.summary, detail: error.detail)
                        } label: {
                            Label("查看 AI 提供商用量错误", systemImage: "exclamationmark.triangle")
                                .frame(minHeight: 44)
                        }
                        .foregroundStyle(SophiaTheme.failed)
                        .accessibilityIdentifier("codex-overview-error")
                    }
                }
                .font(.sophia(.regular))
                .foregroundStyle(SophiaTheme.primaryText)
                .padding(.horizontal, 20)
                .padding(.vertical, 10)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let switchAccount {
                    Button(action: switchAccount) {
                        Label("切换账号", systemImage: "arrow.left.arrow.right")
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(SophiaTheme.planBadgeBackground, in: .rect(cornerRadius: 14))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
                    .background(SophiaTheme.canvas)
                    .accessibilityIdentifier("codex-overview-switch")
                }
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("Codex 用量")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SophiaRefreshButton(isLoading: loading, action: refresh)
                        .accessibilityIdentifier("codex-overview-refresh")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .sheet(item: $presentedError) { ErrorDetailView(error: $0) }
    }
}

private struct CodexPlanLine: View {
    @Environment(\.locale) private var locale
    let usage: CodexAIProviderUsage
    let showsCredits: Bool

    var body: some View {
        HStack(spacing: 8) {
            if let plan = AIProviderUsageFormat.codexPlan(usage.planType, locale: locale) {
                Text(plan)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(SophiaTheme.planBadgeBackground, in: Capsule())
            }
            if showsCredits {
                if usage.showsResetCredits {
                    Spacer(minLength: 0)
                    Label(AppLanguage.localizedFormat("重置卡 %d 张", usage.resetCredits), systemImage: "ticket")
                }
            } else if let email = AIProviderUsageFormat.trimmed(usage.email) {
                Text(verbatim: email)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
        }
        .font(.sophia(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    }
}

private struct CodexQuotaBreakdown: View {
    let usage: CodexAIProviderUsage
    let compact: Bool
    let identifier: String
    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: compact ? 8 : 12) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 12))
                : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
            if usage.primaryWindow != nil || usage.secondaryWindow != nil {
                layout {
                    if let window = usage.primaryWindow { windowCard(window, key: "primary") }
                    if let window = usage.secondaryWindow { windowCard(window, key: "secondary") }
                }
            }
            if let spend = usage.spendLimit { spendingCard(spend) }
            if !usage.hasQuotaDetails { Text("暂未提供用量") }
        }
        .monospacedDigit()
        .font(.sophia(compact ? .compact : .detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    }

    private func windowCard(_ window: AIProviderUsageWindow, key: String) -> some View {
        let percent = window.usedPercent
        let remaining = AIProviderUsageFormat.percent(100 - percent, locale: locale)
        let name = AIProviderUsageFormat.codexWindowLabel(window.limitWindowSeconds, locale: locale)
        return VStack(alignment: .leading, spacing: compact ? 5 : 10) {
            if compact {
                valueRow(name, value: AppLanguage.localizedFormat("剩余 %@", remaining))
            } else {
                Text(name).font(.sophia(.regular, weight: .medium))
                remainingLabel(remaining, exhausted: percent >= 100)
            }
            QuotaMeter(percent: percent)
            Text(AIProviderUsageFormat.usedLabel(AIProviderUsageFormat.percent(percent, locale: locale), locale: locale))
            if let time = window.resetTimestamp {
                resetTime(time)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 0 : 14)
        .background(compact ? Color.clear : SophiaTheme.surface, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(identifier)-\(key)")
    }

    private func spendingCard(_ spend: CodexAIProviderSpendLimit) -> some View {
        let display = CodexSpendDisplay(spend, locale: locale)
        let used = AIProviderUsageFormat.codexSpendUsed(spend)
        let remaining = spend.remaining ?? spend.limit.flatMap { limit in used.map { max(0, limit - $0) } }
        let title = spend.reached == true ? display.title : "个人支出".localized(in: locale)
        let percent = display.percentLabel.map { AIProviderUsageFormat.usedLabel($0, locale: locale) }
        return VStack(alignment: .leading, spacing: compact ? 6 : 12) {
            valueRow(title, value: percent ?? "")
            if let remaining {
                let balance = AIProviderUsageFormat.codexSpendAmount(remaining, unit: spend.unit, locale: locale)
                remainingLabel(balance, exhausted: spend.reached == true || remaining <= 0)
            }
            if let percent = display.usedPercent { QuotaMeter(percent: percent) }
            if used != nil && spend.limit != nil {
                valueRow("已用".localized(in: locale), value: display.summary)
            } else if used != nil || spend.limit != nil {
                Text(display.summary)
            } else if display.usedPercent == nil && remaining == nil {
                Text("暂未提供用量")
            }
            if let time = spend.resetAt, time > 0 { resetTime(time) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 0 : 16)
        .background(compact ? Color.clear : SophiaTheme.surface, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(identifier)-spend")
    }

    private func remainingLabel(_ value: String, exhausted: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text("剩余").fixedSize()
            Text(value)
                .font(.sophia(compact ? .regular : .display, weight: .semibold))
                .foregroundStyle(exhausted ? SophiaTheme.failed : SophiaTheme.primaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(AppLanguage.localizedFormat("剩余 %@", value))
    }

    private func valueRow(_ name: String, value: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                Text(name)
                Spacer(minLength: 0)
                Text(value).fontWeight(.medium).foregroundStyle(SophiaTheme.primaryText)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                Text(value).fontWeight(.medium).foregroundStyle(SophiaTheme.primaryText)
            }
        }
    }

    private func resetTime(_ time: Int64) -> some View {
        Label(AppLanguage.localizedFormat("%@ 重置", AIProviderUsageFormat.quotaDate(time, includesDate: true)),
              systemImage: "clock")
            .font(.sophia(.compact))
            .fixedSize(horizontal: false, vertical: true)
    }
}
