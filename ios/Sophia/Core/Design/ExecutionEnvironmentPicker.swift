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
    struct Choice: Identifiable {
        let id: String
        let title: String
        let symbol: String

        init(_ id: String, _ title: String, _ symbol: String) {
            self.id = id
            self.title = title
            self.symbol = symbol
        }
    }

    static let choices: [Choice] = [
        .init("", "自动匹配", "sparkles"),
        .init("server-rack", "机架服务器", "server.rack"),
        .init("server-tower", "塔式服务器", "macpro.gen1"),
        .init("cloud", "云服务器", "cloud"),
        .init("virtual-machine", "虚拟机", "square.stack.3d.up"),
        .init("database", "数据库", "cylinder.split.1x2"),
        .init("nas", "网络存储", "externaldrive.badge.wifi"),
        .init("desktop", "台式电脑", "desktopcomputer"),
        .init("workstation", "工作站", "macpro.gen3"),
        .init("mac-mini", "Mac mini", "macmini"),
        .init("macbook-pro", "MacBook Pro", "laptopcomputer"),
        .init("tablet", "平板电脑", "ipad.landscape"),
        .init("phone", "手机", "iphone"),
        .init("linux", "Linux", "terminal"),
        .init("router", "路由器", "wifi.router"),
        .init("network", "局域网", "point.3.connected.trianglepath.dotted"),
        .init("wifi", "无线网络", "wifi"),
        .init("globe", "公网", "globe"),
        .init("gateway", "安全网关", "shield.lefthalf.filled"),
        .init("cpu", "处理器", "cpu"),
        .init("container", "容器", "shippingbox")
    ]

    let id: String
    var environment: ExecutionEnvironmentInfo?
    var boxed = false

    static func symbol(for id: String, environment: ExecutionEnvironmentInfo? = nil) -> String {
        let icon = environment?.icon ?? ""
        if let resolved = icon.isEmpty ? environment?.defaultIcon : icon, !resolved.isEmpty,
           let choice = choices.first(where: { $0.id == resolved }) {
            return choice.symbol
        }
        switch id {
        case "": return "square.grid.2x2"
        case "local": return "desktopcomputer"
        default: return "server.rack"
        }
    }

    var body: some View {
        Image(systemName: Self.symbol(for: id, environment: environment))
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
            ExecutionEnvironmentIcon(id: id, environment: environment)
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
    var defaultChoice: (title: String?, environmentID: String)?
    var usesComposerStyle = false
    var includesUnlistedLocal = true
    var canSelect: (ExecutionEnvironmentInfo) -> Bool = { _ in true }
    let identifier: String
    var choiceIdentifier: String?
    var onOpen: (() -> Void)?

    private var displayedID: String { selection.isEmpty ? defaultChoice?.environmentID ?? "" : selection }
    private var selected: ExecutionEnvironmentInfo? { environments.first { $0.id == displayedID } }
    private var choiceSelection: String { defaultChoice?.title == nil ? displayedID : selection }
    private var isPlaceholder: Bool { displayedID.isEmpty && placeholder != nil }
    private var selectionName: String {
        if isPlaceholder, let placeholder { return placeholder.localizedForApp }
        return ExecutionEnvironmentLabel.name(for: displayedID, environment: selected)
    }

    private var choices: [SophiaChoice] {
        var rows: [SophiaChoice] = []
        if let defaultChoice, let title = defaultChoice.title {
            let id = defaultChoice.environmentID
            let environment = environments.first { $0.id == id }
            rows.append(SophiaChoice(id: "", title: title,
                                     detail: ExecutionEnvironmentLabel.name(for: id, environment: environment),
                                     systemImage: ExecutionEnvironmentIcon.symbol(for: id, environment: environment)))
        } else if allowsAll {
            rows.append(choice(id: "", environment: nil))
        }
        let local = environments.first { $0.id == "local" }
        if includesUnlistedLocal || local != nil {
            rows.append(choice(id: "local", environment: local))
        }
        rows.append(contentsOf: environments.filter { $0.id != "local" }.map { choice(id: $0.id, environment: $0) })
        if !choiceSelection.isEmpty, choiceSelection != "local", selected == nil {
            rows.append(choice(id: choiceSelection, environment: nil))
        }
        return rows
    }

    private func choice(id: String, environment: ExecutionEnvironmentInfo?) -> SophiaChoice {
        SophiaChoice(
            id: id, title: ExecutionEnvironmentLabel.name(for: id, environment: environment),
            detail: environment?.deviceSummary, status: environment?.statusIndicator,
            disabled: id != selection && environment.map { !canSelect($0) } == true,
            systemImage: ExecutionEnvironmentIcon.symbol(for: id, environment: environment)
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
                if usesComposerStyle {
                    composerTriggerLabel
                } else {
                    triggerLabel
                }
            }
            .buttonStyle(.plain)
            .opacity(isEnabled ? 1 : 0.55)
            .accessibilityLabel(title.localizedForApp)
            .accessibilityValue([selectionName, selected?.displayStatus].compactMap { $0 }.joined(separator: ", "))
            .accessibilityIdentifier(identifier)
        }
        .sophiaSheet(isPresented: $isPresented) {
            SophiaChoiceSheet(
                title: title, choices: choices, selection: selectionBinding,
                accessibilityPrefix: choiceIdentifier ?? "\(identifier)-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
    }

    private var composerTriggerLabel: some View {
        HStack(spacing: 4) {
            ExecutionEnvironmentIcon(id: displayedID, environment: selected)
                .frame(width: 16)
            Text(verbatim: selectionName)
                .font(.sophia(.compact))
                .lineLimit(1)
                .foregroundStyle(SophiaTheme.secondaryText)
            Image(systemName: "chevron.down")
                .font(.chat(.tiny, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(width: 14)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 6)
        .frame(minWidth: 44, minHeight: 28)
        .background(SophiaTheme.elevated, in: .rect(cornerRadius: 6))
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private var triggerLabel: some View {
        HStack(spacing: 8) {
            if !isPlaceholder { ExecutionEnvironmentIcon(id: displayedID, environment: selected) }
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
        Binding(get: { choiceSelection }, set: { value in
            if value != selection { selection = value }
        })
    }
}
