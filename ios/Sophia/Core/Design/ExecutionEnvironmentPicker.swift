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

struct ExecutionEnvironmentStatus: View {
    let environment: ExecutionEnvironmentInfo

    private var tint: Color {
        switch environment.status {
        case "online": SophiaTheme.accentDeep
        case "disabled": SophiaTheme.warning
        case "revoked": SophiaTheme.failed
        default: SophiaTheme.secondaryText
        }
    }

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(tint).frame(width: 5, height: 5)
                .accessibilityHidden(true)
            Text(environment.displayStatus)
                .font(.sophia(.compact, weight: .medium))
                .fixedSize(horizontal: true, vertical: false)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(tint.opacity(0.12), in: Capsule())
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
                ExecutionEnvironmentStatus(environment: environment)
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
    var canSelect: (ExecutionEnvironmentInfo) -> Bool = { _ in true }
    let identifier: String
    var choiceIdentifier: String?
    var onOpen: (() -> Void)?

    private var selected: ExecutionEnvironmentInfo? { environments.first { $0.id == selection } }

    private var choices: [SophiaChoice] {
        var rows: [SophiaChoice] = []
        if allowsAll { rows.append(choice(id: "", environment: nil)) }
        rows.append(choice(id: "local", environment: environments.first { $0.id == "local" }))
        rows.append(contentsOf: environments.filter { $0.id != "local" }.map { choice(id: $0.id, environment: $0) })
        if !selection.isEmpty, selection != "local", selected == nil {
            rows.append(choice(id: selection, environment: nil))
        }
        return rows
    }

    private func choice(id: String, environment: ExecutionEnvironmentInfo?) -> SophiaChoice {
        let subtitle = [environment?.displayStatus, environment?.deviceSummary].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return SophiaChoice(
            id: id, title: ExecutionEnvironmentLabel.name(for: id, environment: environment),
            detail: subtitle, disabled: id != selection && environment.map { !canSelect($0) } == true,
            systemImage: ExecutionEnvironmentIcon.symbol(for: id)
        )
    }

    var body: some View {
        Button {
            sophiaDismissKeyboard()
            onOpen?()
            isPresented = true
        } label: {
            let layout = showsTitle && dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(spacing: 8))
            layout {
                if showsTitle {
                    Text("执行环境".localizedForApp)
                        .font(.sophia(.detail, weight: .medium))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack(spacing: 6) {
                    ExecutionEnvironmentLabel(id: selection, environment: selected)
                    Image(systemName: "chevron.down")
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .sophiaFieldSurface(cornerRadius: 7, focused: isPresented)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1 : 0.55)
        .accessibilityLabel("执行环境".localizedForApp)
        .accessibilityValue([ExecutionEnvironmentLabel.name(for: selection, environment: selected), selected?.displayStatus]
            .compactMap { $0 }.joined(separator: ", "))
        .accessibilityIdentifier(identifier)
        .sheet(isPresented: $isPresented) {
            SophiaChoiceSheet(
                title: "执行环境", choices: choices, selection: selectionBinding,
                accessibilityPrefix: choiceIdentifier ?? "\(identifier)-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private var selectionBinding: Binding<String> {
        Binding(get: { selection }, set: { value in
            if value != selection { selection = value }
        })
    }
}
