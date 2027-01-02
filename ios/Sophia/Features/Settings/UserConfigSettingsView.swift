import SwiftUI

/// 与 Web 端设置的“用户配置”对齐。
@MainActor
struct UserConfigSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    @State private var config = UserConfig()
    @State private var savedFileLinkOrigin = ""
    @State private var savedDebugHandoffPrompts = false
    @State private var isLoading = true
    @State private var hasLoaded = false
    @State private var loadError = ""
    @State private var isSaving = false
    @State private var isDirty = false
    @State private var message: AIProviderSettingsMessage?
    @State private var showsLanguagePicker = false
    @State private var editRevision: UInt64 = 0
    @State private var loadRevision: UInt64 = 0

    private var canRead: Bool { model.can("config.read") }
    private var canWrite: Bool { model.can("config.write") }

    var body: some View {
        Group {
            if canRead && isLoading && !hasLoaded {
                AIProviderSettingsLoadingView(title: "正在加载用户配置…")
            } else if canRead && !hasLoaded && !loadError.isEmpty {
                AIProviderSettingsLoadFailure(detail: loadError) { Task { await load() } }
            } else {
                editor
            }
        }
        .background(SophiaTheme.canvas)
        .task { await initialLoad() }
        .onChange(of: model.connectionRevision) { _, _ in
            guard scenePhase == .active, hasLoaded, !isDirty, !isSaving else { return }
            Task { await load() }
        }
        .sophiaSheet(isPresented: $showsLanguagePicker) {
            LanguagePickerSheet(selection: model.appLanguage) { language in
                model.setAppLanguage(language)
                showsLanguagePicker = false
            }
            .presentationDetents([.height(270)])
            .sophiaSheetStyle()
        }
    }

    private var editor: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                userConfigCard
                if !loadError.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: loadError)
                }
                if canRead {
                    avatarCard
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if canRead && canWrite {
                AIProviderSettingsSaveBar(
                    title: "保存用户配置",
                    savingTitle: "正在保存…",
                    isSaving: isSaving,
                    isEnabled: isDirty && !isLoading,
                    message: message,
                    identifier: "user-config-save",
                    action: { save() }
                )
            } else if let message {
                AIProviderSettingsMessageView(message)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(.ultraThinMaterial)
                    .accessibilityIdentifier("user-config-feedback")
            }
        }
    }

    private var userConfigCard: some View {
        AIProviderSettingsCard("用户配置", systemImage: "person.crop.circle") {
            aiProviderSettingsHint("显示语言只作用于本机。头像、Sophia 入口地址和交接提示词调试对所有客户端生效。")
            AIProviderSettingsSelectionRow(
                title: "显示语言",
                value: model.appLanguage.localizationKey,
                identifier: "user-config-language"
            ) { showsLanguagePicker = true }
            if canRead {
                aiProviderSettingsDivider()
                AIProviderSettingsTextField(
                    title: "Sophia 入口地址",
                    text: binding(\.fileLinkOrigin),
                    identifier: "user-config-file-link-origin",
                    placeholder: "https://example.com",
                    monospaced: true
                )
                .disabled(!canWrite)
                aiProviderSettingsHint("用于文件预览和分享链接，留空时使用当前访问地址。添加环境时优先使用这里配置的 HTTPS 地址。")
                aiProviderSettingsDivider()
                Toggle("交接提示词调试".localizedForApp, isOn: binding(\.debugHandoffPrompts))
                    .font(.sophia(.control, weight: .medium))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .toggleStyle(SophiaCheckmarkToggleStyle())
                    .disabled(!canWrite)
                    .accessibilityIdentifier("handoff-prompt-debug-toggle")
                aiProviderSettingsHint("开启后，切换 AI 提供商时会记录实际发送的完整提示词，可从对应消息打开查看。")
            }
            if !canRead {
                aiProviderSettingsHint("当前账号没有 config.read 权限，无法查看实例配置。")
            } else if !canWrite {
                aiProviderSettingsHint("当前账号没有 config.write 权限，只能查看实例配置。")
            }
        }
    }

    private var avatarCard: some View {
        AIProviderSettingsCard("头像", systemImage: "person.crop.square") {
            AIProviderSettingsTextField(
                title: "头像链接",
                text: binding(\.avatarURL),
                identifier: "user-config-avatar-url",
                placeholder: "https://example.com/avatar.png",
                monospaced: true
            )
            .disabled(!canWrite)
            aiProviderSettingsHint("用户头像的图片链接，留空则使用默认头像。")
        }
    }

    // MARK: - 编辑

    /// 编辑走自定义 Binding，顺手维护 `isDirty` 并清掉上一次的保存提示；
    /// 读取时直接改 `config`，不会被误判成脏数据。
    private func binding(_ keyPath: WritableKeyPath<UserConfig, String>) -> Binding<String> {
        Binding(
            get: { config[keyPath: keyPath] },
            set: { newValue in
                guard config[keyPath: keyPath] != newValue else { return }
                config[keyPath: keyPath] = newValue
                editRevision &+= 1
                isDirty = true
                message = nil
            }
        )
    }

    /// 布尔项走同一套脏值维护逻辑。
    private func binding(_ keyPath: WritableKeyPath<UserConfig, Bool>) -> Binding<Bool> {
        Binding(
            get: { config[keyPath: keyPath] },
            set: { newValue in
                guard config[keyPath: keyPath] != newValue else { return }
                config[keyPath: keyPath] = newValue
                editRevision &+= 1
                isDirty = true
                message = nil
            }
        )
    }

    // MARK: - 读取与保存

    private func initialLoad() async {
        guard canRead, !hasLoaded else {
            isLoading = false
            return
        }
        await load()
    }

    private func load() async {
        loadRevision &+= 1
        let requestRevision = loadRevision
        let startingEditRevision = editRevision
        isLoading = true
        loadError = ""
        message = nil
        do {
            let loaded = try await model.userConfig()
            guard requestRevision == loadRevision else { return }
            if editRevision == startingEditRevision, !isDirty {
                config = loaded
                savedFileLinkOrigin = loaded.fileLinkOrigin
                savedDebugHandoffPrompts = loaded.debugHandoffPrompts
                isDirty = false
            }
            hasLoaded = true
        } catch {
            guard requestRevision == loadRevision else { return }
            loadError = aiProviderSettingsErrorDetail(error)
        }
        if requestRevision == loadRevision {
            isLoading = false
        }
    }

    private func save() {
        guard canWrite else { return }
        var payload = config
        payload.avatarURL = payload.avatarURL.trimmingCharacters(in: .whitespacesAndNewlines)
        payload.fileLinkOrigin = payload.fileLinkOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
        let includeFileLinkOrigin = payload.fileLinkOrigin != savedFileLinkOrigin
        let includeDebugHandoffPrompts = payload.debugHandoffPrompts != savedDebugHandoffPrompts
        let submittedOrigin = config.fileLinkOrigin
        let submittedEditRevision = editRevision
        isSaving = true
        message = nil
        Task { @MainActor in
            do {
                let saved = try await model.saveUserConfig(
                    payload,
                    includeFileLinkOrigin: includeFileLinkOrigin,
                    includeDebugHandoffPrompts: includeDebugHandoffPrompts
                )
                savedFileLinkOrigin = saved.fileLinkOrigin
                savedDebugHandoffPrompts = saved.debugHandoffPrompts

                if editRevision == submittedEditRevision {
                    config = saved
                    isDirty = false
                    message = .success("用户配置已保存".localizedForApp)
                } else {
                    // 网络请求进行时仍允许继续输入；这部分不能被保存结果覆盖。
                    if config.fileLinkOrigin == submittedOrigin {
                        config.fileLinkOrigin = saved.fileLinkOrigin
                    }
                    let currentAvatar = config.avatarURL.trimmingCharacters(in: .whitespacesAndNewlines)
                    let currentOrigin = config.fileLinkOrigin.trimmingCharacters(in: .whitespacesAndNewlines)
                    isDirty = currentAvatar != saved.avatarURL
                        || currentOrigin != saved.fileLinkOrigin
                        || config.debugHandoffPrompts != saved.debugHandoffPrompts
                    message = .success(
                        isDirty
                            ? "用户配置已保存；保存期间的新修改尚未保存".localizedForApp
                            : "用户配置已保存".localizedForApp
                    )
                }
                loadError = ""
            } catch {
                message = .failure(aiProviderSettingsErrorDetail(error))
            }
            isSaving = false
        }
    }
}
