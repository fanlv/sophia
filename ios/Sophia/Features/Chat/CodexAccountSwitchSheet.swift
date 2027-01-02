import SwiftUI

struct CodexAccountSwitchSheet: View {
    let environmentID: String
    let environmentName: String?
    let canSwitchAccounts: Bool
    let currentUsage: CodexAIProviderUsage?
    let usageLoading: Bool
    let usageError: APIError?
    let refreshUsage: () -> Void

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var loaded: (connection: Connection, response: CodexAccountsResponse)?
    @State private var usageReads: [UsageRequest: UsageRead] = [:]
    @State private var failure: PresentedError?
    @State private var errorDetail: PresentedError?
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

    private var currentTitle: String {
        let location = environmentID == "local" ? "本机".localized(in: locale) : environmentName
        return [location, "当前账号".localized(in: locale)].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        NavigationStack {
            ScrollView(.vertical) { accountSections }
            .sophiaSheetRoot(Text("切换 Codex 账号"), onDismiss: close)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton("关闭", icon: "xmark", identifier: "codex-account-switch-close", action: close)
                        .disabled(switching)
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.fraction(0.82), .large])
        .sophiaSheetStyle(onSwipeBack: close)
        .interactiveDismissDisabled(switching)
        .sheet(item: $errorDetail) { ErrorDetailView(error: $0) }
        .task(id: loadAttempt) {
            if canSwitchAccounts { await load() }
        }
        .onChange(of: connection) { _, _ in dismiss() }
        .onChange(of: canSwitchAccounts) { _, _ in dismiss() }
    }

    private var accountSections: some View {
        VStack(alignment: .leading, spacing: 24) {
            if let failure {
                let onRetry: (() -> Void)? = snapshot == nil ? { retry() } : nil
                errorRow(failure, id: "accounts", onRetry: onRetry)
            }
            if switching {
                status("正在切换账号…")
            }
            if canSwitchAccounts {
                managedSections
            } else {
                section(currentTitle) { card(nil, current: true, in: nil) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 10)
        .padding(.bottom, 24)
    }

    @ViewBuilder
    private var managedSections: some View {
        if let snapshot {
            if let current = snapshot.current.account {
                section(currentTitle) { card(current, current: true, in: snapshot) }
            }
            if alternatives.isEmpty {
                let message: LocalizedStringKey = snapshot.current.account == nil ? "暂无 Codex 账号" : "没有其他已保存的账号"
                status(message)
            } else {
                section("其他已保存的账号".localized(in: locale)) {
                    ForEach(alternatives) { account in
                        card(account, current: false, in: snapshot)
                    }
                }
            }
        } else if failure == nil {
            status("正在加载 Codex 账号…")
        }
    }

    private func close() {
        guard !switching else { return }
        dismiss()
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: title)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .padding(.horizontal, 6)
                .accessibilityAddTraits(.isHeader)
            LazyVStack(spacing: 12, content: content)
        }
    }

    private func card(_ account: CodexAccount?, current: Bool, in snapshot: CodexAccountsResponse?) -> some View {
        let rowID = current ? "current" : account?.id ?? ""
        let blockedReason = current ? snapshot?.current.blockedReason : nil
        let request: UsageRequest? = if let account, let snapshot, account.authType == "chatgpt", blockedReason == nil {
            UsageRequest(accountID: current ? nil : account.id,
                         revision: current ? snapshot.liveRevision : snapshot.revision, attempt: loadAttempt)
        } else {
            nil
        }
        let read = request.flatMap { usageReads[$0] }
        let usage = canSwitchAccounts ? read?.usage : currentUsage
        let email = AIProviderUsageFormat.trimmed(account?.email) ?? AIProviderUsageFormat.trimmed(usage?.email)
        let apiKey = account?.authType == "api_key"
        let name = AIProviderUsageFormat.trimmed(account?.name) ?? email
            ?? (apiKey ? "API Key 登录" : "Codex 账号").localized(in: locale)
        let plan = apiKey ? "API Key 登录".localized(in: locale) : AIProviderUsageFormat.codexPlan(usage?.planType, locale: locale)
        let problem = canSwitchAccounts ? blockedReason ?? read?.error : usageError?.detail
        let identity = accountIdentity(name: name, email: email == name ? nil : email, plan: plan, apiKey: apiKey, current: current)
            .accessibilityElement(children: .combine)
        let identifier = "codex-account-switch-option-\(rowID)"

        return VStack(alignment: .leading, spacing: 4) {
            if current {
                identity
                    .accessibilityAddTraits(.isSelected)
                    .accessibilityIdentifier(identifier)
            } else if let account {
                Button {
                    Task { await activate(account.id) }
                } label: {
                    identity.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(switching)
                .accessibilityHint("切换到此账号")
                .accessibilityIdentifier(identifier)
            }
            if let usage, usage.hasQuotaDetails || usage.showsResetCredits {
                CodexUsageIndicators(usage: usage, identifierPrefix: "codex-switch-quota-\(rowID)", style: .account)
            }
            if let problem {
                errorRow(PresentedError(title: blockedReason == nil ? "用量加载失败" : "账号状态异常", detail: problem), id: rowID,
                         onRetry: canSwitchAccounts ? retry : refreshUsage)
            } else if apiKey {
                cardNote("无订阅额度")
            } else if (request != nil && read == nil) || (!canSwitchAccounts && usageLoading && usage == nil) {
                cardNote("正在读取 Codex 用量…")
            } else if usage?.hasQuotaDetails != true && usage?.showsResetCredits != true {
                cardNote("暂未提供用量")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: .rect(cornerRadius: 18))
        .overlay {
            RoundedRectangle(cornerRadius: 18)
                .strokeBorder(current ? SophiaTheme.accentDeep.opacity(0.35) : SophiaTheme.fieldBorder)
                .allowsHitTesting(false)
        }
        .task(id: request) {
            if let request { await loadUsage(request) }
        }
    }

    private func accountIdentity(name: String, email: String?, plan: String?, apiKey: Bool, current: Bool) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 10) {
                Image(systemName: apiKey ? "key" : "person.crop.circle")
                    .font(.sophia(.large))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: name).font(.sophia(.regular, weight: .semibold))
                    if let email {
                        Text(verbatim: email)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                            .truncationMode(.middle)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: 8) {
                if let plan {
                    Text(verbatim: plan)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(SophiaTheme.planBadgeBackground, in: .rect(cornerRadius: 9))
                }
                if current {
                    Image(systemName: "checkmark")
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: "chevron.right")
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                }
            }
            .font(.sophia(.detail, weight: .semibold))
            .foregroundStyle(SophiaTheme.accentDeep)
        }
        .foregroundStyle(SophiaTheme.primaryText)
        .frame(minHeight: 44)
    }

    private func status(_ message: LocalizedStringKey) -> some View {
        Text(message)
            .font(.sophia(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(.horizontal, 6)
    }

    private func cardNote(_ message: LocalizedStringKey) -> some View {
        Text(message)
            .font(.sophia(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(.vertical, 5)
    }

    private func errorRow(_ error: PresentedError, id: String, onRetry: (() -> Void)?) -> some View {
        HStack(spacing: 8) {
            Button {
                errorDetail = error
            } label: {
                Label(error.title.localized(in: locale), systemImage: "exclamationmark.triangle")
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .foregroundStyle(SophiaTheme.failed)
            .accessibilityHint("查看错误详情")
            .accessibilityIdentifier("codex-account-switch-error-\(id)")
            if let onRetry {
                Spacer(minLength: 0)
                toolbarButton("重试", icon: "arrow.clockwise", identifier: "codex-account-switch-retry-\(id)", action: onRetry)
                    .disabled(switching)
            }
        }
        .font(.sophia(.detail))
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
        guard canSwitchAccounts, !switching, let snapshot else { return }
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
