import SwiftUI

struct ProjectConventionsEditorView: View {
    private enum FileState {
        case loading
        case ready
        case failed(PresentedError)
    }

    private enum DiscardIntent {
        case close
        case changeDirectory(ProjectConventionDirectory)

        var message: LocalizedStringKey {
            switch self {
            case .close: "关闭后当前的修改会丢失。"
            case .changeDirectory: "切换工作目录会丢弃当前的修改。"
            }
        }
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: ProjectConventionDirectoriesResponse?
    @State private var catalogError: PresentedError?
    @State private var catalogAttempt = 0
    @State private var directory: ProjectConventionDirectory?
    @State private var showsDirectories = false
    @State private var directoryChoice: ProjectConventionDirectory?
    @State private var fileState: FileState = .loading
    @State private var fileAttempt = 0
    @State private var draft = ""
    @State private var baseline: String?
    @State private var version: String?
    @State private var showsSource = false
    @State private var savedAt: Date?
    @State private var saveError: PresentedError?
    @State private var saveTask: Task<Void, Never>?
    @State private var discardIntent: DiscardIntent?
    @State private var overwriteConflict: AgentTextFile.Conflict?

    private let fileName = "AGENTS.md"
    private var isSaving: Bool { saveTask != nil }
    private var canWrite: Bool { model.can("file.write") }
    private var isDirty: Bool { draft != (baseline ?? "") }

    var body: some View {
        NavigationStack {
            content
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .frame(maxWidth: 780)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .sophiaSheetRoot(Text("项目约定")) { request(.close) }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("关闭") { request(.close) }
                            .disabled(isSaving)
                            .accessibilityIdentifier("project-conventions-close")
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
        }
        .sophiaSheetStyle(onSwipeBack: { request(.close) })
        .interactiveDismissDisabled(isDirty || isSaving)
        .task(id: catalogAttempt) { await loadCatalog() }
        .task(id: fileAttempt) {
            if let directory { await loadFile(directory) }
        }
        .onDisappear { saveTask?.cancel() }
        .sophiaSheet(isPresented: $showsDirectories, onDismiss: applyDirectoryChoice) {
            ProjectConventionDirectorySheet(initialCatalog: catalog, selectedDirectoryID: directory?.id ?? "") {
                directoryChoice = $0
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaConfirmation(
            "放弃未保存的修改？",
            isPresented: Binding(get: { discardIntent != nil }, set: { if !$0 { discardIntent = nil } }),
            presenting: discardIntent,
            confirmTitle: "放弃修改", tone: .destructive, identifier: "project-conventions-discard",
            onConfirm: perform
        ) { intent in
            Text(intent.message)
        }
        .sophiaConfirmation(
            "覆盖保存？",
            isPresented: Binding(get: { overwriteConflict != nil }, set: { if !$0 { overwriteConflict = nil } }),
            presenting: overwriteConflict,
            confirmTitle: "覆盖保存", tone: .destructive, identifier: "project-conventions-overwrite",
            onConfirm: { save(overwriting: $0) }
        ) { conflict in
            Text(conflict.detail)
        }
    }

    @ViewBuilder
    private var content: some View {
        if let directory {
            VStack(spacing: 10) {
                directoryButton(directory)
                document(directory)
                if let saveError {
                    errorCard(saveError) { save() }
                        .frame(maxHeight: 140)
                }
                if case .ready = fileState { footer }
            }
        } else if let catalogError {
            errorCard(catalogError) { catalogAttempt += 1 }
        } else if catalog != nil {
            ContentUnavailableView("暂无已配置的项目目录。", systemImage: "folder")
        } else {
            ProgressView("正在读取项目目录…")
        }
    }

    private func directoryButton(_ directory: ProjectConventionDirectory) -> some View {
        Button {
            sophiaDismissKeyboard()
            showsDirectories = true
        } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("工作目录")
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                    Text(verbatim: directory.path)
                        .font(.sophia(.control, design: .monospaced))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.down")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .sophiaFieldSurface()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isSaving)
        .accessibilityLabel("工作目录")
        .accessibilityValue(Text(verbatim: directory.path))
        .accessibilityIdentifier("project-conventions-directory-picker")
    }

    private func document(_ directory: ProjectConventionDirectory) -> some View {
        let environment = catalog?.environments.first { $0.id == directory.environmentId }
        return VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    fileLabel(directory, environment: environment).fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    modePicker.frame(width: 150)
                }
                VStack(alignment: .leading, spacing: 6) {
                    fileLabel(directory, environment: environment)
                    modePicker
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SophiaTheme.fieldFill)
            Divider().overlay(SophiaTheme.divider)

            switch fileState {
            case .loading:
                ProgressView("正在读取文件…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .failed(let error):
                errorCard(error) { fileAttempt += 1 }.padding(12)
            case .ready:
                if showsSource {
                    AgentPlainTextEditor(text: $draft, isEditable: canWrite,
                                         accessibilityLabel: "文件内容", identifier: "project-conventions-source")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    preview(directory)
                }
            }
        }
        .sophiaRecordListStyle()
    }

    private func fileLabel(_ directory: ProjectConventionDirectory, environment: ExecutionEnvironmentInfo?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Label {
                Text(verbatim: fileName)
            } icon: {
                Image(systemName: "doc.text")
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .accessibilityHidden(true)
            }
            .font(.sophia(.control, weight: .semibold))
            Text(ExecutionEnvironmentLabel.name(for: directory.environmentId, environment: environment))
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
                .lineLimit(1)
        }
    }

    @ViewBuilder
    private var modePicker: some View {
        if case .ready = fileState {
            SophiaSegmentedPicker(title: Text("显示模式"), selection: $showsSource, options: [
                .init(false, Text("预览"), identifier: "project-conventions-mode-preview"),
                .init(true, Text("源码"), identifier: "project-conventions-mode-source"),
            ])
            .accessibilityIdentifier("project-conventions-mode")
        }
    }

    private func preview(_ directory: ProjectConventionDirectory) -> some View {
        ScrollView {
            if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("文件为空。")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .padding(12)
            } else {
                MarkdownMessageView(text: draft)
                    .environment(\.chatMarkdownWorkdir, directory.path)
                    .environment(\.chatMarkdownEnvironmentID, directory.environmentId)
                    .padding(12)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("project-conventions-preview")
    }

    private var footer: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(AppLanguage.localizedFormat("%lld 行", Int64(AgentTextFile.lineCount(of: draft))))
                if let savedAt {
                    Text(verbatim: "\("已保存".localizedForApp) \(savedAt.formatted(.dateTime.hour().minute().second()))")
                }
                if isDirty && !isSaving { Text("有未保存的修改") }
            }
            .font(.sophia(.compact))
            .foregroundStyle(SophiaTheme.secondaryText)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("project-conventions-status")
            Spacer(minLength: 0)
            if canWrite {
                Button { save() } label: {
                    isSaving ? Text("正在保存") : Text("保存")
                }
                .buttonStyle(SophiaPrimaryFormButtonStyle())
                .disabled(isSaving || !isDirty)
                .accessibilityIdentifier("project-conventions-save")
            }
        }
    }

    private func errorCard(_ error: PresentedError, retry: @escaping () -> Void) -> some View {
        ScrollView {
            AgentBrowserErrorCard(error: error, onRetry: retry)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private func file(in directory: ProjectConventionDirectory) -> AgentTextFile {
        let separator = directory.path.hasSuffix("/") ? "" : "/"
        return AgentTextFile(path: directory.path + separator + fileName, environmentID: directory.environmentId, allowsCreation: true)
    }

    private func loadCatalog() async {
        catalogError = nil
        do {
            let result = try await model.projectConventionDirectories()
            guard !Task.isCancelled else { return }
            catalog = result
            if let first = result.directories.first { perform(.changeDirectory(first)) }
        } catch is CancellationError {
            return
        } catch {
            catalogError = PresentedError(fileError: error, fallbackTitle: "读取失败")
        }
    }

    private func loadFile(_ directory: ProjectConventionDirectory) async {
        fileState = .loading
        let generation = model.currentConnectionGeneration
        do {
            let response = try await file(in: directory).read(using: model.apiClient())
            guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
            if let response, !response.isCompleteText {
                fileState = .failed(PresentedError(title: "无法在 App 内编辑", detail: response.content))
            } else {
                baseline = response?.content
                draft = baseline ?? ""
                version = response?.version
                fileState = .ready
            }
        } catch {
            guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
            fileState = .failed(PresentedError(fileError: error, fallbackTitle: "文件读取失败"))
        }
    }

    private func applyDirectoryChoice() {
        defer { directoryChoice = nil }
        guard let directoryChoice, directoryChoice != directory else { return }
        request(.changeDirectory(directoryChoice))
    }

    private func request(_ intent: DiscardIntent) {
        guard !isSaving else { return }
        sophiaDismissKeyboard()
        if isDirty { discardIntent = intent }
        else { perform(intent) }
    }

    private func perform(_ intent: DiscardIntent) {
        switch intent {
        case .close:
            dismiss()
        case .changeDirectory(let next):
            fileState = .loading
            draft = ""
            baseline = nil
            version = nil
            showsSource = false
            savedAt = nil
            saveError = nil
            directory = next
            fileAttempt += 1
        }
    }

    private func save(overwriting conflict: AgentTextFile.Conflict? = nil) {
        guard let directory, canWrite, isDirty, !isSaving else { return }
        let submitted = draft
        let generation = model.currentConnectionGeneration
        saveError = nil
        saveTask = Task {
            defer { saveTask = nil }
            do {
                let result = try await file(in: directory).save(
                    submitted, baseline: baseline, version: version, using: model.apiClient(),
                    overwriting: conflict
                )
                guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
                switch result {
                case .saved:
                    version = nil
                    baseline = submitted
                    savedAt = .now
                    AccessibilityNotification.Announcement("文件已保存".localizedForApp).post()
                case .conflict(let conflict):
                    sophiaDismissKeyboard()
                    overwriteConflict = conflict
                }
            } catch {
                guard !Task.isCancelled, generation == model.currentConnectionGeneration else { return }
                saveError = PresentedError(fileError: error, fallbackTitle: "文件保存失败")
            }
        }
    }
}
