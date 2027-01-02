import SwiftUI

private extension AIProviderProxyState {
    var label: String {
        switch self {
        case .uninstalled: "内核未安装"
        case .disabled: "代理已停用"
        case .starting: "正在启动代理…"
        case .ready: "代理已就绪"
        case .maintenance: "代理维护中"
        case .error: "代理不可用"
        }
    }

    var color: Color {
        switch self {
        case .ready: SophiaTheme.accentDeep
        case .starting, .maintenance: SophiaTheme.warning
        case .error: SophiaTheme.failed
        case .uninstalled, .disabled: SophiaTheme.secondaryText
        }
    }
}

private extension AIProviderProxyNode {
    var delayOrder: Int {
        guard let test else { return .max - 1 }
        return test.error == nil ? test.delayMs : .max
    }

    var testLabel: String {
        guard let test else { return "未测速".localizedForApp }
        return test.error == nil ? AppLanguage.localizedFormat("%d ms", test.delayMs) : "连接失败".localizedForApp
    }

    var testColor: Color {
        guard let test else { return SophiaTheme.secondaryText }
        if test.error != nil { return SophiaTheme.failed }
        if test.delayMs < 200 { return SophiaTheme.accentDeep }
        return test.delayMs < 500 ? SophiaTheme.warning : SophiaTheme.chartOrange
    }
}

@MainActor
struct AIProviderProxySettingsView: View {
    let environmentID: String?
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale
    @State private var status: AIProviderProxyStatus?
    @State private var etag: String?
    @State private var requestVersion = 0
    @State private var submitting: String?
    @State private var loadError: String?
    @State private var showsImport = false
    @State private var subscriptionName = ""
    @State private var subscriptionURL = ""
    @State private var importOperation: String?
    @State private var externalDraft: String?
    @State private var externalOperation: String?
    @FocusState private var focusesSubscriptionName: Bool
    @State private var sortByDelay = true
    @State private var collapsedSubscriptions: Set<String> = []
    @State private var confirmsUninstall = false
    @State private var deletion: AIProviderProxySubscription?

    private struct PollingContext: Equatable {
        let phase: ScenePhase
        let connection: UInt64
        let active: Bool
    }

    private var operation: AIProviderProxyOperation? { status?.operation }
    private var active: Bool { operation?.active == true }
    private var busy: Bool { submitting != nil || active }
    private var adding: Bool { submitting == "add" || (active && operation?.kind == "add") }
    private var canDelete: Bool {
        submitting == nil && (!active || operation?.kind == "test" || operation?.kind == "refresh")
    }
    private var pollingContext: PollingContext {
        PollingContext(phase: scenePhase, connection: model.currentConnectionGeneration, active: active)
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                if let status {
                    externalProxyCard(status.externalProxy)
                    coreCard(status)
                    if !busy, let operation { operationProgress(operation) }
                    subscriptionsCard(status)
                    ForEach(status.subscriptions) { subscription in
                        subscriptionCard(subscription, status: status)
                    }
                } else if let loadError {
                    AIProviderSettingsLoadFailure(detail: loadError) { Task { await reload() } }
                } else {
                    AIProviderSettingsLoadingView(title: "正在加载代理设置…")
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if busy {
                operationProgress(submitting == nil || (submitting == "delete" && active) ? operation : nil)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 6)
                    .background(SophiaTheme.canvas)
            }
        }
        .background(SophiaTheme.canvas)
        .scrollDismissesKeyboard(.interactively)
        .task(id: pollingContext) { [context = pollingContext] in
            guard context.phase == .active else { return }
            while !Task.isCancelled && context.connection == model.currentConnectionGeneration {
                await reload()
                do {
                    try await Task.sleep(for: .milliseconds(context.active ? 700 : 3500))
                } catch {
                    return
                }
            }
        }
        .refreshable { await reload() }
        .sophiaConfirmation("卸载 Mihomo？", isPresented: $confirmsUninstall, confirmTitle: "卸载 Mihomo",
                            tone: .uninstall, identifier: "proxy-uninstall",
                            onConfirm: { perform(.init(kind: "uninstall")) }) {
            Text("订阅和代理配置会保留。")
        }
        .sophiaConfirmation("删除订阅？", isPresented: Binding(
            get: { deletion != nil },
            set: { if !$0 { deletion = nil } }
        ), presenting: deletion, confirmTitle: "删除订阅", tone: .destructive, identifier: "proxy-delete",
                            onConfirm: { subscription in
            guard canDelete else { return }
            submit("delete") { try await $0.deleteAIProviderProxySubscription(id: subscription.id, environmentID: environmentID) }
        }) { subscription in
            Text(AppLanguage.localizedFormat("删除「%@」及其全部节点和测速结果？", subscription.name))
        }
    }

    private func externalProxyCard(_ proxy: AIProviderExternalProxyStatus?) -> some View {
        let state: AIProviderProxyState = proxy?.error != nil ? .error : proxy?.enabled == true ? .ready : .disabled
        let label = state == .ready ? "使用中" : state.label
        return AIProviderSettingsCard {
            proxyHeader(proxyHeading("已有代理", systemImage: "link", status: proxy == nil ? nil : label,
                                     color: state.color, version: nil), action: Group {
                if proxy?.enabled == true {
                    proxyButton("停用代理", id: "proxy-stop-external", disabled: busy) { perform(.init(kind: "stop-external")) }
                }
            }) {}
            if let proxy {
                let draft = Binding(get: { externalDraft ?? proxy.address ?? "" }, set: { externalDraft = $0 })
                let address = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
                let canSave = !busy && !address.isEmpty && (!proxy.enabled || proxy.error != nil || proxy.address != address)
                proxyField("代理地址") {
                    TextField("代理地址", text: draft, prompt: Text(verbatim: "http://127.0.0.1:7897"))
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .disabled(busy)
                        .accessibilityIdentifier("proxy-external-address")
                        .onSubmit { if canSave { saveExternalProxy(address) } }
                }
                aiProviderSettingsHint("127.0.0.1 指当前所选的执行环境。")
                proxyButton("保存并启用", id: "proxy-save-external", disabled: !canSave, prominent: true) {
                    saveExternalProxy(address)
                }
                let operationError = operation?.kind == "set-external" || operation?.kind == "stop-external" ? operation?.error : nil
                let errors = Set([proxy.error, operationError].compactMap { $0 })
                ForEach(errors.sorted(), id: \.self) {
                    proxyError($0, model: model, title: "操作失败", id: "proxy-external-error")
                }
            } else {
                aiProviderSettingsHint("更新所选执行环境的 Sophia 后即可填写已有代理地址。")
            }
        }
    }

    private func saveExternalProxy(_ address: String) {
        sophiaDismissKeyboard()
        perform(.init(kind: "set-external", url: address))
    }

    private func coreCard(_ status: AIProviderProxyStatus) -> some View {
        let canStart = status.status != .ready && status.version != nil &&
            status.nodeName != nil && !status.selectionOutdated
        let heading = proxyHeading("Mihomo", systemImage: "network", status: status.status.label,
                                   color: status.status.color, version: status.version)
        return AIProviderSettingsCard {
            proxyHeader(heading, action: corePrimaryAction(status, canStart: canStart)) {
                if status.version != nil || status.enabled {
                    coreMenu(status, canStart: canStart)
                }
            }
            let address = status.externalProxy?.enabled == true ? nil : status.address
            if status.nodeName != nil || address != nil {
                VStack(alignment: .leading, spacing: 5) {
                    aiProviderSettingsDivider()
                    if let name = status.nodeName { proxyFact("当前节点", value: name) }
                    if let address { proxyFact("代理地址", value: address, monospaced: true) }
                }
            }
            if status.version != nil, let version = status.availableVersion {
                Text(AppLanguage.localizedFormat("可更新到 %@", version))
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.upgradeAction)
            }
            if status.selectionOutdated {
                Text("已选节点的订阅配置已变更。请重新选择节点。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.warning)
            }
            let operationError: String? = switch operation?.kind {
            case "add" where showsImport, "set-external", "stop-external": nil
            default: operation?.error
            }
            let errors = Set([loadError, status.error, operationError].compactMap { $0 })
            ForEach(errors.sorted(), id: \.self) {
                proxyError($0, model: model, title: "操作失败")
            }
        }
    }

    @ViewBuilder
    private func corePrimaryAction(_ status: AIProviderProxyStatus, canStart: Bool) -> some View {
        if status.enabled {
            proxyButton("停用代理", id: "proxy-stop", disabled: busy) { perform(.init(kind: "stop")) }
        } else if status.version == nil {
            proxyButton("安装 Mihomo", id: "proxy-install", disabled: busy, prominent: true) { perform(.init(kind: "install")) }
        } else if canStart {
            proxyButton("启用代理", id: "proxy-start", disabled: busy, prominent: true) { perform(.init(kind: "start")) }
        }
    }

    private func coreMenu(_ status: AIProviderProxyStatus, canStart: Bool) -> some View {
        ProxyActionsMenu("Mihomo", id: "proxy-core-menu", disabled: busy) {
            if status.enabled && canStart {
                proxyMenuButton("启用代理", systemImage: "power", id: "proxy-start") { perform(.init(kind: "start")) }
            }
            if status.version != nil {
                if let version = status.availableVersion {
                    proxyMenuButton(AppLanguage.localizedFormat("更新到 %@", version), systemImage: "arrow.up.circle",
                                    id: "proxy-update") { perform(.init(kind: "update")) }
                }
                proxyMenuButton("检查更新", systemImage: "arrow.clockwise", id: "proxy-check-update") {
                    perform(.init(kind: "check-update"))
                }
                proxyMenuButton("卸载 Mihomo", systemImage: "trash", id: "proxy-uninstall", role: .destructive) {
                    confirmsUninstall = true
                }
            } else {
                proxyMenuButton("安装 Mihomo", systemImage: "arrow.down.circle", id: "proxy-install") { perform(.init(kind: "install")) }
            }
        }
    }

    private func subscriptionsCard(_ status: AIProviderProxyStatus) -> some View {
        let hasNodes = status.subscriptions.contains { !$0.nodes.isEmpty }
        let title = Text("订阅与节点")
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
            .accessibilityAddTraits(.isHeader)
        let add = proxyButton("添加订阅", id: "proxy-add-subscription", disabled: busy, prominent: true, systemImage: "plus") {
            if showsImport { closeImport() } else { showsImport = true }
        }
        return VStack(alignment: .leading, spacing: 4) {
            proxyHeader(title, action: add) {
                if !status.subscriptions.isEmpty {
                    ProxyActionsMenu("订阅与节点", id: "proxy-subscriptions-menu", disabled: busy && !hasNodes) {
                        proxyMenuButton("全部测速", systemImage: "speedometer", id: "proxy-test-all",
                                        disabled: busy || status.version == nil || !hasNodes) {
                            perform(.init(kind: "test"))
                        }
                        proxyMenuButton("更新全部", systemImage: SophiaRefreshButton.symbol, id: "proxy-refresh-all", disabled: busy) {
                            perform(.init(kind: "refresh"))
                        }
                        Toggle("按延迟排序", isOn: $sortByDelay)
                            .disabled(!hasNodes)
                            .accessibilityIdentifier("proxy-sort-by-delay")
                    }
                }
            }
            .padding(.leading, 2)
            if showsImport { AIProviderSettingsCard { importForm } }
            if status.subscriptions.isEmpty { AIProviderSettingsCard { aiProviderSettingsHint("暂无订阅") } }
        }
    }

    private var importForm: some View {
        let name = subscriptionName.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = subscriptionURL.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 8) {
            proxyField("订阅名称") {
                TextField("订阅名称", text: $subscriptionName, prompt: Text(verbatim: ""))
                    .focused($focusesSubscriptionName)
                    .disabled(busy)
                    .accessibilityIdentifier("proxy-subscription-name")
                    .onAppear { focusesSubscriptionName = true }
            }
            proxyField("HTTPS 订阅地址") {
                SecureField("HTTPS 订阅地址", text: $subscriptionURL, prompt: Text(verbatim: "https://"))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .disabled(busy)
                    .accessibilityIdentifier("proxy-subscription-url")
            }
            ViewThatFits(in: .horizontal) {
                HStack { importActions(name: name, url: url) }
                VStack(alignment: .leading, spacing: 4) { importActions(name: name, url: url) }
            }
            if operation?.kind == "add", let error = operation?.error {
                proxyError(error, model: model, title: "操作失败", id: "proxy-import-error")
            }
        }
    }

    @ViewBuilder
    private func importActions(name: String, url: String) -> some View {
        proxyButton("取消", id: "proxy-cancel-import", disabled: adding) { closeImport() }
        proxyButton(adding ? "正在导入订阅…" : "导入订阅", id: "proxy-import",
                    disabled: busy || name.isEmpty || url.isEmpty, prominent: true) {
            sophiaDismissKeyboard()
            perform(.init(kind: "add", name: name, url: url))
        }
    }

    private func subscriptionCard(_ subscription: AIProviderProxySubscription, status: AIProviderProxyStatus) -> some View {
        let expanded = !collapsedSubscriptions.contains(subscription.id)
        let changes = subscription.changes
        return AIProviderSettingsCard {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    subscriptionHeader(subscription, expanded: expanded)
                    groupMenu(subscription, installed: status.version != nil)
                }
                aiProviderSettingsHint(subscriptionQuotaText(subscription))
            }
            if let error = subscription.error {
                proxyError(error, model: model, title: "操作失败", id: "proxy-subscription-error-\(subscription.id)")
            }
            if expanded {
                if changes.added > 0 || changes.updated > 0 || changes.removed > 0 {
                    aiProviderSettingsHint(AppLanguage.localizedFormat(
                        "新增 %d · 变更 %d · 移除 %d", changes.added, changes.updated, changes.removed
                    ))
                }
                if let issues = subscription.issues, !issues.isEmpty {
                    proxyError(issues.joined(separator: "\n"), model: model,
                               title: AppLanguage.localizedFormat("跳过 %d 条", issues.count),
                               id: "proxy-subscription-issues-\(subscription.id)")
                }
                if subscription.nodes.isEmpty {
                    aiProviderSettingsHint("暂无节点")
                } else {
                    let nodes = sortByDelay ? subscription.nodes.sorted { $0.delayOrder < $1.delayOrder } : subscription.nodes
                    LazyVStack(spacing: 0) {
                        ForEach(nodes) { node in
                            aiProviderSettingsDivider()
                            nodeRow(node, status: status)
                        }
                    }
                }
            }
        }
    }

    private func subscriptionHeader(_ subscription: AIProviderProxySubscription, expanded: Bool) -> some View {
        let count = AppLanguage.localizedFormat("%d 个节点", subscription.nodes.count)
        let metadata = subscriptionUpdateTime(subscription.updatedAt).map { count + " · " + $0 } ?? count
        return Button {
            if expanded {
                collapsedSubscriptions.insert(subscription.id)
            } else {
                collapsedSubscriptions.remove(subscription.id)
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.sophia(.compact, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: subscription.name).font(.sophia(.control, weight: .semibold))
                    Text(metadata).font(.sophia(.detail)).foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue((expanded ? "已展开" : "已收起").localizedForApp)
        .accessibilityIdentifier("proxy-subscription-\(subscription.id)")
    }

    private func subscriptionUpdateTime(_ timestamp: String) -> String? {
        let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(timestamp))
            ?? (try? Date.ISO8601FormatStyle().parse(timestamp))
        return date?.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened).locale(locale))
    }

    private func subscriptionQuotaText(_ subscription: AIProviderProxySubscription) -> String {
        guard let quota = subscription.quota else { return "暂无套餐信息".localizedForApp }
        let size = ByteCountFormatStyle(style: .binary, spellsOutZero: false).locale(locale)
        let remaining = AppLanguage.localizedFormat("套餐余量 %@ / %@", size.format(quota.remainingBytes), size.format(quota.totalBytes))
        let expiry: String
        switch quota.expiresAt {
        case nil:
            expiry = "到期时间未提供".localizedForApp
        case 0:
            expiry = "长期有效".localizedForApp
        case let seconds?:
            let date = Date(timeIntervalSince1970: Double(seconds))
            expiry = AppLanguage.localizedFormat("%@ 到期", date.formatted(.dateTime.year().month().day().locale(locale)))
        }
        var parts = [remaining, expiry]
        if quota.updatedAt != subscription.updatedAt, let updated = subscriptionUpdateTime(quota.updatedAt) {
            parts.append(AppLanguage.localizedFormat("套餐更新于 %@", updated))
        }
        return parts.joined(separator: " · ")
    }

    private func groupMenu(_ subscription: AIProviderProxySubscription, installed: Bool) -> some View {
        ProxyActionsMenu(subscription.name, id: "proxy-subscription-menu-\(subscription.id)", disabled: busy && !canDelete) {
            proxyMenuButton("订阅测速", systemImage: "speedometer", id: "proxy-test-\(subscription.id)",
                            disabled: busy || !installed || subscription.nodes.isEmpty) {
                perform(.init(kind: "test", subscriptionID: subscription.id))
            }
            proxyMenuButton("更新订阅", systemImage: SophiaRefreshButton.symbol, id: "proxy-refresh-\(subscription.id)", disabled: busy) {
                perform(.init(kind: "refresh", subscriptionID: subscription.id))
            }
            proxyMenuButton("删除订阅", systemImage: "trash", id: "proxy-delete-\(subscription.id)",
                            disabled: !canDelete, role: .destructive) { deletion = subscription }
        }
    }

    private func nodeRow(_ node: AIProviderProxyNode, status: AIProviderProxyStatus) -> some View {
        let current = node.selected && status.status == .ready
        let identity = VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: node.name).font(.sophia(.control, weight: .semibold))
                .fixedSize(horizontal: false, vertical: true)
            let state = (current ? "使用中" : "已选中").localizedForApp
            Text(verbatim: node.protocol + (node.selected ? " · " + state : ""))
                .font(.sophia(.detail))
                .foregroundStyle(node.selected ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
        }
        return HStack(spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    identity
                    Spacer(minLength: 2)
                    nodeLatency(node)
                }
                VStack(alignment: .leading, spacing: 2) {
                    identity
                    nodeLatency(node)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if status.version != nil {
                nodeMenu(node, current: current)
            }
        }
        .frame(minHeight: 44)
        .padding(.leading, 6)
        .padding(.vertical, 2)
        .background(node.selected ? SophiaTheme.accentSoft.opacity(0.10) : .clear, in: RoundedRectangle(cornerRadius: 8))
    }

    private func nodeMenu(_ node: AIProviderProxyNode, current: Bool) -> some View {
        ProxyActionsMenu(node.name, id: "proxy-node-menu-\(node.id)", disabled: busy) {
            if !current {
                proxyMenuButton("使用节点", systemImage: "checkmark", id: "proxy-select-\(node.id)") {
                    perform(.init(kind: "select", nodeID: node.id))
                }
            }
            proxyMenuButton("测速", systemImage: "speedometer", id: "proxy-test-\(node.id)") {
                perform(.init(kind: "test", nodeID: node.id))
            }
        }
    }

    @ViewBuilder
    private func nodeLatency(_ node: AIProviderProxyNode) -> some View {
        if let error = node.test?.error {
            Button {
                model.present(APIError(summary: "失败详情", detail: error))
            } label: {
                Label(node.testLabel, systemImage: "info.circle")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(node.testColor)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("失败详情")
            .accessibilityIdentifier("proxy-test-error-\(node.id)")
        } else {
            Text(node.testLabel)
                .font(.sophia(.detail, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(node.testColor)
        }
    }

    private func operationProgress(_ operation: AIProviderProxyOperation?) -> some View {
        let phase = operation?.phase ?? "working"
        let kind = operation?.kind ?? submitting
        let label = phaseLabel(phase, kind: kind).localizedForApp
        let total = operation?.total ?? 0
        let completed = operation?.completed ?? 0
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                if busy && total == 0 {
                    ProgressView().accessibilityHidden(true)
                } else if phase == "done" {
                    Image(systemName: "checkmark")
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .accessibilityHidden(true)
                }
                Text(label).frame(maxWidth: .infinity, alignment: .leading)
                if total > 0 {
                    Text("\(completed) / \(total)").monospacedDigit()
                }
            }
            .accessibilityElement(children: .combine)
            if busy && total > 0 {
                ProgressView(value: Double(completed), total: Double(total))
                    .tint(SophiaTheme.accentDeep)
                    .accessibilityLabel(label)
            }
        }
        .font(.sophia(.detail))
        .foregroundStyle(phase == "failed" ? SophiaTheme.failed : busy ? SophiaTheme.primaryText : SophiaTheme.secondaryText)
        .padding(.horizontal, busy ? 12 : 2)
        .padding(.vertical, busy ? 8 : 0)
        .background(busy ? SophiaTheme.surface : .clear, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(busy ? SophiaTheme.divider : .clear))
        .accessibilityIdentifier("proxy-operation-progress")
    }

    private func phaseLabel(_ phase: String, kind: String?) -> String {
        switch phase {
        case "downloading": "正在下载内核…"
        case "verifying": "正在验证内核…"
        case "draining": "等待已有连接结束…"
        case "refreshing": "正在更新订阅…"
        case "testing": "正在测速…"
        case "working" where kind == "test": "正在测速…"
        case "working" where kind == "refresh": "正在更新订阅…"
        case "working" where kind == "add": "正在导入订阅…"
        case "done" where kind == "test": "测速完成"
        case "done": "操作完成"
        case "failed": "操作失败"
        default: "正在处理…"
        }
    }

    private func reload() async {
        guard submitting == nil else { return }
        let connection = model.currentConnectionGeneration
        requestVersion += 1
        let request = requestVersion
        do {
            let (next, nextETag) = try await model.apiClient().pollAIProviderProxy(etag: etag, environmentID: environmentID)
            guard !Task.isCancelled, connection == model.currentConnectionGeneration, request == requestVersion else { return }
            if let next { apply(next) }
            etag = nextETag
            loadError = nil
        } catch {
            guard !Task.isCancelled, connection == model.currentConnectionGeneration, request == requestVersion else { return }
            loadError = (error as? APIError)?.detail ?? String(describing: error)
        }
    }

    private func closeImport() {
        showsImport = false
        subscriptionName = ""
        subscriptionURL = ""
        importOperation = nil
    }

    private func apply(_ next: AIProviderProxyStatus) {
        if next != status { status = next }
        if let importOperation, next.operation?.id != importOperation || next.operation?.active != true {
            if next.operation?.id == importOperation, next.operation?.phase == "done" { closeImport() }
            self.importOperation = nil
        }
        if let externalOperation, next.operation?.id != externalOperation || next.operation?.active != true {
            if next.operation?.id == externalOperation, next.operation?.phase == "done" { externalDraft = nil }
            self.externalOperation = nil
        }
    }

    private func perform(_ action: AIProviderProxyAction) {
        guard !busy else { return }
        submit(action.kind) { try await $0.startAIProviderProxyOperation(action, environmentID: environmentID) }
    }

    private func submit(_ kind: String, _ action: @escaping (APIClient) async throws -> AIProviderProxyStatus) {
        guard submitting == nil else { return }
        submitting = kind
        requestVersion += 1
        let connection = model.currentConnectionGeneration
        Task {
            defer { submitting = nil }
            do {
                let next = try await action(model.apiClient())
                guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
                if kind == "add" { importOperation = next.operation?.id }
                if kind == "set-external" { externalOperation = next.operation?.id }
                apply(next)
                etag = nil
                loadError = nil
            } catch {
                if !Task.isCancelled, connection == model.currentConnectionGeneration { model.present(error) }
            }
        }
    }
}

@MainActor
struct ProxyRoutingSettingsView: View {
    let environmentID: String?
    @EnvironmentObject private var model: AppModel
    @State private var catalog: [AIProviderCatalogItem]?
    @State private var provider = ""
    @State private var catalogFailure: String?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                aiProviderSettingsHint("勾选的功能使用 Sophia 代理，其余功能直连。")
                providerSettings
                AIProviderSettingsCard("系统功能") {
                    ProxyRouteRows(environmentID: environmentID, provider: nil)
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .background(SophiaTheme.canvas)
    }

    @ViewBuilder
    private var providerSettings: some View {
        if model.can("ai-provider.read") {
            AIProviderSettingsCard("出网设置", systemImage: "network") {
                if let catalog, !catalog.isEmpty {
                    Picker("AI 提供商", selection: $provider) {
                        ForEach(catalog) { item in
                            Text(item.displayName).tag(item.aiProviderId)
                        }
                    }
                    .pickerStyle(.menu)
                    .accessibilityIdentifier("proxy-route-provider")
                    if !provider.isEmpty {
                        aiProviderSettingsDivider()
                        ProxyRouteRows(environmentID: environmentID, provider: provider)
                            .id(provider)
                    }
                } else if let catalogFailure {
                    AIProviderSettingsLoadFailure(detail: catalogFailure) { Task { await loadCatalog() } }
                } else if catalog == nil {
                    AIProviderSettingsLoadingView(title: "正在加载代理设置…")
                } else {
                    aiProviderSettingsHint("当前没有可配置的 AI 提供商。请在「设置 → AI 提供商 → AI 提供商账户」中安装或新增。")
                }
            }
            .task(id: model.currentConnectionGeneration) { await loadCatalog() }
        }
    }

    private func loadCatalog() async {
        let generation = model.currentConnectionGeneration
        do {
            let client = try model.apiClient().forAIProviderSettings(in: environmentID)
            let response = try await client.aiProviderCatalogItems()
            guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
            let items = (response.aiProviders ?? []).filter { $0.installed && $0.lifecycle != "deleted" }
            catalog = items
            if !items.contains(where: { $0.aiProviderId == provider }) {
                provider = items.first?.aiProviderId ?? ""
            }
            catalogFailure = nil
        } catch {
            guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
            catalogFailure = (error as? APIError)?.detail ?? String(describing: error)
        }
    }
}

@MainActor
private struct ProxyRouteRows: View {
    let environmentID: String?
    let provider: String?
    @EnvironmentObject private var model: AppModel
    @State private var routes: [ProxyRoute]?
    @State private var failure: String?
    @State private var saving = false
    @State private var revision = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let routes {
                ForEach(routes) { route in
                    if route.id != routes.first?.id { aiProviderSettingsDivider() }
                    VStack(alignment: .leading, spacing: 4) {
                        Toggle(isOn: Binding(
                            get: { route.mode == .sophia },
                            set: { checked in save(route, mode: checked ? .sophia : .direct) }
                        )) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(route.title.localizedForApp)
                                    .font(.sophia(.control, weight: .medium))
                                aiProviderSettingsHint(route.mode == .sophia ? "代理" : "直连")
                            }
                        }
                        .toggleStyle(SophiaCheckmarkToggleStyle())
                        .disabled(saving)
                        .accessibilityIdentifier("proxy-route-\(route.purpose)")
                        if let error = route.error { proxyError(error, model: model) }
                    }
                }
            } else if failure == nil {
                AIProviderSettingsLoadingView(title: "正在加载代理设置…")
            }
            if let failure {
                AIProviderSettingsLoadFailure(detail: failure) { Task { await load() } }
            }
        }
        .task(id: model.currentConnectionGeneration) { await load() }
    }

    private func load() async {
        guard !saving else { return }
        let generation = model.currentConnectionGeneration
        let version = revision
        do {
            let next = try await model.apiClient().proxyRoutes(environmentID: environmentID, provider: provider)
            guard !Task.isCancelled, version == revision, generation == model.currentConnectionGeneration else { return }
            routes = next
            failure = nil
        } catch {
            guard !Task.isCancelled, version == revision, generation == model.currentConnectionGeneration else { return }
            failure = (error as? APIError)?.detail ?? String(describing: error)
        }
    }

    private func save(_ route: ProxyRoute, mode: ProxyRouteMode) {
        guard !saving, route.mode != mode else { return }
        revision += 1
        saving = true
        let generation = model.currentConnectionGeneration
        Task {
            defer { saving = false }
            do {
                let next = try await model.apiClient().saveProxyRoute(.init(purpose: route.purpose, mode: mode),
                                                                     environmentID: environmentID, provider: provider)
                guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
                routes = next
                failure = nil
            } catch {
                guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
                model.present(error)
            }
        }
    }
}

private struct ProxyActionsMenu<Actions: View>: View {
    let name: String
    let id: String
    let disabled: Bool
    @ViewBuilder let actions: () -> Actions

    init(_ name: String, id: String, disabled: Bool, @ViewBuilder actions: @escaping () -> Actions) {
        self.name = name
        self.id = id
        self.disabled = disabled
        self.actions = actions
    }

    var body: some View {
        Menu {
            actions()
        } label: {
            Image(systemName: "ellipsis")
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.5 : 1)
        .accessibilityLabel(AppLanguage.localizedFormat("%@ 的更多操作", name.localizedForApp))
        .accessibilityIdentifier(id)
    }
}

private func proxyMenuButton(_ title: String, systemImage: String, id: String, disabled: Bool = false,
                             role: ButtonRole? = nil, action: @escaping () -> Void) -> some View {
    Button(role: role, action: action) {
        Label(title.localizedForApp, systemImage: systemImage)
    }
    .disabled(disabled)
    .accessibilityIdentifier(id)
}

private func proxyHeader<Title: View, Action: View, Overflow: View>(_ title: Title, action: Action,
                                                                 @ViewBuilder overflow: () -> Overflow) -> some View {
    HStack(alignment: .top, spacing: 4) {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                title
                Spacer(minLength: 0)
                action
            }
            VStack(alignment: .leading, spacing: 2) {
                title
                action
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        overflow()
    }
}

private func proxyHeading(_ title: String, systemImage: String, status: String?, color: Color, version: String?) -> some View {
    let state = status.map { status in
        HStack(spacing: 5) {
            Circle()
                .fill(color)
                .frame(width: 6, height: 6)
                .accessibilityHidden(true)
            Text(status.localizedForApp)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(color)
        }
    }
    let versionText = version.map { version in
        Text(verbatim: version)
            .font(.sophia(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .monospacedDigit()
    }
    return HStack(alignment: .top, spacing: 9) {
        Image(systemName: systemImage)
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(SophiaTheme.secondaryText)
            .frame(width: 32, height: 32)
            .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
            Text(title.localizedForApp)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .accessibilityAddTraits(.isHeader)
            if status != nil || version != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        state
                        versionText
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        state
                        versionText
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

private func proxyFact(_ title: String, value: String, monospaced: Bool = false) -> some View {
    let label = Text(title.localizedForApp)
        .font(.sophia(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    let valueText = Group {
        if monospaced {
            Text(verbatim: value)
                .font(.system(.footnote, design: .monospaced))
                .textSelection(.enabled)
        } else {
            Text(verbatim: value).font(.sophia(.detail, weight: .medium))
        }
    }
    .foregroundStyle(SophiaTheme.primaryText)
    return ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            label
            Spacer(minLength: 0)
            valueText
        }
        VStack(alignment: .leading, spacing: 2) {
            label
            valueText
        }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
}

@MainActor
private func proxyField<Field: View>(_ title: String, @ViewBuilder field: () -> Field) -> some View {
    VStack(alignment: .leading, spacing: 6) {
        aiProviderSettingsFieldLabel(title)
            .accessibilityHidden(true)
        field()
            .textFieldStyle(.plain)
            .font(.sophia(.control))
            .sophiaSettingsField()
    }
}

@MainActor
private func proxyButton(_ title: String, id: String, disabled: Bool, prominent: Bool = false, systemImage: String? = nil,
                         action: @escaping () -> Void) -> some View {
    Button(action: action) {
        HStack(spacing: 5) {
            if let systemImage { Image(systemName: systemImage).accessibilityHidden(true) }
            Text(title.localizedForApp)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.sophia(.control, weight: .semibold))
        .foregroundStyle(prominent ? SophiaTheme.onAccent : SophiaTheme.primaryText)
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .frame(minHeight: 32)
        .background(prominent ? SophiaTheme.accentDeep : SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 8))
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .opacity(disabled ? 0.5 : 1)
    .accessibilityIdentifier(id)
}

@MainActor
private func proxyError(_ detail: String, model: AppModel, title: String = "查看代理详情", id: String = "proxy-error-detail") -> some View {
    Button {
        model.present(APIError(summary: "代理操作详情", detail: detail))
    } label: {
        Label(title.localizedForApp, systemImage: "info.circle")
            .font(.sophia(.detail))
            .frame(minHeight: 44)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(id)
}
