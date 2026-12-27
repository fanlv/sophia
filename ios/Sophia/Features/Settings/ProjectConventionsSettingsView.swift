import SwiftUI

struct ProjectConventionsSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var minimumInlineFormWidth: CGFloat = 280
    @State private var catalog: ProjectConventionDirectoriesResponse?
    @State private var environmentID = "local"
    @State private var path = ""
    @State private var formWidth = CGFloat.infinity
    @State private var loadError = ""
    @State private var saveError = ""
    @State private var retry = 0
    @State private var isSaving = false

    private var trimmedPath: String { path.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Group {
            if catalog == nil && loadError.isEmpty {
                AIProviderSettingsLoadingView(title: "正在读取项目目录…")
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if !loadError.isEmpty {
                            AIProviderSettingsMessageView(kind: .failure, text: loadError)
                            Button {
                                loadError = ""
                                retry += 1
                            } label: {
                                Label("重试", systemImage: "arrow.clockwise")
                                    .font(.sophia(.control))
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .accessibilityIdentifier("project-conventions-retry")
                        }
                        if let catalog {
                            if model.can("config.write") { directoryForm(catalog.environments) }
                            if !saveError.isEmpty {
                                AIProviderSettingsMessageView(kind: .failure, text: saveError)
                            }
                            directoryList(catalog)
                        }
                    }
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .background(SophiaTheme.canvas)
        .task(id: retry) {
            do {
                catalog = try await model.projectConventionDirectories()
            } catch is CancellationError {
                return
            } catch {
                loadError = aiProviderSettingsErrorDetail(error)
            }
        }
    }

    private func directoryForm(_ environments: [ExecutionEnvironmentInfo]) -> some View {
        let stacked = dynamicTypeSize.isAccessibilitySize || formWidth < minimumInlineFormWidth
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
        return AIProviderSettingsCard {
            ExecutionEnvironmentPicker(
                environments: environments, selection: $environmentID, showsTitle: true,
                identifier: "project-conventions-environment"
            )
            layout {
                pathField
                addButton(expands: stacked)
                    .fixedSize(horizontal: !stacked, vertical: false)
            }
            .onGeometryChange(for: CGFloat.self) { geometry in
                geometry.size.width
            } action: { width in
                formWidth = width
            }
        }
        .disabled(isSaving)
    }

    private var pathField: some View {
        VStack(alignment: .leading, spacing: 6) {
            aiProviderSettingsFieldLabel("目录路径")
                .accessibilityHidden(true)
            TextField(
                "目录路径", text: $path,
                prompt: Text(verbatim: "/path/to/project").foregroundStyle(SophiaTheme.secondaryText)
            )
            .font(.sophia(.control, design: .monospaced))
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .submitLabel(.done)
            .onSubmit(addDirectory)
            .sophiaSettingsField()
            .accessibilityIdentifier("project-conventions-path")
        }
    }

    private func addButton(expands: Bool) -> some View {
        Button(action: addDirectory) {
            Text("添加目录")
                .frame(maxWidth: expands ? .infinity : nil)
        }
        .buttonStyle(SophiaPrimaryFormButtonStyle())
        .disabled(trimmedPath.isEmpty)
        .accessibilityIdentifier("project-conventions-add")
    }

    private func addDirectory() {
        guard !trimmedPath.isEmpty, !isSaving else { return }
        sophiaDismissKeyboard()
        update(.init(environmentId: environmentID, path: trimmedPath), remove: false)
    }

    @ViewBuilder
    private func directoryList(_ catalog: ProjectConventionDirectoriesResponse) -> some View {
        if catalog.directories.isEmpty {
            AIProviderSettingsCard {
                aiProviderSettingsHint("暂无已配置的项目目录。")
            }
        } else {
            let groups = Dictionary(grouping: catalog.directories, by: \.environmentId)
            var seen = Set<String>()
            let environmentIDs = catalog.directories.map(\.environmentId).filter { seen.insert($0).inserted }

            ForEach(environmentIDs, id: \.self) { id in
                if let directories = groups[id] {
                    VStack(alignment: .leading, spacing: 8) {
                        ExecutionEnvironmentLabel(id: id, environment: catalog.environments.first { $0.id == id })
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .padding(.horizontal, 4)
                            .accessibilityAddTraits(.isHeader)

                        VStack(spacing: 0) {
                            ForEach(directories) { directory in
                                if directory.id != directories.first?.id {
                                    aiProviderSettingsDivider().padding(.leading, 40)
                                }
                                directoryRow(directory)
                            }
                        }
                        .sophiaRecordListStyle()
                    }
                }
            }
        }
    }

    private func directoryRow(_ directory: ProjectConventionDirectory) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: "folder")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
                Text(verbatim: directory.path)
                    .font(.sophia(.detail, design: .monospaced))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            if model.can("config.write") {
                Button(role: .destructive) { update(directory, remove: true) } label: {
                    Image(systemName: "minus.circle")
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isSaving)
                .opacity(isSaving ? 0.45 : 1)
                .accessibilityLabel(Text("移除"))
                .accessibilityValue(Text(verbatim: directory.path))
                .accessibilityIdentifier("project-conventions-remove-\(directory.id)")
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .frame(minHeight: 48)
    }

    private func update(_ directory: ProjectConventionDirectory, remove: Bool) {
        guard !isSaving else { return }
        isSaving = true
        saveError = ""
        Task {
            defer { isSaving = false }
            do {
                catalog = try await model.updateProjectConventionDirectory(directory, remove: remove)
                if !remove { path = "" }
            } catch is CancellationError {
                return
            } catch {
                saveError = aiProviderSettingsErrorDetail(error)
            }
        }
    }
}
