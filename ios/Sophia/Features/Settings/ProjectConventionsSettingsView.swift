import SwiftUI

struct ProjectConventionsSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var catalog: ProjectConventionDirectoriesResponse?
    @State private var environmentID = "local"
    @State private var path = ""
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
                    VStack(alignment: .leading, spacing: 12) {
                        if !loadError.isEmpty {
                            AIProviderSettingsMessageView(kind: .failure, text: loadError)
                            Button("重试") {
                                loadError = ""
                                retry += 1
                            }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("project-conventions-retry")
                        }
                        if let catalog {
                            if model.can("config.write") { directoryForm(catalog.environments) }
                            if !saveError.isEmpty {
                                AIProviderSettingsMessageView(kind: .failure, text: saveError)
                            }
                            if catalog.directories.isEmpty {
                                aiProviderSettingsHint("暂无已配置的项目目录。")
                            } else {
                                AIProviderSettingsCard {
                                    ForEach(catalog.directories) { directory in
                                        if directory.id != catalog.directories.first?.id { aiProviderSettingsDivider() }
                                        directoryRow(directory, environments: catalog.environments)
                                    }
                                }
                            }
                        }
                    }
                    .padding(18)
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
        AIProviderSettingsCard {
            ExecutionEnvironmentPicker(
                environments: environments, selection: $environmentID, showsTitle: true,
                identifier: "project-conventions-environment"
            )
            VStack(alignment: .leading, spacing: 6) {
                aiProviderSettingsFieldLabel("目录路径")
                    .accessibilityHidden(true)
                TextField("/path/to/project", text: $path)
                    .font(.sophia(.control, design: .monospaced))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .sophiaSettingsField()
                    .accessibilityLabel("目录路径".localizedForApp)
                    .accessibilityIdentifier("project-conventions-path")
            }
            Button("添加目录") {
                sophiaDismissKeyboard()
                update(.init(environmentId: environmentID, path: trimmedPath), remove: false)
            }
            .buttonStyle(.borderedProminent)
            .disabled(trimmedPath.isEmpty)
            .accessibilityIdentifier("project-conventions-add")
        }
        .disabled(isSaving)
    }

    private func directoryRow(_ directory: ProjectConventionDirectory, environments: [ExecutionEnvironmentInfo]) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                ExecutionEnvironmentLabel(id: directory.environmentId,
                                          environment: environments.first { $0.id == directory.environmentId })
                    .font(.sophia(.control, weight: .semibold))
                Text(verbatim: directory.path)
                    .font(.sophia(.detail, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if model.can("config.write") {
                Button("移除", role: .destructive) { update(directory, remove: true) }
                    .font(.sophia(.control))
                    .buttonStyle(.bordered)
                    .disabled(isSaving)
                    .accessibilityIdentifier("project-conventions-remove-\(directory.id)")
            }
        }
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
