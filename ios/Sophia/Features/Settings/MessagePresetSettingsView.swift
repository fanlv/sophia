import SwiftUI
import UIKit

private struct MessagePresetRow: Identifiable, Equatable {
    let id: String
    var name: String
    var content: String
    var aiProviderID = ""
    var modelID = ""
    var thoughtLevelID = ""

    var summary: (title: String, preview: String) {
        let excerpt = content.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(161)
        let preview = excerpt.count > 160 ? "\(excerpt.prefix(160))…" : String(excerpt)
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = trimmedName.isEmpty ? (preview.isEmpty ? "未命名预置消息".localizedForApp : preview) : trimmedName
        return (title, preview)
    }
}

private struct MessagePresetConfigurationFields: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Binding var row: MessagePresetRow
    let providers: [AIProviderSummary]
    let isEditable: Bool

    @State private var picker: ChatLaunchConfigurationPicker?
    @FocusState private var focusedField: ChatLaunchConfigurationPicker?
    @StateObject private var linkedThoughtLevels = AIProviderThoughtLevelStore()

    private var provider: AIProviderSummary? { MessagePreset.aiProvider(in: providers, matching: row.aiProviderID) }
    private var pool: [AIProviderSummary] {
        if row.aiProviderID.isEmpty { return providers }
        return provider.map { [$0] } ?? []
    }
    private var modelID: String { row.modelID.isEmpty ? provider?.models?.currentModelId ?? "" : row.modelID }
    private var linkedLevels: AIProviderThoughtLevelState? {
        provider.flatMap { linkedThoughtLevels.state(aiProviderType: $0.type, modelID: modelID) }
    }
    private var canLinkThoughtLevels: Bool {
        isEditable && model.can("job.execute") && provider?.models != nil && !modelID.isEmpty
    }
    private var thoughtLevelError: String? {
        provider.flatMap { linkedThoughtLevels.error(aiProviderType: $0.type, modelID: modelID) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            aiProviderSettingsDivider()
            field(.aiProvider, title: "提供商", value: providerSelection)
            aiProviderSettingsDivider()
            field(.model, title: "模型", value: $row.modelID)
            aiProviderSettingsDivider()
            field(.thoughtLevel, title: "思考等级", value: $row.thoughtLevelID)
            if let thoughtLevelError {
                AIProviderSettingsMessageView(kind: .failure, text: thoughtLevelError)
            }
        }
        .onChange(of: row.aiProviderID) { _, _ in
            if let provider, canLinkThoughtLevels {
                linkedThoughtLevels.load(
                    aiProviderType: provider.type,
                    modelID: modelID,
                    fallback: nil,
                    refresh: true,
                    using: model
                )
            }
        }
        .sophiaSheet(item: $picker) { picker in
            SophiaChoiceSheet(
                title: picker.title,
                choices: [SophiaChoice(id: "", title: "保持当前")] + choices(for: picker),
                selection: selection(for: picker),
                accessibilityPrefix: "message-preset-\(picker.rawValue)-option",
                statusMessage: picker == .thoughtLevel ? thoughtLevelStatus : nil
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
            .task {
                if picker == .thoughtLevel, let provider, canLinkThoughtLevels {
                    linkedThoughtLevels.load(aiProviderType: provider.type, modelID: modelID, fallback: nil, using: model)
                }
            }
        }
    }

    @ViewBuilder
    private func field(_ picker: ChatLaunchConfigurationPicker, title: String, value: Binding<String>) -> some View {
        let options = choices(for: picker)
        let current = value.wrappedValue
        let currentLabel = picker == .model ? AIProviderConfigurationDisplay.modelLabel(current) ?? "" : current
        let identifier = "message-preset-\(picker.rawValue)-field"
        let canLoadChoices = picker == .thoughtLevel && canLinkThoughtLevels && linkedLevels == nil && thoughtLevelError == nil
        let alignment: Alignment = dynamicTypeSize.isAccessibilitySize ? .leading : .trailing
        if options.isEmpty && !canLoadChoices {
            let input = picker == .model && (!isEditable || focusedField != .model)
                ? Binding(get: { currentLabel }, set: { value.wrappedValue = $0 })
                : value
            configurationRow(title) {
                TextField("保持当前", text: input)
                    .focused($focusedField, equals: picker)
                    .font(.sophia(.control))
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 44)
                    .sophiaFieldSurface(cornerRadius: 8, focused: focusedField == picker)
                    .accessibilityLabel(title.localizedForApp)
                    .accessibilityIdentifier(identifier)
            }
            .padding(.vertical, 4)
            .disabled(!isEditable)
        } else {
            let selected = current.isEmpty
                ? "保持当前".localizedForApp
                : options.first(where: { $0.id == current })?.title ?? currentLabel
            Button {
                sophiaDismissKeyboard()
                self.picker = picker
            } label: {
                configurationRow(title) {
                    HStack(spacing: 8) {
                        Text(verbatim: selected)
                            .font(.sophia(.control, weight: .medium))
                            .foregroundStyle(current.isEmpty ? SophiaTheme.secondaryText : SophiaTheme.primaryText)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: alignment)
                        if isEditable {
                            Image(systemName: "chevron.down")
                                .font(.sophia(.compact, weight: .semibold))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!isEditable)
            .accessibilityLabel(title.localizedForApp)
            .accessibilityValue(selected)
            .accessibilityIdentifier(identifier)
        }
    }

    private func configurationRow<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(title.localizedForApp)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .fixedSize(horizontal: !dynamicTypeSize.isAccessibilitySize, vertical: true)
                .accessibilityHidden(true)
            content()
        }
        .padding(.vertical, 6)
        .frame(minHeight: 44)
    }

    private var thoughtLevelStatus: String? {
        if let thoughtLevelError { return thoughtLevelError }
        if let provider, linkedThoughtLevels.isLoading(aiProviderType: provider.type, modelID: modelID) {
            return "正在读取该模型的思考等级…"
        }
        return nil
    }

    private func choices(for picker: ChatLaunchConfigurationPicker) -> [SophiaChoice] {
        let options: [SophiaChoice]
        switch picker {
        case .aiProvider:
            options = providers.map { SophiaChoice(id: $0.id, title: $0.displayName) }
        case .model:
            options = pool.flatMap { $0.models?.availableModels ?? [] }.map(SophiaChoice.composerModel)
        case .thoughtLevel:
            let catalogLevels = pool.flatMap { item in
                row.modelID.isEmpty || provider == nil || modelID == item.models?.currentModelId
                    ? item.thoughtLevels?.availableThoughtLevels ?? [] : []
            }
            options = (linkedLevels?.availableThoughtLevels ?? catalogLevels).map {
                SophiaChoice(id: $0.id, title: $0.name, detail: $0.description)
            }
        }
        var seen = Set<String>()
        return options.filter { seen.insert($0.id).inserted }
    }

    private var providerSelection: Binding<String> {
        Binding(
            get: { row.aiProviderID },
            set: { value in
                var updated = row
                guard updated.aiProviderID != value else { return }
                updated.aiProviderID = value
                updated.modelID = ""
                updated.thoughtLevelID = ""
                row = updated
            }
        )
    }

    private func selection(for picker: ChatLaunchConfigurationPicker) -> Binding<String> {
        switch picker {
        case .aiProvider: providerSelection
        case .model: $row.modelID
        case .thoughtLevel: $row.thoughtLevelID
        }
    }
}

@MainActor
struct MessagePresetSettingsView: View {
    private enum Field: Hashable {
        case search
        case name(String)
        case content(String)
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @FocusState private var focusedField: Field?
    @ScaledMetric(relativeTo: .body) private var editorHeight = 168.0

    @State private var revision = ""
    @State private var rows: [MessagePresetRow] = []
    @State private var providers: [AIProviderSummary] = []
    @State private var providerLoadError = ""
    @State private var isLoading = true
    @State private var loadError = ""
    @State private var isSaving = false
    @State private var isDirty = false
    @State private var isReordering = false
    @State private var query = ""
    @State private var selectedRowID: String?
    @State private var newRowID: String?
    @State private var showsSavedFeedback = false
    @State private var saveError: PresentedError?

    private var canEditPresets: Bool {
        model.canWriteMessagePresets && !isLoading && !isSaving && loadError.isEmpty
    }

    private var visibleRows: [MessagePresetRow] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !search.isEmpty else { return rows }
        return rows.filter { $0.name.localizedCaseInsensitiveContains(search) || $0.content.localizedCaseInsensitiveContains(search) }
    }

    var body: some View {
        Group {
            if isLoading {
                AIProviderSettingsLoadingView(title: "正在加载预置消息…")
            } else {
                editor
            }
        }
        .background(SophiaTheme.canvas)
        .navigationDestination(item: $selectedRowID) { id in
            if let row = rows.first(where: { $0.id == id }) {
                presetDetail(row)
            }
        }
        .toolbar {
            if isReordering || (model.canWriteMessagePresets && rows.count > 1 && loadError.isEmpty) {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton(
                        isReordering ? "完成" : "调整顺序",
                        icon: isReordering ? "checkmark" : "arrow.up.arrow.down",
                        identifier: "message-preset-reorder"
                    ) {
                        sophiaDismissKeyboard()
                        isReordering.toggle()
                    }
                    .disabled(!isReordering && !canEditPresets)
                }
                .sharedBackgroundVisibility(.hidden)
            }
            if !isReordering && model.canWriteMessagePresets && !rows.isEmpty && loadError.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton("添加预置消息", icon: "plus", identifier: "message-preset-add", action: addRow)
                        .disabled(!canEditPresets)
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .sophiaSheet(item: $saveError) { ErrorDetailView(error: $0) }
        .task(id: showsSavedFeedback) {
            guard showsSavedFeedback else { return }
            if UIAccessibility.isVoiceOverRunning {
                UIAccessibility.post(notification: .announcement, argument: "预置消息已保存".localizedForApp)
            }
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            showsSavedFeedback = false
        }
        .task { await load() }
        .task(id: model.connectionRevision) {
            guard model.can("ai-provider.read") else { return }
            do {
                let catalog = try await model.aiProviderCatalog()
                try Task.checkCancellation()
                providers = catalog.filter(\.available)
                providerLoadError = ""
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                providerLoadError = aiProviderSettingsErrorDetail(error)
            }
        }
    }

    private var editor: some View {
        Group {
            if isReordering {
                reorderList
            } else {
                presetBrowser
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { saveArea }
    }

    private var presetBrowser: some View {
        VStack(spacing: 0) {
            if loadError.isEmpty && !rows.isEmpty {
                searchField
                    .padding(.horizontal, 18)
                    .padding(.top, 8)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !providerLoadError.isEmpty {
                        AIProviderSettingsMessageView(kind: .failure, text: providerLoadError)
                    }
                    if !loadError.isEmpty {
                        AIProviderSettingsMessageView(kind: .failure, text: loadError)
                    } else {
                        presetList
                    }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
            }
        }
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.sophia(.control))
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityHidden(true)
            TextField("搜索预置消息", text: $query)
                .font(.sophia(.control))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focusedField, equals: .search)
                .submitLabel(.search)
                .onSubmit { focusedField = nil }
                .accessibilityIdentifier("message-preset-search")
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除筛选".localizedForApp)
                .accessibilityIdentifier("message-preset-clear-search")
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, query.isEmpty ? 12 : 0)
        .frame(minHeight: 44)
        .sophiaFieldSurface(focused: focusedField == .search)
    }

    private var reorderList: some View {
        List {
            ForEach(rows) { row in
                let summary = row.summary
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: summary.title)
                        .font(.sophia(.detail, weight: .medium))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                    if !summary.preview.isEmpty && summary.preview != summary.title {
                        Text(verbatim: summary.preview)
                            .font(.sophia(.compact))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .listRowBackground(SophiaTheme.surface)
                .listRowSeparatorTint(SophiaTheme.divider)
                .moveDisabled(!canEditPresets)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("message-preset-reorder-row-\(row.id)")
            }
            .onMove(perform: moveRows)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .environment(\.editMode, .constant(.active))
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
    }

    private var saveBar: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            if showsSavedFeedback {
                Label("预置消息已保存", systemImage: "checkmark.circle.fill")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.success)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .accessibilityIdentifier("message-preset-feedback")
            } else {
                Text("有未保存的修改")
                    .font(.sophia(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    sophiaDismissKeyboard()
                    save()
                } label: {
                    HStack(spacing: 8) {
                        if isSaving {
                            ProgressView().tint(SophiaTheme.secondaryText)
                        }
                        Text(LocalizedStringKey(isSaving ? "正在保存…" : "保存"))
                    }
                }
                .buttonStyle(SophiaPrimaryFormButtonStyle())
                .disabled(!canEditPresets)
                .accessibilityIdentifier("message-preset-save")
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
        .background(SophiaTheme.canvas)
        .overlay(alignment: .top) { aiProviderSettingsDivider().allowsHitTesting(false) }
    }

    @ViewBuilder
    private var saveArea: some View {
        if model.canWriteMessagePresets && (isDirty || showsSavedFeedback) {
            saveBar
        }
    }

    @ViewBuilder
    private var presetList: some View {
        if rows.isEmpty {
            AIProviderSettingsCard {
                VStack(spacing: 12) {
                    Image(systemName: "text.bubble")
                        .font(.sophia(.large))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .accessibilityHidden(true)
                    Text("暂无预置消息".localizedForApp)
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .multilineTextAlignment(.center)
                    if model.canWriteMessagePresets {
                        Button(action: addRow) {
                            Label("添加预置消息", systemImage: "plus")
                        }
                        .buttonStyle(SophiaPrimaryFormButtonStyle())
                        .disabled(!canEditPresets)
                        .accessibilityIdentifier("message-preset-add")
                    }
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity)
            }
        } else if visibleRows.isEmpty {
            AIProviderSettingsCard {
                Label("没有匹配的预置消息", systemImage: "magnifyingglass")
                    .font(.sophia(.control))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(maxWidth: .infinity)
            }
        } else {
            LazyVStack(spacing: 0) {
                ForEach(Array(visibleRows.enumerated()), id: \.element.id) { index, row in
                    VStack(spacing: 0) {
                        if index > 0 {
                            aiProviderSettingsDivider().padding(.horizontal, 14)
                        }
                        presetRow(row)
                    }
                    .id(row.id)
                }
            }
            .sophiaRecordListStyle()
        }
    }

    private func presetRow(_ row: MessagePresetRow) -> some View {
        let (title, preview) = row.summary
        let configuration = configurationSummary(for: row)
        return Button {
            sophiaDismissKeyboard()
            selectedRowID = row.id
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title)
                        .font(.sophia(.detail, weight: .medium))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    if !preview.isEmpty && title != preview {
                        Text(verbatim: preview)
                            .font(.sophia(.compact))
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    }
                    if !configuration.isEmpty {
                        Text(verbatim: configuration)
                            .font(.sophia(.compact))
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.sophia(.compact, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("message-preset-settings-row-\(row.id)")
    }

    private func presetDetail(_ row: MessagePresetRow) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !providerLoadError.isEmpty {
                    AIProviderSettingsMessageView(kind: .failure, text: providerLoadError)
                }
                AIProviderSettingsCard { presetFields(row) }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(SophiaTheme.canvas)
        .sophiaNavigationTitle(Text(verbatim: row.summary.title))
        .sophiaPlainNavigationBackButton()
        .toolbarBackground(SophiaTheme.canvas, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            if model.canWriteMessagePresets {
                ToolbarItem(placement: .topBarTrailing) { rowActions(row) }
                    .sharedBackgroundVisibility(.hidden)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { saveArea }
        .onAppear {
            if newRowID == row.id {
                newRowID = nil
                focusedField = .name(row.id)
            }
        }
    }

    private func rowActions(_ row: MessagePresetRow) -> some View {
        let visible = visibleRows
        let position = visible.firstIndex { $0.id == row.id }
        return Menu {
            if let position, position > 0 {
                Button("上移", systemImage: "arrow.up") { moveRow(row.id, nextTo: visible[position - 1].id) }
                    .accessibilityIdentifier("message-preset-move-up")
            }
            if let position, position < visible.count - 1 {
                Button("下移", systemImage: "arrow.down") { moveRow(row.id, nextTo: visible[position + 1].id) }
                    .accessibilityIdentifier("message-preset-move-down")
            }
            Button(role: .destructive) { removeRow(row.id) } label: {
                Label("删除", systemImage: "trash")
            }
            .accessibilityIdentifier("message-preset-delete-row")
        } label: {
            Image(systemName: "ellipsis")
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.accent)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canEditPresets)
        .accessibilityLabel(AppLanguage.localizedFormat("%@ 的更多操作", row.summary.title))
        .accessibilityIdentifier("message-preset-more-\(row.id)")
    }

    private func presetFields(_ row: MessagePresetRow) -> some View {
        let binding = bindingFor(row)
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                aiProviderSettingsFieldLabel("名称（选填，最多 80 个字符）")
                    .accessibilityHidden(true)
                TextField("名称（选填，最多 80 个字符）", text: binding.name, prompt: Text(verbatim: ""))
                    .font(.sophia(.control))
                    .autocorrectionDisabled()
                    .disabled(!canEditPresets)
                    .focused($focusedField, equals: .name(row.id))
                    .submitLabel(.next)
                    .onSubmit { focusedField = .content(row.id) }
                    .sophiaSettingsField(focused: focusedField == .name(row.id))
                    .accessibilityIdentifier("message-preset-name-field")
            }
            contentEditor(binding.content, rowID: row.id)
            MessagePresetConfigurationFields(row: binding, providers: providers, isEditable: canEditPresets)
        }
    }

    private func configurationSummary(for row: MessagePresetRow) -> String {
        let provider = MessagePreset.aiProvider(in: providers, matching: row.aiProviderID)
        let model = AIProviderConfigurationDisplay.modelName(
            row.modelID, aiProviderReference: row.aiProviderID, aiProviders: providers
        )
        let thoughtLevel = AIProviderConfigurationDisplay.thoughtLevelName(
            row.thoughtLevelID, aiProviderReference: row.aiProviderID, aiProviders: providers
        )
        return [provider?.displayName ?? row.aiProviderID, model, thoughtLevel]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }

    private func contentEditor(_ text: Binding<String>, rowID: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            aiProviderSettingsFieldLabel("消息正文")
                .accessibilityHidden(true)
            TextEditor(text: text)
                .font(.sophia(.control))
                .scrollContentBackground(.hidden)
                .disabled(!canEditPresets)
                .focused($focusedField, equals: .content(rowID))
                .padding(8)
                .frame(minHeight: editorHeight)
                .sophiaFieldSurface(focused: focusedField == .content(rowID))
                .accessibilityLabel("消息正文".localizedForApp)
                .accessibilityIdentifier("message-preset-content-field")
        }
    }

    private func load() async {
        guard revision.isEmpty else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await model.messagePresets()
            try Task.checkCancellation()
            apply(response)
        } catch is CancellationError {
            return
        } catch {
            loadError = aiProviderSettingsErrorDetail(error)
        }
    }

    private func apply(_ response: MessagePresetsResponse) {
        revision = response.revision
        rows = response.config.messages.map { preset in
            MessagePresetRow(
                id: preset.id, name: preset.name ?? "", content: preset.content,
                aiProviderID: preset.aiProviderId ?? "", modelID: preset.modelId ?? "", thoughtLevelID: preset.thoughtLevel ?? ""
            )
        }
        loadError = ""
        isDirty = false
    }

    private func save() {
        guard canEditPresets && isDirty else { return }
        let messages = rows.map { row in
            MessagePreset(
                id: row.id,
                name: row.name.trimmingCharacters(in: .whitespacesAndNewlines),
                content: row.content,
                aiProviderId: row.aiProviderID.isEmpty ? nil : row.aiProviderID,
                modelId: row.modelID.isEmpty ? nil : row.modelID,
                thoughtLevel: row.thoughtLevelID.isEmpty ? nil : row.thoughtLevelID
            )
        }
        isSaving = true
        Task { @MainActor in
            defer { isSaving = false }
            do {
                let response = try await model.saveMessagePresets(revision: revision, messages: messages)
                apply(response)
                showsSavedFeedback = true
            } catch is CancellationError {
                return
            } catch {
                saveError = PresentedError(title: "操作失败", detail: aiProviderSettingsErrorDetail(error))
            }
        }
    }

    // MARK: - 条目编辑

    private func addRow() {
        guard canEditPresets else { return }
        sophiaDismissKeyboard()
        let row = MessagePresetRow(id: "preset-\(UUID().uuidString)", name: "", content: "")
        rows.append(row)
        query = ""
        newRowID = row.id
        selectedRowID = row.id
        markEdited()
    }

    private func removeRow(_ id: String) {
        guard canEditPresets else { return }
        sophiaDismissKeyboard()
        if selectedRowID == id { selectedRowID = nil }
        rows.removeAll { $0.id == id }
        markEdited()
    }

    private func moveRow(_ id: String, nextTo neighborID: String) {
        guard canEditPresets, let index = rows.firstIndex(where: { $0.id == id }),
              let target = rows.firstIndex(where: { $0.id == neighborID }) else { return }
        sophiaDismissKeyboard()
        moveRows(from: IndexSet(integer: index), to: target > index ? target + 1 : target)
    }

    private func moveRows(from offsets: IndexSet, to destination: Int) {
        guard canEditPresets else { return }
        var reordered = rows
        reordered.move(fromOffsets: offsets, toOffset: destination)
        guard reordered != rows else { return }
        rows = reordered
        markEdited()
    }

    /// 按行 ID 定位，避免在增删和排序过程中把编辑内容写到别的行上。
    private func bindingFor(_ row: MessagePresetRow) -> Binding<MessagePresetRow> {
        Binding(
            get: { rows.first { $0.id == row.id } ?? row },
            set: { newValue in
                guard canEditPresets, let index = rows.firstIndex(where: { $0.id == row.id }) else { return }
                rows[index] = newValue
                markEdited()
            }
        )
    }

    private func markEdited() {
        isDirty = true
        showsSavedFeedback = false
    }
}
