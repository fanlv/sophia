import Foundation
import SwiftUI
import UIKit

/// 目录浏览打开的目标文件：绝对路径加后端 Web 预览页地址。
struct AgentFileDestination: Identifiable {
    let id = UUID()
    let path: String
    let previewURL: URL
    var environmentID: String? = nil
    var jobID: String? = nil

    var name: String {
        URL(fileURLWithPath: path).lastPathComponent
    }

    static func fromPreviewURL(_ url: URL, path: String? = nil) -> AgentFileDestination? {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        let query = components.queryItems ?? []
        guard let filePath = path ?? query.first(where: { $0.name == "path" })?.value,
              filePath.hasPrefix("/") else { return nil }
        return AgentFileDestination(
            path: filePath, previewURL: url,
            environmentID: query.first(where: { $0.name == "environmentId" })?.value,
            jobID: query.first(where: { $0.name == "jobId" })?.value
        )
    }
}

/// 目录浏览打开单个文件时的居中弹窗。同一弹窗内在「网页预览」和「编辑」之间切换。
/// 预览沿用后端的 Web 预览页（Markdown 渲染、语法高亮、分享），编辑是 App 内的纯文本
/// 编辑器，保存直接写回后端。两种模式各自持有自己的导航栏动作，不再叠加第二层浮层；
/// 从编辑切回预览时 WebView 会重建并重新加载，所以看到的是保存后的内容。
struct AgentFilePage: View {
    private enum Mode {
        case preview
        case edit
    }

    let destination: AgentFileDestination
    let onError: (APIError) -> Void
    /// 保存成功后通知目录列表重新读取，让文件大小和修改时间跟上。
    let onSaved: () -> Void

    @State private var mode: Mode = .preview
    @State private var compactPreview = false
    @State private var selectedFile: AgentFileDestination?

    private var currentFile: AgentFileDestination { selectedFile ?? destination }

    private var webDestination: ChatWebDestination {
        ChatWebDestination(
            url: currentFile.previewURL,
            title: currentFile.name,
            copyTarget: .filePath(currentFile.path)
        )
    }

    var body: some View {
        NavigationStack {
            switch mode {
            case .preview:
                ChatWebViewPage(
                    destination: webDestination,
                    onError: onError,
                    onEdit: { file in
                        selectedFile = file
                        mode = .edit
                    },
                    onPreviewLayoutChange: { compactPreview = $0 }
                )
            case .edit:
                AgentFileEditorView(
                    path: currentFile.path,
                    environmentID: currentFile.environmentID, jobID: currentFile.jobID,
                    onShowPreview: { mode = .preview },
                    onSaved: onSaved
                )
            }
        }
        .sophiaFilePreviewDialog(compact: mode == .preview && compactPreview)
        .animation(.snappy(duration: 0.24), value: mode)
    }
}

/// App 内的纯文本文件编辑器。内容取自 `read-file`，保存走 `write-file`。
///
/// 后端对这两个接口都设了 1MB 上限，并且只接受完整的 UTF-8 正文：二进制文件和超限文件
/// 拿到的是一段说明文本而不是真正的内容，把它写回去等于清空文件，所以这类文件一律只读。
private struct AgentFileEditorView: View {
    /// 正文的四种状态。`text` 之外都不允许写回。
    private enum Content {
        case loading
        case failed(PresentedError)
        case text
        /// 后端没有返回可写回的完整正文，附带不能编辑的原因。
        case readOnly(String)
    }

    /// 有未保存修改时被拦下的动作。确认放弃后再执行。
    private enum DiscardIntent: Identifiable {
        case close
        case preview

        var id: String {
            switch self {
            case .close: "close"
            case .preview: "preview"
            }
        }

        var message: String {
            switch self {
            case .close: "关闭后当前的修改会丢失。"
            case .preview: "切换到网页预览会丢弃当前的修改。"
            }
        }
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    let path: String
    let environmentID: String?
    let jobID: String?
    let onShowPreview: () -> Void
    let onSaved: () -> Void

    @State private var content: Content = .loading
    @State private var draft = ""
    /// 打开时（以及每次保存成功后）磁盘上的内容。既用来判断有没有未保存的修改，
    /// 也用来在保存前确认文件没有被 AI 提供商或其他客户端改过。
    @State private var baseline = ""
    @State private var fileVersion: String?
    @State private var loadedSize: Int64 = 0
    @State private var loadedLineCount = 0
    @State private var isSaving = false
    @State private var saveError: PresentedError?
    @State private var justSaved = false
    @State private var saveFeedbackTask: Task<Void, Never>?
    @State private var pendingDiscard: DiscardIntent?
    @State private var overwriteConflict: AgentTextFile.Conflict?
    @State private var loadGeneration = 0

    private var fileName: String {
        URL(fileURLWithPath: path).lastPathComponent
    }

    private var isTextContent: Bool {
        if case .text = content { return true }
        return false
    }

    private var canWrite: Bool {
        model.can("file.write")
    }

    private var canEdit: Bool {
        isTextContent && canWrite
    }

    private var isDirty: Bool {
        canEdit && draft != baseline
    }

    private var headerDetail: String? {
        guard isTextContent else { return nil }
        return AppLanguage.localizedFormat(
            "%@ · %lld 行",
            ByteCountFormatter.string(fromByteCount: loadedSize, countStyle: .file),
            Int64(loadedLineCount)
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            documentHeader
            Divider().overlay(SophiaTheme.divider)

            if isTextContent, !canWrite {
                noticeBar("当前账号缺少 file.write 权限，只能查看内容。")
            }

            editorBody

            if let headerDetail {
                Divider().overlay(SophiaTheme.divider)
                Text(headerDetail)
                    .font(.sophia(.compact, weight: .medium, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(SophiaTheme.fieldFill)
            }
        }
        .sophiaRecordListStyle()
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(SophiaTheme.canvas)
        .sophiaNavigationTitle(fileName)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("关闭") { request(.close) }
            }
            .sharedBackgroundVisibility(.hidden)
            ToolbarItem(placement: .topBarTrailing) {
                // 与聊天页一致：相邻的两颗按钮放进同一个 ToolbarItem 并走 plain style，
                // 工具栏默认样式会在每个标签外再补一圈内边距，把居中标题挤掉。
                HStack(spacing: 0) {
                    toolbarIconButton(
                        systemImage: "safari",
                        accessibilityLabel: "网页预览",
                        accessibilityHint: "切换回网页预览查看渲染后的文件",
                        identifier: "file-editor-preview"
                    ) {
                        request(.preview)
                    }

                    saveAction
                }
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .task { await load() }
        .onDisappear { saveFeedbackTask?.cancel() }
        .sophiaConfirmation(
            "放弃未保存的修改？",
            isPresented: Binding(
                get: { pendingDiscard != nil },
                set: { if !$0 { pendingDiscard = nil } }
            ),
            presenting: pendingDiscard,
            confirmTitle: "放弃修改", tone: .destructive, identifier: "file-discard",
            onConfirm: perform
        ) { intent in
            Text(LocalizedStringKey(intent.message))
        }
        .sophiaConfirmation(
            "覆盖保存？",
            isPresented: Binding(
                get: { overwriteConflict != nil },
                set: { if !$0 { overwriteConflict = nil } }
            ),
            presenting: overwriteConflict,
            confirmTitle: "覆盖保存", tone: .destructive, identifier: "file-overwrite",
            onConfirm: { conflict in Task { await save(overwriting: conflict) } }
        ) { conflict in
            Text(conflict.detail)
        }
    }

    private var documentHeader: some View {
        HStack(spacing: 8) {
            Image(systemName: "doc.text")
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.accentDeep)
                .frame(width: 28, height: 28)
                .background(SophiaTheme.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
                .accessibilityHidden(true)

            Text(verbatim: path)
                .font(.sophia(.compact, weight: .medium, design: .monospaced))
                .foregroundStyle(SophiaTheme.primaryText)
                .textSelection(.enabled)
                .lineLimit(2)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)

            AgentPathCopyButton(path: path, kind: .file)
        }
        .padding(.leading, 10)
        .background(SophiaTheme.fieldFill)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("file-editor-location-card")
    }

    @ViewBuilder
    private var saveAction: some View {
        if isSaving {
            ProgressView()
                .tint(SophiaTheme.accent)
                .frame(width: 30, height: 44)
                .accessibilityLabel("正在保存")
        } else if canEdit {
            toolbarIconButton(
                systemImage: justSaved ? "checkmark" : "square.and.arrow.down",
                accessibilityLabel: justSaved ? "已保存" : "保存",
                accessibilityHint: "把当前内容写回文件",
                identifier: "file-editor-save",
                disabled: !isDirty
            ) {
                Task { await save() }
            }
        }
    }

    /// plain style 之后 `disabled` 不再自动变灰，前景色要自己给。
    private func toolbarIconButton(
        systemImage: String,
        accessibilityLabel: String,
        accessibilityHint: String,
        identifier: String,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(disabled ? SophiaTheme.secondaryText.opacity(0.5) : SophiaTheme.accent)
                .frame(width: 30, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityLabel(accessibilityLabel.localizedForApp)
        .accessibilityHint(accessibilityHint.localizedForApp)
        .accessibilityIdentifier(identifier)
    }

    @ViewBuilder
    private var editorBody: some View {
        switch content {
        case .loading:
            loadingState
        case let .failed(error):
            ScrollView {
                AgentBrowserErrorCard(error: error) {
                    Task { await load() }
                }
                .padding(.horizontal, 18)
                .padding(.top, 12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case let .readOnly(reason):
            readOnlyState(reason)
        case .text:
            VStack(spacing: 0) {
                if let saveError {
                    ScrollView {
                        AgentBrowserErrorCard(error: saveError) {
                            Task { await save() }
                        }
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                    }
                    .frame(maxHeight: 220)
                }

                AgentPlainTextEditor(
                    text: $draft,
                    isEditable: canEdit,
                    accessibilityLabel: "文件内容",
                    identifier: "file-editor-text"
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private var loadingState: some View {
        HStack(spacing: 10) {
            ProgressView().tint(SophiaTheme.accent)
            Text("正在读取文件…")
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("file-editor-loading")
    }

    private func readOnlyState(_ reason: String) -> some View {
        ContentUnavailableView {
            Label("无法在 App 内编辑".localizedForApp, systemImage: "doc.badge.ellipsis")
                .font(.sophia(.control, weight: .semibold))
        } description: {
            Text(reason.localizedForApp)
                .font(.sophia(.detail))
        } actions: {
            Button("用网页预览打开") { onShowPreview() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("file-editor-read-only")
    }

    private func noticeBar(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.sophia(.compact, weight: .semibold))
                .accessibilityHidden(true)
            Text(text.localizedForApp)
                .font(.sophia(.compact, weight: .medium))
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(SophiaTheme.warning)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.warning.opacity(0.1))
        .accessibilityIdentifier("file-editor-notice")
    }

    /// 有未保存修改时先确认，否则直接执行。
    private func request(_ intent: DiscardIntent) {
        guard isDirty else {
            perform(intent)
            return
        }
        pendingDiscard = intent
    }

    private func perform(_ intent: DiscardIntent) {
        switch intent {
        case .close: dismiss()
        case .preview: onShowPreview()
        }
    }

    private func load() async {
        loadGeneration += 1
        let generation = loadGeneration
        content = .loading
        saveError = nil

        do {
            let response = try await model.apiClient().readFileContent(path: path, environmentID: environmentID, jobID: jobID)
            guard generation == loadGeneration else { return }
            if response.binary == true {
                content = .readOnly("这是二进制文件，App 内只支持编辑 UTF-8 文本文件。")
            } else if !response.isCompleteText {
                content = .readOnly("文件超过 1MB，接口没有返回完整内容，改在电脑上编辑。")
            } else {
                fileVersion = response.version
                baseline = response.content
                draft = response.content
                loadedSize = response.size ?? Int64(response.content.utf8.count)
                loadedLineCount = AgentTextFile.lineCount(of: response.content)
                content = .text
            }
        } catch is CancellationError {
            return
        } catch let caught {
            guard generation == loadGeneration else { return }
            content = .failed(PresentedError(fileError: caught, fallbackTitle: "文件读取失败"))
        }
    }

    /// 保存。默认先确认磁盘上的内容仍然是打开时读到的那份，避免把 AI 提供商刚写出来的
    /// 结果直接覆盖掉；确认不了就交给用户决定，不静默写入。
    private func save(overwriting conflict: AgentTextFile.Conflict? = nil) async {
        guard canEdit, !isSaving else { return }
        isSaving = true
        saveError = nil
        defer { isSaving = false }

        let pending = draft
        do {
            let file = AgentTextFile(path: path, environmentID: environmentID, jobID: jobID)
            switch try await file.save(pending, baseline: baseline, version: fileVersion,
                                       using: model.apiClient(), overwriting: conflict) {
            case .conflict(let conflict):
                overwriteConflict = conflict
                return
            case .saved:
                fileVersion = nil
            }
            baseline = pending
            loadedSize = Int64(pending.utf8.count)
            loadedLineCount = AgentTextFile.lineCount(of: pending)
            flashSavedFeedback()
            onSaved()
        } catch is CancellationError {
            return
        } catch let caught {
            saveError = PresentedError(fileError: caught, fallbackTitle: "文件保存失败")
        }
    }

    private func flashSavedFeedback() {
        justSaved = true
        UIAccessibility.post(notification: .announcement, argument: "文件已保存".localizedForApp)
        saveFeedbackTask?.cancel()
        saveFeedbackTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            justSaved = false
        }
    }
}

struct AgentTextFile {
    struct Conflict {
        let detail: String
        var version: String? = nil
    }

    enum SaveResult {
        case conflict(Conflict)
        case saved
    }

    let path: String
    let environmentID: String?
    var jobID: String? = nil
    var allowsCreation = false

    func read(using client: APIClient) async throws -> FileContentResponse? {
        do {
            return try await client.readFileContent(path: path, environmentID: environmentID, jobID: jobID)
        } catch let error as APIError where allowsCreation && error.httpStatusCode == 404 {
            return nil
        }
    }

    func save(
        _ text: String, baseline: String?, version: String?, using client: APIClient,
        overwriting conflict: Conflict?
    ) async throws -> SaveResult {
        var writeVersion = conflict?.version ?? version
        // 本地文件以及刚保存过的文件需要重新读取，以当前正文和版本确认是否可以写入。
        if writeVersion == nil, conflict == nil {
            do {
                let current = try await read(using: client)
                if let current, !current.isCompleteText {
                    let detail = AppLanguage.localizedFormat(
                        "文件现在无法按文本读取，可能已经被替换成二进制内容或超过 1MB。\n继续保存会用当前编辑器里的内容覆盖它。\n文件路径：\n%@",
                        path
                    )
                    return .conflict(Conflict(detail: detail, version: current.version))
                }
                if current?.content != baseline {
                    let detail = AppLanguage.localizedFormat(
                        "打开之后这个文件已经被改动过。继续保存会丢掉那些改动。\n文件路径：\n%@",
                        path
                    )
                    return .conflict(Conflict(detail: detail, version: current?.version))
                }
                writeVersion = current?.version
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                let error = PresentedError(fileError: error, fallbackTitle: "无法读取文件当前内容")
                let detail = AppLanguage.localizedFormat(
                    "无法确认文件当前的内容，继续保存可能覆盖别处的改动。\n%@\n\n%@",
                    error.title.localizedForApp,
                    error.detail
                )
                return .conflict(Conflict(detail: detail))
            }
        }
        try Task.checkCancellation()
        try await client.writeFileContent(path: path, content: text, environmentID: environmentID, jobID: jobID, version: writeVersion)
        return .saved
    }

    static func lineCount(of text: String) -> Int {
        guard !text.isEmpty else { return 0 }
        return text.utf8.reduce(into: 1) { count, byte in
            if byte == 0x0A { count += 1 }
        }
    }
}

extension PresentedError {
    init(fileError error: Error, fallbackTitle: String) {
        let apiError = error as? APIError
        self.init(title: apiError?.summary ?? fallbackTitle, detail: apiError?.detail ?? String(describing: error))
    }
}

/// 文件编辑用的纯文本输入区。
///
/// 这里不用 `TextEditor`：SwiftUI 关不掉智能标点，输入法会把代码和配置里的直引号、
/// 连字符换成全角形式，屏幕上几乎看不出来，保存之后文件就坏了。UITextView 能逐项关掉
/// 自动大写、拼写检查和全部智能替换。
struct AgentPlainTextEditor: UIViewRepresentable {
    @Binding var text: String
    let isEditable: Bool
    let accessibilityLabel: String
    let identifier: String

    func makeCoordinator() -> Coordinator {
        Coordinator(text: $text)
    }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textColor = UIColor(SophiaTheme.primaryText)
        view.tintColor = UIColor(SophiaTheme.accent)
        view.autocapitalizationType = .none
        view.autocorrectionType = .no
        view.spellCheckingType = .no
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.smartInsertDeleteType = .no
        view.textContainerInset = UIEdgeInsets(top: 14, left: 12, bottom: 28, right: 12)
        view.textContainer.lineFragmentPadding = 2
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.font = Self.font
        view.text = text
        view.isEditable = isEditable
        // 无障碍标签交给 UITextView 自己带，不在外面再套一层 SwiftUI 无障碍元素：
        // 那会把文本编辑的 VoiceOver 交互一起包掉。
        view.accessibilityLabel = accessibilityLabel.localizedForApp
        view.accessibilityIdentifier = identifier
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.text = $text
        // 字号跟随系统辅助功能设置变化，字体本身在排版入口里有缓存。
        view.font = Self.font
        view.isEditable = isEditable
        // 输入法组词期间不要整段替换文本，否则候选会被打断；内容一致时也不写，
        // 不然每次刷新都把光标顶到末尾。
        guard view.markedTextRange == nil, view.text != text else { return }
        let caret = view.selectedRange.location
        view.text = text
        view.selectedRange = NSRange(location: min(caret, text.utf16.count), length: 0)
    }

    /// 编辑区要占满剩下的整块空间。UITextView 的固有尺寸跟着内容走：交给它自己决定的话，
    /// 长文件会把父视图撑出屏幕，短文件又会缩成一条，所以这里直接接受父视图给的尺寸。
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        CGSize(
            width: proposal.width ?? uiView.contentSize.width,
            height: proposal.height ?? uiView.contentSize.height
        )
    }

    private static var font: UIFont {
        SophiaTypeface.uiFont(.detail, design: .monospaced)
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var text: Binding<String>

        init(text: Binding<String>) {
            self.text = text
        }

        func textViewDidChange(_ textView: UITextView) {
            text.wrappedValue = textView.text
        }
    }
}
