import SwiftUI
import UIKit

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @State private var confirmsLogout = false
    @State private var confirmsRestartWeb = false
    @State private var showsRestartSuccess = false
    @State private var showsServerSwitcher = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                connectionSection
                accountPreferencesSection
                notificationsSection
                if model.can("ai-provider.read") {
                    aiProviderSection
                }
                if model.can("config.read") || model.canReadMessagePresets || model.can("skills.read") {
                    agentResourcesSection
                    executionEnvironmentsSection
                }
                if model.can("system.manage") {
                    systemSection
                }
                logoutSection

                Text("Sophia 仅在可访问后端的局域网内工作。应用进入后台后不保证持续接收运行事件，重新打开时会同步最新状态。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .lineSpacing(3)
            }
            .padding(20)
        }
        .background(SophiaTheme.canvas)
        .sophiaNavigationTitle("设置")
        .sophiaPlainNavigationBackButton()
        .sheet(isPresented: $showsServerSwitcher) {
            ServerSwitcherSheet { bookmark in
                Task { await model.switchServer(to: bookmark) }
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaConfirmation("退出当前账号？", isPresented: $confirmsLogout, confirmTitle: "退出",
                            tone: .destructive, identifier: "settings-logout", onConfirm: { model.logout() }) {
            Text("将清除本机登录状态和密码，服务地址与账号会保留。")
        }
        .sophiaConfirmation("重启 Web？", isPresented: $confirmsRestartWeb, confirmTitle: "重启 Web",
                            tone: .warning, notice: "验证通过后会重启 Web，连接将短暂中断。",
                            identifier: "settings-restart-web", onConfirm: restartWeb) {
            Text("系统会先构建并验证新版本。")
        }
        .alert("Web 重启完成", isPresented: $showsRestartSuccess) {
            Button("好", role: .cancel) {}
        } message: {
            Text("新的 Web 服务已就绪。")
        }
    }

    private func restartWeb() {
        Task {
            do {
                try await model.restartWeb()
                showsRestartSuccess = true
            } catch is CancellationError {
                return
            } catch {
                model.present(error)
            }
        }
    }

    private var connectionSection: some View {
        settingsSection("服务连接") {
            connectionStatusRow
            serviceInfoDivider
            serverAddressRow
            serviceInfoDivider
            serverSwitchRow
            serviceInfoDivider
            serviceInfoRow(
                title: "服务端编译时间",
                value: formattedServerBuildTime,
                identifier: "settings-server-build-time"
            )
            serviceInfoDivider
            serviceInfoRow(
                title: "最后成功同步",
                value: formattedLastSuccessfulSyncTime,
                identifier: "settings-last-successful-sync"
            )
        }
    }

    private var accountPreferencesSection: some View {
        settingsSection("账号与偏好") {
            settingsLink(
                title: "账号安全",
                icon: "lock.shield",
                identifier: "settings-account-security"
            ) { AccountSecurityView() }
            settingsDivider
            settingsLink(
                title: "用户配置",
                icon: "person.crop.circle",
                identifier: "settings-user-config"
            ) { UserConfigSettingsView() }
        }
    }

    private var logoutSection: some View {
        settingsSection {
            Button(role: .destructive) { confirmsLogout = true } label: {
                settingsRow("退出", icon: "rectangle.portrait.and.arrow.right", destructive: true)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("settings-logout")
        }
    }

    @ViewBuilder
    private var notificationsSection: some View {
        let canReadJobs = model.can("job.read")
        let canBrowsePushArchive = model.canBrowsePushArchive
        let canManageDevices = model.can("system.manage")
        let canReadConfig = model.can("config.read")

        if canReadJobs || canBrowsePushArchive || canManageDevices || canReadConfig {
            settingsSection("通知与集成") {
                if canReadJobs {
                    TaskPushSettingsRows(push: model.taskPush)
                }
                if canBrowsePushArchive {
                    if canReadJobs { settingsDivider }
                    settingsLink(
                        title: "推送消息",
                        icon: "bell",
                        identifier: "settings-push-messages"
                    ) { PushMessagesView(archive: model.pushArchive) }
                }
                if canManageDevices {
                    if canReadJobs || canBrowsePushArchive { settingsDivider }
                    settingsLink(
                        title: "APNs 已登记设备",
                        icon: "iphone.radiowaves.left.and.right",
                        identifier: "settings-apns-devices"
                    ) { APNSDevicesView() }
                }
                if canReadConfig {
                    if canReadJobs || canBrowsePushArchive || canManageDevices { settingsDivider }
                    settingsLink(
                        title: "Shell 通知",
                        icon: "terminal",
                        identifier: "settings-shell-notifications"
                    ) { ShellNotificationSettingsView() }
                }
            }
        }
    }

    private var aiProviderSection: some View {
        let canReadConfig = model.can("config.read")
        return settingsSection("AI 提供商") {
            settingsLink(
                title: "AI 提供商账户",
                icon: "person.2",
                identifier: "settings-ai-provider-catalog"
            ) {
                ProviderEnvironmentPicker { environment in
                    AIProviderCatalogSettingsView()
                        .environment(\.aiProviderSettingsEnvironment, environment)
                }
            }
            if canReadConfig {
                settingsDivider
                settingsLink(
                    title: "环境变量",
                    icon: "key",
                    identifier: "settings-ai-provider-environment"
                ) {
                    ProviderEnvironmentPicker { environment in
                        AIProviderEnvSettingsView(environmentID: environment?.id)
                    }
                }
            }
            if canReadConfig {
                settingsDivider
                settingsLink(
                    title: "角色分工",
                    icon: "person.2.badge.gearshape",
                    identifier: "settings-ai-provider-roles"
                ) { AIProviderRoleSettingsView() }
            }
        }
    }

    private var agentResourcesSection: some View {
        let canReadAgentSettings = model.can("config.read")
        let canReadPresets = model.canReadMessagePresets

        return settingsSection("Agent 与资源") {
            if canReadAgentSettings {
                settingsLink(title: "共享项目约定", icon: "doc.text", identifier: "settings-project-conventions") {
                    ProjectConventionsView()
                }
                settingsDivider
                settingsLink(
                    title: "Agent",
                    icon: "folder.badge.gearshape",
                    identifier: "settings-agents"
                ) { AgentSettingsView() }
            }
            if canReadPresets {
                if canReadAgentSettings { settingsDivider }
                settingsLink(
                    title: "预置消息",
                    icon: "text.bubble",
                    identifier: "settings-message-presets"
                ) { MessagePresetSettingsView() }
            }
            if model.can("skills.read") {
                if canReadAgentSettings || canReadPresets { settingsDivider }
                settingsLink(
                    title: "技能列表",
                    icon: "puzzlepiece.extension",
                    identifier: "settings-skills"
                ) { SkillSettingsView() }
            }
        }
    }

    private var executionEnvironmentsSection: some View {
        settingsSection {
            settingsLink(
                title: "执行环境",
                icon: "desktopcomputer",
                identifier: "settings-execution-environments"
            ) { ExecutionEnvironmentSettingsView() }
        }
    }

    private var systemSection: some View {
        settingsSection("系统管理") {
            settingsLink(title: "代理", icon: "network", identifier: "settings-ai-provider-proxy") {
                ProviderEnvironmentPicker { environment in
                    AIProviderProxySettingsView(environmentID: environment?.id)
                }
            }
            settingsDivider
            settingsLink(
                title: "数据管理",
                icon: "internaldrive",
                identifier: "settings-data-management"
            ) { DataManagementView() }
            settingsDivider
            Button { confirmsRestartWeb = true } label: {
                settingsRow(
                    model.isRestartingWeb ? "正在重启 Web..." : "重启 Web",
                    icon: "arrow.clockwise",
                    loading: model.isRestartingWeb
                )
            }
            .buttonStyle(.plain)
            .disabled(model.isRestartingWeb)
            .accessibilityIdentifier("settings-restart-web")
        }
    }

    private func settingsSection<Content: View>(
        _ title: LocalizedStringKey? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)

        return VStack(alignment: .leading, spacing: 10) {
            if let title {
                Text(title)
                    .font(.sophia(.detail, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .padding(.horizontal, 4)
                    .accessibilityAddTraits(.isHeader)
            }

            VStack(spacing: 0, content: content)
                .background(SophiaTheme.surface, in: shape)
                .overlay(shape.stroke(SophiaTheme.divider))
        }
    }

    private var connectionStatusRow: some View {
        let state = model.connectionState
        let status = ConnectionStatus(state)
        let description = state.isStale ? "\(status.label) · \("缓存中".localizedForApp)" : status.label
        return HStack(spacing: 12) {
            Text("连接状态")
                .foregroundStyle(SophiaTheme.secondaryText)
            Spacer(minLength: 8)
            HStack(spacing: 7) {
                ConnectionStatusIcon(status: status, size: 18)
                Text(description)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
            }
        }
        .font(.sophia(.detail))
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("settings-connection-status")
    }

    private var serverAddressRow: some View {
        Button { openServerAddress() } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("服务地址")
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                    Text(model.serverAddress)
                        .font(.sophia(.detail, design: .monospaced))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "safari")
                    .font(.sophia(.control))
                    .foregroundStyle(SophiaTheme.accentDeep)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("点按在系统浏览器中打开该服务地址")
        .accessibilityIdentifier("settings-server-address")
    }

    private var serviceInfoDivider: some View {
        Divider()
            .overlay(SophiaTheme.divider)
            .padding(.leading, 16)
    }

    /// 服务器切换入口。这里只显示当前条目的备注名/主机名——完整地址已经在上一行，
    /// 重复出现会让按地址定位的 UI 测试变成歧义查询。
    private var serverSwitchRow: some View {
        Button { showsServerSwitcher = true } label: {
            HStack(spacing: 12) {
                Text("切换服务器")
                    .foregroundStyle(SophiaTheme.secondaryText)
                Spacer(minLength: 8)
                Text(model.currentServerBookmark?.displayName ?? model.serverAddress)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText.opacity(0.7))
            }
            .font(.sophia(.detail))
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("settings-switch-server")
    }

    private func openServerAddress() {
        do {
            let url = try serverWebURL()
            openURL(url) { accepted in
                guard !accepted else { return }
                model.present(APIError(
                    summary: "无法打开服务地址",
                    detail: "系统浏览器未接受当前 URL。\nURL：\n\(url.absoluteString)\n服务地址：\n\(model.serverAddress)"
                ))
            }
        } catch {
            model.present(error)
        }
    }

    private func serverWebURL() throws -> URL {
        let baseURL = try model.apiClient().baseURL
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw APIError(
                summary: "无法打开服务地址",
                detail: "Sophia 服务地址无法转换为 Web URL。\n解析后的地址：\n\(baseURL.absoluteString)\n服务地址：\n\(model.serverAddress)"
            )
        }
        if components.path.isEmpty {
            components.path = "/"
        }
        components.query = nil
        components.fragment = nil
        guard let url = components.url else {
            throw APIError(
                summary: "无法打开服务地址",
                detail: "无法为当前服务地址生成有效的 Web URL。\n解析后的地址：\n\(baseURL.absoluteString)\n服务地址：\n\(model.serverAddress)"
            )
        }
        return url
    }

    private func serviceInfoRow(title: String, value: String, identifier: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(LocalizedStringKey(title))
                .foregroundStyle(SophiaTheme.secondaryText)
                .layoutPriority(1)
            Spacer(minLength: 8)
            Text(value)
                .font(.sophia(.detail, design: .monospaced))
                .foregroundStyle(SophiaTheme.primaryText)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.sophia(.detail))
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(identifier)
    }

    private var formattedServerBuildTime: String {
        guard let rawValue = model.health?.buildTime?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawValue.isEmpty else {
            return "未知".localizedForApp
        }
        guard rawValue.lowercased() != "unknown" else {
            return "未知".localizedForApp
        }

        let parser = ISO8601DateFormatter()
        let date = parser.date(from: rawValue)
        guard let date else { return rawValue }

        return formattedDate(date)
    }

    private var formattedLastSuccessfulSyncTime: String {
        guard let date = model.connectionState.lastSuccessfulSyncAt else {
            return "尚未同步".localizedForApp
        }
        return formattedDate(date)
    }

    private func formattedDate(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = .autoupdatingCurrent
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    private func settingsLink<Destination: View>(
        title: String,
        icon: String,
        identifier: String,
        @ViewBuilder destination: () -> Destination
    ) -> some View {
        NavigationLink {
            AIProviderSettingsDestination(title: title, content: destination)
        } label: {
            settingsRow(title, icon: icon)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

private func settingsRow(
    _ title: String,
    icon: String,
    destructive: Bool = false,
    loading: Bool = false
) -> some View {
    HStack(spacing: 14) {
        Image(systemName: icon).frame(width: 22)
        Text(LocalizedStringKey(title))
        Spacer()
        if loading {
            ProgressView()
        } else {
            Image(systemName: "chevron.right")
                .font(.sophia(.compact, weight: .bold))
        }
    }
    .font(.sophia(.regular))
    .foregroundStyle(destructive ? SophiaTheme.failed : SophiaTheme.primaryText)
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .frame(minHeight: 54)
    .contentShape(Rectangle())
}

private var settingsDivider: some View {
    Divider().overlay(SophiaTheme.divider).padding(.leading, 54)
}

private struct TaskPushSettingsRows: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var push: TaskPushController

    private var checksRegistration: Bool {
        scenePhase == .active && push.canRefreshRegistrationStatus
    }

    private var statusLabel: LocalizedStringKey {
        switch push.state {
        case .off: "已停用"
        case .synchronizing: "正在登记…"
        case .permission: "需要通知权限"
        case .local: "仅本地提醒"
        case .registered: push.error == nil ? "推送已登记" : "已登记 · 最近一次推送失败"
        case .statusUnavailable: "无法确认登记状态"
        case .failed: "推送未登记"
        case .revocationPending: push.error == nil ? "正在撤销登记…" : "通知撤销待同步"
        }
    }

    var body: some View {
        let title = Text("任务提醒")
        let status = Text(statusLabel)
            .font(.sophia(.detail))
            .foregroundStyle(push.error == nil ? SophiaTheme.secondaryText : SophiaTheme.failed)

        Toggle(isOn: Binding(get: { push.isEnabled }, set: { enabled in push.setEnabled(enabled) })) {
            HStack(spacing: 14) {
                Image(systemName: "bell")
                    .frame(width: 22)
                    .accessibilityHidden(true)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        title
                        status
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 2) {
                        title
                        status
                    }
                }
            }
            .font(.sophia(.regular))
            .foregroundStyle(SophiaTheme.primaryText)
            .padding(.vertical, 8)
            .frame(minHeight: 54)
        }
        .toggleStyle(SophiaCheckmarkToggleStyle())
        .accessibilityIdentifier("settings-task-push-toggle")
        .padding(.horizontal, 16)
        .task(id: checksRegistration) { [checksRegistration] in
            guard checksRegistration else { return }
            while !Task.isCancelled {
                await push.refreshRegistrationStatus()
                do {
                    try await Task.sleep(for: .seconds(10))
                } catch {
                    return
                }
            }
        }

        if push.state == .permission, let url = URL(string: UIApplication.openSettingsURLString) {
            settingsDivider
            Button { openURL(url) } label: {
                settingsRow("打开系统设置", icon: "gearshape")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("settings-task-push-system-settings")
        }
        if let error = push.error {
            settingsDivider
            Button { model.present(error) } label: {
                settingsRow("查看通知错误", icon: "exclamationmark.circle")
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("settings-task-push-error")
        }
    }
}

/// 显示语言弹窗。入口在“用户配置”页，与 Web 端“用户配置”里的语言下拉一一对应。
struct LanguagePickerSheet: View {
    let selection: AppLanguage
    let onSelect: (AppLanguage) -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ForEach(Array(AppLanguage.allCases.enumerated()), id: \.element.id) { index, language in
                    if index > 0 {
                        Divider().overlay(SophiaTheme.divider).padding(.leading, 54)
                    }
                    Button { onSelect(language) } label: {
                        HStack(spacing: 12) {
                            Image(systemName: selection == language ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(selection == language ? SophiaTheme.accent : SophiaTheme.secondaryText)
                                .frame(width: 28)
                            Text(LocalizedStringKey(language.localizationKey))
                                .font(.sophia(.control, weight: .semibold))
                                .foregroundStyle(SophiaTheme.primaryText)
                            Spacer()
                        }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 60)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selection == language ? .isSelected : [])
                    .accessibilityIdentifier("settings-language-\(language.rawValue)")
                }
            }
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(SophiaTheme.divider.opacity(0.8), lineWidth: 1)
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("显示语言")
        }
    }
}

private struct ExecutionEnvironmentSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var environments: [ExecutionEnvironmentInfo]?
    @State private var isLoading = false
    @State private var loadRevision = 0
    @State private var showsPairing = false

    var body: some View {
        ScrollView {
            if let environments, !environments.isEmpty {
                environmentList(environments)
                    .frame(maxWidth: 720)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity)
            } else if isLoading {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 28)
            } else if environments != nil {
                ContentUnavailableView {
                    Label("暂无可用的执行环境。", systemImage: "desktopcomputer")
                }
            }
        }
        .background(SophiaTheme.canvas)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                SophiaRefreshButton(title: "刷新执行环境", isLoading: isLoading) { Task { await load() } }
                    .accessibilityIdentifier("execution-environments-refresh")
            }
            .sharedBackgroundVisibility(.hidden)
            if model.can("system.manage") {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showsPairing = true } label: {
                        Image(systemName: "plus")
                            .font(.sophia(.regular, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("添加环境".localizedForApp)
                    .accessibilityIdentifier("execution-environment-add")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .sheet(isPresented: $showsPairing, onDismiss: { Task { await load() } }) {
            ExecutionEnvironmentPairingView()
                .presentationDetents([.medium, .large])
                .sophiaSheetStyle()
        }
        .task(id: model.connectionRevision) { await load() }
        .refreshable { await load() }
    }

    private func environmentList(_ entries: [ExecutionEnvironmentInfo]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(AppLanguage.localizedFormat("%lld 个在线 · 共 %lld 个",
                                            Int64(entries.filter { $0.status == "online" }.count),
                                            Int64(entries.count)))
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .padding(.horizontal, 4)

            LazyVStack(spacing: 0) {
                ForEach(entries) { environment in
                    if environment.id != entries.first?.id {
                        Divider().overlay(SophiaTheme.divider).padding(.leading, 58).padding(.trailing, 12)
                    }
                    NavigationLink {
                        ExecutionEnvironmentDetailView(environment: environment, onChanged: load, onDeleted: {
                            self.environments?.removeAll { $0.id == environment.id }
                            await load()
                        })
                    } label: {
                        environmentRow(environment)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("execution-environment-\(environment.id)")
                }
            }
            .sophiaRecordListStyle()
        }
    }

    private func environmentRow(_ environment: ExecutionEnvironmentInfo) -> some View {
        HStack(spacing: 10) {
            ExecutionEnvironmentIcon(id: environment.id, environment: environment, boxed: true)
            VStack(alignment: .leading, spacing: 3) {
                WrappingHStack(spacing: 8, rowSpacing: 3, rowAlignment: .center) {
                    Text(ExecutionEnvironmentLabel.name(for: environment.id, environment: environment))
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                    environment.statusIndicator
                }
                if !environment.deviceSummary.isEmpty {
                    Text(environment.deviceSummary)
                        .font(.sophia(.detail))
                }
                let metadata = environmentMetadata(environment)
                if !metadata.isEmpty {
                    WrappingHStack(spacing: 10, rowSpacing: 2) {
                        ForEach(metadata, id: \.self) { Text($0) }
                    }
                    .font(.sophia(.compact))
                }
            }
            .foregroundStyle(SophiaTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.forward")
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
    }

    private func environmentMetadata(_ environment: ExecutionEnvironmentInfo) -> [String] {
        var parts: [String] = []
        if environment.id != "local", let version = environment.version, !version.isEmpty {
            parts.append("\("Daemon 版本".localizedForApp) \(version)")
        }
        if let lastSeen = environment.lastSeen, lastSeen > 0 {
            let date = Date(timeIntervalSince1970: Double(lastSeen) / 1_000)
                .formatted(.dateTime.month().day().hour().minute())
            parts.append(AppLanguage.localizedFormat("最近在线 %@", date))
        }
        return parts
    }

    private func load() async {
        loadRevision += 1
        let revision = loadRevision
        isLoading = true
        defer { if revision == loadRevision { isLoading = false } }
        let connection = model.currentConnectionGeneration
        do {
            let entries = try await model.executionEnvironments()
            guard !Task.isCancelled, revision == loadRevision, connection == model.currentConnectionGeneration else { return }
            environments = entries
        } catch {
            guard !Task.isCancelled, revision == loadRevision, connection == model.currentConnectionGeneration else { return }
            model.present(error)
        }
    }
}

private struct ExecutionEnvironmentPairingView: View {
    @EnvironmentObject private var model: AppModel
    @State private var configuredEntryAddress: String?
    @State private var serverOverride: String?
    @State private var pairingCode: ExecutionEnvironmentPairingCode?
    @State private var errorDetail: PresentedError?
    @State private var copied = false
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Sophia HTTPS 地址".localizedForApp)
                            .font(.sophia(.detail, weight: .medium))
                            .foregroundStyle(SophiaTheme.secondaryText)
                        TextField("https://", text: Binding(
                            get: { serverOverride ?? defaultInstallServer },
                            set: { serverOverride = $0 }
                        ))
                        .font(.sophia(.control))
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .sophiaFieldSurface()
                        .accessibilityLabel("Sophia HTTPS 地址".localizedForApp)
                        .accessibilityIdentifier("execution-environment-install-server")
                    }
                    .listRowBackground(SophiaTheme.surface)

                    Button {
                        Task { await generateCode() }
                    } label: {
                        Label("生成配对码".localizedForApp, systemImage: "link")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SophiaPrimaryFormButtonStyle())
                    .disabled(busy || configuredEntryAddress == nil)
                    .listRowBackground(SophiaTheme.surface)
                    .accessibilityIdentifier("execution-environment-generate-code")
                }

                if let pairingCode {
                    Section("配对码".localizedForApp) {
                        Text(pairingCode.code)
                            .font(.sophia(.large, weight: .semibold, design: .monospaced))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .textSelection(.enabled)
                        LabeledContent("过期时间".localizedForApp) {
                            Text(Date(timeIntervalSince1970: Double(pairingCode.expiresAt) / 1_000),
                                 format: .dateTime.hour().minute().second())
                        }
                        .font(.sophia(.detail))
                        if let installUrl = pairingCode.installUrl, let command = pairingCode.installCommand {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("安装链接".localizedForApp).font(.sophia(.detail, weight: .medium))
                                Text(installUrl).font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
                                Text("在目标机器的终端运行安装命令，完成安装、配对和开机自启。".localizedForApp)
                                    .font(.sophia(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                            }
                            Button("复制安装命令".localizedForApp) { copyPairing(command) }
                                .accessibilityIdentifier("execution-environment-copy-install-command")
                            Button("复制安装链接".localizedForApp) { copyPairing(installUrl) }
                                .accessibilityIdentifier("execution-environment-copy-install-link")
                        }
                        Button("复制配对码".localizedForApp) { copyPairing(pairingCode.code) }
                            .accessibilityIdentifier("execution-environment-copy-pairing-code")
                        if copied { Text("已复制".localizedForApp).foregroundStyle(SophiaTheme.secondaryText) }
                    }
                    .listRowBackground(SophiaTheme.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("添加环境")
            .interactiveDismissDisabled(busy)
            .sheet(item: $errorDetail) { ErrorDetailView(error: $0) }
        }
        .task(id: model.connectionRevision) { await loadEntryAddress() }
    }

    private var defaultInstallServer: String {
        guard let configuredEntryAddress else { return "" }
        if configuredEntryAddress.hasPrefix("https://") {
            return configuredEntryAddress
        }
        if let entry = try? APIClient(serverAddress: model.serverAddress).baseURL, entry.scheme == "https" {
            return entry.absoluteString
        }
        if let connected = try? model.apiClient().baseURL, connected.scheme == "https" {
            return connected.absoluteString
        }
        return ""
    }

    private func loadEntryAddress() async {
        let connection = model.currentConnectionGeneration
        configuredEntryAddress = nil
        do {
            let address = try await model.sophiaEntryAddress()
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            configuredEntryAddress = address
        } catch {
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            configuredEntryAddress = ""
            errorDetail = aiProviderSettingsPresentedError(error, summary: "无法读取用户配置")
        }
    }

    private func copyPairing(_ value: String) {
        UIPasteboard.general.string = value
        copied = true
    }

    private func generateCode() async {
        guard !busy, configuredEntryAddress != nil else { return }
        sophiaDismissKeyboard()
        busy = true
        defer { busy = false }
        do {
            pairingCode = try await model.apiClient().executionEnvironmentPairingCode(server: serverOverride ?? defaultInstallServer)
            copied = false
        } catch is CancellationError { return }
        catch { errorDetail = aiProviderSettingsPresentedError(error, summary: "操作失败") }
    }
}

private struct ExecutionEnvironmentDetailView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let environment: ExecutionEnvironmentInfo
    let onChanged: () async -> Void
    let onDeleted: () async -> Void
    @State private var detail: ExecutionEnvironmentDetail?
    @State private var metrics: SystemStatsReport?
    @State private var metricsError: String?
    @State private var name = ""
    @State private var roots = ""
    @State private var grants = ""
    @State private var showsIconPicker = false
    @State private var confirmsRevoke = false
    @State private var confirmsDelete = false
    @State private var loadRevision = 0
    @State private var busy = false

    private static let iconChoices = [
        (id: "", title: "自动匹配"),
        (id: "mac-mini", title: "Mac mini"),
        (id: "macbook-pro", title: "MacBook Pro"),
        (id: "linux", title: "Linux")
    ]

    var body: some View {
        Form {
            if let detail {
                let device = detail.environment
                Section {
                    LabeledContent("状态".localizedForApp) { device.statusIndicator }
                    if let hostname = device.hostname { LabeledContent("主机名".localizedForApp, value: hostname) }
                    if let ip = device.peerIp { LabeledContent("对端 IP".localizedForApp, value: ip) }
                    if let user = device.user { LabeledContent("执行用户".localizedForApp, value: user) }
                    if model.can("system.manage"), device.status != "revoked" { iconPicker(for: device) }
                    if device.id != "local", let version = device.version {
                        LabeledContent("Daemon 版本".localizedForApp, value: version)
                    }
                    if !detail.agentIds.isEmpty {
                        LabeledContent("关联 Agent".localizedForApp, value: detail.agentIds.joined(separator: ", "))
                    }
                }
                hardwareSection(device)
                Section {
                    if let count = detail.runningJobs { LabeledContent("运行中任务", value: String(count)) }
                    if let count = detail.queuedMessages { LabeledContent("排队消息", value: String(count)) }
                    if let count = detail.timers { LabeledContent("定时任务", value: String(count)) }
                    if let count = detail.operations?["terminal"] { LabeledContent("终端", value: String(count)) }
                    if let count = detail.fileShares { LabeledContent("文件分享", value: String(count)) }
                    if let count = detail.conventionFiles?["waiting"] { LabeledContent("待同步", value: String(count)) }
                    if let entries = device.capabilities, !entries.isEmpty {
                        Text(entries.joined(separator: " · ")).font(.footnote)
                    }
                }
                if let events = detail.events, !events.isEmpty {
                    DisclosureGroup("环境日志") {
                        ForEach(Array(events.reversed().enumerated()), id: \.offset) { _, event in
                            LabeledContent(environmentEventLabel(event.kind)) {
                                Text(Date(timeIntervalSince1970: Double(event.at) / 1000), format: .dateTime)
                            }
                        }
                    }
                }
                if model.can("system.manage"), environment.id != "local" {
                    if device.status != "revoked" {
                        Section {
                            TextField("环境名称".localizedForApp, text: $name)
                            TextField("授权目录，每行一个".localizedForApp, text: $roots, axis: .vertical)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            TextField("授权 JSON".localizedForApp, text: $grants, axis: .vertical)
                                .font(.body.monospaced())
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Button("保存".localizedForApp) {
                                Task { await save() }
                            }
                        }
                    }
                    Section {
                        if device.status != "revoked" {
                            Button((device.status == "disabled" ? "启用" : "停用").localizedForApp) {
                                Task { await update(.init(disabled: device.status != "disabled")) }
                            }
                        }
                        DisclosureGroup("管理".localizedForApp) {
                            if device.status != "revoked" {
                                Button("撤销配对".localizedForApp, role: .destructive) { confirmsRevoke = true }
                                    .accessibilityIdentifier("execution-environment-revoke")
                            }
                            Button("删除环境".localizedForApp, role: .destructive) { confirmsDelete = true }
                                .accessibilityIdentifier("execution-environment-delete")
                        }
                        .accessibilityIdentifier("execution-environment-management")
                    }
                }
            } else {
                ProgressView()
            }
        }
        .disabled(busy)
        .sophiaNavigationTitle(environment.displayName)
        .sophiaPlainNavigationBackButton()
        .task(id: model.connectionRevision) { await load() }
        .refreshable { await load() }
        .sophiaConfirmation("撤销配对", isPresented: $confirmsRevoke, confirmTitle: "撤销配对",
                            tone: .destructive, identifier: "execution-environment-revoke") {
            Task { await remove(deleteRegistration: false) }
        } message: {
            Text("活动连接会关闭，来源文件将无法访问。")
        }
        .sophiaConfirmation("删除执行环境？", isPresented: $confirmsDelete, confirmTitle: "删除环境",
                            tone: .destructive, identifier: "execution-environment-delete") {
            Task { await remove(deleteRegistration: true) }
        } message: {
            VStack(alignment: .leading, spacing: 8) {
                Text(detail?.environment.displayName ?? environment.displayName)
                    .font(.sophia(.detail, weight: .semibold))
                Text("删除会断开设备连接并移除配对记录。再次连接需要重新配对。")
                if let agents = detail?.agentIds, !agents.isEmpty {
                    Text(AppLanguage.localizedFormat("这些 Agent 需要改绑才能继续执行（%@）。", agents.joined(separator: ", ")))
                }
            }
        }
    }

    private func iconPicker(for device: ExecutionEnvironmentInfo) -> some View {
        let selection = device.icon ?? ""
        let title = Self.iconChoices.first { $0.id == selection }?.title ?? "自动匹配"
        return Button {
            showsIconPicker = true
        } label: {
            LabeledContent("环境图标".localizedForApp) {
                Label(title.localizedForApp, systemImage: ExecutionEnvironmentIcon.symbol(for: device.id, environment: device))
            }
        }
        .accessibilityIdentifier("execution-environment-icon")
        .sheet(isPresented: $showsIconPicker) {
            SophiaChoiceSheet(
                title: "环境图标",
                choices: Self.iconChoices.map { choice in
                    SophiaChoice(id: choice.id, title: choice.title,
                                 systemImage: ExecutionEnvironmentIcon.symbol(for: device.id, environment: device, choice: choice.id))
                },
                selection: Binding(get: { selection }, set: { icon in
                    guard icon != selection else { return }
                    Task { await update(.init(icon: icon)) }
                }),
                accessibilityPrefix: "execution-environment-icon-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private func hardwareSection(_ device: ExecutionEnvironmentInfo) -> some View {
        let system = [metrics?.platform ?? device.operatingSystemName, metrics?.platformVersion, device.arch]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return Section {
            if !system.isEmpty || metrics?.kernelVersion != nil {
                hardwareRow("操作系统", [system, metrics?.kernelVersion.map { AppLanguage.localizedFormat("内核 %@", $0) } ?? ""])
            }
            if let cpu = metrics?.cpu {
                let cores = AppLanguage.localizedFormat("%d 个逻辑核心", cpu.logicalCores)
                hardwareRow("CPU", [cpu.model, "\(cores) · \(percent(cpu.usagePercent))"])
            }
            if let memory = metrics?.memory {
                hardwareRow("内存", capacityLines(used: memory.usedBytes, total: memory.totalBytes,
                                                   available: memory.availableBytes, usage: memory.usagePercent))
            }
            if let disk = metrics?.disk { hardwareRow("系统盘", diskLines(disk)) }
            if let disk = metrics?.dataDisk { hardwareRow("Sophia 数据盘", diskLines(disk)) }
            if let metricsError {
                Text(metricsError).font(.sophia(.detail)).textSelection(.enabled)
            } else if let metrics, !metrics.errors.isEmpty {
                Text(metrics.errors.joined(separator: "\n")).font(.sophia(.detail)).textSelection(.enabled)
            } else if metrics == nil, device.status == "online", model.can("stats.read") {
                ProgressView("正在采集…")
            }
        } header: {
            Text("机器资源")
        }
    }

    private func hardwareRow(_ label: LocalizedStringKey, _ lines: [String]) -> some View {
        let values = lines.filter { !$0.isEmpty }
        return LabeledContent {
            VStack(alignment: .trailing, spacing: 3) {
                ForEach(values.indices, id: \.self) { index in
                    Text(values[index])
                        .font(.sophia(index == 0 ? .regular : .detail))
                        .foregroundStyle(index == 0 ? SophiaTheme.primaryText : SophiaTheme.secondaryText)
                }
            }
            .multilineTextAlignment(.trailing)
        } label: {
            Text(label)
        }
    }

    private func capacityLines(used: UInt64, total: UInt64, available: UInt64, usage: Double) -> [String] {
        let size = ByteCountFormatStyle(style: .binary, spellsOutZero: false).locale(locale)
        return [
            AppLanguage.localizedFormat("已用 %@ / 共 %@", Int64(clamping: used).formatted(size), Int64(clamping: total).formatted(size)),
            "\(AppLanguage.localizedFormat("可用 %@", Int64(clamping: available).formatted(size))) · \(percent(usage))",
        ]
    }

    private func diskLines(_ disk: SystemDiskStats) -> [String] {
        let kind = disk.solidState.map { $0 ? "SSD" : "HDD" }
        let description = [kind, disk.filesystem].compactMap { $0 }.joined(separator: " · ")
        return capacityLines(used: disk.usedBytes, total: disk.totalBytes, available: disk.availableBytes,
                             usage: disk.usagePercent) + [description]
    }

    private func percent(_ usage: Double) -> String {
        (usage / 100).formatted(.percent.precision(.fractionLength(0...1)).locale(locale))
    }

    private func load(preservingForm: Bool = false) async {
        loadRevision += 1
        let revision = loadRevision
        let connection = model.currentConnectionGeneration
        func isCurrent() -> Bool {
            !Task.isCancelled && revision == loadRevision && connection == model.currentConnectionGeneration
        }
        do {
            let client = try model.apiClient()
            let result = try await client.executionEnvironmentDetail(id: environment.id)
            guard isCurrent() else { return }
            detail = result
            if preservingForm { return }
            metrics = nil
            metricsError = nil
            name = result.environment.name
            roots = (result.environment.roots ?? []).joined(separator: "\n")
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            grants = String(decoding: try encoder.encode(result.grants ?? [:]), as: UTF8.self)
            if model.can("stats.read"), result.environment.status == "online" {
                do {
                    let report = try await client.executionEnvironmentMetrics(id: environment.id)
                    if isCurrent() { metrics = report }
                } catch {
                    if isCurrent() { metricsError = (error as? APIError)?.detail ?? String(describing: error) }
                }
            }
        } catch {
            if isCurrent() { model.present(error) }
        }
    }

    private func environmentEventLabel(_ kind: String) -> String {
        switch kind {
        case "paired": return "已配对".localizedForApp
        case "connected": return "已连接".localizedForApp
        case "disconnected": return "已断开".localizedForApp
        case "disabled": return "已停用".localizedForApp
        case "enabled": return "已启用".localizedForApp
        case "revoked": return "已撤销".localizedForApp
        case "rootsChanged": return "已更新授权目录".localizedForApp
        default: return kind
        }
    }

    private func save() async {
        do {
            let permissions = try JSONDecoder().decode([String: [String]].self, from: Data(grants.utf8))
            let directories = roots.split(whereSeparator: \.isNewline).map {
                $0.trimmingCharacters(in: .whitespacesAndNewlines)
            }.filter { !$0.isEmpty }
            await update(.init(name: name, roots: directories, grants: permissions))
        } catch {
            model.present(APIError(summary: "授权 JSON 无效", detail: String(describing: error)))
        }
    }

    private func update(_ changes: ExecutionEnvironmentUpdate) async {
        guard !busy else { return }
        let connection = model.currentConnectionGeneration
        busy = true
        defer { busy = false }
        do {
            try await model.apiClient().updateExecutionEnvironment(id: environment.id, update: changes)
            guard connection == model.currentConnectionGeneration else { return }
            await load(preservingForm: changes.icon != nil)
            await onChanged()
        } catch is CancellationError { return }
        catch { if connection == model.currentConnectionGeneration { model.present(error) } }
    }

    private func remove(deleteRegistration: Bool) async {
        guard !busy else { return }
        let connection = model.currentConnectionGeneration
        busy = true
        defer { busy = false }
        do {
            let client = try model.apiClient()
            if deleteRegistration {
                try await client.deleteExecutionEnvironment(id: environment.id)
            } else {
                try await client.revokeExecutionEnvironment(id: environment.id)
            }
            guard connection == model.currentConnectionGeneration else { return }
            dismiss()
            if deleteRegistration { await onDeleted() }
            else { await onChanged() }
        } catch is CancellationError { return }
        catch { if connection == model.currentConnectionGeneration { model.present(error) } }
    }
}

struct ProjectConventionsView: View {
    @EnvironmentObject private var model: AppModel
    var workdir: String? = nil
    var environmentID: String? = nil
    var jobID: String? = nil
    @State private var docs: [ProjectConventionInfo] = []
    @State private var links: [ProjectConventionLinkInfo] = []
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var selection = ""
    @State private var name = ""
    @State private var text = ""
    @State private var expected: UInt64 = 0
    @State private var conflict: ProjectConventionInfo?
    @State private var target: ProjectConventionTarget?
    @State private var linkEnvironment = "local"
    @State private var directory = ""
    @State private var loading = true
    @State private var busy = false
    @State private var pendingPreview: FileReview?
    @State private var showsConventions = false
    @State private var requestedSelection: String?
    @State private var discardSelection: String?
    @State private var presentedError: PresentedError?

    struct FileReview: Identifiable {
        let id: String
        var change: ProjectConventionFileChange
        let preview: ProjectConventionFilePreview
    }

    private var selected: ProjectConventionInfo? { docs.first { $0.id == selection } }
    private var canEdit: Bool { model.can("config.write") }
    private var dirty: Bool { canEdit && (name != (selected?.name ?? "") || text != (selected?.latest?.body ?? "")) }
    private var canPublish: Bool {
        !busy && dirty && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && conflict == nil
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let workdir {
                    AIProviderSettingsCard("项目目录", systemImage: "folder") {
                        environmentLabel(environmentID ?? "local")
                        Text(workdir)
                            .font(.sophia(.detail, design: .monospaced))
                            .textSelection(.enabled)
                        if let target {
                            VStack(alignment: .leading, spacing: 4) {
                                if jobID != nil {
                                    LabeledContent("任务采用的版本".localizedForApp, value: revision(target.adopted.version))
                                }
                                LabeledContent("当前发布版本".localizedForApp, value: revision(target.current.version))
                            }
                            .font(.sophia(.detail))
                        }
                    }
                } else {
                    aiProviderSettingsHint("为关联目录中的 Agent 提供统一的项目规则。")
                }

                if model.can("config.read") {
                    if loading {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                    } else if docs.isEmpty && !canEdit {
                        aiProviderSettingsHint("暂无已发布约定")
                    } else {
                        if !docs.isEmpty {
                            AIProviderSettingsSelectionRow(
                                title: "约定列表", value: selected?.name ?? "新建约定",
                                identifier: "project-conventions-picker"
                            ) { showsConventions = true }
                        }
                        conventionEditor
                        linksSection
                    }
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .disabled(busy)
        .background(SophiaTheme.canvas)
        .task {
            guard loading else { return }
            linkEnvironment = environmentID ?? "local"
            directory = workdir ?? ""
            await load(initial: true)
            if !Task.isCancelled { loading = false }
        }
        .refreshable {
            if !busy && !loading { await load(initial: false) }
        }
        .sheet(isPresented: $showsConventions, onDismiss: selectRequestedConvention) {
            SophiaChoiceSheet(
                title: "约定列表",
                choices: (canEdit ? [SophiaChoice(id: "", title: "新建约定", systemImage: "plus")] : [])
                    + docs.map { SophiaChoice(id: $0.id, title: $0.name, systemImage: "doc.text") },
                selection: Binding(get: { selection }, set: { requestedSelection = $0 }),
                accessibilityPrefix: "project-conventions-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaConfirmation(
            "放弃未保存的修改？",
            isPresented: Binding(get: { discardSelection != nil }, set: { if !$0 { discardSelection = nil } }),
            presenting: discardSelection, confirmTitle: "放弃修改", tone: .destructive,
            identifier: "project-conventions-discard",
            onConfirm: { id in open(docs.first { $0.id == id }) }
        ) { _ in
            Text("切换约定会丢弃未发布的修改。")
        }
        .sheet(item: $presentedError) { error in
            ErrorDetailView(error: error)
        }
        .sheet(item: $pendingPreview) { review in
            NavigationStack {
                Form {
                    Section {
                        environmentLabel(review.change.environmentId)
                        Text(review.preview.directory + "/AGENTS.md").font(.sophia(.detail, design: .monospaced))
                        LabeledContent("Git 分支".localizedForApp, value: review.preview.branch)
                    }
                    Section("写入前".localizedForApp) {
                        Text(review.preview.before ?? "").font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
                    }
                    Section("写入后".localizedForApp) {
                        Text(review.preview.after ?? "").font(.sophia(.detail, design: .monospaced)).textSelection(.enabled)
                    }
                }
                .scrollContentBackground(.hidden)
                .background(SophiaTheme.canvas)
                .sophiaNavigationTitle("预览 AGENTS.md")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("关闭") { pendingPreview = nil }
                            .accessibilityIdentifier("project-conventions-close-preview")
                    }
                    .sharedBackgroundVisibility(.hidden)
                    ToolbarItem(placement: .confirmationAction) {
                        Button("确认写入") {
                            pendingPreview = nil
                            Task { await apply(review) }
                        }
                        .accessibilityIdentifier("project-conventions-apply-file")
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
            .presentationDetents([.large])
            .sophiaSheetStyle()
        }
    }

    private var conventionEditor: some View {
        AIProviderSettingsCard {
            editorHeader
            if canEdit {
                VStack(alignment: .leading, spacing: 6) {
                    aiProviderSettingsFieldLabel("约定名称").accessibilityHidden(true)
                    TextField("约定名称", text: $name, prompt: Text("例如：后端开发规范"))
                        .font(.sophia(.control))
                        .sophiaSettingsField()
                        .accessibilityIdentifier("project-conventions-name")
                }
                AIProviderSettingsTextEditor(
                    title: "Markdown", text: $text, identifier: "project-conventions-markdown",
                    hint: text.isEmpty ? "写下目录结构、常用命令和协作规则。" : "", minHeight: 180
                )
            } else {
                aiProviderSettingsFieldLabel("Markdown")
                Text(text)
                    .font(.sophia(.control, design: .monospaced))
                    .textSelection(.enabled)
            }
            if let conflict {
                aiProviderSettingsHint("发布版本已变化，草稿已保留。")
                Text(conflict.latest?.body ?? "")
                    .font(.sophia(.detail, design: .monospaced))
                    .textSelection(.enabled)
                Button("保留草稿并采用当前版本") {
                    expected = conflict.latest?.number ?? 0
                    self.conflict = nil
                }
                .font(.sophia(.control))
                .frame(minHeight: 44)
                .accessibilityIdentifier("project-conventions-accept-conflict")
            }
            if canEdit {
                HStack(spacing: 8) {
                    if dirty {
                        Text("有未发布的修改".localizedForApp)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    Spacer(minLength: 0)
                    Button {
                        sophiaDismissKeyboard()
                        Task { await publish() }
                    } label: {
                        Text("发布".localizedForApp)
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(canPublish ? SophiaTheme.onAccent : SophiaTheme.secondaryText)
                            .padding(.horizontal, 16)
                            .frame(minHeight: 44)
                            .background(canPublish ? SophiaTheme.accent : SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canPublish)
                    .accessibilityIdentifier("project-conventions-publish")
                }
            }
        }
    }

    private var editorHeader: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "doc.text")
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.accentDeep)
                .frame(width: 34, height: 34)
                .background(SophiaTheme.planBadgeBackground, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(selected?.name ?? "新建约定".localizedForApp)
                    .font(.sophia(.control, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                if let latest = selected?.latest {
                    Text(AppLanguage.localizedFormat("已发布 %@", revision(latest.number)))
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .frame(minHeight: 34)
            .frame(maxWidth: .infinity, alignment: .leading)
            if let selected, !selected.versions.isEmpty {
                Menu {
                    ForEach(selected.versions.reversed()) { version in
                        Button(revision(version.number)) { text = version.body }
                            .accessibilityIdentifier("project-conventions-version-\(version.number)")
                    }
                } label: {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.sophia(.control, weight: .semibold))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .disabled(dirty)
                .accessibilityLabel("历史版本".localizedForApp)
                .accessibilityIdentifier("project-conventions-history")
            }
        }
    }

    @ViewBuilder
    private var linksSection: some View {
        if let selected {
            let selectedLinks = links.filter { $0.conventionId == selected.id }
            let canLink = canEdit && model.can("file.read")
            if canLink || !selectedLinks.isEmpty {
                AIProviderSettingsCard("已关联目录", systemImage: "link") {
                    if selectedLinks.isEmpty {
                        aiProviderSettingsHint("尚未关联目录")
                    }
                    ForEach(selectedLinks) { link in
                        linkedDirectory(link)
                        aiProviderSettingsDivider()
                    }
                    if canLink {
                        ExecutionEnvironmentPicker(environments: environments.filter { $0.status != "revoked" },
                                                   selection: $linkEnvironment, showsTitle: true,
                                                   identifier: "project-conventions-environment")
                        AIProviderSettingsTextField(title: "项目根目录", text: $directory,
                                                    identifier: "project-conventions-directory", monospaced: true)
                        Button("关联目录") {
                            sophiaDismissKeyboard()
                            Task { await linkDirectory(selected.id, environment: linkEnvironment, path: directory, remove: false) }
                        }
                        .font(.sophia(.control, weight: .semibold))
                        .controlSize(.large)
                        .buttonStyle(.bordered)
                        .sophiaFormButtonBorder()
                        .disabled(!directory.hasPrefix("/"))
                        .accessibilityIdentifier("project-conventions-link")
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
        }
    }

    private func linkedDirectory(_ link: ProjectConventionLinkInfo) -> some View {
        let canWriteFile = canEdit && model.can("file.write")
        let canUnlink = canEdit && model.can("file.read")
        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                environmentLabel(link.environmentId)
                Text(link.path ?? link.directory)
                    .font(.sophia(.detail, design: .monospaced))
                    .textSelection(.enabled)
                if link.fileMode == true {
                    Text([revision(link.appliedVersion), link.fileBranch].compactMap { $0 }.joined(separator: " · "))
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                if let error = link.error {
                    Text(error)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.failed)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if canWriteFile || canUnlink {
                Menu {
                    if canWriteFile {
                        Button("预览写入 AGENTS.md") { Task { await preview(link, remove: false) } }
                            .accessibilityIdentifier("project-conventions-preview-file")
                        if link.fileMode == true {
                            Button("改为随会话生效") { Task { await preview(link, remove: true) } }
                                .accessibilityIdentifier("project-conventions-session-mode")
                        }
                    }
                    if canUnlink {
                        Button("解除关联", role: .destructive) {
                            Task { await linkDirectory(link.conventionId, environment: link.environmentId, path: link.directory, remove: true) }
                        }
                        .accessibilityIdentifier("project-conventions-unlink")
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.sophia(.control, weight: .semibold))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("更多操作".localizedForApp)
                .accessibilityIdentifier("project-conventions-directory-actions-\(link.id)")
            }
        }
    }

    private func selectRequestedConvention() {
        guard let id = requestedSelection else { return }
        requestedSelection = nil
        guard id != selection else { return }
        if dirty { discardSelection = id }
        else { open(docs.first { $0.id == id }) }
    }

    private func environmentLabel(_ id: String) -> some View {
        ExecutionEnvironmentLabel(id: id, environment: environments.first { $0.id == id })
            .font(.sophia(.detail))
    }

    private func revision(_ number: UInt64?) -> String {
        guard let number, number > 0 else { return "—" }
        return "v\(number)"
    }

    private func open(_ doc: ProjectConventionInfo?) {
        selection = doc?.id ?? ""
        name = doc?.name ?? ""
        text = doc?.latest?.body ?? ""
        expected = doc?.latest?.number ?? 0
        conflict = nil
    }

    private func load(initial: Bool) async {
        do {
            let client = try model.apiClient()
            if let workdir { target = try await client.conventionTarget(workdir: workdir, environmentID: environmentID, jobID: jobID) }
            environments = try await model.executionEnvironments()
            guard model.can("config.read") else { return }
            let result = try await client.projectConventions()
            docs = result.conventions
            links = result.links
            if initial { open(docs.first { $0.id == target?.current.id } ?? docs.first) }
        } catch is CancellationError { return }
        catch { report(error) }
    }

    private func operation(_ action: (APIClient) async throws -> Void) async {
        guard !busy else { return }
        busy = true
        presentedError = nil
        defer { busy = false }
        do { try await action(model.apiClient()) }
        catch is CancellationError { return }
        catch { report(error) }
    }

    private func publish() async {
        await operation { client in
            do {
                let saved = try await client.publishConvention(
                    id: selection.isEmpty ? nil : selection, body: .init(name: name, body: text, expectedVersion: expected)
                )
                if let index = docs.firstIndex(where: { $0.id == saved.id }) {
                    docs[index] = saved
                } else {
                    docs.append(saved)
                }
                open(saved)
                await load(initial: false)
            } catch let error as APIError where error.httpStatusCode == 409 {
                let result = try await client.projectConventions()
                docs = result.conventions
                links = result.links
                conflict = result.conventions.first { $0.id == selection }
                throw error
            }
        }
    }

    private func linkDirectory(_ id: String, environment: String, path: String, remove: Bool) async {
        await operation { client in
            try await client.linkConvention(id: id, body: .init(environmentId: environment, directory: path, remove: remove))
            await load(initial: false)
        }
    }

    private func preview(_ link: ProjectConventionLinkInfo, remove: Bool) async {
        guard let version = selected?.latest?.number else { return }
        await operation { client in
            var change = ProjectConventionFileChange(environmentId: link.environmentId, directory: link.directory,
                                                     remove: remove, expectedVersion: version)
            let preview = try await client.previewConventionFile(id: link.conventionId, change: change)
            change.preview = preview.token
            pendingPreview = FileReview(id: link.conventionId, change: change, preview: preview)
        }
    }

    private func apply(_ review: FileReview) async {
        await operation { client in
            try await client.applyConventionFile(id: review.id, change: review.change)
            await load(initial: false)
        }
    }

    private func report(_ error: Error) {
        presentedError = PresentedError(
            title: (error as? APIError)?.summary ?? "执行失败",
            detail: (error as? APIError)?.detail ?? String(describing: error)
        )
    }
}

private struct ProviderEnvironmentPicker<Content: View>: View {
    @EnvironmentObject private var model: AppModel
    @ViewBuilder let content: (ExecutionEnvironmentInfo?) -> Content
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var selection = "local"

    var body: some View {
        VStack(spacing: 0) {
            let targets = environments.filter { $0.status != "revoked" }
            Group {
                if targets.contains(where: { $0.id != "local" }) {
                    ExecutionEnvironmentPicker(environments: targets, selection: $selection, showsTitle: true,
                                               identifier: "provider-environment-picker")
                } else {
                    HStack(spacing: 8) {
                        Text("执行环境".localizedForApp)
                            .foregroundStyle(SophiaTheme.secondaryText)
                        Spacer(minLength: 4)
                        ExecutionEnvironmentLabel(id: "local", environment: targets.first { $0.id == "local" })
                            .foregroundStyle(SophiaTheme.primaryText)
                    }
                    .font(.sophia(.detail))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 7)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(SophiaTheme.canvas)
            content(environments.first { $0.id == selection && $0.id != "local" && $0.status != "revoked" })
                .id(selection)
        }
        .task {
            do { environments = try await model.executionEnvironments() }
            catch is CancellationError { return }
            catch { model.present(error) }
        }
    }
}
