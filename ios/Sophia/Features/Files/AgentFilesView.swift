import Foundation
import SwiftUI
import UIKit

struct AgentDirectoryToolbarButton: View {
    let agentTitle: String
    let agentRoot: String?
    let identifier: String
    var width: CGFloat = 30
    var directoryAccessibilityLabel: String? = nil
    var remembersHomeDirectory = false
    var environmentID: String? = nil
    var jobID: String? = nil

    @State private var presentsDirectory = false

    var body: some View {
        Button {
            sophiaDismissKeyboard()
            presentsDirectory = true
        } label: {
            ToolbarActionLabel(icon: "folder", caption: "文件", width: width)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(directoryAccessibilityLabel ?? "查看当前Agent目录".localizedForApp)
        .accessibilityHint(remembersHomeDirectory ? "" : agentRoot ?? "当前Agent没有可浏览的目录。".localizedForApp)
        .accessibilityIdentifier(identifier)
        .sophiaSheet(isPresented: $presentsDirectory) {
            AgentDirectoryBrowserView(
                agentTitle: agentTitle,
                agentRoot: agentRoot ?? "",
                remembersHomeDirectory: remembersHomeDirectory,
                environmentID: environmentID, jobID: jobID
            )
            .id([agentRoot, environmentID, jobID])
        }
    }
}

/// Agent目录浏览弹窗。
struct AgentDirectoryBrowserView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    let agentTitle: String
    let agentRoot: String
    var remembersHomeDirectory = false
    var environmentID: String? = nil
    var jobID: String? = nil

    @State private var routes: [AgentDirectoryRoute] = []
    @State private var listedRoot: String?
    @State private var fileDestination: AgentFileDestination?
    @State private var showsHiddenItems = false
    @State private var showsInstructionsDirectories = false
    @State private var instructionsFile = "AGENTS.md"
    @State private var instructionTarget: ProjectConventionDirectory?
    @State private var showsAuthorizedRoots = false
    @State private var selectedEnvironmentID: String?
    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var environmentError: PresentedError?
    @State private var environmentRefresh = 0
    @State private var environmentGeneration = 0
    /// 文件保存成功后 +1，触发已经打开的目录列表重新读取。
    @State private var directoryReloadToken = 0

    private var initialEnvironmentID: String {
        guard let environmentID, !environmentID.isEmpty else { return "local" }
        return environmentID
    }

    private var normalizedRoot: String {
        browsingInitialEnvironment ? agentRoot.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    }

    private var activeEnvironmentID: String { selectedEnvironmentID ?? initialEnvironmentID }
    private var browsingInitialEnvironment: Bool { activeEnvironmentID == initialEnvironmentID }
    private var browsingEnvironmentID: String? { browsingInitialEnvironment ? environmentID : activeEnvironmentID }
    private var browsingJobID: String? { browsingInitialEnvironment ? jobID : nil }
    private var restoresHomeDirectory: Bool { remembersHomeDirectory || !browsingInitialEnvironment }
    private var availableEnvironments: [ExecutionEnvironmentInfo] {
        environments.filter { $0.status != "revoked" || $0.id == activeEnvironmentID }
    }
    private var authorizedRoots: [String] { environments.first { $0.id == activeEnvironmentID }?.roots ?? [] }
    private var currentDirectoryPath: String { routes.last?.path ?? listedRoot ?? normalizedRoot }

    var body: some View {
        NavigationStack(path: $routes) {
            rootContent
                .sophiaSheetRoot(jobID == nil ? Text("文件浏览器") : Text(verbatim: agentTitle)) { dismiss() }
                .navigationDestination(for: AgentDirectoryRoute.self) { route in
                    directoryView(route)
                        .sophiaNavigationTitle(route.name)
                        .sophiaPlainNavigationBackButton(usesSystemSwipeBack: false)
                }
        }
        .id(environmentGeneration)
        .sophiaResizableSheetStyle {
            if routes.isEmpty {
                dismiss()
            } else {
                routes.removeLast()
            }
        }
        .environment(\.agentDirectoryReloadToken, directoryReloadToken)
        .task(id: environmentRefresh) { await loadEnvironments() }
        .sophiaSheet(isPresented: $showsAuthorizedRoots) {
            SophiaChoiceSheet(
                title: "授权根目录",
                choices: authorizedRoots.map { SophiaChoice(id: $0, title: $0) },
                selection: Binding(get: { currentDirectoryPath }, set: { path in
                    if path != currentDirectoryPath { routes.append(AgentDirectoryRoute(path: path)) }
                }),
                accessibilityPrefix: "files-root-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(isPresented: $showsInstructionsDirectories, onDismiss: openSelectedInstructions) {
            ProjectConventionDirectorySheet { directory in
                instructionTarget = directory
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .fullScreenCover(item: $fileDestination) { destination in
            AgentFilePage(
                destination: destination,
                onError: { model.present($0) },
                onSaved: { directoryReloadToken += 1 }
            )
        }
    }

    private var rootContent: some View {
        Group {
            if !model.can("file.read") {
                ContentUnavailableView {
                    Label("无法浏览文件".localizedForApp, systemImage: "lock.fill")
                        .font(.sophia(.control, weight: .semibold))
                } description: {
                    Text("当前账号缺少 file.read 权限，无法读取Agent目录。".localizedForApp)
                        .font(.sophia(.detail))
                }
            } else {
                directoryView(nil)
            }
        }
    }

    private func directoryView(_ route: AgentDirectoryRoute?) -> some View {
        let generation = environmentGeneration
        let requestEnvironmentID = browsingEnvironmentID
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                ExecutionEnvironmentPicker(
                    environments: availableEnvironments,
                    selection: Binding(get: { activeEnvironmentID }, set: switchEnvironment),
                    canSelect: { $0.id == "local" || $0.roots?.isEmpty == false },
                    identifier: "files-environment-picker", choiceIdentifier: "files-environment-choice",
                    onOpen: { environmentRefresh += 1 }
                )
                if authorizedRoots.count > 1 {
                    authorizedRootsButton
                }
                Spacer(minLength: 0)
                if route == nil {
                    projectInstructionsMenu
                }
            }
            .padding(.horizontal, 16)
            AgentDirectoryView(
                directory: route?.path ?? normalizedRoot,
                initialListing: route?.listing,
                restoresHomeDirectory: restoresHomeDirectory && route == nil,
                environmentID: requestEnvironmentID, jobID: browsingJobID,
                environmentError: environmentError,
                showsHiddenItems: $showsHiddenItems,
                isCurrentEnvironment: { generation == environmentGeneration },
                onRetryEnvironments: { environmentRefresh += 1 },
                onOpenFile: { path in
                    if generation == environmentGeneration { openFile(path) }
                },
                onOpenParent: { openParent($0, from: route) },
                onJump: { listing, currentPath in
                    guard routes.last == route else { return }
                    model.rememberDirectoryJump(listing.current, environmentID: requestEnvironmentID)
                    if listing.current != currentPath {
                        routes.append(AgentDirectoryRoute(path: listing.current, listing: listing))
                    }
                },
                onVisit: { path, remember in
                    if route == nil { listedRoot = path }
                    if restoresHomeDirectory && remember && routes.last == route {
                        model.rememberHomeFileDirectory(path, environmentID: requestEnvironmentID)
                    }
                }
            )
        }
        .background(SophiaTheme.canvas)
    }

    private var projectInstructionsMenu: some View {
        Menu {
            Button("AGENTS.md") { chooseInstructionsDirectory(file: "AGENTS.md") }
                .accessibilityIdentifier("project-conventions-agents-file")
            Button("AGENTS.local.md") { chooseInstructionsDirectory(file: "AGENTS.local.md") }
                .accessibilityIdentifier("project-conventions-local-agents-file")
        } label: {
            Image(systemName: "doc.text")
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.accent)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("项目约定".localizedForApp)
        .accessibilityIdentifier("agent-directory-instructions")
    }

    private var authorizedRootsButton: some View {
        Button {
            sophiaDismissKeyboard()
            showsAuthorizedRoots = true
        } label: {
            HStack(spacing: 6) {
                Text("授权根目录".localizedForApp)
                Image(systemName: "chevron.down")
                    .accessibilityHidden(true)
            }
            .font(.sophia(.detail, weight: .semibold))
            .foregroundStyle(SophiaTheme.accent)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("files-root-picker")
    }

    private func switchEnvironment(_ id: String) {
        guard id != activeEnvironmentID else { return }
        environmentGeneration += 1
        routes.removeAll()
        listedRoot = nil
        selectedEnvironmentID = id == initialEnvironmentID ? nil : id
    }

    private func loadEnvironments() async {
        guard model.can("file.read") else { return }
        let connection = model.currentConnectionGeneration
        do {
            let items = try await model.executionEnvironments()
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            environments = items
            environmentError = nil
        } catch {
            guard !Task.isCancelled, connection == model.currentConnectionGeneration else { return }
            environmentError = PresentedError(
                title: (error as? APIError)?.summary ?? "操作失败",
                detail: (error as? APIError)?.detail ?? String(describing: error)
            )
        }
    }

    private func openParent(_ parent: String, from route: AgentDirectoryRoute?) {
        guard routes.last == route else { return }
        if !routes.isEmpty, parent == (routes.dropLast().last?.path ?? listedRoot ?? normalizedRoot) {
            routes.removeLast()
        } else {
            routes.append(AgentDirectoryRoute(path: parent))
        }
    }

    private func chooseInstructionsDirectory(file: String) {
        instructionsFile = file
        showsInstructionsDirectories = true
    }

    private func openSelectedInstructions() {
        guard let directory = instructionTarget else { return }
        instructionTarget = nil
        let root = directory.path
        let path = root.hasSuffix("/") ? root + instructionsFile : root + "/" + instructionsFile
        openFile(path, environmentID: directory.environmentId, jobID: nil)
    }

    private func openFile(_ filePath: String) {
        openFile(filePath, environmentID: browsingEnvironmentID, jobID: browsingJobID)
    }

    private func openFile(_ filePath: String, environmentID: String?, jobID: String?) {
        do {
            let baseURL = try model.apiClient().baseURL
            guard let previewURL = ChatLinkTarget.filePreviewURL(baseURL: baseURL, path: filePath, jobID: jobID ?? "", environmentID: environmentID) else {
                throw APIError(
                    summary: "无法生成文件 URL",
                    detail: "Sophia 服务地址或文件预览 URL 无效。\n服务地址：\n\(baseURL.absoluteString)\n文件路径：\n\(filePath)"
                )
            }
            fileDestination = AgentFileDestination(path: filePath, previewURL: previewURL, environmentID: environmentID, jobID: jobID)
        } catch {
            model.present(error)
        }
    }
}

struct ProjectConventionDirectorySheet: View {
    @EnvironmentObject private var model: AppModel
    @State private var catalog: ProjectConventionDirectoriesResponse?
    @State private var loadError: PresentedError?
    @State private var retry = 0

    var initialCatalog: ProjectConventionDirectoriesResponse? = nil
    var selectedDirectoryID = ""
    let onSelect: (ProjectConventionDirectory) -> Void

    private var availableCatalog: ProjectConventionDirectoriesResponse? { initialCatalog ?? catalog }

    private var sections: [SophiaChoiceSheet.Section] {
        (availableCatalog?.directoryGroups ?? []).map { group in
            SophiaChoiceSheet.Section(
                title: ExecutionEnvironmentLabel.name(for: group.id, environment: group.environment),
                choices: group.directories.map { directory in
                    SophiaChoice(id: directory.id, title: directory.path, systemImage: "folder")
                }
            )
        }
    }

    private var errorChoices: [SophiaChoice] {
        guard let error = loadError else { return [] }
        return [SophiaChoice(id: "error", title: error.title, footnoteDetail: error.detail, footnoteRetry: {
            loadError = nil
            retry += 1
        }, disabled: true)]
    }

    private var statusMessage: String? {
        if loadError != nil { return nil }
        guard let catalog = availableCatalog else { return "正在读取项目目录…" }
        return catalog.directories.isEmpty ? "暂无已配置的项目目录。" : nil
    }

    var body: some View {
        SophiaChoiceSheet(
            title: "工作目录", choices: errorChoices, sections: sections,
            selection: Binding(get: { selectedDirectoryID }, set: select),
            accessibilityPrefix: "project-conventions-directory", statusMessage: statusMessage
        )
        .task(id: retry) {
            guard initialCatalog == nil else { return }
            do {
                catalog = try await model.projectConventionDirectories()
            } catch is CancellationError {
                return
            } catch {
                let apiError = error as? APIError
                loadError = PresentedError(title: apiError?.summary ?? "读取失败", detail: apiError?.detail ?? String(describing: error))
            }
        }
    }

    private func select(_ id: String) {
        if let directory = availableCatalog?.directories.first(where: { $0.id == id }) {
            onSelect(directory)
        }
    }
}

struct AgentDirectoryRoute: Hashable {
    let path: String
    var listing: DirectoryListingResponse? = nil

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.path == rhs.path }

    func hash(into hasher: inout Hasher) { hasher.combine(path) }

    var name: String {
        path.split(separator: "/", omittingEmptySubsequences: true).last.map(String.init) ?? path
    }
}

/// 目录列表的重读信号。文件行上带着大小和修改时间，App 内保存过文件之后不重读，
/// 关掉编辑器看到的还是保存前的数字。浮层里的编辑器与目录列表之间没有直接引用，
/// 所以用环境值把这个信号下发给导航栈里已经打开的每一层目录。
private struct AgentDirectoryReloadTokenKey: EnvironmentKey {
    static let defaultValue = 0
}

extension EnvironmentValues {
    var agentDirectoryReloadToken: Int {
        get { self[AgentDirectoryReloadTokenKey.self] }
        set { self[AgentDirectoryReloadTokenKey.self] = newValue }
    }
}

/// 单层目录列表：目录行下钻到下一层，文件行交给外层打开预览。
private struct AgentDirectoryView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.agentDirectoryReloadToken) private var reloadToken
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let directory: String
    let initialListing: DirectoryListingResponse?
    let restoresHomeDirectory: Bool
    let environmentID: String?
    let jobID: String?
    let environmentError: PresentedError?
    @Binding var showsHiddenItems: Bool
    let isCurrentEnvironment: () -> Bool
    let onRetryEnvironments: () -> Void
    let onOpenFile: (String) -> Void
    let onOpenParent: (String) -> Void
    let onJump: (DirectoryListingResponse, String) -> Void
    let onVisit: (String, Bool) -> Void

    @State private var listedPath: String?
    @State private var pathDraft: String?
    @State private var parentPath: String?
    @State private var listing: DirectoryListingResponse?
    @State private var isLoading = true
    @State private var failure: (error: PresentedError, jump: String?)?
    @State private var requestGeneration = 0
    @State private var downloadingPath: String?
    @State private var exportRequest: AgentFileExport?

    private var currentPath: String {
        listedPath ?? directory
    }

    private var visibleDirectories: [String] { (showsHiddenItems ? listing?.dirs : listing?.visibleDirs) ?? [] }
    private var visibleFiles: [DirectoryFileEntry] { (showsHiddenItems ? listing?.files : listing?.visibleFiles) ?? [] }
    private var hasVisibleEntries: Bool { !visibleDirectories.isEmpty || !visibleFiles.isEmpty }
    private var hasEntries: Bool { listing.map { !$0.dirs.isEmpty || !$0.files.isEmpty } ?? false }

    private var entryCountSummary: String {
        AppLanguage.localizedFormat(
            "%lld 个目录 · %lld 个文件",
            Int64(visibleDirectories.count),
            Int64(visibleFiles.count)
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            locationHeader

            VStack(spacing: 0) {
                listToolbar
                Divider().overlay(SophiaTheme.divider)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        directoryContent
                    }
                    .padding(.vertical, 4)
                }
                .refreshable { await load() }
            }
            .sophiaRecordListStyle()
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .background(SophiaTheme.canvas)
        .onAppear {
            if isCurrentEnvironment(), let listedPath { onVisit(listedPath, true) }
        }
        .task(id: directory) {
            guard isCurrentEnvironment() else { return }
            if let initialListing, listedPath == nil {
                apply(initialListing)
                onVisit(initialListing.current, true)
                isLoading = false
            } else {
                await load()
            }
        }
        .onChange(of: reloadToken) { _, _ in
            Task { await load() }
        }
        .agentFileExportSheet($exportRequest)
    }

    @ViewBuilder
    private var directoryContent: some View {
        if let environmentError {
            AgentBrowserErrorCard(error: environmentError, onRetry: onRetryEnvironments)
                .padding(.horizontal, 18)
                .padding(.top, 10)
        }

        if let parentPath {
            AgentBrowserRow(
                title: "返回上级目录".localizedForApp,
                detail: parentPath,
                systemImage: "arrow.up",
                tint: SophiaTheme.secondaryText,
                showsDivider: hasVisibleEntries,
                path: parentPath,
                pathKind: .directory,
                actionAccessibilityLabel: "返回上级目录".localizedForApp,
                actionIdentifier: "files-parent-directory",
                onOpen: { onOpenParent(parentPath) }
            )
        }

        if let failure {
            AgentBrowserErrorCard(error: failure.error) {
                Task { await load(jump: failure.jump) }
            }
            .padding(.horizontal, 18)
            .padding(.top, 10)
        }

        if hasVisibleEntries {
            entryRows
        } else if isLoading {
            loadingCard
        } else if failure == nil {
            emptyCard
        }
    }

    private var locationHeader: some View {
        AgentBrowserLocationHeader(
            path: currentPath,
            pathInput: Binding(get: { pathDraft ?? currentPath }, set: { pathDraft = $0 }),
            onSubmitPath: submitPath,
            pathHistory: (
                read: { model.directoryJumpHistory(environmentID: environmentID) },
                onSelect: jumpToPath,
                onRemove: { path in
                    guard isCurrentEnvironment() else { return }
                    model.removeDirectoryJump(path, environmentID: environmentID)
                }
            )
        )
        .accessibilityIdentifier("files-location-card")
    }

    private var listToolbar: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 8))

        return layout {
            if failure == nil && !isLoading {
                Text(entryCountSummary)
                    .font(.sophia(.compact, weight: .medium, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Toggle(isOn: $showsHiddenItems) {
                Text("显示隐藏项".localizedForApp)
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            .toggleStyle(SophiaCheckmarkToggleStyle(layout: dynamicTypeSize.isAccessibilitySize ? .trailing : .compact))
            .accessibilityIdentifier("files-show-hidden")

            SophiaRefreshButton(isLoading: isLoading) {
                Task { await load() }
            }
            .accessibilityIdentifier("files-refresh")
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 10)
        .background(SophiaTheme.fieldFill)
    }

    @ViewBuilder
    private var entryRows: some View {
        let directories = visibleDirectories
        let files = visibleFiles
        ForEach(directories, id: \.self) { name in
            let path = Self.join(currentPath, name)
            AgentBrowserRow(
                title: name,
                detail: nil,
                systemImage: "folder.fill",
                tint: SophiaTheme.accentDeep,
                showsDivider: name != directories.last || !files.isEmpty,
                path: path,
                pathKind: .directory,
                actionAccessibilityLabel: AppLanguage.localizedFormat("打开目录 %@", name),
                actionIdentifier: "files-directory-\(name)",
                navigationRoute: AgentDirectoryRoute(path: path)
            )
        }

        ForEach(files) { file in
            let path = Self.join(currentPath, file.name)
            AgentBrowserRow(
                title: file.name,
                detail: fileDetail(file),
                systemImage: "doc.text.fill",
                tint: SophiaTheme.secondaryText,
                showsDivider: file.id != files.last?.id,
                path: path,
                pathKind: .file,
                actionAccessibilityLabel: AppLanguage.localizedFormat("打开文件 %@", file.name),
                actionIdentifier: "files-file-\(file.name)",
                onOpen: { onOpenFile(path) },
                isDownloading: downloadingPath == path,
                downloadDisabled: downloadingPath != nil || exportRequest != nil,
                onDownload: { Task { await download(path: path, name: file.name) } }
            )
        }
    }

    private var loadingCard: some View {
        HStack(spacing: 10) {
            ProgressView().tint(SophiaTheme.accent)
            Text("正在读取目录…".localizedForApp)
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 34)
        .accessibilityIdentifier("files-loading")
    }

    private var emptyCard: some View {
        ContentUnavailableView {
            Label((hasEntries ? "此目录仅包含隐藏项" : "当前目录为空").localizedForApp, systemImage: "folder")
                .font(.sophia(.control, weight: .semibold))
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 22)
        .accessibilityIdentifier("files-empty")
    }

    private func download(path: String, name: String) async {
        guard isCurrentEnvironment(), downloadingPath == nil, exportRequest == nil else { return }
        let connection = model.currentConnectionGeneration
        downloadingPath = path
        defer { downloadingPath = nil }
        do {
            let url = try await model.apiClient().downloadAgentFile(path: path, fileName: name, environmentID: environmentID, jobID: jobID)
            let export = AgentFileExport(url: url)
            guard isCurrentEnvironment(), connection == model.currentConnectionGeneration else { return }
            exportRequest = export
        } catch {
            guard isCurrentEnvironment(), connection == model.currentConnectionGeneration else { return }
            model.present(error)
        }
    }

    private func submitPath() {
        let input = pathDraft ?? currentPath
        guard !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let path = input.hasPrefix("/") || currentPath.isEmpty ? input : Self.join(currentPath, input)
        jumpToPath(path)
    }

    private func jumpToPath(_ path: String) {
        sophiaDismissKeyboard()
        Task { await load(jump: path) }
    }

    private func load(jump: String? = nil) async {
        guard !Task.isCancelled, isCurrentEnvironment() else { return }
        requestGeneration += 1
        let generation = requestGeneration
        let connectionGeneration = model.currentConnectionGeneration
        isLoading = true
        failure = nil
        defer {
            if generation == requestGeneration {
                isLoading = false
            }
        }

        let destination = jump ?? currentPath
        let remembered = jump == nil && restoresHomeDirectory && listedPath == nil
            ? model.lastHomeFileDirectory(environmentID: environmentID) : nil
        let requestedPath = remembered ?? destination
        let submittedDraft = pathDraft
        var failures: [Error] = []
        do {
            let client = try model.apiClient()
            let listing: DirectoryListingResponse
            do {
                listing = try await client.listDirectory(path: requestedPath, includeAncestors: true, environmentID: environmentID, jobID: jobID)
            } catch let caught where requestedPath != destination && !(caught is CancellationError) {
                guard generation == requestGeneration,
                      connectionGeneration == model.currentConnectionGeneration,
                      isCurrentEnvironment(),
                      !Task.isCancelled else { return }
                failures.append(caught)
                listing = try await client.listDirectory(path: destination, includeAncestors: true, environmentID: environmentID, jobID: jobID)
            }
            guard generation == requestGeneration,
                  connectionGeneration == model.currentConnectionGeneration,
                  isCurrentEnvironment(),
                  !Task.isCancelled else { return }
            if jump != nil {
                if pathDraft == submittedDraft { pathDraft = nil }
                onJump(listing, currentPath)
                if listing.current != currentPath { return }
            }
            apply(listing)
            onVisit(listing.current, jump != nil || !restoresHomeDirectory)
        } catch is CancellationError {
            return
        } catch let caught {
            guard generation == requestGeneration,
                  connectionGeneration == model.currentConnectionGeneration,
                  isCurrentEnvironment(),
                  !Task.isCancelled else { return }
            failures.append(caught)
        }
        if let lastError = failures.last {
            let error = PresentedError(
                title: (lastError as? APIError)?.summary ?? "目录读取失败",
                detail: failures.map { ($0 as? APIError)?.detail ?? String(describing: $0) }.joined(separator: "\n\n")
            )
            failure = (error, jump)
        }
    }

    private func apply(_ listing: DirectoryListingResponse) {
        listedPath = listing.current
        parentPath = listing.parent.flatMap { $0.isEmpty || $0 == listing.current ? nil : $0 }
        self.listing = listing
    }

    /// 目录列表每一行都会用到这两个 formatter，复用同一份避免逐行重建。
    @MainActor
    private static let modTimeParser = ISO8601DateFormatter()

    @MainActor
    private static let modTimeFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = .autoupdatingCurrent
        formatter.timeZone = .autoupdatingCurrent
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter
    }()

    private func fileDetail(_ file: DirectoryFileEntry) -> String {
        let size = ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file)
        guard let date = Self.modTimeParser.date(from: file.modTime) else { return size }
        return "\(size) · \(Self.modTimeFormatter.string(from: date))"
    }

    private static func join(_ parent: String, _ child: String) -> String {
        parent.hasSuffix("/") ? parent + child : parent + "/" + child
    }
}

/// 文件浏览器与路径选择器共用的固定表头。
struct AgentBrowserLocationHeader: View {
    @FocusState private var isPathFocused: Bool
    @State private var showsPathHistory = false
    @State private var historyDirectories: [String] = []

    let path: String
    var agentRoot: String? = nil
    var agentRootTitle = "当前Agent"
    var detail: String? = nil
    var pathInput: Binding<String>? = nil
    var onSubmitPath: (() -> Void)? = nil
    var pathHistory: (read: () -> [String], onSelect: (String) -> Void, onRemove: (String) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if pathInput == nil {
                HStack(alignment: .center, spacing: 7) {
                    Image(systemName: "folder.fill")
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accent)
                        .accessibilityHidden(true)

                    Text("当前目录".localizedForApp)
                        .font(.sophia(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .layoutPriority(1)

                    Spacer(minLength: 6)

                    summary
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
            }
            HStack(alignment: .center, spacing: 4) {
                if let pathInput, let onSubmitPath {
                    let canJump = !pathInput.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    HStack(spacing: 0) {
                        Image(systemName: "folder")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .padding(.leading, 10)
                            .accessibilityHidden(true)

                        TextField("目录路径".localizedForApp, text: pathInput)
                            .font(.sophia(.detail, weight: .medium, design: .monospaced))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit(onSubmitPath)
                            .focused($isPathFocused)
                            .padding(.horizontal, 8)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("files-directory-path")

                        pathHistoryButton

                        Button(action: onSubmitPath) {
                            Image(systemName: "arrow.right")
                                .font(.sophia(.control, weight: .semibold))
                                .foregroundStyle(canJump ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
                                .frame(width: 32, height: 32)
                                .background(canJump ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.elevated,
                                            in: RoundedRectangle(cornerRadius: 6))
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canJump)
                        .accessibilityLabel("跳转".localizedForApp)
                        .accessibilityIdentifier("files-go-to-path")
                    }
                    .sophiaFieldSurface(cornerRadius: 8, focused: isPathFocused)
                } else {
                    Text(path)
                        .font(.sophia(.compact, weight: .medium, design: .monospaced))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .textSelection(.enabled)
                        .lineLimit(2)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                AgentPathCopyButton(path: path, kind: .directory)
            }
            .padding(.leading, 16)
            .padding(.trailing, 6)
            .padding(.vertical, 3)
            .frame(minHeight: 48)

            if let agentRoot, agentRoot != path {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: "arrow.turn.up.left")
                        .font(.sophia(.tiny, weight: .semibold))
                        .accessibilityHidden(true)
                    Text(agentRootTitle.localizedForApp)
                        .font(.sophia(.compact, weight: .semibold))
                    Text(agentRoot)
                        .font(.sophia(.compact, design: .monospaced))
                        .textSelection(.enabled)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .foregroundStyle(SophiaTheme.secondaryText)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(SophiaTheme.divider)
                .frame(height: 1)
        }
        .zIndex(1)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var pathHistoryButton: some View {
        if let pathHistory {
            Button {
                isPathFocused = false
                historyDirectories = pathHistory.read()
                showsPathHistory = true
            } label: {
                Image(systemName: "chevron.down")
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("目录跳转历史".localizedForApp)
            .accessibilityIdentifier("files-directory-history")
            .popover(isPresented: $showsPathHistory, arrowEdge: .top) {
                Group {
                    if historyDirectories.isEmpty {
                        Text("暂无跳转记录".localizedForApp)
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .padding(8)
                    } else {
                        let rows = VStack(alignment: .leading, spacing: 0) {
                            ForEach(historyDirectories, id: \.self) { directory in
                                HStack(spacing: 0) {
                                    Button {
                                        showsPathHistory = false
                                        pathHistory.onSelect(directory)
                                    } label: {
                                        Text(verbatim: directory)
                                            .font(.sophia(.detail, design: .monospaced))
                                            .foregroundStyle(SophiaTheme.primaryText)
                                            .fixedSize(horizontal: false, vertical: true)
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 4)
                                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("files-directory-history-\(directory)")

                                    Button(role: .destructive) {
                                        pathHistory.onRemove(directory)
                                        historyDirectories = pathHistory.read()
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.sophia(.detail, weight: .semibold))
                                            .foregroundStyle(SophiaTheme.failed)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(AppLanguage.localizedFormat("从跳转历史中删除 %@", directory))
                                    .accessibilityIdentifier("files-remove-directory-history-\(directory)")
                                }
                            }
                        }
                        ViewThatFits(in: .vertical) {
                            rows
                            ScrollView { rows }
                        }
                        .frame(idealWidth: 280, maxWidth: 300, maxHeight: 280)
                    }
                }
                .padding(8)
                .presentationCompactAdaptation(.popover)
                .presentationBackground(SophiaTheme.surface)
            }
        }
    }

    @ViewBuilder
    private var summary: some View {
        if let detail, !detail.isEmpty {
            Text(detail)
                .font(.sophia(.compact, weight: .medium, design: .monospaced))
                .foregroundStyle(SophiaTheme.secondaryText)
                .lineLimit(1)
                .minimumScaleFactor(0.78)
        }
    }
}

/// 与首页 Job 行一致的连续列表项：整行使用 surface，项目之间只用分隔线，不使用卡片描边。
struct AgentBrowserRow: View {
    let title: String
    let detail: String?
    let systemImage: String
    let tint: Color
    let showsDivider: Bool
    let path: String
    let pathKind: AgentBrowserPathKind
    let actionAccessibilityLabel: String
    let actionIdentifier: String
    var actionDisabled = false
    var navigationRoute: AgentDirectoryRoute? = nil
    var onOpen: (() -> Void)? = nil
    var isDownloading = false
    var downloadDisabled = false
    var onDownload: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 0) {
            mainAction
                .accessibilityIdentifier(actionIdentifier)

            AgentPathCopyButton(path: path, kind: pathKind)
                .accessibilityIdentifier("\(actionIdentifier)-copy-path")
                .padding(.leading, 4)

            if onDownload != nil {
                Button(action: { onDownload?() }) {
                    Group {
                        if isDownloading {
                            ProgressView()
                                .controlSize(.small)
                                .tint(SophiaTheme.accent)
                        } else {
                            Image(systemName: "square.and.arrow.down")
                                .font(.sophia(.detail, weight: .semibold))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isDownloading || downloadDisabled)
                .accessibilityLabel((isDownloading ? "正在下载文件" : "下载文件").localizedForApp)
                .accessibilityHint(path)
                .accessibilityIdentifier("files-download-\(title)")
            }

            Image(systemName: "chevron.right")
                .font(.sophia(.compact, weight: .bold))
                .foregroundStyle(SophiaTheme.secondaryText.opacity(0.72))
                .frame(width: 18)
                .padding(.leading, 2)
                .padding(.trailing, 14)
                .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .background(SophiaTheme.surface)
        .overlay(alignment: .bottom) {
            if showsDivider {
                Divider()
                    .overlay(SophiaTheme.divider)
                    .padding(.leading, 56)
            }
        }
    }

    @ViewBuilder
    private var mainAction: some View {
        if let navigationRoute {
            NavigationLink(value: navigationRoute) { rowLabel }
                .buttonStyle(.plain)
                .disabled(actionDisabled)
                .accessibilityLabel(actionAccessibilityLabel)
        } else {
            Button(action: { onOpen?() }) { rowLabel }
                .buttonStyle(.plain)
                .disabled(actionDisabled || onOpen == nil)
                .accessibilityLabel(actionAccessibilityLabel)
        }
    }

    private var rowLabel: some View {
        HStack(spacing: 10) {
            Image(systemName: systemImage)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 30, height: 30)
                .background(tint.opacity(0.1), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.sophia(.control, weight: .medium))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(2)
                    .truncationMode(.middle)

                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(.sophia(.compact, design: .monospaced))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, 16)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// 目录列表与文件编辑器共用的失败卡片：标题取错误摘要，正文原样保留后端返回的全文
/// 并允许选中复制，底部提供重试。
struct AgentBrowserErrorCard: View {
    let error: PresentedError
    let onRetry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(error.title.localizedForApp, systemImage: "exclamationmark.triangle.fill")
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.failed)

            Text(error.detail)
                .font(.sophia(.compact, design: .monospaced))
                .foregroundStyle(SophiaTheme.primaryText)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)

            Button(action: onRetry) {
                Label("重试".localizedForApp, systemImage: "arrow.clockwise")
                    .font(.sophia(.control, weight: .semibold))
            }
            .buttonStyle(.plain)
            .foregroundStyle(SophiaTheme.accent)
        }
        .padding(15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.failed.opacity(0.08), in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(SophiaTheme.failed.opacity(0.22)))
        .accessibilityIdentifier("files-error")
    }
}

enum AgentBrowserPathKind {
    case directory
    case file

    var copyLabel: String {
        switch self {
        case .directory: "复制目录地址".localizedForApp
        case .file: "复制文件地址".localizedForApp
        }
    }

    var copiedAnnouncement: String {
        switch self {
        case .directory: "目录地址已复制".localizedForApp
        case .file: "文件地址已复制".localizedForApp
        }
    }
}

/// 持有待导出的文件，直到保存弹窗结束。
final class AgentFileExport: Identifiable {
    let id = UUID()
    let url: URL

    init(url: URL) {
        self.url = url
    }

    deinit {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

extension View {
    func agentFileExportSheet(_ request: Binding<AgentFileExport?>) -> some View {
        sophiaSheet(item: request) { file in
            AgentFileExportPicker(file: file) { request.wrappedValue = nil }
        }
    }
}

/// 把已下载到临时目录的文件交给系统「存储到文件」对话框保存。
///
/// 这里刻意不用 SwiftUI 的 `fileExporter(isPresented:item:...)`：它要求 `Transferable`
/// 给出非空的 `suggestedFileName`，而 `FileRepresentation` 默认没有文件名，导出时会在
/// `-[NSFileWrapper setPreferredFilename:]` 抛异常把 App 打崩。导出模式的
/// `UIDocumentPickerViewController` 直接用文件自身的名字，不受这个约束。
private struct AgentFileExportPicker: UIViewControllerRepresentable {
    let file: AgentFileExport
    let onFinish: @MainActor () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onFinish: onFinish)
    }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forExporting: [file.url], asCopy: true)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private let onFinish: @MainActor () -> Void

        init(onFinish: @escaping @MainActor () -> Void) {
            self.onFinish = onFinish
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            Task { @MainActor in onFinish() }
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            Task { @MainActor in onFinish() }
        }
    }
}

struct AgentPathCopyButton: View {
    let path: String
    let kind: AgentBrowserPathKind

    @State private var copied = false
    @State private var feedbackTask: Task<Void, Never>?

    var body: some View {
        Button(action: copyPath) {
            Image(systemName: copied ? "checkmark" : "list.bullet.indent")
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(copied ? SophiaTheme.running : SophiaTheme.secondaryText)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(path.isEmpty)
        .accessibilityLabel(copied ? kind.copiedAnnouncement : kind.copyLabel)
        .accessibilityHint(path)
        .onDisappear {
            feedbackTask?.cancel()
            feedbackTask = nil
        }
    }

    private func copyPath() {
        guard !path.isEmpty else { return }
        UIPasteboard.general.string = path
        copied = true
        UIAccessibility.post(notification: .announcement, argument: kind.copiedAnnouncement)
        feedbackTask?.cancel()
        feedbackTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            copied = false
        }
    }
}
