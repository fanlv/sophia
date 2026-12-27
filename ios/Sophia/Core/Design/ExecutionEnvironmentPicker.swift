import SwiftUI

extension ExecutionEnvironmentInfo {
    var operatingSystemName: String? {
        switch os {
        case "darwin": "macOS"
        case "linux": "Linux"
        case "windows": "Windows"
        default: os
        }
    }

    var deviceSummary: String {
        let system = [operatingSystemName, arch].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
        return [hostname ?? "", system].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var statusIndicator: SophiaStatusIndicator {
        let tint: Color = switch status {
        case "online": SophiaTheme.accentDeep
        case "disabled": SophiaTheme.warning
        case "revoked": SophiaTheme.failed
        default: SophiaTheme.secondaryText
        }
        return SophiaStatusIndicator(text: displayStatus, tint: tint)
    }
}

struct ExecutionEnvironmentIcon: View {
    let id: String
    var boxed = false

    static func symbol(for id: String) -> String {
        switch id {
        case "": "square.grid.2x2"
        case "local": "desktopcomputer"
        default: "server.rack"
        }
    }

    var body: some View {
        Image(systemName: Self.symbol(for: id))
            .font(.sophia(boxed ? .regular : .detail, weight: .semibold))
            .foregroundStyle(SophiaTheme.accentDeep)
            .frame(minWidth: boxed ? 36 : nil, minHeight: boxed ? 36 : nil)
            .background {
                if boxed {
                    RoundedRectangle(cornerRadius: 9, style: .continuous).fill(SophiaTheme.elevated)
                }
            }
            .accessibilityHidden(true)
    }
}

struct ExecutionEnvironmentLabel: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let id: String
    var environment: ExecutionEnvironmentInfo?

    static func name(for id: String, environment: ExecutionEnvironmentInfo?) -> String {
        switch id {
        case "": "全部环境".localizedForApp
        case "local": "本机".localizedForApp
        default: environment.flatMap { $0.displayName.isEmpty ? nil : $0.displayName } ?? id
        }
    }

    var body: some View {
        let name = Self.name(for: id, environment: environment)
        HStack(spacing: 6) {
            ExecutionEnvironmentIcon(id: id)
            Text(name)
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
            if let environment {
                environment.statusIndicator
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct ExecutionEnvironmentPicker: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isEnabled) private var isEnabled
    @State private var isPresented = false

    let environments: [ExecutionEnvironmentInfo]
    @Binding var selection: String
    var allowsAll = false
    var showsTitle = false
    var title = "执行环境"
    var placeholder: String?
    var includesUnlistedLocal = true
    var canSelect: (ExecutionEnvironmentInfo) -> Bool = { _ in true }
    let identifier: String
    var choiceIdentifier: String?
    var onOpen: (() -> Void)?

    private var selected: ExecutionEnvironmentInfo? { environments.first { $0.id == selection } }
    private var isPlaceholder: Bool { selection.isEmpty && placeholder != nil }
    private var selectionName: String {
        if selection.isEmpty, let placeholder { return placeholder.localizedForApp }
        return ExecutionEnvironmentLabel.name(for: selection, environment: selected)
    }

    private var choices: [SophiaChoice] {
        var rows: [SophiaChoice] = []
        if allowsAll { rows.append(choice(id: "", environment: nil)) }
        let local = environments.first { $0.id == "local" }
        if includesUnlistedLocal || local != nil {
            rows.append(choice(id: "local", environment: local))
        }
        rows.append(contentsOf: environments.filter { $0.id != "local" }.map { choice(id: $0.id, environment: $0) })
        if !selection.isEmpty, selection != "local", selected == nil {
            rows.append(choice(id: selection, environment: nil))
        }
        return rows
    }

    private func choice(id: String, environment: ExecutionEnvironmentInfo?) -> SophiaChoice {
        SophiaChoice(
            id: id, title: ExecutionEnvironmentLabel.name(for: id, environment: environment),
            detail: environment?.deviceSummary, status: environment?.statusIndicator,
            disabled: id != selection && environment.map { !canSelect($0) } == true,
            systemImage: ExecutionEnvironmentIcon.symbol(for: id)
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if showsTitle {
                Text(title.localizedForApp)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
            }
            Button {
                sophiaDismissKeyboard()
                onOpen?()
                isPresented = true
            } label: {
                triggerLabel
            }
            .buttonStyle(.plain)
            .opacity(isEnabled ? 1 : 0.55)
            .accessibilityLabel(title.localizedForApp)
            .accessibilityValue([selectionName, selected?.displayStatus].compactMap { $0 }.joined(separator: ", "))
            .accessibilityIdentifier(identifier)
        }
        .sheet(isPresented: $isPresented) {
            SophiaChoiceSheet(
                title: title, choices: choices, selection: selectionBinding,
                accessibilityPrefix: choiceIdentifier ?? "\(identifier)-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private var triggerLabel: some View {
        HStack(spacing: 8) {
            if !isPlaceholder { ExecutionEnvironmentIcon(id: selection) }
            if showsTitle {
                WrappingHStack(spacing: 8, rowSpacing: 3, rowAlignment: .center) {
                    selectionText
                    selected?.statusIndicator
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                selectionText
            }
            Image(systemName: "chevron.down")
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
        }
        .padding(.horizontal, showsTitle ? 12 : 8)
        .padding(.vertical, 6)
        .frame(minHeight: showsTitle ? 48 : 32)
        .sophiaFieldSurface(cornerRadius: showsTitle ? 12 : 8, focused: isPresented)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }

    private var selectionText: some View {
        Text(verbatim: selectionName)
            .font(.sophia(.detail, weight: .semibold))
            .foregroundStyle(isPlaceholder ? SophiaTheme.secondaryText : SophiaTheme.primaryText)
            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : (showsTitle ? 2 : 1))
    }

    private var selectionBinding: Binding<String> {
        Binding(get: { selection }, set: { value in
            if value != selection { selection = value }
        })
    }
}
