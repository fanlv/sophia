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
        let groups = catalog.directoryGroups
        if groups.isEmpty {
            AIProviderSettingsCard {
                aiProviderSettingsHint("暂无已配置的项目目录。")
            }
        } else {
            let environmentOrder = groups.map { ProjectConventionOrderChange.Entry(environmentId: $0.id) }
            ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                let directoryOrder = group.directories.map {
                    ProjectConventionOrderChange.Entry(environmentId: $0.environmentId, path: $0.path)
                }
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 4) {
                        ExecutionEnvironmentLabel(id: group.id, environment: group.environment)
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityAddTraits(.isHeader)
                        if model.can("config.write"), environmentOrder.count > 1 {
                            orderButtons(environmentOrder, index: index,
                                         name: ExecutionEnvironmentLabel.name(for: group.id, environment: group.environment),
                                         identifier: "environment-\(group.id)")
                        }
                    }
                    .padding(.leading, 4)

                    VStack(spacing: 0) {
                        ForEach(Array(group.directories.enumerated()), id: \.element.id) { directoryIndex, directory in
                            if directoryIndex > 0 {
                                aiProviderSettingsDivider().padding(.leading, 40)
                            }
                            directoryRow(directory, order: directoryOrder, index: directoryIndex)
                        }
                    }
                    .sophiaRecordListStyle()
                }
            }
        }
    }

    private func directoryRow(_ directory: ProjectConventionDirectory, order: [ProjectConventionOrderChange.Entry], index: Int) -> some View {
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
                HStack(spacing: 0) {
                    if order.count > 1 {
                        orderButtons(order, index: index, name: directory.path, identifier: directory.id)
                    }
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
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .frame(minHeight: 48)
    }

    private func orderButtons(_ order: [ProjectConventionOrderChange.Entry], index: Int, name: String, identifier: String) -> some View {
        HStack(spacing: 0) {
            orderButton(order, index: index, offset: -1, name: name, identifier: identifier)
            orderButton(order, index: index, offset: 1, name: name, identifier: identifier)
        }
    }

    private func orderButton(
        _ order: [ProjectConventionOrderChange.Entry], index: Int, offset: Int, name: String, identifier: String
    ) -> some View {
        let after = offset > 0
        let destination = index + offset
        let disabled = isSaving || !order.indices.contains(destination)
        return Button {
            guard !disabled else { return }
            let change = ProjectConventionOrderChange(entry: order[index], anchor: order[destination], after: after)
            save { try await model.moveProjectConventionDirectory(change) }
        } label: {
            Image(systemName: after ? "arrow.down" : "arrow.up")
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.accentDeep)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
        .accessibilityLabel((after ? "下移" : "上移").localizedForApp)
        .accessibilityValue(Text(verbatim: name))
        .accessibilityIdentifier("project-conventions-move-\(after ? "down" : "up")-\(identifier)")
    }

    private func update(_ directory: ProjectConventionDirectory, remove: Bool) {
        save(clearPath: !remove) { try await model.updateProjectConventionDirectory(directory, remove: remove) }
    }

    private func save(clearPath: Bool = false, change: @escaping () async throws -> ProjectConventionDirectoriesResponse) {
        guard !isSaving else { return }
        isSaving = true
        saveError = ""
        Task {
            defer { isSaving = false }
            do {
                catalog = try await change()
                if clearPath { path = "" }
            } catch is CancellationError {
                return
            } catch {
                saveError = aiProviderSettingsErrorDetail(error)
            }
        }
    }
}
