import SwiftUI

@MainActor
struct ShellNotificationSettingsView: View {
    @EnvironmentObject private var model: AppModel

    @State private var draft = ShellNotificationConfig()
    @State private var saved: ShellNotificationConfig?
    @State private var isLoading = false
    @State private var isSaving = false
    @State private var loadError = ""
    @State private var message: AIProviderSettingsMessage?

    private var canRead: Bool { model.can("config.read") }
    private var canWrite: Bool { model.can("config.write") }

    var body: some View {
        Group {
            if !canRead {
                aiProviderSettingsHint("当前账号没有 config.read 权限，无法查看实例配置。")
                    .padding(18)
                    .frame(maxHeight: .infinity, alignment: .top)
            } else if saved != nil {
                editor
            } else if !loadError.isEmpty {
                AIProviderSettingsLoadFailure(detail: loadError) { Task { await load() } }
            } else {
                AIProviderSettingsLoadingView(title: "正在加载 Shell 通知…")
            }
        }
        .background(SophiaTheme.canvas)
        .task(id: model.connectionRevision) {
            guard canRead, !isSaving, saved == nil || draft == saved else { return }
            await load()
        }
        .onChange(of: draft) { _, _ in message = nil }
    }

    private var editor: some View {
        ScrollView {
            VStack(spacing: 12) {
                if !loadError.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: loadError)
                }
                endHookCard
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if canWrite {
                AIProviderSettingsSaveBar(
                    title: "保存",
                    savingTitle: "正在保存…",
                    isSaving: isSaving,
                    isEnabled: !isLoading && draft != saved,
                    message: message,
                    identifier: "shell-notifications-save",
                    action: save
                )
            }
        }
    }

    private var endHookCard: some View {
        AIProviderSettingsCard {
            AIProviderSettingsTextEditor(
                title: "任务结束默认 Hook（Shell）",
                text: $draft.script,
                identifier: "shell-notifications-script",
                hint: "任务结束时执行的默认副作用脚本，一般用来发通知。输出会被忽略，失败只打日志，不影响任务本身。"
            )
            .disabled(!canWrite || isLoading)
            aiProviderSettingsDivider()
            VStack(alignment: .leading, spacing: 6) {
                Toggle("仅在无人实时查看该任务时执行（对话）".localizedForApp, isOn: $draft.skipWhenWatched)
                    .font(.sophia(.control, weight: .medium))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .toggleStyle(SophiaCheckmarkToggleStyle())
                    .disabled(!canWrite || isLoading)
                    .accessibilityIdentifier("shell-notifications-skip-watched")
                aiProviderSettingsHint("对话轮次结束时，如果有页面正在实时看这个任务的输出（Web 前台标签页、iOS 前台对话页、图运行页），就不执行脚本；已跳过的通知不会延迟补发，之后在无人查看时结束的轮次才会通知。图工作流终点 Hook 不受影响。")
            }
            if !canWrite {
                aiProviderSettingsHint("当前账号没有 config.write 权限，只能查看实例配置。")
            }
            aiProviderSettingsDivider()
            VStack(alignment: .leading, spacing: 6) {
                aiProviderSettingsFieldLabel("触发点")
                aiProviderSettingsHint("· 图工作流走到“使用全局默认脚本”的终点结点")
                aiProviderSettingsHint("· 对话每一轮结束——完成 / 失败 / 停止都会触发")
            }
            VStack(alignment: .leading, spacing: 8) {
                aiProviderSettingsFieldLabel("Hook 环境变量")
                AIProviderSettingsMonoRow(
                    label: "公共",
                    value: "$QUARTET_HOOK_SOURCE\n$QUARTET_JOB_TITLE\n$QUARTET_JOB_ID\n$QUARTET_LAST_ASSISTANT"
                )
                AIProviderSettingsMonoRow(
                    label: "仅图工作流",
                    value: "$QUARTET_RUN_ID\n$QUARTET_NODE_ID\n$QUARTET_NODE_TITLE\n$QUARTET_NODE_TYPE"
                )
                AIProviderSettingsMonoRow(
                    label: "仅对话",
                    value: "$QUARTET_SESSION_ID\n$QUARTET_JOB_MODE\n$QUARTET_JOB_STATUS\n$QUARTET_RUN_OUTCOME\n$QUARTET_ERROR_MESSAGE\n$QUARTET_JOB_WATCHED"
                )
                aiProviderSettingsHint("$QUARTET_HOOK_SOURCE 取值：end（工作流终点）/ prompt（结点 Hook）/ interactive（对话轮次）；图工作流还会注入结点可见的业务变量。$QUARTET_JOB_WATCHED 为 1 表示本轮结束时有人正在实时查看。")
            }
        }
    }

    private func load() async {
        let revision = model.connectionRevision
        isLoading = true
        loadError = ""
        defer {
            if model.connectionRevision == revision { isLoading = false }
        }
        do {
            let loaded = try await model.shellNotificationConfig()
            guard !Task.isCancelled, model.connectionRevision == revision else { return }
            draft = loaded
            saved = loaded
        } catch {
            guard !Task.isCancelled, model.connectionRevision == revision else { return }
            loadError = aiProviderSettingsErrorDetail(error)
        }
    }

    private func save() {
        guard canWrite, !isLoading, !isSaving, let saved, draft != saved else { return }
        let submitted = draft
        let revision = model.connectionRevision
        isSaving = true
        message = nil
        Task { @MainActor in
            defer { isSaving = false }
            do {
                try await model.saveShellNotificationConfig(submitted, previous: saved)
                guard model.connectionRevision == revision else { return }
                self.saved = submitted
                loadError = ""
                message = .success(
                    draft == submitted ? "已保存".localizedForApp : "已保存。保存期间的新修改尚未保存。".localizedForApp
                )
            } catch {
                guard model.connectionRevision == revision else { return }
                message = .failure(aiProviderSettingsErrorDetail(error))
            }
        }
    }
}
