import SwiftUI
import UIKit

private let chatComposerCornerRadius: CGFloat = 12
private let chatComposerBadgeCornerRadius: CGFloat = 5

extension View {
    @MainActor
    func resolvingAgentWorkdirs(
        _ lookups: [AgentWorkdirLookup], model: AppModel,
        results: Binding<[AgentWorkdirLookup: AgentWorkdirResolution]>
    ) -> some View {
        task(id: lookups) {
            guard !lookups.isEmpty else { return }
            do {
                let resolved = try await model.apiClient().resolveAgentWorkdirs(lookups)
                try Task.checkCancellation()
                results.wrappedValue = resolved
            } catch is CancellationError {
                return
            } catch {
                if !Task.isCancelled { model.present(error) }
            }
        }
    }
}

struct ChatWorkdirErrorButton: View {
    @EnvironmentObject private var model: AppModel
    let detail: String

    var body: some View {
        Button {
            model.present(APIError(summary: "工作目录不可用", detail: detail))
        } label: {
            Label("工作目录不可用", systemImage: "exclamationmark.triangle")
                .font(.chat(.detail))
                .foregroundStyle(SophiaTheme.failed)
                .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
    }
}

struct ChatExecutionEnvironmentControls: View {
    let environments: [ExecutionEnvironmentInfo]
    @Binding var selection: String
    var defaultEnvironmentID: String?
    let identifier: String
    var usesReplyDefault = false

    var body: some View {
        ExecutionEnvironmentPicker(
            environments: environments, selection: $selection,
            defaultChoice: defaultEnvironmentID.map { (usesReplyDefault ? "使用会话环境" : nil, $0) },
            usesComposerStyle: true,
            canSelect: { $0.canExecute != false && $0.status == "online" },
            identifier: identifier
        )
        .layoutValue(key: ChatComposerToolbarControl.self, value: .environment)
    }
}

struct ChatProviderCatalogRequest: Equatable {
    let environmentID: String
    let connectionRevision: UInt64
    let attempt: UInt
    var jobID: String? = nil

    func checkProbeErrors(in catalog: [AIProviderSummary]) throws {
        guard environmentID != "local", !catalog.contains(where: \.available) else { return }
        // The daemon reports individual model probe errors in the catalog.
        let details = catalog.compactMap { provider -> String? in
            guard let error = provider.error, !error.isEmpty else { return nil }
            return provider.displayName + "\n" + error
        }
        if !details.isEmpty {
            throw APIError(summary: "AI 提供商信息加载失败", detail: details.joined(separator: "\n\n"))
        }
    }
}

struct ChatProviderCatalogResult {
    let request: ChatProviderCatalogRequest
    var error: Error? = nil
}

struct ChatProviderCatalogStatus: View {
    @EnvironmentObject private var model: AppModel
    let error: Error?
    let identifier: String
    let retry: () -> Void

    var body: some View {
        if let error {
            HStack(spacing: 4) {
                Button(action: retry) {
                    Label("加载失败 · 重试", systemImage: "arrow.clockwise")
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("\(identifier)-retry")

                Button { model.present(error) } label: {
                    Image(systemName: "exclamationmark.circle")
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("查看完整错误")
                .accessibilityIdentifier("\(identifier)-error")
            }
            .font(.chat(.detail))
        } else {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small).accessibilityHidden(true)
                Text("正在加载 AI 提供商和模型…")
                    .font(.chat(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(identifier)-loading")
        }
    }
}

struct ChatComposerCard<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: chatComposerCornerRadius)
        VStack(spacing: 0) { content }
            .background(SophiaTheme.surface, in: shape)
            .overlay {
                shape.strokeBorder(SophiaTheme.divider, lineWidth: 1)
                    .allowsHitTesting(false)
            }
            .shadow(color: Color.black.opacity(0.05), radius: 16, y: 7)
    }
}

struct ChatReplyPreview: View {
    @ScaledMetric(relativeTo: .footnote) private var minimumWorkdirWidth: CGFloat = 12

    let avatar: AgentAvatarView
    let title: String
    let workdir: String?
    let quote: String
    let cancelIdentifier: String
    let onCancel: () -> Void

    var body: some View {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let conversationTitle = trimmedTitle.isEmpty ? "未命名会话".localizedForApp : trimmedTitle
        HStack(spacing: 8) {
            avatar
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(AppLanguage.localizedFormat("回复 %@ · %@", avatar.name, conversationTitle))
                        .font(.chat(.detail, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .layoutPriority(1)
                    if let workdir, !workdir.isEmpty {
                        Text(workdir)
                            .frame(minWidth: minimumWorkdirWidth, alignment: .leading)
                    }
                }
                .lineLimit(1)
                .truncationMode(.tail)
                Text(quote.isEmpty ? "引用的消息".localizedForApp : quote)
                    .lineLimit(1)
            }
            .font(.chat(.detail))
            .foregroundStyle(SophiaTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onCancel) {
                Image(systemName: "xmark")
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("取消回复")
            .accessibilityIdentifier(cancelIdentifier)
        }
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .background(SophiaTheme.elevated, in: .rect(
            topLeadingRadius: chatComposerCornerRadius, topTrailingRadius: chatComposerCornerRadius
        ))
    }
}

extension View {
    func chatReadingColumn(maxWidth: CGFloat? = nil) -> some View {
        frame(maxWidth: maxWidth ?? SophiaChatMetrics.readingColumnMaxWidth)
            .frame(maxWidth: .infinity)
    }

    func chatComposerDock(horizontalPadding: CGFloat? = nil, maxWidth: CGFloat? = nil) -> some View {
        let defaultPadding = UIDevice.current.userInterfaceIdiom == .pad ? SophiaChatMetrics.timelineHorizontalPadding : 12
        return padding(.horizontal, horizontalPadding ?? defaultPadding)
            .chatReadingColumn(maxWidth: maxWidth)
            .padding(.top, 6)
            .padding(.bottom, 16)
            .background(.thinMaterial)
    }
}

struct ChatComposerInput: View {
    @EnvironmentObject private var appModel: AppModel
    @Environment(\.locale) private var locale
    @ScaledMetric(relativeTo: .body) private var scaledSuggestionHeight: CGFloat = 44
    let placeholder: String
    @Binding var text: String
    @Binding var focus: Bool
    var identifier = "chat-composer"
    var workdir: String?
    var environmentID: String? = nil
    var jobID: String? = nil
    var agents: [AgentSummary]?
    @State private var selection: NSRange?
    @State private var results: [ChatFileMatch] = []
    @State private var resolvedSearch: FileSearch?
    @State private var searchError: Error?

    private var suggestionHeight: CGFloat { max(44, scaledSuggestionHeight) }

    private struct MentionQuery: Equatable {
        let range: NSRange
        let keyword: String
    }

    private struct FileSearch: Equatable {
        let source: String
        let workdir: String
        let environmentID: String?
        let jobID: String?
        let query: MentionQuery
        let generation: UInt64
    }

    private func query(for trigger: Character, in projection: ChatComposerReferences) -> MentionQuery? {
        let visible = projection.display as NSString
        let caret = selection?.location ?? visible.length
        guard (selection?.length ?? 0) == 0, caret > 0, caret <= visible.length else { return nil }
        let before = visible.substring(to: caret)
        guard let token = before.split(whereSeparator: \.isWhitespace).last,
              before.last?.isWhitespace == false, token.first == trigger,
              !token.dropFirst().contains(trigger) else { return nil }
        let start = caret - token.utf16.count
        guard !projection.references.contains(where: { NSLocationInRange(start, $0.range) }) else { return nil }
        return MentionQuery(range: NSRange(location: start, length: token.utf16.count), keyword: String(token.dropFirst()))
    }

    private func fileSearch(in projection: ChatComposerReferences) -> FileSearch? {
        guard focus, appModel.can("file.read"), let workdir, !workdir.isEmpty,
              let query = query(for: "#", in: projection) else { return nil }
        return FileSearch(source: text, workdir: workdir, environmentID: environmentID, jobID: jobID, query: query, generation: appModel.currentConnectionGeneration)
    }

    var body: some View {
        let projection = ChatComposerReferences(text, includeAgents: agents != nil)
        let search = fileSearch(in: projection)
        VStack(spacing: 0) {
            if focus, let agents, let query = query(for: "@", in: projection) {
                let mentioned = Set(projection.agentIDs)
                let matches = agents.filter { agent in
                    !mentioned.contains(agent.id) && (query.keyword.isEmpty || agent.displayName.localizedCaseInsensitiveContains(query.keyword))
                }
                suggestions("提及 Agent", symbol: "@", count: matches.count) {
                    if matches.isEmpty {
                        Text("没有匹配的 Agent")
                            .font(.chat(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    ForEach(matches) { agent in
                        suggestion(name: agent.displayName, detail: agent.workdir) {
                            AgentAvatarView(name: agent.displayName, url: agent.avatarUrl, tint: SophiaTheme.agentTint(agent), size: 26)
                        } action: {
                            insert(ChatComposerReferences.agentLink(agent), at: query.range, in: projection)
                        }
                        .accessibilityIdentifier("\(identifier)-agent-\(agent.id)")
                    }
                }
            }
            if let search, resolvedSearch == search {
                if let searchError {
                    Button("查看完整错误") { appModel.present(searchError) }
                        .accessibilityIdentifier("\(identifier)-files-error")
                } else {
                    suggestions("引用文件", symbol: "#", count: results.count) {
                        if results.isEmpty {
                            Text("没有匹配的文件")
                                .font(.chat(.detail))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        }
                        ForEach(results) { file in
                            suggestion(name: file.name, detail: file.dir) {
                                Image(systemName: "doc")
                                    .foregroundStyle(SophiaTheme.accentDeep)
                                    .frame(width: 26)
                                    .accessibilityHidden(true)
                            } action: {
                                insert(ChatComposerReferences.fileLink(file, environmentID: search.environmentID), at: search.query.range, in: projection)
                            }
                            .accessibilityIdentifier("\(identifier)-file-\(file.path)")
                        }
                    }
                }
            }
            ChatComposerEditor(source: $text, focus: $focus, selection: $selection,
                               projection: projection, placeholder: placeholder.localized(in: locale), identifier: identifier)
        }
        .task(id: search) {
            guard let search else { return }
            do {
                try await Task.sleep(for: .milliseconds(200))
                let files = try await appModel.apiClient().searchChatFiles(keyword: search.query.keyword, workdir: search.workdir, environmentID: search.environmentID, jobID: search.jobID)
                guard !Task.isCancelled, fileSearch(in: ChatComposerReferences(text, includeAgents: agents != nil)) == search else { return }
                results = files
                searchError = nil
                resolvedSearch = search
            } catch {
                guard !Task.isCancelled, fileSearch(in: ChatComposerReferences(text, includeAgents: agents != nil)) == search else { return }
                searchError = error
                resolvedSearch = search
            }
        }
    }

    private func insert(_ reference: String, at range: NSRange, in projection: ChatComposerReferences) {
        guard projection.source == text, selection == NSRange(location: NSMaxRange(range), length: 0) else { return }
        let prefix = projection.slice(0..<range.location) + reference + " "
        text = prefix + projection.slice(NSMaxRange(range)..<projection.display.utf16.count)
        selection = NSRange(location: ChatComposerReferences(prefix, includeAgents: projection.includesAgents).display.utf16.count, length: 0)
        focus = true
    }

    private func suggestions<Content: View>(_ title: LocalizedStringKey, symbol: String, count: Int,
                                            @ViewBuilder rows: () -> Content) -> some View {
        let visibleRows = CGFloat(min(3, count))
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(symbol)
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .accessibilityHidden(true)
                Text(title).foregroundStyle(SophiaTheme.secondaryText)
            }
            .font(.chat(.detail, weight: .semibold))
            .padding(.horizontal, 8)
            .padding(.top, 7)
            Divider()
            if visibleRows == 0 {
                rows()
                    .padding(.horizontal, 8)
                    .padding(.bottom, 4)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 2, content: rows)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: visibleRows * suggestionHeight + (visibleRows - 1) * 2)
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .padding(5)
        .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 8)
        .padding(.top, 8)
    }

    private func suggestion<Icon: View>(name: String, detail: String,
                                        @ViewBuilder icon: () -> Icon, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                icon()
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.chat(.reading, weight: .semibold))
                    if !detail.isEmpty {
                        Text(detail)
                            .font(.chat(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }
            }
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, minHeight: suggestionHeight, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct ChatComposerEditor: UIViewRepresentable {
    @Environment(\.isEnabled) private var isEnabled
    @Binding var source: String
    @Binding var focus: Bool
    @Binding var selection: NSRange?
    let projection: ChatComposerReferences
    let placeholder: String
    let identifier: String

    final class EditorView: UITextView {
        let prompt = UILabel()

        override func layoutSubviews() {
            super.layoutSubviews()
            let inset = textContainerInset
            prompt.frame = CGRect(x: inset.left, y: inset.top, width: bounds.width - inset.left - inset.right,
                                  height: font?.lineHeight ?? 0)
        }
    }

    func makeUIView(context: Context) -> EditorView {
        let view = EditorView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.tintColor = UIColor(SophiaTheme.accent)
        view.textContainerInset = UIEdgeInsets(top: 11, left: 14, bottom: 11, right: 14)
        view.textContainer.lineFragmentPadding = 0
        view.showsVerticalScrollIndicator = false
        view.accessibilityIdentifier = identifier
        view.prompt.textColor = UIColor(SophiaTheme.secondaryText)
        view.prompt.adjustsFontSizeToFitWidth = true
        view.prompt.minimumScaleFactor = 0.8
        view.prompt.isAccessibilityElement = false
        view.addSubview(view.prompt)
        return view
    }

    func updateUIView(_ view: EditorView, context: Context) {
        let coordinator = context.coordinator
        coordinator.editor = self
        coordinator.isUpdating = true
        defer { coordinator.isUpdating = false }
        view.isEditable = isEnabled
        view.accessibilityLabel = placeholder
        view.prompt.text = placeholder
        if view.markedTextRange == nil {
            let font = SophiaTypeface.uiFont(.reading, scale: .chat)
            if view.font != font {
                view.font = font
                view.prompt.font = font
            }
            if view.text != projection.display { view.text = projection.display }
            let range = projection.clamp(selection)
            if view.selectedRange != range { view.selectedRange = range }
            coordinator.highlight(view, font: font)
        }
        view.prompt.isHidden = !view.text.isEmpty
        if view.isFirstResponder != (focus && isEnabled) {
            Task { @MainActor [weak coordinator, weak view] in
                guard let coordinator, let view, view.window != nil else { return }
                if coordinator.editor.focus && coordinator.editor.isEnabled {
                    view.becomeFirstResponder()
                } else {
                    view.resignFirstResponder()
                }
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: EditorView, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let font = SophiaTypeface.uiFont(.reading, scale: .chat)
        let naturalSize = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let maxHeight = font.lineHeight * 6 + uiView.textContainerInset.top + uiView.textContainerInset.bottom
        return CGSize(width: width, height: max(46, min(maxHeight, ceil(naturalSize.height))))
    }

    func makeCoordinator() -> Coordinator { Coordinator(editor: self) }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var editor: ChatComposerEditor
        var isUpdating = false
        private var painted: ChatComposerReferences?
        private var paintedFont: UIFont?

        init(editor: ChatComposerEditor) { self.editor = editor }

        func highlight(_ view: EditorView, font: UIFont) {
            let projection = editor.projection
            guard painted != projection || paintedFont != font else { return }
            painted = projection
            paintedFont = font
            let normal: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor(SophiaTheme.primaryText)]
            view.textStorage.beginEditing()
            view.textStorage.setAttributes(normal, range: NSRange(location: 0, length: view.textStorage.length))
            for reference in projection.references {
                let color: Color = switch reference.target {
                case .file: SophiaTheme.accentDeep
                case .agent: SophiaTheme.chartBlue
                }
                view.textStorage.addAttributes([
                    .foregroundColor: UIColor(color),
                    .backgroundColor: UIColor(color.opacity(0.13))
                ], range: reference.range)
            }
            view.textStorage.endEditing()
            view.typingAttributes = normal
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            if !isUpdating, !editor.focus { editor.focus = true }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            if !isUpdating, editor.focus { editor.focus = false }
        }

        func textViewDidChange(_ textView: UITextView) {
            (textView as? EditorView)?.prompt.isHidden = !textView.text.isEmpty
            guard !isUpdating, textView.markedTextRange == nil else { return }
            let projection = ChatComposerReferences(editor.source, includeAgents: editor.projection.includesAgents)
            editor.source = projection.edit(textView.text, caret: textView.selectedRange.location)
            editor.selection = textView.selectedRange
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !isUpdating, textView.isFirstResponder, textView.markedTextRange == nil,
                  textView.text == ChatComposerReferences(editor.source, includeAgents: editor.projection.includesAgents).display,
                  editor.selection != textView.selectedRange else { return }
            editor.selection = textView.selectedRange
        }
    }
}

@MainActor
struct ChatComposerReferences: Equatable {
    enum Target: Equatable {
        case file(String, environmentID: String?)
        case agent(String)
    }

    struct Reference: Equatable {
        let target: Target
        let range: NSRange
        let sourceRange: NSRange
    }

    private static let pattern = /\[([#@](?:\\.|[^\[\]\\\n])*)\]\((file:\/\/\/[^\s()]+|quartet-agent:[^\s()]+)\)/
    let source: String
    let display: String
    let references: [Reference]
    let includesAgents: Bool

    init(_ source: String, includeAgents: Bool = false) {
        self.source = source
        includesAgents = includeAgents
        var display = ""
        var references: [Reference] = []
        var end = source.startIndex
        for match in source.matches(of: Self.pattern) {
            let label = match.1.dropFirst().replacingOccurrences(of: #"\\(.)"#, with: "$1", options: .regularExpression)
            let target: Target
            let trigger: String
            if match.2.hasPrefix("file://") {
                let rawPath = String(match.2.dropFirst("file://".count))
                let parts = rawPath.components(separatedBy: "?sophiaEnvironment=")
                let path = parts[0].removingPercentEncoding ?? parts[0]
                let environment = parts.count == 2 ? parts[1].removingPercentEncoding : nil
                guard !path.hasPrefix("//") else { continue }
                target = .file(path, environmentID: environment)
                trigger = "#"
            } else {
                guard includesAgents, match.1.first == "@", !label.isEmpty else { continue }
                let rawID = String(match.2.dropFirst("quartet-agent:".count))
                target = .agent(rawID.removingPercentEncoding ?? rawID)
                trigger = "@"
            }
            display += source[end..<match.range.lowerBound]
            references.append(Reference(target: target, range: NSRange(location: display.utf16.count, length: (trigger + label).utf16.count),
                                        sourceRange: NSRange(match.range, in: source)))
            display += trigger + label
            end = match.range.upperBound
        }
        self.display = display + source[end...]
        self.references = references
    }

    private static func escapeLabel(_ raw: String) -> String {
        raw.replacingOccurrences(of: #"[\r\n\t]"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"([\\`*_[\]<>~&])"#, with: #"\\$1"#, options: .regularExpression)
    }

    static func fileLink(_ file: ChatFileMatch, environmentID: String? = nil) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "%()#?")
        let path = file.path.addingPercentEncoding(withAllowedCharacters: allowed) ?? file.path
        let scope = environmentID == nil || environmentID == "local" ? "" : "?sophiaEnvironment=\(environmentID ?? "")"
        return "[#\(escapeLabel(file.name))](file://\(path)\(scope))"
    }

    static func agentLink(_ agent: AgentSummary) -> String {
        let id = agent.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? agent.id
        return "[@\(escapeLabel(agent.displayName))](quartet-agent:\(id))"
    }

    struct ScopedFile: Hashable, Sendable {
        let path: String
        let environmentID: String
    }

    var files: [ScopedFile] {
        var seen: Set<ScopedFile> = []
        return references.compactMap {
            guard case .file(let path, let id) = $0.target else { return nil }
            let file = ScopedFile(path: path, environmentID: id ?? "local")
            return seen.insert(file).inserted ? file : nil
        }
    }

    var paths: [String] { files.map(\.path) }

    var agentIDs: [String] {
        var seen: Set<String> = []
        return references.compactMap {
            guard case .agent(let id) = $0.target, seen.insert(id).inserted else { return nil }
            return id
        }
    }

    var withoutAgents: String { prompt(asAttachments: [], keepScopes: true) }

    func prompt(asAttachments: Set<ScopedFile> = [], keepScopes: Bool = false) -> String {
        let original = source as NSString
        var output = ""
        var offset = 0
        for reference in references {
            output += original.substring(with: NSRange(location: offset, length: reference.sourceRange.location - offset))
            offset = NSMaxRange(reference.sourceRange)
            switch reference.target {
            case .agent:
                if output.last?.isWhitespace != false, offset < original.length, original.character(at: offset) == 32 {
                    offset += 1
                }
            case .file(let path, let id):
                if asAttachments.contains(ScopedFile(path: path, environmentID: id ?? "local")) {
                    output += Self.escapeLabel(URL(fileURLWithPath: path).lastPathComponent)
                } else {
                    let link = original.substring(with: reference.sourceRange)
                    output += keepScopes || id == nil ? link : (link.components(separatedBy: "?sophiaEnvironment=").first ?? link) + ")"
                }
            }
        }
        return output + original.substring(from: offset)
    }

    func clamp(_ range: NSRange?) -> NSRange {
        let length = display.utf16.count
        let location = min(range?.location ?? length, length)
        return NSRange(location: location, length: min(range?.length ?? 0, length - location))
    }

    func slice(_ range: Range<Int>) -> String {
        let visible = display as NSString
        let original = source as NSString
        var output = ""
        var offset = range.lowerBound
        for reference in references where reference.range.location >= range.lowerBound && NSMaxRange(reference.range) <= range.upperBound {
            output += visible.substring(with: NSRange(location: offset, length: reference.range.location - offset))
            output += original.substring(with: reference.sourceRange)
            offset = NSMaxRange(reference.range)
        }
        return output + visible.substring(with: NSRange(location: offset, length: range.upperBound - offset))
    }

    func edit(_ next: String, caret: Int) -> String {
        guard !references.isEmpty else { return next }
        guard next != display else { return source }
        var previousEnd = display.endIndex
        var nextEnd = next.endIndex
        let caret = String.Index(utf16Offset: min(caret, next.utf16.count), in: next)
        while nextEnd > caret, previousEnd > display.startIndex {
            let previous = display.index(before: previousEnd)
            let current = next.index(before: nextEnd)
            guard display[previous] == next[current] else { break }
            nextEnd = current
            previousEnd = previous
        }
        var start = display.startIndex
        var nextStart = next.startIndex
        while start < previousEnd, nextStart < nextEnd, display[start] == next[nextStart] {
            display.formIndex(after: &start)
            next.formIndex(after: &nextStart)
        }
        return slice(0..<start.utf16Offset(in: display)) + next[nextStart..<nextEnd]
            + slice(previousEnd.utf16Offset(in: display)..<display.utf16.count)
    }
}

struct ChatComposerToolbar<Machine: View, Actions: View, Send: View, Details: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ViewBuilder let machine: Machine
    @ViewBuilder let actions: Actions
    @ViewBuilder let send: Send
    @ViewBuilder let details: Details

    var body: some View {
        let rowInsets = EdgeInsets(top: 0, leading: 9, bottom: 0, trailing: 4)
        let prefersInlineDetails = UIDevice.current.userInterfaceIdiom == .pad && !dynamicTypeSize.isAccessibilitySize
        VStack(spacing: 0) {
            Divider().overlay(SophiaTheme.divider.opacity(0.7)).padding(.horizontal, 12)
            ChatComposerToolbarLayout(prefersInlineDetails: prefersInlineDetails) {
                machine
                actions
                send
                details
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .environment(\.resizesComposerActions, false)
                    .layoutValue(key: ChatComposerToolbarControl.self, value: .details)
            }
            .environment(\.resizesComposerActions, true)
            .padding(rowInsets)
        }
        .clipShape(.rect(bottomLeadingRadius: chatComposerCornerRadius, bottomTrailingRadius: chatComposerCornerRadius))
    }
}

private extension EnvironmentValues {
    @Entry var resizesComposerActions = false
}

enum ChatComposerToolbarControl: LayoutValueKey {
    case action, environment, resources, details

    static let defaultValue = Self.action
}

private struct ChatComposerToolbarLayout: Layout {
    static let actionSize: ClosedRange<CGFloat> = 34...48
    let prefersInlineDetails: Bool
    private let spacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        layout(for: proposal.width, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let frames = layout(for: bounds.width, subviews: subviews).frames
        for index in subviews.indices {
            let frame = frames[index]
            subviews[index].place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.midY), anchor: .leading,
                                  proposal: ProposedViewSize(frame.size))
        }
    }

    private func layout(
        for availableWidth: CGFloat?, subviews: Subviews
    ) -> (size: CGSize, frames: [CGRect]) {
        var sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let details = subviews.firstIndex { $0[ChatComposerToolbarControl.self] == .details }
        let actions = subviews.indices.filter { subviews[$0][ChatComposerToolbarControl.self] == .action }
        let context = subviews.indices.filter { $0 != details && subviews[$0][ChatComposerToolbarControl.self] != .action }
        let detailsWidth = details.map { sizes[$0].width } ?? 0
        let controlGaps = CGFloat(max(0, context.count + actions.count - 1)) * spacing
        let idealWidth = (context + actions).reduce(controlGaps) { $0 + sizes[$1].width }
        let width = availableWidth.flatMap { $0.isFinite ? $0 : nil } ?? max(idealWidth, detailsWidth)
        let maxEnvironmentWidth = max(44, min(360, width * 0.25))
        if let index = subviews.firstIndex(where: { $0[ChatComposerToolbarControl.self] == .environment }),
           sizes[index].width > maxEnvironmentWidth {
            sizes[index] = subviews[index].sizeThatFits(ProposedViewSize(width: maxEnvironmentWidth, height: nil))
        }
        let contextWidth = context.reduce(CGFloat.zero) { $0 + sizes[$1].width }
        // Keep the shortcuts at least 44pt wide when the model and usage fit beside the machine controls.
        let fitsInline = prefersInlineDetails && detailsWidth > 0
            && contextWidth + detailsWidth + CGFloat(actions.count) * 44 + controlGaps + spacing <= width
        let leadingWidth = contextWidth + (fitsInline ? detailsWidth : 0)
        let contentWidth = max(0, width - controlGaps - (fitsInline ? spacing : 0))
        let minimumContextWidth = context.reduce(CGFloat.zero) { $0 + subviews[$1].sizeThatFits(.zero).width }
        let actionCount = CGFloat(max(1, actions.count))
        let preferredSize = max(Self.actionSize.lowerBound, (contentWidth - leadingWidth) / actionCount)
        let maximumSize = (contentWidth - minimumContextWidth - (fitsInline ? detailsWidth : 0)) / actionCount
        let buttonSize = max(0, min(Self.actionSize.upperBound, preferredSize, maximumSize))
        for index in actions {
            sizes[index] = CGSize(width: buttonSize, height: buttonSize)
        }

        var occupied = leadingWidth + CGFloat(actions.count) * buttonSize
        for role in [ChatComposerToolbarControl.resources, .environment] where occupied > contentWidth {
            guard let index = subviews.firstIndex(where: { $0[ChatComposerToolbarControl.self] == role }) else { continue }
            let remaining = max(0, contentWidth - (occupied - sizes[index].width))
            let fitted = subviews[index].sizeThatFits(ProposedViewSize(width: remaining, height: nil))
            occupied += fitted.width - sizes[index].width
            sizes[index] = fitted
        }
        let inlineDetails = fitsInline ? details.map { [$0] } ?? [] : []
        let firstRow = context + inlineDetails + actions
        let rowHeight = firstRow.map { sizes[$0].height }.max() ?? 0
        var frames = Array(repeating: CGRect.zero, count: subviews.count)
        var x: CGFloat = 0
        for index in firstRow {
            if index == actions.first { x += max(0, contentWidth - occupied) }
            let size = sizes[index]
            frames[index] = CGRect(x: x, y: (rowHeight - size.height) / 2, width: size.width, height: size.height)
            x += size.width + spacing
        }
        var height = rowHeight
        if let details, !fitsInline {
            let size = subviews[details].sizeThatFits(ProposedViewSize(width: width, height: nil))
            frames[details] = CGRect(x: 0, y: rowHeight, width: width, height: size.height)
            height += size.height
        }
        return (CGSize(width: width, height: height), frames)
    }
}

struct ChatComposerActionIcon: View {
    @Environment(\.resizesComposerActions) private var resizes

    let icon: String
    var foreground = SophiaTheme.secondaryText
    var weight: UIFont.Weight = .semibold
    var alignment: Alignment = .center
    var loading = false

    static func send(disabled: Bool, loading: Bool = false) -> Self {
        Self(icon: "arrow.up", foreground: disabled ? SophiaTheme.secondaryText : SophiaTheme.accentDeep,
             weight: .bold, loading: loading)
    }

    static var stop: Self {
        Self(icon: "pause.fill", foreground: SophiaTheme.chatStop, weight: .bold)
    }

    var body: some View {
        let maximumSize = resizes ? ChatComposerToolbarLayout.actionSize.upperBound : 44
        return Group {
            if loading {
                ProgressView().controlSize(.small).tint(foreground)
            } else {
                Image(systemName: icon)
                    .font(.chat(.regular, weight: weight))
                    .foregroundStyle(foreground)
            }
        }
        .frame(width: 24, height: 24)
        .frame(minWidth: 0, idealWidth: 44, maxWidth: maximumSize,
               minHeight: resizes ? 0 : 44, idealHeight: 44, maxHeight: maximumSize, alignment: alignment)
        .contentShape(Rectangle())
    }
}

struct ChatComposerHistoryButton: View {
    var identifier = "chat-message-history"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ChatComposerActionIcon(icon: "clock.arrow.circlepath")
        }
        .buttonStyle(.plain)
        .accessibilityLabel("预置消息与历史")
        .accessibilityHint("打开后可从分组列表中选择")
        .accessibilityIdentifier(identifier)
    }
}

enum ChatLaunchConfigurationPicker: String, CaseIterable, Identifiable {
    case aiProvider, model, thoughtLevel

    var id: String { rawValue }

    var title: String {
        switch self {
        case .aiProvider: "选择 AI 提供商"
        case .model: "选择模型"
        case .thoughtLevel: "选择思考等级"
        }
    }
}

struct ManusDeviceSelection {
    struct Scope: Equatable {
        let connectionGeneration: UInt64
        let environmentID: String
        let agentID: String?
        var jobID: String? = nil
    }

    var scope: Scope? = nil
    var deviceID = ""

    func selectedID(in currentScope: Scope) -> String {
        scope == currentScope ? deviceID : ""
    }
}

struct ChatModelConfigurationPicker: View {
    private static let providerDefaultOption = "sophia:provider-default"

    private enum Field: String, CaseIterable, Identifiable {
        case aiProvider, model, thoughtLevel, manusDevice

        var id: String { rawValue }

        var title: String {
            switch self {
            case .aiProvider: "AI 提供商"
            case .model: "模型"
            case .thoughtLevel: "思考等级"
            case .manusDevice: "Manus ENV"
            }
        }
    }

    struct Section {
        let selection: String
        let name: String?
        var choices: [SophiaChoice] = []
        var allowsSelection = true
        let select: (String) -> Void
        var isLoading = false
        var providerDefaultModel: String? = nil

        var canBrowse: Bool { isLoading || (allowsSelection && choices.contains { !$0.disabled }) }
    }

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @EnvironmentObject private var appModel: AppModel
    @State private var field = Field.model
    @Binding var isPresented: Bool
    @Binding var error: PresentedError?
    let identifier: String
    let providerIconURL: String?
    let provider: Section
    let model: Section
    let thoughtLevel: Section
    var device: Section? = nil
    var manusEnvironment: String? = nil
    var isUpdating = false
    let dismissKeyboard: () -> Void
    var loadProviderDetails: (() async -> Void)?

    static func manusDevice(_ provider: AIProviderSummary?, selection: Binding<ManusDeviceSelection>,
                            scope: ManusDeviceSelection.Scope, currentID: String? = nil,
                            currentName: String? = nil) -> Section? {
        guard let defaultID = provider?.manusDeviceID(""), let modes = provider?.modes?.availableModes else { return nil }
        let separator = " · "
        let desktopPrefix = "Desktop\(separator)"
        let cloudPrefix = "Cloud Computer\(separator)"
        let choices = modes.map { mode in
            var name = mode.name
            if name.hasPrefix(desktopPrefix) {
                let device = name.dropFirst(desktopPrefix.count)
                if let divider = device.range(of: separator) {
                    name = String(device[..<divider.lowerBound])
                    let path = device[divider.upperBound...]
                    if let folder = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last {
                        name += " • \(folder)"
                    }
                } else {
                    name = String(device)
                }
            } else if name.hasPrefix(cloudPrefix) {
                name = String(name.dropFirst(cloudPrefix.count))
            }
            return SophiaChoice(id: mode.id, title: name)
        }
        let draftID = selection.wrappedValue.selectedID(in: scope)
        let name = AIProviderUsageFormat.trimmed(currentName)
        var currentID = AIProviderUsageFormat.trimmed(currentID)
        if currentID == nil, let name {
            let matches = choices.filter { $0.title == name }
            currentID = matches.count == 1 ? matches[0].id : ""
        }
        let id = choices.contains { $0.id == draftID } ? draftID : currentID ?? defaultID
        return Section(
            selection: id,
            name: choices.first { $0.id == id }?.title ?? name,
            choices: choices,
            select: { selection.wrappedValue = ManusDeviceSelection(scope: scope, deviceID: $0) }
        )
    }

    private func section(_ field: Field) -> Section? {
        switch field {
        case .aiProvider: provider
        case .model: model
        case .thoughtLevel: thoughtLevel
        case .manusDevice: device
        }
    }

    private var activeField: Field? {
        if section(field)?.canBrowse == true { return field }
        return Field.allCases.first { section($0)?.canBrowse == true }
    }

    private var configurationDetails: [String] {
        [
            model.name,
            thoughtLevel.isLoading ? nil : thoughtLevel.name ?? thoughtLevel.selection,
            device?.name ?? manusEnvironment
        ].compactMap(AIProviderUsageFormat.trimmed)
    }

    private var providerName: String {
        AIProviderUsageFormat.trimmed(provider.name) ?? "模型配置".localizedForApp
    }

    var body: some View {
        trigger.sophiaSheet(isPresented: $isPresented) { configurationSheet }
    }

    private var trigger: some View {
        let details = configurationDetails
        let summary = ([providerName] + details).joined(separator: " · ")
        return Button {
            dismissKeyboard()
            field = .model
            isPresented = true
        } label: {
            HStack(spacing: 3) {
                AIProviderIdentityIcon(iconUrl: providerIconURL)
                    .id(providerIconURL)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 3) {
                        Text(verbatim: providerName).fontWeight(.semibold)
                        ForEach(Array(details.enumerated()), id: \.offset) { _, detail in
                            Text(verbatim: detail).foregroundStyle(SophiaTheme.secondaryText)
                        }
                    }
                    Text(verbatim: ([providerName] + details).joined(separator: " "))
                        .font(.chat(.compact, weight: .medium))
                    Text(verbatim: details.isEmpty ? providerName : details.joined(separator: " "))
                        .truncationMode(details.count > 1 ? .middle : .tail)
                }
                if activeField != nil {
                    Image(systemName: "chevron.down")
                        .font(.chat(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .font(.chat(.detail, weight: .medium))
            .lineLimit(1)
            .foregroundStyle(SophiaTheme.primaryText)
            .padding(.vertical, 4)
            .frame(minWidth: 88, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(activeField == nil && error == nil)
        .accessibilityLabel("模型配置")
        .accessibilityValue(Text(verbatim: summary))
        .accessibilityIdentifier(identifier)
    }

    private var configurationSheet: some View {
        let current = activeField ?? .aiProvider
        let active = section(current) ?? provider
        let prefix = "\(identifier)-\(current.rawValue)-option"
        let browsingModels = current == .model
        let favorites = browsingModels ? appModel.favoriteChatModels(for: provider.selection) : []
        let selection = Binding<String>(get: { active.selection }, set: { option in
            let isDefaultShortcut = browsingModels && option == Self.providerDefaultOption
                && !model.choices.contains(where: { $0.id == option })
            let value = isDefaultShortcut ? active.providerDefaultModel ?? option : option
            if value != active.selection { active.select(value) }
        })
        return SophiaChoiceSheet(
            title: "模型配置",
            choices: browsingModels || active.isLoading || !active.allowsSelection ? [] : active.choices,
            sections: browsingModels ? modelSections(prefix: prefix, favoriteIDs: favorites) : [],
            selection: selection,
            accessibilityPrefix: prefix,
            statusMessage: isUpdating ? "正在更新模型配置…" : active.isLoading ? "正在刷新思考等级…" : nil,
            dismissOnSelection: false,
            header: AnyView(fields),
            choicesDisabled: isUpdating,
            doneIdentifier: "\(identifier)-close",
            footer: browsingModels ? "切换模型后，重新载入该模型支持的思考等级。" : nil,
            showsTrailingSelection: true,
            rowAction: browsingModels ? { choice, prefix in
                favoriteAction(choice, prefix: prefix, favoriteIDs: favorites)
            } : nil
        )
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .sophiaSheetStyle()
        .accessibilityAction(.escape) { isPresented = false }
        .sophiaSheet(item: $error) { ErrorDetailView(error: $0) }
        .task(id: current) {
            if current == .aiProvider { await loadProviderDetails?() }
        }
    }

    private static func isDefaultModelOption(_ id: String) -> Bool {
        id.isEmpty || id == "default"
    }

    private func modelSections(prefix: String, favoriteIDs: [String]) -> [SophiaChoiceSheet.Section] {
        let models = model.choices.filter { !Self.isDefaultModelOption($0.id) }
        let favorites = favoriteIDs.compactMap { id in models.first { $0.id == id } }
        var defaultChoice: SophiaChoice?
        let nativeDefault = model.choices.first { Self.isDefaultModelOption($0.id) }
        if let nativeDefault {
            defaultChoice = SophiaChoice(id: nativeDefault.id, title: "默认", detail: "跟随 AI 提供商",
                                         disabled: nativeDefault.disabled)
        } else if let id = model.providerDefaultModel, models.contains(where: { $0.id == id && !$0.disabled }),
                  !models.contains(where: { $0.id == Self.providerDefaultOption }) {
            let defaultModel = Self.providerDefaultOption
            defaultChoice = SophiaChoice(id: defaultModel, title: "默认", detail: "跟随 AI 提供商")
        }
        var sections: [SophiaChoiceSheet.Section] = []
        if !favorites.isEmpty {
            let choices = favorites.map { choice in
                let level = choice.id == model.selection && !thoughtLevel.isLoading ? thoughtLevel.name : nil
                return modelChoice(choice, secondary: level)
            }
            sections.append(.init(title: "已收藏的模型", choices: choices, accessibilityPrefix: "\(prefix)-favorite"))
        }
        if models.contains(where: { $0.group == "manus_custom" }) {
            var profileModels = models
                .filter { $0.group != "manus_custom" }
                .map { modelChoice($0, secondary: $0.detail) }
            if let defaultChoice {
                profileModels.insert(defaultChoice, at: 0)
            }
            let customModels = models
                .filter { $0.group == "manus_custom" }
                .map { modelChoice($0, secondary: $0.detail) }
            if !profileModels.isEmpty {
                sections.append(.init(title: "Manus 档位（自动路由）", choices: profileModels))
            }
            sections.append(.init(title: "Manus 指定模型", choices: customModels))
        } else {
            var allModels = models.map { modelChoice($0, secondary: $0.detail) }
            if let defaultChoice {
                allModels.insert(defaultChoice, at: 0)
            }
            sections.append(.init(title: "全部模型", choices: allModels))
        }
        return sections
    }

    private func modelChoice(_ choice: SophiaChoice, secondary: String?) -> SophiaChoice {
        let detail = [provider.name, secondary]
            .compactMap(AIProviderUsageFormat.trimmed)
            .map(\.localizedForApp)
            .joined(separator: " · ")
        return SophiaChoice(id: choice.id, title: choice.title, detail: detail, disabled: choice.disabled, group: choice.group)
    }

    private func favoriteAction(_ choice: SophiaChoice, prefix: String, favoriteIDs: [String]) -> SophiaChoiceSheet.RowAction? {
        let providerID = provider.selection
        guard !providerID.isEmpty, appModel.conversationHomeAccount != nil,
              !Self.isDefaultModelOption(choice.id),
              model.choices.contains(where: { $0.id == choice.id }) else { return nil }
        let saved = favoriteIDs.contains(choice.id)
        return .init(
            icon: saved ? "star.fill" : "star",
            label: AppLanguage.localizedFormat(saved ? "取消收藏 %@" : "收藏 %@", choice.title.localizedForApp),
            identifier: "\(prefix)-star-\(choice.id)",
            perform: { appModel.toggleFavoriteChatModel(choice.id, for: providerID) }
        )
    }

    private var fields: some View {
        let selection = Binding<Field?>(get: { activeField }, set: { field = $0 ?? .model })
        let options = Field.allCases.compactMap { target -> SophiaSegmentedPicker<Field?>.Option? in
            guard let item = section(target) else { return nil }
            return .init(
                target,
                Text(target.title.localizedForApp),
                identifier: "\(identifier)-\(target.rawValue)-tab",
                accessibilityValue: Text(verbatim: item.isLoading ? "正在刷新…".localizedForApp : item.name ?? ""),
                isDisabled: !item.canBrowse
            )
        }
        return SophiaSegmentedPicker(title: Text("模型配置"), selection: selection, options: options)
    }
}

extension PresentedError {
    init(chatConfigurationError error: Error) {
        let apiError = error as? APIError
        self.init(title: apiError?.summary ?? "操作失败", detail: apiError?.detail ?? String(describing: error))
    }
}

struct ChatComposerAgentFooter: View {
    @Environment(\.conversationAgentPickerRequest) private var agentPickerRequest

    let agentID: String?
    let name: String?
    let workdir: String?
    var avatarUrl: String?
    var color: String? = nil
    var isLoadingAgent = false
    var gitBranch = ""
    var isInHeader = false
    var isDeletedAgent = false
    let dismissKeyboard: () -> Void

    @State private var showsPath = false

    private var path: String? {
        guard let workdir = workdir?.trimmingCharacters(in: .whitespacesAndNewlines), !workdir.isEmpty else {
            return nil
        }
        return workdir
    }

    var body: some View {
        VStack(spacing: 0) {
            if !isInHeader {
                Divider()
                    .overlay(SophiaTheme.divider.opacity(0.7))
            }
            agentButton
        }
    }

    private var agentLabel: String {
        let title = name ?? "—"
        return isDeletedAgent ? "\(title) · \("已删除".localizedForApp)" : title
    }

    private var abbreviatedPath: String {
        guard let path else { return "未设置本机目录".localizedForApp }
        let components = path.split(separator: "/", omittingEmptySubsequences: true)
        guard components.count > 2, let first = components.first, let last = components.last else {
            return path
        }
        let leadingSlash = path.hasPrefix("/") ? "/" : ""
        return "\(leadingSlash)\(first)/.../\(last)"
    }

    private var agentButton: some View {
        Button {
            dismissKeyboard()
            if let agentPickerRequest {
                agentPickerRequest.wrappedValue = ConversationAgentPickerRequest(selectedAgentID: agentID)
            } else {
                showsPath = true
            }
        } label: {
            ViewThatFits(in: .horizontal) {
                agentFooterLine(path: path ?? "未设置本机目录".localizedForApp)
                    .fixedSize(horizontal: true, vertical: false)
                agentFooterLine(path: abbreviatedPath)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(agentPickerRequest == nil && path == nil)
        .accessibilityLabel(AppLanguage.localizedFormat("Agent，当前为%@", agentLabel))
        .accessibilityValue([path ?? "", gitBranch].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityHint(
            (agentPickerRequest == nil ? "轻点查看完整路径" : "点按选择其他 Agent").localizedForApp
        )
        .accessibilityIdentifier("agent-footer")
        .popover(
            isPresented: $showsPath,
            attachmentAnchor: .rect(.bounds),
            arrowEdge: isInHeader ? .top : .bottom
        ) {
            VStack(alignment: .leading, spacing: 6) {
                Text("完整路径".localizedForApp)
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                Text(path ?? "—")
                    .font(.chat(.compact, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("agent-full-path")
            }
            .padding(12)
            .frame(width: 300, alignment: .leading)
            .background(SophiaTheme.surface)
            .presentationCompactAdaptation(.popover)
            .presentationBackground(SophiaTheme.surface)
        }
    }

    private func agentFooterLine(path: String) -> some View {
        HStack(spacing: 6) {
            AgentAvatarView(name: name ?? "", url: avatarUrl, tint: SophiaTheme.agentTint(agentID ?? "", color: color), size: 20)
                .opacity(isLoadingAgent ? 0 : 1)
            Text(agentLabel)
                .font(.chat(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .lineLimit(1)
            Text(path)
                .font(.chat(.detail, weight: .medium, design: .monospaced))
                .foregroundStyle(SophiaTheme.secondaryText)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 0)
            if !gitBranch.isEmpty {
                Label(gitBranch, systemImage: "point.3.connected.trianglepath.dotted")
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accent)
                    .lineLimit(1)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .frame(minHeight: 22)
                    .background(SophiaTheme.accent.opacity(0.1), in: .rect(cornerRadius: chatComposerBadgeCornerRadius))
            }
            if agentPickerRequest != nil {
                Image(systemName: "chevron.down")
                    .font(.chat(.compact, weight: .bold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityHidden(true)
            }
        }
    }
}

struct ComposerMetadataChip: View {
    let icon: String
    let text: String
    let accessibilityLabel: String

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: UIImage(systemName: icon) == nil ? "questionmark.square.dashed" : icon)
                .font(.chat(.detail, weight: .medium))
            Text(text)
                .font(.chat(.compact, weight: .medium))
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .truncationMode(.middle)
        }
        .foregroundStyle(SophiaTheme.secondaryText)
        .frame(minHeight: 28)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityLabel)
    }
}

struct ChatComposerDurationChip: View {
    let label: String

    var body: some View {
        ComposerMetadataChip(icon: "clock", text: label, accessibilityLabel: "耗时，\(label)")
            .fixedSize(horizontal: true, vertical: false)
    }
}

struct ChatComposerTokenChip: View {
    let totalTokens: Int
    let tokenUsageEstimated: Bool

    var body: some View {
        ComposerMetadataChip(icon: tokenCountSourceIcon, text: tokenCountLabel, accessibilityLabel: tokenCountAccessibilityLabel)
            .fixedSize(horizontal: true, vertical: false)
    }

    private var tokenCountLabel: String {
        AppLanguage.localizedFormat("Tokens: %@", AIProviderUsageFormat.compactTokenCount(totalTokens))
    }
    private var tokenCountSourceIcon: String { tokenUsageEstimated ? "desktopcomputer" : "cloud" }
    private var tokenCountAccessibilityLabel: String {
        String(
            format: "Token 数量 %lld，%@".localizedForApp,
            locale: AppLanguage.currentLocale,
            Int64(totalTokens),
            (tokenUsageEstimated ? "本地估算" : "厂商上报").localizedForApp
        )
    }
}

enum AIProviderUsageProvider: String {
    case codex
    case claude
    case antigravity
    case kimi
    case qoder
    case cursor
    case codebuddy
    case manus

    /// Only stable built-in IDs and declared historical commands participate.
    /// A custom display name such as "Claude Reviewer" must not expose the
    /// machine owner's Claude account quota on that custom AI Provider's row.
    static func resolve(command: String, displayName _: String) -> Self? {
        let normalized = command
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .lowercased()
        switch normalized {
        case "antigravity", "agy", "antigravity-acp", "agy_acp_server": return .antigravity
        case "codex", "codex-acp",
             "npx @agentclientprotocol/codex-acp",
             "npx @zed-industries/codex-acp": return .codex
        case "claude", "claude-agent-acp",
             "npx @agentclientprotocol/claude-agent-acp": return .claude
        case "qoderclicn", "qoderclicn --acp", "qwen", "qwen --acp": return .qoder
        case "kimi", "kimi acp": return .kimi
        case "cursor-agent", "cursor-agent acp": return .cursor
        case "codebuddy", "codebuddy --acp": return .codebuddy
        case "manus", "manus-acp": return .manus
        default: return nil
        }
    }
}

extension AIProviderUsageResponse {
    /// 快照里自带的 CLI 版本号。
    func version(for provider: AIProviderUsageProvider) -> String? {
        let raw: String?
        switch provider {
        case .codex: raw = codex?.version
        case .claude: raw = claude?.version
        case .antigravity: raw = antigravity?.version
        case .kimi: raw = kimi?.version
        case .qoder: raw = qoder?.version
        case .cursor: raw = cursor?.version
        case .codebuddy: raw = codebuddy?.version
        case .manus: raw = manus?.version
        }
        return AIProviderUsageFormat.trimmed(raw)
    }
}

enum AIProviderUsageCache {
    static func invalidateCodex(namespace: String) {
        invalidate(provider: .codex, namespace: namespace)
    }

    static func invalidate(provider: AIProviderUsageProvider, namespace: String) {
        UserDefaults.standard.removeObject(forKey: key("aiProviderUsage_\(provider.rawValue)", namespace: namespace))
    }
    static func usage(provider: AIProviderUsageProvider, namespace: String) -> AIProviderUsageResponse? {
        guard let data = UserDefaults.standard.data(forKey: key("aiProviderUsage_\(provider.rawValue)", namespace: namespace)) else { return nil }
        return try? JSONDecoder().decode(AIProviderUsageResponse.self, from: data)
    }

    static func setUsage(_ usage: AIProviderUsageResponse, provider: AIProviderUsageProvider, namespace: String) {
        guard let data = try? JSONEncoder().encode(usage) else { return }
        UserDefaults.standard.set(data, forKey: key("aiProviderUsage_\(provider.rawValue)", namespace: namespace))
    }

    static func version(command: String, namespace: String) -> String {
        UserDefaults.standard.string(forKey: key("aiProviderVersion_\(command)", namespace: namespace)) ?? ""
    }

    static func setVersion(_ version: String, command: String, namespace: String) {
        let key = key("aiProviderVersion_\(command)", namespace: namespace)
        if version.isEmpty {
            UserDefaults.standard.removeObject(forKey: key)
        } else {
            UserDefaults.standard.set(version, forKey: key)
        }
    }

    private static func key(_ value: String, namespace: String) -> String {
        "\(namespace)|\(value)"
    }
}

/// “选择 AI 提供商”弹窗里一行的用量摘要：`text` 是单行文本（有数据时是版本号，
/// 没有数据时是“正在读取 / 读取失败”），`badges` 是额度类信息，单独占一行并自动折行。
/// `isFailure` 时 `text` 按警示色渲染。
struct AIProviderUsageSummaryLine: Equatable, Sendable {
    let text: String?
    let badges: [SophiaUsageBadge]
    let isFailure: Bool
    /// 失败时的完整错误原文（请求方法、URL、状态码、响应正文），供行内错误入口原样展示并复制。
    let detail: String?

    init(text: String?, badges: [SophiaUsageBadge] = [], isFailure: Bool = false, detail: String? = nil) {
        self.text = text
        self.badges = badges
        self.isFailure = isFailure
        self.detail = detail
    }
}

/// 一个待探测的 AI 提供商。`command` 就是 ACP 启动命令（`AIProviderSummary.type`），也是缓存键。
struct AIProviderUsageProbeTarget: Sendable, Hashable {
    let command: String
    let displayName: String

    init(command: String, displayName: String) {
        self.command = command
        self.displayName = displayName.isEmpty ? command : displayName
    }

    /// 只探测可用的 AI 提供商：不可用的行本身已经写着不可用原因，再探测一次只会白等超时。
    static func targets(_ aiProviders: [AIProviderSummary]) -> [AIProviderUsageProbeTarget] {
        var seen: Set<String> = []
        var targets: [AIProviderUsageProbeTarget] = []
        for aiProvider in aiProviders where aiProvider.available && !aiProvider.type.isEmpty {
            guard seen.insert(aiProvider.type).inserted else { continue }
            targets.append(AIProviderUsageProbeTarget(command: aiProvider.type, displayName: aiProvider.displayName))
        }
        return targets
    }
}

/// “选择 AI 提供商”弹窗副标题（版本号 + Usage）的数据源。
///
/// 弹窗一次要显示所有 AI 提供商，而版本号要 exec 一次 CLI、用量还可能在宿主机上拉起进程，
/// 所以策略是：先用聊天页用量条留下的本地缓存立即出字，再按 provider 去重、限并发刷新，
/// 同一个命令在 `refreshInterval` 内不重复探测。换服务地址时内存态整体作废。
@MainActor
final class AIProviderUsageSummaryStore: ObservableObject {
    /// 节流与内存缓存要跨弹窗多次打开复用，所以是全局单例。
    static let shared = AIProviderUsageSummaryStore()

    /// 单个 AI 提供商命令的探测结果。有 provider 的 AI 提供商版本号来自用量响应，
    /// 其余 AI 提供商只读版本接口。
    struct Entry: Sendable {
        var usage: AIProviderUsageResponse?
        var version = ""
        var loading = false
        var failure: APIError?
    }

    /// 一次探测：要么按 provider 拉用量（映射到同一 provider 的命令共用一次请求），
    /// 要么按命令读 CLI 版本。
    private struct ProbeJob: Sendable {
        let provider: AIProviderUsageProvider?
        let commands: [String]

        var versionCommand: String { commands[0] }
    }

    private struct ProbeResult: Sendable {
        let job: ProbeJob
        let usage: AIProviderUsageResponse?
        let version: String?
        let failure: APIError?
    }

    private static let refreshInterval: TimeInterval = 60
    /// 探测都落在宿主机上，放开并发会同时 fork 出一堆 CLI 进程。
    private static let maxConcurrentProbes = 3

    @Published private(set) var entries: [String: Entry] = [:]

    private var lastProbedAt: [String: Date] = [:]
    private var inFlight: Set<String> = []
    private var namespace = ""
    private var generation: UInt64 = 0

    func invalidateCodex(namespace: String) {
        AIProviderUsageCache.invalidateCodex(namespace: namespace)
        guard self.namespace == namespace else { return }
        generation &+= 1
        entries = [:]
        lastProbedAt = [:]
        inFlight = []
    }

    func invalidateManus(namespace: String) {
        AIProviderUsageCache.invalidate(provider: .manus, namespace: namespace)
        guard self.namespace == namespace else { return }
        generation &+= 1
        entries = [:]
        lastProbedAt = [:]
        inFlight = []
    }

    /// 弹窗打开时调用：先把本地缓存补进内存，再刷新过期的命令。
    /// 请求失败不占用节流窗口，所以“重试”就是再调一次本方法。
    func load(aiProviders: [AIProviderSummary], model: AppModel, force: Bool = false, environmentID: String? = nil) async {
        await load(targets: AIProviderUsageProbeTarget.targets(aiProviders), model: model, force: force, environmentID: environmentID)
    }

    func load(targets: [AIProviderUsageProbeTarget], model: AppModel, force: Bool = false, environmentID: String? = nil) async {
        let requestNamespace = environmentID.map { "\(model.serverAddress)#\($0)" } ?? model.serverAddress
        if requestNamespace != namespace {
            namespace = requestNamespace
            generation &+= 1
            entries = [:]
            lastProbedAt = [:]
            inFlight = []
        }
        guard !targets.isEmpty else { return }
        let requestGeneration = generation
        if model.isRunningUITests {
            applyUITestStub(targets: targets)
            return
        }
        restoreCache(targets)
        let client: APIClient
        do {
            client = try model.apiClient()
        } catch {
            guard requestGeneration == generation, requestNamespace == namespace else { return }
            // 服务地址本身不可用：错误直接落到对应行上，用户能看到全文也能点重试。
            recordFailure(targets: targets, error: error)
            return
        }
        await refresh(
            targets: targets,
            namespace: requestNamespace,
            generation: requestGeneration,
            client: client,
            force: force,
            environmentID: environmentID
        )
    }

    private func refresh(
        targets: [AIProviderUsageProbeTarget],
        namespace: String,
        generation: UInt64,
        client: APIClient,
        force: Bool,
        environmentID: String?
    ) async {
        guard generation == self.generation, namespace == self.namespace else { return }

        let jobs = plannedJobs(targets, force: force)
        guard !jobs.isEmpty else { return }
        beginProbing(jobs)
        defer { endProbing(jobs, generation: generation, namespace: namespace) }
        await runProbes(jobs, client: client, generation: generation, namespace: namespace, environmentID: environmentID)
    }

    private func recordFailure(targets: [AIProviderUsageProbeTarget], error: Error) {
        let failure = (error as? APIError)
            ?? APIError(summary: "AI 提供商用量加载失败", detail: String(describing: error))
        for target in targets {
            var entry = entries[target.command] ?? Entry()
            entry.loading = false
            entry.failure = failure
            entries[target.command] = entry
            lastProbedAt[target.command] = nil
        }
    }

    /// UI 测试不打真实后端：为套餐型 AI 提供商塞入完整用量，其余 AI 提供商提供占位版本号。
    private func applyUITestStub(targets: [AIProviderUsageProbeTarget]) {
        for target in targets {
            guard let provider = AIProviderUsageProvider.resolve(
                command: target.command,
                displayName: target.displayName
            ) else {
                entries[target.command] = Entry(version: "v1.0.0")
                continue
            }
            let now = Int64(Date().timeIntervalSince1970)
            let fiveHours = AIProviderUsageWindow(
                usedPercent: 36, limitWindowSeconds: 18_000,
                resetAfterSeconds: 5_400, resetAt: now + 5_400
            )
            let sevenDays = AIProviderUsageWindow(
                usedPercent: 62, limitWindowSeconds: 604_800,
                resetAfterSeconds: 172_800, resetAt: now + 172_800
            )
            let response = Self.uiTestUsage(
                provider: provider,
                now: now,
                fiveHours: fiveHours,
                sevenDays: sevenDays
            )
            entries[target.command] = Entry(usage: response)
        }
    }

    private static func uiTestUsage(
        provider: AIProviderUsageProvider,
        now: Int64,
        fiveHours: AIProviderUsageWindow,
        sevenDays: AIProviderUsageWindow
    ) -> AIProviderUsageResponse {
        switch provider {
        case .codex:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                codex: CodexAIProviderUsage(
                    email: "developer@example.com", planType: "plus", version: "v0.144.0",
                    primaryWindow: fiveHours, secondaryWindow: sevenDays, spendLimit: nil, resetCredits: 2,
                    resetCreditExpiries: [now + 259_200, now + 604_800]
                )
            )
        case .claude:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                claude: ClaudeAIProviderUsage(
                    planType: "max", rateLimitTier: "tier-1", version: "v2.1.202",
                    fiveHour: fiveHours, sevenDay: sevenDays, sevenDayOpus: nil,
                    weeklyScoped: nil, extraUsage: nil
                )
            )
        case .antigravity:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                antigravity: AntigravityAIProviderUsage(
                    version: "v1.1.1", claudeWeekly: sevenDays, claude5h: fiveHours,
                    geminiWeekly: sevenDays, gemini5h: fiveHours
                )
            )
        case .kimi:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                kimi: KimiAIProviderUsage(
                    version: "v0.1.0", parallelLimit: 4, weekly: sevenDays,
                    fiveHour: fiveHours,
                    total: AIProviderUsageWindow(
                        usedPercent: 41, limitWindowSeconds: 0,
                        resetAfterSeconds: 0, resetAt: 0
                    )
                )
            )
        case .qoder:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                qoder: QoderAIProviderUsage(
                    version: "v1.0.48", planType: "personal_professional_trial",
                    unit: "credits", total: 1_000, used: 325, remaining: 675,
                    usedPercent: 32.5, expiresAt: now + 1_209_600, quotaExceeded: false
                )
            )
        case .cursor:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                cursor: CursorAIProviderUsage(
                    version: "v2026.09.08", membershipType: "pro",
                    primaryWindow: sevenDays, secondaryWindow: fiveHours,
                    tertiaryWindow: nil, grokBotWindow: nil
                )
            )
        case .codebuddy:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                codebuddy: CodeBuddyAIProviderUsage(
                    version: "v2.6.0", username: "developer", quotaText: "1400",
                    costText: "625.7965", quota: 1_400, cost: 625.7965,
                    remaining: 774.2035, usedPercent: 44.7
                )
            )
        case .manus:
            AIProviderUsageResponse(
                code: 0, type: provider.rawValue,
                manus: ManusAIProviderUsage(
                    version: "v0.3.0", email: "developer@example.com",
                    internalCost: ManusAIProviderUsage.InternalCost(
                        month: "2027-01", dayCostUSD: 12.5, weekCostUSD: 48.25, monthCostUSD: 199.75
                    )
                )
            )
        }
    }

    /// 行内摘要：AI 提供商行直接传 `AIProviderSummary`，命令与显示名的取法全局一致。
    func summary(aiProvider: AIProviderSummary, namespace: String? = nil) -> AIProviderUsageSummaryLine? {
        guard namespace == nil || namespace == self.namespace else { return nil }
        return summary(command: aiProvider.type, displayName: aiProvider.displayName.isEmpty ? aiProvider.type : aiProvider.displayName)
    }

    /// 副标题内容。没有任何可显示内容（既没缓存也没在读）时返回 nil，行内不占位。
    func summary(command: String, displayName: String) -> AIProviderUsageSummaryLine? {
        guard let entry = entries[command] else { return nil }

        var version: String?
        var badges: [SophiaUsageBadge] = []
        if let provider = AIProviderUsageProvider.resolve(command: command, displayName: displayName),
           let usage = entry.usage {
            version = usage.version(for: provider)
            badges = Self.usageBadges(provider: provider, usage: usage)
        }
        // provider 没给版本号（未开启额度看板、或本身不带版本）时退回版本探测的结果。
        if version == nil { version = AIProviderUsageFormat.trimmed(entry.version) }

        if version == nil, badges.isEmpty {
            if entry.loading {
                return AIProviderUsageSummaryLine(text: "正在读取版本与用量…".localizedForApp)
            }
            if let failure = entry.failure {
                return AIProviderUsageSummaryLine(
                    text: String(
                        format: "版本与用量读取失败：%@".localizedForApp,
                        failure.summary
                    ),
                    isFailure: true,
                    detail: Self.failureDetail(command: command, failure: failure)
                )
            }
            return nil
        }

        // 有旧数据时刷新失败不清空：行尾已经有警示按钮和重试按钮，这里照常显示读到过的内容。
        return AIProviderUsageSummaryLine(
            text: version,
            badges: badges,
            detail: entry.failure.map { Self.failureDetail(command: command, failure: $0) }
        )
    }

    /// 行内只放一句摘要，完整错误原文交给错误详情弹窗，一个字都不裁。
    private static func failureDetail(command: String, failure: APIError) -> String {
        [command, failure.summary, "", failure.detail].joined(separator: "\n")
    }

    private func restoreCache(_ targets: [AIProviderUsageProbeTarget]) {
        for target in targets where entries[target.command] == nil {
            var entry = Entry()
            if let provider = AIProviderUsageProvider.resolve(command: target.command, displayName: target.displayName) {
                entry.usage = AIProviderUsageCache.usage(provider: provider, namespace: namespace)
            } else {
                entry.version = AIProviderUsageCache.version(command: target.command, namespace: namespace)
            }
            entries[target.command] = entry
        }
    }

    /// 按 provider（没有 provider 时按命令）分组，只保留还需要刷新的那几组。
    private func plannedJobs(_ targets: [AIProviderUsageProbeTarget], force: Bool) -> [ProbeJob] {
        var keys: [String] = []
        var providers: [String: AIProviderUsageProvider?] = [:]
        var commands: [String: [String]] = [:]

        for target in targets {
            let provider = AIProviderUsageProvider.resolve(command: target.command, displayName: target.displayName)
            let key = provider.map { "usage:\($0.rawValue)" } ?? "version:\(target.command)"
            if commands[key] == nil {
                keys.append(key)
                providers[key] = provider
                commands[key] = []
            }
            if !(commands[key] ?? []).contains(target.command) {
                commands[key]?.append(target.command)
            }
        }

        return keys.compactMap { key in
            guard let list = commands[key], !list.isEmpty else { return nil }
            guard !list.contains(where: inFlight.contains) else { return nil }
            guard force || list.contains(where: isDue) else { return nil }
            return ProbeJob(provider: providers[key] ?? nil, commands: list)
        }
    }

    private func isDue(_ command: String) -> Bool {
        guard let stamp = lastProbedAt[command] else { return true }
        return Date().timeIntervalSince(stamp) >= Self.refreshInterval
    }

    private func beginProbing(_ jobs: [ProbeJob]) {
        for command in jobs.flatMap(\.commands) {
            inFlight.insert(command)
            var entry = entries[command] ?? Entry()
            entry.loading = true
            // 重试期间先撤掉上一次的失败，行内立刻变成“正在读取”，避免重试看起来没反应。
            entry.failure = nil
            entries[command] = entry
        }
    }

    private func endProbing(_ jobs: [ProbeJob], generation: UInt64, namespace: String) {
        guard generation == self.generation, namespace == self.namespace else { return }
        for command in jobs.flatMap(\.commands) {
            inFlight.remove(command)
            guard var entry = entries[command] else { continue }
            entry.loading = false
            entries[command] = entry
        }
    }

    private func runProbes(
        _ jobs: [ProbeJob],
        client: APIClient,
        generation: UInt64,
        namespace: String,
        environmentID: String?
    ) async {
        var next = 0
        await withTaskGroup(of: ProbeResult.self) { group in
            while next < jobs.count, next < Self.maxConcurrentProbes {
                let job = jobs[next]
                group.addTask { await Self.probe(job: job, client: client, environmentID: environmentID) }
                next += 1
            }
            while let result = await group.next() {
                guard generation == self.generation, namespace == self.namespace else {
                    group.cancelAll()
                    return
                }
                apply(result, namespace: namespace)
                guard !Task.isCancelled, next < jobs.count else { continue }
                let job = jobs[next]
                group.addTask { await Self.probe(job: job, client: client, environmentID: environmentID) }
                next += 1
            }
        }
    }

    private nonisolated static func probe(job: ProbeJob, client: APIClient, environmentID: String?) async -> ProbeResult {
        do {
            if let provider = job.provider {
                do {
                    let response = try await client.aiProviderUsage(provider: provider.rawValue, environmentID: environmentID)
                    guard response.version(for: provider) != nil else {
                        // 用量快照可能缺少版本号，单独尝试读取 CLI 版本。
                        let probe = try? await client.aiProviderVersion(command: job.versionCommand, environmentID: environmentID)
                        return ProbeResult(
                            job: job,
                            usage: response,
                            version: probe.map { AIProviderUsageFormat.trimmed($0.version) ?? "" },
                            failure: nil
                        )
                    }
                    return ProbeResult(job: job, usage: response, version: nil, failure: nil)
                } catch {
                    // Quota access can fail independently (expired OAuth, provider
                    // outage). Still ask the lightweight version endpoint so the
                    // AI Provider row keeps its useful local-version information.
                    let version = try? await client.aiProviderVersion(command: job.versionCommand, environmentID: environmentID).version
                    let failure = (error as? APIError)
                        ?? APIError(summary: "AI 提供商用量加载失败", detail: String(describing: error))
                    return ProbeResult(job: job, usage: nil, version: version, failure: failure)
                }
            }
            let response = try await client.aiProviderVersion(command: job.versionCommand, environmentID: environmentID)
            return ProbeResult(
                job: job,
                usage: nil,
                version: response.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
                failure: nil
            )
        } catch let error as APIError {
            return ProbeResult(job: job, usage: nil, version: nil, failure: error)
        } catch {
            return ProbeResult(
                job: job,
                usage: nil,
                version: nil,
                failure: APIError(summary: "AI 提供商用量加载失败", detail: String(describing: error))
            )
        }
    }

    private func apply(_ result: ProbeResult, namespace: String) {
        for command in result.job.commands {
            var entry = entries[command] ?? Entry()
            entry.loading = false
            entry.failure = result.failure
            if let usage = result.usage { entry.usage = usage }
            if let version = result.version { entry.version = version }
            entries[command] = entry
            // 失败不占用节流窗口：下次打开弹窗仍然重试，成功了才开始计时。
            lastProbedAt[command] = result.failure == nil ? Date() : nil
        }

        // 成功结果写回和聊天页用量条共用的本地缓存。
        if let provider = result.job.provider, let usage = result.usage {
            AIProviderUsageCache.setUsage(usage, provider: provider, namespace: namespace)
        }
        if let version = result.version {
            AIProviderUsageCache.setVersion(version, command: result.job.versionCommand, namespace: namespace)
        }
    }

    /// 每个 provider 的额度角标：先套餐、后额度，顺序与聊天页用量条一致。
    /// 版本号不在这里 —— 它跟着命令走在副标题那一行（“先版本号、再套餐 / 额度”的展示约定）。
    private static func usageBadges(provider: AIProviderUsageProvider, usage: AIProviderUsageResponse) -> [SophiaUsageBadge] {
        switch provider {
        case .codex:
            guard let value = usage.codex else { return [] }
            let showsQuotaProgress = !AIProviderUsageFormat.isCodexEnterprisePlan(value.planType)
            var badges: [SophiaUsageBadge] = []
            if let plan = AIProviderUsageFormat.codexPlan(value.planType) {
                badges.append(SophiaUsageBadge(id: "codex.plan", text: plan))
            }
            if let spend = value.spendLimit {
                badges.append(CodexSpendDisplay(spend, locale: AppLanguage.currentLocale, showsPercentage: showsQuotaProgress).badge)
            }
            for (id, window) in [("codex.primary", value.primaryWindow), ("codex.secondary", value.secondaryWindow)] {
                guard let window else { continue }
                badges.append(showsQuotaProgress
                    ? windowBadge(id: id, window: window)
                    : SophiaUsageBadge(id: id, text: AIProviderUsageFormat.codexWindowLabel(window.limitWindowSeconds, locale: AppLanguage.currentLocale)))
            }
            if !value.hasQuotaDetails {
                badges.append(SophiaUsageBadge(id: "codex.unavailable", text: "暂未提供用量".localizedForApp))
            }
            if value.resetCredits > 0 {
                badges.append(SophiaUsageBadge(
                    id: "codex.reset",
                    label: "重置".localizedForApp,
                    text: String(value.resetCredits)
                ))
            }
            return badges
        case .claude:
            guard let value = usage.claude else { return [] }
            var badges: [SophiaUsageBadge] = []
            if let plan = AIProviderUsageFormat.plan(value.planType) {
                badges.append(SophiaUsageBadge(id: "claude.plan", text: plan))
            }
            if let window = value.fiveHour { badges.append(windowBadge(id: "claude.5h", label: "5h", window: window)) }
            if let window = value.sevenDay { badges.append(windowBadge(id: "claude.7d", label: "7d", window: window)) }
            if let window = value.sevenDayOpus {
                badges.append(windowBadge(id: "claude.opus", label: "Opus", window: window))
            }
            for (index, window) in (value.weeklyScoped ?? []).enumerated() {
                badges.append(windowBadge(id: "claude.scoped.\(index)", label: window.label, window: window.window))
            }
            if let extra = value.extraUsage, extra.enabled {
                let currency = AIProviderUsageFormat.trimmed(extra.currency) ?? "USD"
                let used = extra.usedCredits.map(AIProviderUsageFormat.credits) ?? "—"
                let text = extra.monthlyLimit
                    .map { "\(used) / \(AIProviderUsageFormat.credits($0)) \(currency)" }
                    ?? "\(used) \(currency)"
                badges.append(SophiaUsageBadge(
                    id: "claude.extra",
                    label: "额外用量".localizedForApp,
                    text: text
                ))
            }
            return badges
        case .antigravity:
            guard let value = usage.antigravity else { return [] }
            // agy 的窗口不带 limit_window_seconds，5h / 7d 由 bucket 本身的语义写死。
            // 只有一组额度时归属 Gemini，即使数据放在 Claude 字段里。
            return [
                groupBadge(
                    id: "agy.claude",
                    name: value.gemini5h != nil || value.geminiWeekly != nil ? "Claude" : "Gemini",
                    windows: [("5h", value.claude5h), ("7d", value.claudeWeekly)]
                ),
                groupBadge(id: "agy.gemini", name: "Gemini", windows: [("5h", value.gemini5h), ("7d", value.geminiWeekly)])
            ].compactMap { $0 }
        case .kimi:
            guard let value = usage.kimi else { return [] }
            var badges: [SophiaUsageBadge] = []
            if let window = value.fiveHour { badges.append(windowBadge(id: "kimi.5h", window: window)) }
            if let window = value.weekly { badges.append(windowBadge(id: "kimi.weekly", window: window)) }
            if let window = value.total {
                badges.append(windowBadge(id: "kimi.total", label: "Σ", window: window))
            }
            return badges
        case .qoder:
            guard let value = usage.qoder else { return [] }
            var badges = [SophiaUsageBadge(
                id: "qoder.credits",
                label: value.unit?.lowercased() == "credits" ? "Credits" : "额度".localizedForApp,
                text: "\(AIProviderUsageFormat.credits(value.used)) / \(AIProviderUsageFormat.credits(value.total))",
                percent: value.usedPercent
            )]
            if value.quotaExceeded {
                badges.append(SophiaUsageBadge(id: "qoder.exceeded", text: "额度已用尽".localizedForApp, percent: 100))
            }
            return badges
        case .cursor:
            guard let value = usage.cursor else { return [] }
            var badges: [SophiaUsageBadge] = []
            if let plan = AIProviderUsageFormat.plan(value.membershipType) {
                badges.append(SophiaUsageBadge(id: "cursor.plan", text: plan))
            }
            let lanes: [(String, String, AIProviderUsageWindow?)] = [
                ("cursor.total", "总量".localizedForApp, value.primaryWindow),
                ("cursor.auto", "Auto", value.secondaryWindow),
                ("cursor.api", "API", value.tertiaryWindow),
                ("cursor.grok", "Grok", value.grokBotWindow)
            ]
            for (id, label, window) in lanes {
                guard let window else { continue }
                badges.append(windowBadge(id: id, label: label, window: window))
            }
            return badges
        case .codebuddy:
            guard let value = usage.codebuddy else { return [] }
            guard let amount = value.monthlyAmount else { return [] }
            return [SophiaUsageBadge(
                id: "codebuddy.month",
                label: "本月".localizedForApp,
                text: amount,
                percent: value.usedPercent
            )]
        case .manus:
            guard let cost = usage.manus?.internalCost else { return [] }
            return [SophiaUsageBadge(
                id: "manus.month",
                label: "本月".localizedForApp,
                text: cost.monthCostUSD.map(AIProviderUsageFormat.usd) ?? "—"
            )]
        }
    }

    private static func windowBadge(id: String, label: String? = nil, window: AIProviderUsageWindow) -> SophiaUsageBadge {
        let resolved = label ?? (window.durationLabel.isEmpty ? "额度".localizedForApp : window.durationLabel)
        return SophiaUsageBadge(id: id, label: resolved, text: window.percentLabel, percent: window.usedPercent)
    }

    /// 同一个模型组的多个窗口合成一枚角标：组名只写一次，每个百分比各自着色。
    private static func groupBadge(
        id: String,
        name: String,
        windows: [(String, AIProviderUsageWindow?)]
    ) -> SophiaUsageBadge? {
        let items = windows.compactMap { label, window -> SophiaUsageBadge.Item? in
            guard let window else { return nil }
            return SophiaUsageBadge.Item("\(label) \(window.percentLabel)", percent: window.usedPercent)
        }
        return items.isEmpty ? nil : SophiaUsageBadge(id: id, label: name, items: items)
    }
}

extension SophiaChoice {
    static func composerModel(_ model: AIProviderModel) -> SophiaChoice {
        let name = AIProviderConfigurationDisplay.modelLabel(model.name)
            ?? AIProviderConfigurationDisplay.modelLabel(model.modelId) ?? ""
        return SophiaChoice(id: model.modelId, title: name, detail: model.description, group: model.group)
    }

    /// 所有 AI 提供商选择器共用的一行：
    /// 副标题只补充标题里没有的信息（命令、不可用原因）加上 CLI 版本号，额度类信息另起一行，
    /// 读取失败时行尾出现错误详情和重试入口。
    static func aiProvider(
        id: String,
        title: String,
        command: String? = nil,
        note: String? = nil,
        disabled: Bool = false,
        usage: AIProviderUsageSummaryLine?,
        retry: @escaping () -> Void
    ) -> SophiaChoice {
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let details = [command, note]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0 != trimmedTitle }
        return SophiaChoice(
            id: id,
            title: title,
            detail: details.isEmpty ? nil : details.joined(separator: " · "),
            footnote: usage?.text,
            footnoteIsFailure: usage?.isFailure ?? false,
            badges: usage?.badges ?? [],
            footnoteDetail: usage?.detail,
            // 只有读失败的行才需要重试，正常行不摆多余按钮。
            footnoteRetry: usage?.detail == nil ? nil : retry,
            disabled: disabled
        )
    }
}

struct AIProviderUsageDetail: Identifiable {
    let id = UUID()
    let title: String
    let lines: [String]
    var rows: [(String, String)] = []
    var windows: [(String, AIProviderUsageWindow)] = []
}

private extension CodexSpendDisplay {
    var badge: SophiaUsageBadge {
        var items = summary.map { [SophiaUsageBadge.Item($0)] } ?? []
        if let percentLabel {
            items.append(SophiaUsageBadge.Item(percentLabel, percent: usedPercent))
        }
        if items.isEmpty {
            items.append(SophiaUsageBadge.Item("暂未提供用量".localizedForApp))
        }
        return SophiaUsageBadge(id: "codex.spend", items: items)
    }
}

private extension CodeBuddyAIProviderUsage {
    var monthlyAmount: String? {
        guard let cost = cost.map(AIProviderUsageFormat.cny) ?? AIProviderUsageFormat.trimmed(costText) else { return nil }
        let quota = quota.map(AIProviderUsageFormat.cny) ?? AIProviderUsageFormat.trimmed(quotaText)
        return quota.map { "\(cost) / \($0)" } ?? cost
    }
}

struct AIProviderUsageStrip<Configuration: View>: View {
    @EnvironmentObject private var appModel: AppModel
    @Environment(\.locale) private var locale

    let command: String?
    let displayName: String
    var refreshKey: Int64? = nil
    var allowsCodexAccountSwitch = false
    var environmentID: String? = nil
    var environmentName: String? = nil
    @ViewBuilder let configuration: Configuration

    @State private var showsCodexSheet = false
    @State private var showsUsageError = false
    @State private var refreshRevision: UInt = 0
    @State private var loadedScope: String?
    @State private var usage: AIProviderUsageResponse?
    @State private var loading = false
    @State private var requestError: APIError?
    @State private var detail: AIProviderUsageDetail?

    private var provider: AIProviderUsageProvider? {
        guard let command else { return nil }
        return AIProviderUsageProvider.resolve(command: command, displayName: displayName)
    }

    private var usageScope: String {
        let providerGeneration: UInt64 = switch provider {
        case .codex: appModel.codexAccountGeneration(in: environmentID)
        case .manus: appModel.manusUsageGeneration(in: environmentID)
        default: 0
        }
        return "\(appModel.serverAddress):\(appModel.currentConnectionGeneration):\(environmentID ?? "local"):\(command ?? ""):\(providerGeneration)"
    }

    private var identity: String { "\(usageScope):\(refreshKey ?? 0):\(refreshRevision)" }

    // Optional quota providers return a successful, empty response when their credential isn't configured.
    private var showsUsage: Bool {
        (provider != .codebuddy || usage?.codebuddy?.monthlyAmount != nil)
            && (provider != .manus || usage?.manus?.internalCost != nil)
    }

    var body: some View {
        let codex = provider == .codex ? usage?.codex : nil
        WrappingHStack(spacing: 4, rowSpacing: 0, rowAlignment: .center) {
            configuration
            if let provider, loadedScope == usageScope, showsUsage || requestError != nil {
                WrappingHStack(spacing: 2, rowSpacing: 0, rowAlignment: .center) {
                    usageContent(for: provider)
                }
            }
        }
        .task(id: identity) {
            requestError = nil
            loading = false
            guard let provider else {
                usage = nil
                loadedScope = nil
                return
            }
            if loadedScope != usageScope {
                usage = (environmentID ?? "local") == "local"
                    ? AIProviderUsageCache.usage(provider: provider, namespace: appModel.serverAddress) : nil
                loadedScope = usageScope
            }
            guard !appModel.isRunningUITests else { return }
            await refresh(provider)
        }
        .sophiaSheet(isPresented: $showsCodexSheet) {
            CodexAccountSwitchSheet(
                environmentID: environmentID ?? "local", environmentName: environmentName,
                canSwitchAccounts: canSwitchAccounts, currentUsage: codex, usageLoading: loading,
                usageError: requestError, refreshUsage: { refreshRevision &+= 1 }
            )
        }
        .onChange(of: environmentID) { _, _ in showsCodexSheet = false }
        .onChange(of: command) { _, _ in showsCodexSheet = false }
        .onChange(of: usageScope) { _, _ in
            detail = nil
            showsUsageError = false
        }
    }

    private var canSwitchAccounts: Bool {
        allowsCodexAccountSwitch && appModel.can("ai-provider.manage")
    }

    private func openCodexSheet() {
        sophiaDismissKeyboard()
        showsCodexSheet = true
    }

    private func usageErrorButton(_ error: APIError) -> some View {
        Button { showsUsageError = true } label: {
            Label("用量加载失败", systemImage: "exclamationmark.triangle.fill")
                .font(.chat(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.failed)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("查看 AI 提供商用量错误")
        .accessibilityIdentifier("composer-usage-error")
        .popover(isPresented: $showsUsageError, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 8) {
                Text("用量暂时不可用").font(.chat(.regular, weight: .semibold))
                Text(usage == nil || !showsUsage ? "未能获取当前账号的用量。" : "当前显示的是上次获取的用量。")
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("查看完整错误") {
                        showsUsageError = false
                        appModel.present(error)
                    }
                    .accessibilityIdentifier("composer-usage-error-detail")
                    Spacer()
                    Button("重新获取") {
                        showsUsageError = false
                        refreshRevision &+= 1
                    }
                    .accessibilityIdentifier("composer-usage-retry")
                }
                .frame(minHeight: 44)
            }
            .font(.chat(.detail))
            .padding(14)
            .frame(width: 260)
            .presentationCompactAdaptation(.popover)
            .presentationBackground(SophiaTheme.surface)
        }
    }

    private var refreshButton: some View {
        Button { refreshRevision &+= 1 } label: {
            ChatComposerActionIcon(icon: "arrow.clockwise", alignment: .leading, loading: loading)
        }
        .buttonStyle(.plain)
        .disabled(loading)
        .accessibilityLabel(loading ? Text("正在获取 AI 提供商用量") : Text("刷新 AI 提供商用量"))
        .accessibilityIdentifier("composer-usage-refresh")
        .popover(item: $detail, attachmentAnchor: .rect(.bounds), arrowEdge: .bottom) { value in
            VStack(alignment: .leading, spacing: 6) {
                Text(value.title)
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                ForEach(Array(value.windows.enumerated()), id: \.offset) { index, item in
                    UsageIndicator(label: item.0, percent: item.1.usedPercent, title: item.0,
                                   caption: resetLines(item.1, includesDate: item.0 == "7d").first,
                                   identifier: "usage-window-\(index)", style: .detail)
                }
                ForEach(Array(value.rows.enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(row.0)
                            .font(.chat(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                        Spacer(minLength: 8)
                        Text(row.1)
                            .font(.chat(.detail, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(SophiaTheme.primaryText)
                    }
                }
                ForEach(Array(value.lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.chat(.compact, design: .monospaced))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .padding(14)
            .frame(width: 270, alignment: .leading)
            .background(SophiaTheme.surface)
            .presentationCompactAdaptation(.popover)
            .presentationBackground(SophiaTheme.surface)
        }
    }

    @ViewBuilder
    private func usageContent(for provider: AIProviderUsageProvider) -> some View {
        switch provider {
        case .codex:
            codexContent(usage?.codex)
        case .claude:
            if let value = usage?.claude {
                claudeContent(value)
                additionalClaudeUsage(value)
            }
        case .antigravity:
            if let value = usage?.antigravity {
                antigravityContent(value)
                if value.claude5h != nil || value.claudeWeekly != nil,
                   value.gemini5h != nil || value.geminiWeekly != nil {
                    antigravityQuotaGroup(name: "Gemini", windows: [("5h", value.gemini5h), ("7d", value.geminiWeekly)])
                }
            }
        case .kimi:
            if let value = usage?.kimi { kimiContent(value) }
        case .qoder:
            if let value = usage?.qoder { qoderContent(value) }
        case .cursor:
            if let value = usage?.cursor { cursorContent(value) }
        case .codebuddy:
            if let value = usage?.codebuddy { codebuddyContent(value) }
        case .manus:
            if let value = usage?.manus { manusContent(value) }
        }
        if let requestError { usageErrorButton(requestError) }
        if showsUsage { refreshButton }
    }

    private func codexContent(_ value: CodexAIProviderUsage?) -> some View {
        Group {
            codexPlan(value)
            if let value {
                if !value.hasQuotaDetails && requestError == nil {
                    Text("暂未提供用量".localized(in: locale))
                        .font(.chat(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                CodexUsageIndicators(usage: value, identifierPrefix: "chat-codex",
                                     spendIdentifier: "chat-codex-spend-limit", onActivate: openCodexSheet)
            } else if !loading && requestError == nil && usage != nil {
                Text("暂未提供用量")
                    .font(.chat(.compact))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
        }
    }

    private func balance(title: String, amount: String, percent: Double?) -> some View {
        let titleLabel = Text(title).foregroundStyle(SophiaTheme.secondaryText)
        let numbers = HStack(spacing: 7) {
            Text(amount).foregroundStyle(SophiaTheme.primaryText).fontWeight(.semibold)
            if let percent {
                Text(AIProviderUsageFormat.percent(percent, locale: locale))
                    .foregroundStyle(percent >= 80 ? SophiaTheme.failed : SophiaTheme.secondaryText)
            }
        }
        .monospacedDigit()
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                titleLabel
                numbers
            }
            VStack(alignment: .leading, spacing: 2) {
                titleLabel
                numbers
            }
        }
        .font(.chat(.detail))
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, percent == nil ? 0 : 8)
        .overlay(alignment: .bottom) {
            if let percent { QuotaMeter(percent: percent) }
        }
        .frame(minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func codexPlan(_ usage: CodexAIProviderUsage?) -> some View {
        let plan = AIProviderUsageFormat.codexPlan(usage?.planType, locale: locale)
        if canSwitchAccounts || plan != nil || AIProviderUsageFormat.trimmed(usage?.email) != nil || (usage?.resetCredits ?? 0) > 0 {
            Button(action: openCodexSheet) {
                planLabel(plan ?? "Codex 账号".localized(in: locale), tinted: true, showsChevron: true)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("切换 Codex 账号")
            .accessibilityValue(plan ?? "")
            .accessibilityIdentifier("composer-codex-account-switcher")
        }
    }

    private func claudeContent(_ value: ClaudeAIProviderUsage) -> some View {
        Group {
            if let window = value.fiveHour { usageRing(label: "5h", window: window) }
            if let window = value.sevenDay { usageRing(label: "7d", window: window) }
            if let window = value.sevenDayOpus { usageRing(label: "Opus", window: window) }
        }
    }

    @ViewBuilder
    private func additionalClaudeUsage(_ value: ClaudeAIProviderUsage) -> some View {
        if let windows = value.weeklyScoped, !windows.isEmpty {
            WrappingHStack(spacing: 8, rowSpacing: 0, rowAlignment: .center) {
                Text("每周额度").font(.chat(.compact)).foregroundStyle(SophiaTheme.secondaryText)
                ForEach(Array(windows.enumerated()), id: \.offset) { _, window in
                    usageRing(label: window.label, window: window.window)
                }
            }
        }
        if let extra = value.extraUsage, extra.enabled {
            let currency = displayValue(extra.currency) ?? "USD"
            let used = extra.usedCredits.map(credits) ?? "—"
            let limit = extra.monthlyLimit.map(credits) ?? "—"
            Text(verbatim: "\("额外用量".localized(in: locale)) \(used) / \(limit) \(currency)")
                .font(.chat(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func antigravityContent(_ value: AntigravityAIProviderUsage) -> some View {
        Group {
            if value.claude5h != nil || value.claudeWeekly != nil {
                antigravityQuotaGroup(
                    name: value.gemini5h != nil || value.geminiWeekly != nil ? "Claude" : "Gemini",
                    windows: [("5h", value.claude5h), ("7d", value.claudeWeekly)]
                )
            } else if value.gemini5h != nil || value.geminiWeekly != nil {
                antigravityQuotaGroup(
                    name: "Gemini",
                    windows: [("5h", value.gemini5h), ("7d", value.geminiWeekly)]
                )
            }
        }
    }

    private func kimiContent(_ value: KimiAIProviderUsage) -> some View {
        Group {
            if let window = value.weekly { usageRing(label: windowLabel(window), window: window) }
            if let window = value.fiveHour { usageRing(label: windowLabel(window), window: window) }
            if let window = value.total {
                usageRing(
                    label: "Σ",
                    percent: window.usedPercent,
                    detail: AIProviderUsageDetail(
                        title: "累计额度 \(window.percentLabel)",
                        lines: value.parallelLimit.map { ["并发上限 \($0)"] } ?? []
                    )
                )
            }
        }
    }

    private func qoderContent(_ value: QoderAIProviderUsage) -> some View {
        Group {
            Button {
                var lines: [String] = []
                if let plan = displayValue(value.planType) {
                    lines.append(plan.split(separator: "_").map { $0.capitalized }.joined(separator: " "))
                }
                if let expiresAt = value.expiresAt, expiresAt > 0 {
                    lines.append(AppLanguage.localizedFormat("%@ 到期", AIProviderUsageFormat.quotaDate(expiresAt, includesDate: true)))
                }
                if value.quotaExceeded { lines.append("额度已用尽") }
                detail = AIProviderUsageDetail(
                    title: "已用 \(credits(value.used)) / \(credits(value.total))",
                    lines: lines
                )
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "dollarsign.circle")
                        .font(.chat(.detail, weight: .medium))
                    Text(credits(value.used))
                        .font(.chat(.detail, weight: .bold))
                        .foregroundStyle(usageColor(value.usedPercent))
                    Text("/ \(credits(value.total))")
                        .foregroundStyle(SophiaTheme.secondaryText.opacity(0.75))
                    GeometryReader { proxy in
                        ZStack(alignment: .leading) {
                            Capsule().fill(SophiaTheme.divider)
                            Capsule()
                                .fill(usageColor(value.usedPercent))
                                .frame(width: proxy.size.width * min(max(value.usedPercent, 0), 100) / 100)
                        }
                    }
                    .frame(width: 38, height: 4)
                }
                .font(.chat(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Qoder 已用 \(credits(value.used))，总额度 \(credits(value.total))")
        }
    }

    /// Cursor 的一条通道。窗口为空（账号没有该通道）时整条不出现。
    private struct UsageLane: Identifiable {
        let id: String
        let label: String
        let window: AIProviderUsageWindow

        init?(id: String, label: String, window: AIProviderUsageWindow?) {
            guard let window else { return nil }
            self.id = id
            self.label = label
            self.window = window
        }
    }

    private func cursorLanes(_ value: CursorAIProviderUsage) -> [UsageLane] {
        [
            UsageLane(id: "total", label: "总量".localizedForApp, window: value.primaryWindow),
            UsageLane(id: "auto", label: "Auto", window: value.secondaryWindow),
            UsageLane(id: "api", label: "API", window: value.tertiaryWindow),
            UsageLane(id: "grok", label: "Grok", window: value.grokBotWindow)
        ].compactMap { $0 }
    }

    private func cursorContent(_ value: CursorAIProviderUsage) -> some View {
        Group {
            if let plan = AIProviderUsageFormat.plan(value.membershipType) { planLabel(plan) }
            ForEach(cursorLanes(value)) { lane in
                usageRing(label: lane.label, window: lane.window)
            }
        }
    }

    @ViewBuilder
    private func codebuddyContent(_ value: CodeBuddyAIProviderUsage) -> some View {
        if let amount = value.monthlyAmount {
            Button {
                var lines = ["\("本月已用".localizedForApp) \(amount)"]
                if value.quota == nil {
                    lines.append("额度处于特殊状态，仅显示已用金额".localizedForApp)
                }
                if let username = displayValue(value.username) { lines.append(username) }
                detail = AIProviderUsageDetail(title: "CodeBuddy · \("本月".localizedForApp)", lines: lines)
            } label: {
                balance(title: "本月已用".localizedForApp, amount: amount, percent: value.usedPercent)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("CodeBuddy · \("本月已用".localizedForApp) \(amount)")
            .accessibilityValue(value.usedPercent.map { AIProviderUsageFormat.percent($0, locale: locale) } ?? "")
            .accessibilityHint("查看用量详情")
            .accessibilityIdentifier("composer-codebuddy-spend")
        }
    }

    @ViewBuilder
    private func manusContent(_ value: ManusAIProviderUsage) -> some View {
        if let cost = value.internalCost {
            let monthLabel = "本月".localized(in: locale)
            let monthAmount = cost.monthCostUSD.map(AIProviderUsageFormat.usd) ?? "—"
            Button {
                let noData = "暂无数据".localized(in: locale)
                let title = if let month = displayValue(cost.month) {
                    String(format: "当前用户消耗 · %@".localized(in: locale), locale: locale, month)
                } else {
                    "当前用户消耗".localized(in: locale)
                }
                let rows: [(String, String)] = [
                    ("今天".localized(in: locale), cost.dayCostUSD.map(AIProviderUsageFormat.usd) ?? noData),
                    ("本周".localized(in: locale), cost.weekCostUSD.map(AIProviderUsageFormat.usd) ?? noData),
                    (monthLabel, cost.monthCostUSD.map(AIProviderUsageFormat.usd) ?? noData)
                ]
                let lines = [displayValue(value.email)].compactMap { $0 }
                detail = AIProviderUsageDetail(title: title, lines: lines, rows: rows)
            } label: {
                balance(title: monthLabel, amount: monthAmount, percent: nil)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Manus · \(monthLabel) \(monthAmount)")
            .accessibilityHint("查看用量详情".localized(in: locale))
            .accessibilityIdentifier("composer-manus-spend")
        }
    }

    private func planLabel(_ value: String, tinted: Bool = false, showsChevron: Bool = false) -> some View {
        HStack(spacing: 4) {
            Text(value).lineLimit(1)
            if showsChevron {
                Image(systemName: "chevron.down")
                    .font(.chat(.micro, weight: .semibold))
                    .accessibilityHidden(true)
            }
        }
        .font(.chat(.detail, weight: .semibold))
        .foregroundStyle(tinted ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
        .padding(.horizontal, tinted ? 7 : 0)
        .padding(.vertical, tinted ? 5 : 0)
        .background(tinted ? SophiaTheme.planBadgeBackground : Color.clear, in: .rect(cornerRadius: chatComposerBadgeCornerRadius))
        .accessibilityLabel("\("套餐".localizedForApp) \(value)")
    }

    private func antigravityQuotaGroup(
        name: String,
        windows: [(String, AIProviderUsageWindow?)]
    ) -> some View {
        let visibleWindows = windows.compactMap { label, window in
            window.map { (label, $0) }
        }
        return Button {
            detail = AIProviderUsageDetail(title: "Antigravity · \(name)", lines: [], windows: visibleWindows)
        } label: {
            WrappingHStack(spacing: 9, rowSpacing: 2, rowAlignment: .center) {
                Text(name).foregroundStyle(SophiaTheme.secondaryText)
                ForEach(Array(visibleWindows.enumerated()), id: \.offset) { _, item in
                    usageLabel(item.0, percent: item.1.usedPercent)
                }
            }
            .font(.chat(.compact, weight: .semibold))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityValue(visibleWindows.map { "\($0.0) \($0.1.percentLabel)" }.joined(separator: "，"))
        .accessibilityHint("查看重置时间".localizedForApp)
        .accessibilityIdentifier("composer-antigravity-\(name)")
    }

    private func usageRing(label: String, window: AIProviderUsageWindow) -> some View {
        usageRing(
            label: label,
            percent: window.usedPercent,
            detail: AIProviderUsageDetail(
                title: "\(displayName) · \(label)", lines: [],
                windows: [(AIProviderUsageFormat.codexWindowLabel(window.limitWindowSeconds, locale: locale), window)]
            )
        )
    }

    private func usageLabel(_ label: String, percent: Double) -> some View {
        HStack(spacing: 4) {
            UsageRing(percent: percent, color: usageColor(percent), diameter: 17) { EmptyView() }
            Text(label)
            Text(AIProviderUsageFormat.percent(percent, locale: locale)).monospacedDigit()
        }
        .font(.chat(.compact, weight: .medium))
        .foregroundStyle(SophiaTheme.primaryText)
    }

    private func usageRing(label: String, percent: Double, detail value: AIProviderUsageDetail) -> some View {
        Button { detail = value } label: {
            usageLabel(label, percent: percent)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(value.title)
        .accessibilityValue(AIProviderUsageFormat.usedLabel(AIProviderUsageFormat.percent(percent, locale: locale), locale: locale))
        .accessibilityHint("查看用量详情".localized(in: locale))
    }

    private func refresh(_ provider: AIProviderUsageProvider) async {
        let requestIdentity = identity
        loading = true
        requestError = nil
        defer { if requestIdentity == identity { loading = false } }

        do {
            let response = try await appModel.apiClient().aiProviderUsage(provider: provider.rawValue, environmentID: environmentID)
            try Task.checkCancellation()
            guard requestIdentity == identity else { return }
            usage = response
            if (environmentID ?? "local") == "local" {
                AIProviderUsageCache.setUsage(response, provider: provider, namespace: appModel.serverAddress)
            }
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, requestIdentity == identity else { return }
            requestError = (error as? APIError)
                ?? APIError(summary: "AI 提供商用量加载失败", detail: String(describing: error))
        }
    }

    private func usageColor(_ percent: Double) -> Color { QuotaMeter.color(percent) }

    private func windowLabel(_ window: AIProviderUsageWindow) -> String {
        let label = window.durationLabel
        return label.isEmpty ? "\(max(0, window.limitWindowSeconds))s" : label
    }

    private func resetLines(_ window: AIProviderUsageWindow, includesDate: Bool = false) -> [String] {
        guard let seconds = window.resetTimestamp else { return [] }
        let date = AIProviderUsageFormat.quotaDate(seconds, includesDate: includesDate || window.limitWindowSeconds >= 86_400)
        return [AppLanguage.localizedFormat("%@ 重置", date)]
    }

    private func credits(_ value: Double) -> String { AIProviderUsageFormat.credits(value) }

    private func displayValue(_ value: String?) -> String? { AIProviderUsageFormat.trimmed(value) }
}
