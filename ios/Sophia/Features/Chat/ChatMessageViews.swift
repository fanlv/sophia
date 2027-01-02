import CoreText
import SwiftUI
import UniformTypeIdentifiers
import UIKit

@ViewBuilder
func chatTimelineStack<Rows: View>(rowCount: Int, spacing: CGFloat, @ViewBuilder rows: () -> Rows) -> some View {
    // Measuring a short timeline keeps its offscreen anchors available during
    // keyboard resizing. Longer histories materialize rows as they approach the viewport.
    if rowCount <= 96 {
        VStack(spacing: spacing, content: rows)
            .scrollTargetLayout()
    } else {
        LazyVStack(spacing: spacing, content: rows)
            .scrollTargetLayout()
    }
}

private let chatCollapsibleHeaderMinHeight: CGFloat = 44
private let chatStreamingPreviewCharacterLimit = 2_400
private let chatMessageTimeFontSize: SophiaFontSize = .compact

struct ChatBackToBottomButton: View {
    let hasPending: Bool
    let accessibilityID: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down")
                    .font(.chat(.detail, weight: .bold))
                Text(hasPending ? "有新内容".localizedForApp : "回到底部".localizedForApp)
                    .font(.chat(.detail, weight: .medium))
            }
            .foregroundStyle(SophiaTheme.onAccent)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(SophiaTheme.accent, in: Capsule())
            .shadow(color: Color.black.opacity(0.18), radius: 6, y: 2)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.bottom, 6)
        .accessibilityLabel(hasPending ? "有新内容，回到底部".localizedForApp : "回到底部".localizedForApp)
        .accessibilityHint("恢复自动跟随最新内容".localizedForApp)
        .accessibilityIdentifier(accessibilityID)
    }
}

struct ChatUserMessageLink: Identifiable {
    let id: String
    let content: String
    let timestamp: Int64?
    let hasImages: Bool
    let attachmentName: String?

    @MainActor var preview: String {
        let attachmentOnly = (content == "[image]" && hasImages) || (content == "[file]" && attachmentName != nil)
        if !attachmentOnly {
            let text = ChatComposerReferences(content, includeAgents: true).display
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
            if !text.isEmpty { return text }
        }
        if let attachmentName { return attachmentName.isEmpty ? "附件".localizedForApp : attachmentName }
        return hasImages ? "图片".localizedForApp : "用户消息".localizedForApp
    }
}

struct ChatUserMessageNavigator: View {
    private struct EarlierPageAnchor {
        let firstID: String
        var visibleID: String
    }

    private static let buttonWidth: CGFloat = 44
    private static let buttonHeight: CGFloat = 72
    static let handleWidth: CGFloat = 24
    private static let panelPadding: CGFloat = 5
    private static let panelMargin: CGFloat = 6
    private static let animation = Animation.easeInOut(duration: 0.2)

    let entries: [ChatUserMessageLink]
    let currentID: String?
    let accessibilityPrefix: String
    let loadingEarlier: Bool
    var usesToolbar = false
    let onOpen: () -> Void
    let onLoadEarlier: (() -> Void)?
    let onSelect: (String) -> Void

    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .body) private var scaledRowHeight: CGFloat = 44
    @State private var isOpen = false
    @State private var buttonPosition: CGFloat = 0.5
    @GestureState private var buttonDragOffset: CGFloat = 0
    @State private var scrollPhase: ScrollPhase = .idle
    @State private var requestedDuringScroll = false
    @State private var earlierAnchor: EarlierPageAnchor?

    private var rowHeight: CGFloat { max(44, scaledRowHeight) }

    private var shouldAutoCollapse: Bool {
        !usesToolbar && isOpen && !scrollPhase.isScrolling && !loadingEarlier && !voiceOverEnabled
    }

    var body: some View {
        Group {
            if usesToolbar {
                toolbarControl
            } else {
                edgeControl
            }
        }
        .task(id: shouldAutoCollapse) {
            guard shouldAutoCollapse else { return }
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            setOpen(false)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { setOpen(false) }
        }
        .onDisappear { setOpen(false) }
    }

    private var toolbarControl: some View {
        toolbarButton("跳转到用户消息", icon: "list.bullet.indent",
                      identifier: "\(accessibilityPrefix)-user-message-navigation") {
            onOpen()
            setOpen(true)
        }
        .popover(isPresented: Binding(get: { isOpen }, set: setOpen), arrowEdge: .top) {
            panel(listHeight: CGFloat(min(7, max(1, entries.count))) * rowHeight)
                .frame(width: 320)
                .presentationBackground(SophiaTheme.surface)
        }
    }

    private var edgeControl: some View {
        GeometryReader { geometry in
            let buttonTravel = max(0, geometry.size.height - Self.buttonHeight)
            let position = movedButtonPosition(by: buttonDragOffset, travel: buttonTravel)
            ZStack(alignment: .trailing) {
                if isOpen {
                    SophiaTheme.dialogBackdrop
                        .ignoresSafeArea(.container, edges: .bottom)
                        .contentShape(Rectangle())
                        .onTapGesture { setOpen(false) }
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
                HStack(spacing: 0) {
                    toggleButton(travel: buttonTravel)
                        .offset(y: (position - 0.5) * buttonTravel)
                    if isOpen {
                        let availableListHeight = max(0, geometry.size.height - 2 * (Self.panelPadding + Self.panelMargin))
                        let listHeight = min(CGFloat(min(6, max(1, entries.count))) * rowHeight, availableListHeight)
                        panel(listHeight: listHeight)
                            .frame(width: min(300, max(0, geometry.size.width - Self.buttonWidth)))
                            .offset(y: (position - 0.5) * (availableListHeight - listHeight))
                            .transition(.move(edge: .trailing).combined(with: .opacity))
                    }
                }
                .accessibilityAddTraits(isOpen ? .isModal : [])
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
        }
    }

    private func toggleButton(travel: CGFloat) -> some View {
        Button {
            if !isOpen { onOpen() }
            setOpen(!isOpen)
        } label: {
            Image(systemName: isOpen ? "chevron.compact.right" : "chevron.compact.left")
                .font(.chat(.headline, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(width: Self.handleWidth, height: Self.buttonHeight)
                .background(SophiaTheme.elevated.opacity(0.65), in: .rect(topLeadingRadius: 12, bottomLeadingRadius: 12))
                .frame(width: Self.buttonWidth, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .highPriorityGesture(
            DragGesture(minimumDistance: 8, coordinateSpace: .global)
                .updating($buttonDragOffset) { value, offset, _ in
                    offset = value.translation.height
                }
                .onEnded { value in
                    buttonPosition = movedButtonPosition(by: value.translation.height, travel: travel)
                }
        )
        .accessibilityLabel(isOpen ? "关闭".localizedForApp : "跳转到用户消息".localizedForApp)
        .accessibilityIdentifier("\(accessibilityPrefix)-user-message-navigation")
        .accessibilityActions {
            if travel > 0, buttonPosition > 0 {
                Button("上移") { buttonPosition = movedButtonPosition(by: -Self.buttonHeight, travel: travel) }
            }
            if travel > 0, buttonPosition < 1 {
                Button("下移") { buttonPosition = movedButtonPosition(by: Self.buttonHeight, travel: travel) }
            }
        }
    }

    private func movedButtonPosition(by distance: CGFloat, travel: CGFloat) -> CGFloat {
        guard travel > 0 else { return buttonPosition }
        return min(1, max(0, buttonPosition + distance / travel))
    }

    private func panel(listHeight: CGFloat) -> some View {
        let selectedID = (entries.first { $0.id == currentID } ?? entries.last)?.id
        let shape = RoundedRectangle(cornerRadius: 12)
        return ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if entries.isEmpty && !loadingEarlier {
                        Text("下拉加载更早消息")
                            .font(.chat(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .frame(maxWidth: .infinity, minHeight: rowHeight)
                    }
                    ForEach(entries) { entry in
                        entryButton(entry, active: entry.id == selectedID)
                    }
                }
                .scrollTargetLayout()
                .frame(minHeight: rowHeight)
            }
            .frame(height: listHeight)
            .scrollBounceBehavior(onLoadEarlier == nil ? .basedOnSize : .always, axes: .vertical)
            .onScrollPhaseChange { _, phase in
                scrollPhase = phase
                if phase == .idle { requestedDuringScroll = false }
            }
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                return min(2, max(-2, offset))
            } action: { previous, offset in
                // A pull at the top also works when there are too few rows to scroll.
                guard offset <= 1, offset < previous, !requestedDuringScroll,
                      scrollPhase == .interacting || scrollPhase == .decelerating else { return }
                requestedDuringScroll = requestEarlier()
            }
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { ids in
                guard let anchor = earlierAnchor, anchor.firstID == entries.first?.id,
                      let firstVisible = entries.first(where: { ids.contains($0.id) }),
                      anchor.visibleID != firstVisible.id else { return }
                earlierAnchor?.visibleID = firstVisible.id
            }
            .accessibilityIdentifier("\(accessibilityPrefix)-user-message-navigation-list")
            .accessibilityActions {
                if onLoadEarlier != nil && !loadingEarlier {
                    Button("查看更早消息") { requestEarlier() }
                }
            }
            .overlay(alignment: .top) {
                if loadingEarlier {
                    ProgressView()
                        .controlSize(.small)
                        .tint(SophiaTheme.accent)
                        .frame(width: 32, height: 22)
                        .background(SophiaTheme.canvas, in: Capsule())
                        .accessibilityLabel("加载更多")
                        .accessibilityIdentifier("\(accessibilityPrefix)-user-message-navigation-loading")
                        .allowsHitTesting(false)
                }
            }
            .onAppear {
                if let selectedID {
                    reader.scrollTo(selectedID, anchor: .center)
                } else {
                    requestEarlier()
                }
            }
            .onChange(of: entries.first?.id) { _, firstID in
                guard let anchor = earlierAnchor, anchor.firstID != firstID else { return }
                earlierAnchor = nil
                withTransaction(Transaction(animation: nil)) {
                    reader.scrollTo(anchor.visibleID, anchor: .top)
                }
            }
            .onChange(of: loadingEarlier) { _, loading in
                if !loading && earlierAnchor?.firstID == entries.first?.id { earlierAnchor = nil }
            }
        }
        .padding(usesToolbar ? 10 : Self.panelPadding)
        .background(usesToolbar ? .clear : SophiaTheme.surface, in: shape)
        .overlay {
            if !usesToolbar {
                shape.strokeBorder(SophiaTheme.divider)
                    .allowsHitTesting(false)
            }
        }
        .shadow(color: Color.black.opacity(usesToolbar ? 0 : 0.12), radius: 8, y: 2)
        .accessibilityAction(.escape) { setOpen(false) }
    }

    @discardableResult
    private func requestEarlier() -> Bool {
        guard isOpen, !loadingEarlier, let onLoadEarlier else { return false }
        earlierAnchor = entries.first.map { EarlierPageAnchor(firstID: $0.id, visibleID: $0.id) }
        onLoadEarlier()
        return true
    }

    private func setOpen(_ open: Bool) {
        scrollPhase = .idle
        requestedDuringScroll = false
        earlierAnchor = nil
        withAnimation(Self.animation) { isOpen = open }
    }

    private func entryButton(_ entry: ChatUserMessageLink, active: Bool) -> some View {
        Button {
            setOpen(false)
            onSelect(entry.id)
        } label: {
            HStack(spacing: 8) {
                Text(entry.preview)
                    .font(.chat(.control, weight: active ? .semibold : .regular))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let timestamp = entry.timestamp, timestamp > 0 {
                    Text(chatTimeLabel(timestamp))
                        .font(.chat(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 8)
            .frame(minHeight: rowHeight)
            .background(active ? SophiaTheme.accent.opacity(0.12) : .clear, in: .rect(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("\(accessibilityPrefix)-user-message-navigation-\(entry.id)")
        .id(entry.id)
    }
}

/// 工具与思考流在执行期间只展示尾部预览。复制仍使用完整原文，完成后手动展开
/// 也会渲染完整内容；这里只给频繁变化的过渡布局设上限。
private func chatStreamingTail(_ text: String) -> String {
    guard let start = text.index(
        text.endIndex,
        offsetBy: -chatStreamingPreviewCharacterLimit,
        limitedBy: text.startIndex
    ), start != text.startIndex else {
        return text
    }
    return "…\n" + String(text[start...])
}

/// 每一行消息。
///
/// 这里刻意**不**持有 `@EnvironmentObject appModel`：`JobsView` 每 5 秒
/// 轮询一次 dashboard，而本视图是它的 `navigationDestination` 子树 —— 一旦订阅 `AppModel`，
/// 每次轮询都会重建全部气泡、把整条会话的 markdown 重新解析一遍。链接拦截所需的
/// `openURL` 由 `JobChatView` 在列表层统一注入。
///
/// 显式 `Equatable` 配合 `ForEach` 里的 `.equatable()`：流式输出只改动最后一条消息，
/// 其余行比较相等后直接跳过 body 求值。
struct ChatBubble: View, Equatable {
    let message: ChatMessage
    let showThinking: Bool
    let showReplyFooter: Bool
    /// 时间线内容区的可用宽度。作为显式入参而不是环境值传入，让它进入 `Equatable` 比较：
    /// 宽度只在旋转、分屏这类容器变化时才动，动了就该重排，稳定时不影响流式输出的短路。
    let contentWidth: CGFloat
    let showSessionID: Bool
    let selectSession: (@MainActor @Sendable (String?) -> Void)?
    let onReply: (@MainActor @Sendable (ChatMessage) -> Void)?

    init(message: ChatMessage, showThinking: Bool, showReplyFooter: Bool, contentWidth: CGFloat,
         showSessionID: Bool = false, selectSession: (@MainActor @Sendable (String?) -> Void)? = nil,
         onReply: (@MainActor @Sendable (ChatMessage) -> Void)? = nil) {
        self.message = message
        self.showThinking = showThinking
        self.showReplyFooter = showReplyFooter
        self.contentWidth = contentWidth
        self.showSessionID = showSessionID
        self.selectSession = selectSession
        self.onReply = onReply
    }

    nonisolated static func == (lhs: ChatBubble, rhs: ChatBubble) -> Bool {
        lhs.message == rhs.message && lhs.showThinking == rhs.showThinking
            && lhs.showReplyFooter == rhs.showReplyFooter && lhs.contentWidth == rhs.contentWidth
            && lhs.showSessionID == rhs.showSessionID && (lhs.selectSession == nil) == (rhs.selectSession == nil)
            && (lhs.onReply == nil) == (rhs.onReply == nil)
    }

    var body: some View {
        Group {
            switch message.kind {
            case .user:
                UserMessageBubble(message: message, contentWidth: contentWidth, showSessionID: showSessionID, selectSession: selectSession) { replyButton }
            case .assistant:
                AssistantMessageCard(
                    message: message,
                    showThinking: showThinking,
                    showReplyFooter: showReplyFooter,
                    showSessionID: showSessionID, selectSession: selectSession
                ) { replyButton }
            case .thought:
                ThoughtMessageCard(message: message)
            case .tool:
                ToolCallCard(message: message)
            case .system:
                centeredEvent
            }
        }
    }

    @ViewBuilder
    private var replyButton: some View {
        if let onReply, message.sourceSessionID != nil,
           message.isFinished, !message.isOptimistic, !message.isFailed,
           message.kind == .user || !message.content.isEmpty || !message.imagePaths.isEmpty {
            ChatMessageReplyButton(identifier: "chat-message-reply") { onReply(message) }
        }
    }

    private var centeredEvent: some View {
        HStack(spacing: 8) {
            Image(systemName: message.isFailed ? "exclamationmark.triangle.fill" : "info.circle.fill")
            Text(message.content.isEmpty ? "系统事件".localizedForApp : message.content)
                .textSelection(.enabled)
        }
        .font(.chat(.detail))
        .foregroundStyle(message.isFailed ? SophiaTheme.failed : SophiaTheme.secondaryText)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(SophiaTheme.elevated.opacity(0.8), in: Capsule())
        .frame(maxWidth: .infinity)
    }
}

struct ChatSessionIDLabel: View {
    let sessionID: String
    @State private var showsSessionID = false
    var selectSession: (@MainActor @Sendable (String?) -> Void)? = nil

    var body: some View {
        Button { showsSessionID = true } label: {
            Text(verbatim: "sid: \(sessionID.suffix(6))")
                .font(.chat(.compact))
                .monospacedDigit()
                .lineLimit(1)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityLabel(AppLanguage.localizedFormat("Session ID: %@", sessionID))
        .accessibilityIdentifier("chat-message-session-id")
        .popover(isPresented: $showsSessionID) {
            VStack(spacing: 8) {
                Text(AppLanguage.localizedFormat("Session ID: %@", sessionID))
                    .font(.chat(.detail))
                    .textSelection(.enabled)
                if let selectSession {
                    Button("查看此 Session") {
                        showsSessionID = false
                        selectSession(sessionID)
                    }
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("chat-view-message-session")
                }
            }
            .padding(16)
            .presentationCompactAdaptation(.popover)
        }
    }
}

struct UserMessageBubble<FooterActions: View>: View {
    let message: ChatMessage
    let contentWidth: CGFloat
    var showSessionID = false
    var selectSession: (@MainActor @Sendable (String?) -> Void)? = nil
    @ViewBuilder let footerActions: () -> FooterActions
    @State private var showsHandoffPrompt = false

    private var displayContent: String {
        if message.content == "[image]", !message.imagePaths.isEmpty { return "" }
        if message.content == "[file]", !message.fileAttachments.isEmpty { return "" }
        return message.content
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            if let reply = message.reply {
                Text(reply.quote.isEmpty ? "引用的消息".localizedForApp : reply.quote)
                    .font(.chat(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .lineLimit(1)
                    .padding(.leading, 6)
                    .overlay(alignment: .leading) { Rectangle().fill(SophiaTheme.accent.opacity(0.4)).frame(width: 2) }
            }
            VStack(alignment: .leading, spacing: 9) {
                ForEach(message.imagePaths, id: \.self) { path in
                    AuthenticatedMessageImage(path: path)
                }
                ForEach(message.fileAttachments, id: \.path) { attachment in
                    AuthenticatedFile(attachment: attachment)
                }
                if !displayContent.isEmpty {
                    if message.isShellOutput {
                        ShellMessageText(text: displayContent)
                            .padding(9)
                            .background(SophiaTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SophiaTheme.divider))
                    } else {
                        MarkdownMessageView(text: displayContent, tone: .user)
                    }
                }
            }
            .padding(.horizontal, message.isShellOutput ? 4 : 14)
            .padding(.vertical, message.isShellOutput ? 4 : 10)
            .background(SophiaTheme.accent, in: UnevenRoundedRectangle(
                topLeadingRadius: 17, bottomLeadingRadius: 17, bottomTrailingRadius: 5, topTrailingRadius: 17, style: .continuous
            ))
            .frame(maxWidth: SophiaChatMetrics.userBubbleMaxWidth(contentWidth: contentWidth), alignment: .trailing)

            WrappingHStack(spacing: 4, rowAlignment: .center) {
                if let timestamp = message.timestamp {
                    Text(chatTimeLabel(timestamp))
                        .font(.chat(.compact))
                        .monospacedDigit()
                }
                if showSessionID, let sessionID = message.sourceSessionID {
                    ChatSessionIDLabel(sessionID: sessionID, selectSession: selectSession)
                }
                WrappingHStack(spacing: 1, rowAlignment: .center) {
                    if !displayContent.isEmpty {
                        CopyIconButton(text: displayContent, appearance: .plain, hitTarget: 44)
                            .accessibilityIdentifier("chat-message-copy")
                    }
                    if message.handoffPrompt != nil {
                        Button { showsHandoffPrompt = true } label: {
                            Text("交接提示词".localizedForApp)
                                .font(.chat(.compact))
                                .padding(.horizontal, 6)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("handoff-prompt-button")
                    }
                    footerActions()
                }
            }
            .foregroundStyle(SophiaTheme.secondaryText)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .contain)
        .sophiaSheet(isPresented: $showsHandoffPrompt) {
            if let reference = message.handoffPrompt {
                HandoffPromptSheet(reference: reference)
                    .presentationDetents([.large])
                    .sophiaSheetStyle()
            }
        }
    }
}

private struct HandoffPromptSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var appModel: AppModel
    @State private var prompt: String?
    @State private var errorDetail: String?
    let reference: HandoffPromptReference

    var body: some View {
        NavigationStack {
            Group {
                if let prompt {
                    SelectableChatTextView(text: prompt)
                        .accessibilityIdentifier("handoff-prompt-content")
                } else if let errorDetail {
                    SelectableChatTextView(text: errorDetail)
                        .accessibilityIdentifier("handoff-prompt-error")
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("交接提示词".localizedForApp)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                .sharedBackgroundVisibility(.hidden)
                if let prompt {
                    ToolbarItem(placement: .topBarTrailing) {
                        CopyIconButton(text: prompt, appearance: .plain, hitTarget: 44)
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
        }
        .task {
            let revision = appModel.connectionRevision
            do {
                let response = try await appModel.apiClient().handoffPrompt(reference)
                guard !Task.isCancelled, revision == appModel.connectionRevision else { return }
                prompt = response.prompt
            } catch {
                guard !Task.isCancelled, revision == appModel.connectionRevision else { return }
                errorDetail = (error as? APIError)?.detail ?? error.localizedDescription
            }
        }
        .onChange(of: appModel.connectionRevision) { _, _ in dismiss() }
    }
}

private struct ChatMessageDuration: View {
    @Environment(\.chatServerClock) private var serverClock
    let startedAt: Int64?
    let endedAt: Int64?
    let live: Bool
    var keepsFullWidth = true

    var body: some View {
        if let startedAt, startedAt > 0 {
            if let endedAt, endedAt >= startedAt {
                label(endedAt - startedAt)
            } else if live {
                TimelineView(.periodic(from: .now, by: 0.25)) { _ in
                    let now = serverClock?.now() ?? Int64(Date().timeIntervalSince1970 * 1_000)
                    label(max(0, now - startedAt))
                }
            }
        }
    }

    private func label(_ milliseconds: Int64) -> some View {
        Text(ChatViewModel.formatDuration(milliseconds))
            .font(.chat(chatMessageTimeFontSize))
            .monospacedDigit()
            .foregroundStyle(SophiaTheme.secondaryText)
            .lineLimit(1)
            .fixedSize(horizontal: keepsFullWidth, vertical: true)
    }
}

extension EnvironmentValues {
    @Entry var chatServerClock: ChatServerClock? = nil
}

struct ChatReplyProvider: View {
    let identity: ChatReplyIdentity
    let aiProviders: [AIProviderSummary]
    var agent: JobAgentIdentity?
    var environment: ExecutionEnvironmentInfo?
    var thoughtLevels: [AIProviderOption] = []
    var labelWeight: UIFont.Weight = .semibold
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        HStack(spacing: 5) {
            if let agent {
                AgentAvatarView(name: agent.name, url: agent.avatarUrl, tint: SophiaTheme.agentTint(agent.id, color: agent.color), size: 22)
            } else {
                AIProviderIdentityIcon(iconUrl: identity.iconUrl)
                    .background {
                        if colorScheme == .dark, identity.iconUrl != nil {
                            RoundedRectangle(cornerRadius: 5)
                                .fill(SophiaTheme.secondaryText.opacity(0.66))
                        }
                    }
            }
            let catalog = identity.aiProviderReference == nil ? [] : aiProviders
            let configuration = [
                identity.aiProviderName ?? "未指定 AI 提供商".localizedForApp,
                AIProviderConfigurationDisplay.modelName(
                    identity.modelID, aiProviderReference: identity.aiProviderReference, aiProviders: catalog
                ),
                AIProviderConfigurationDisplay.thoughtLevelName(
                    identity.thoughtLevelID, aiProviderReference: identity.aiProviderReference, aiProviders: catalog,
                    preferredOptions: thoughtLevels
                )
            ].compactMap { $0 }.joined(separator: " · ")
            let environmentID = identity.environmentID ?? "local"
            let manus = identity.manusEnvironment ?? (identity.aiProviderReference == "manus" ? "" : nil)
            let name = manus.map { $0.isEmpty ? "未知环境".localizedForApp : $0 }
                ?? environment?.displayName ?? (environmentID == "local" ? "本机" : "未知环境").localizedForApp
            let symbol = manus.map { $0.contains(" • ") ? "desktopcomputer" : "cloud" }
                ?? ExecutionEnvironmentIcon.symbol(for: environmentID, environment: environment)
            let icon = Image(systemName: symbol)
            let agentName = agent?.name ?? ""
            let agentPrefix = agentName.isEmpty ? "" : "\(agentName) · "
            Text("\(agentPrefix)\(icon) \(name) · \(configuration)")
                .font(.chat(.detail, weight: labelWeight))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(verbatim: "\(agentPrefix)\(name) · \(configuration)"))
        }
        .foregroundStyle(SophiaTheme.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct AssistantMessageCard<FooterActions: View>: View {
    let message: ChatMessage
    let showThinking: Bool
    var showReplyFooter = true
    var showsFooterWithoutBody = false
    var showSessionID = false
    var selectSession: (@MainActor @Sendable (String?) -> Void)? = nil
    @ViewBuilder let footerActions: () -> FooterActions

    @Environment(\.locale) private var locale
    @State private var showsTextSelection = false

    private var hasBody: Bool { !message.content.isEmpty || !message.imagePaths.isEmpty }

    private var bodyStartedAt: Int64? {
        if let thoughtEnd = message.thinkingFinishedAt { return thoughtEnd }
        return message.thinkingContent?.isEmpty == false ? nil : message.timestamp
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if showThinking, let thought = message.thinkingContent, !thought.isEmpty {
                ThoughtPanel(
                    text: thought, isStreaming: false, startedAt: message.thinkingStartedAt ?? message.timestamp,
                    finishedAt: message.thinkingFinishedAt
                )
                .accessibilityIdentifier("chat-thought-\(message.id)")
            }
            if message.isShellOutput {
                if hasBody { shellReply }
            } else if hasBody {
                VStack(alignment: .leading, spacing: 6) {
                    images
                    if !message.content.isEmpty {
                        MarkdownMessageView(
                            text: message.content,
                            tone: .standard,
                            isStreaming: !message.isFinished,
                            previewImageLinks: true
                        )
                    }
                }
            }

            if showReplyFooter, let cost = message.roundUsage?.cost {
                let unit = cost.currency == "credits" ? "积分".localizedForApp : cost.currency
                let total = cost.amount.formatted(.number.locale(locale))
                let summary = cost.delta.map {
                    AppLanguage.localizedFormat("本轮 %@ · 任务累计 %@ %@", $0.formatted(.number.locale(locale)), total, unit)
                } ?? AppLanguage.localizedFormat("任务累计 %@ %@", total, unit)
                Text(summary)
                    .font(.chat(.compact))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .monospacedDigit()
                    .accessibilityIdentifier("chat-message-round-cost")
            }
            if showReplyFooter, hasBody || message.roundUsage != nil || showsFooterWithoutBody {
                replyFooter
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sophiaSheet(isPresented: $showsTextSelection) {
            AssistantTextSelectionSheet(text: message.content)
                .presentationDetents([.large])
                .sophiaSheetStyle()
        }
    }

    private var images: some View {
        ForEach(message.imagePaths, id: \.self) { path in
            AuthenticatedMessageImage(path: path)
        }
    }

    private var replyFooter: some View {
        VStack(alignment: .leading, spacing: 2) {
            replyMetrics
            WrappingHStack(spacing: 0, rowSpacing: 0, rowAlignment: .center) {
                if message.isFinished, !message.content.isEmpty {
                    Button {
                        showsTextSelection = true
                    } label: {
                        ChatFooterIcon(systemName: "text.cursor")
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("选择回复文本")
                    .accessibilityIdentifier("assistant-select-text")

                    CopyIconButton(
                        text: message.content, appearance: .plain,
                        hitTarget: SophiaChatMetrics.footerActionSize, minimumWidth: SophiaChatMetrics.footerActionMinimumWidth
                    )
                    .accessibilityIdentifier("chat-message-copy")
                }
                footerActions()
            }
        }
        .foregroundStyle(SophiaTheme.secondaryText)
    }

    private var replyMetrics: some View {
        WrappingHStack(spacing: 7, rowAlignment: .center) {
            if !message.isFinished {
                StreamingDot(color: SophiaTheme.accent)
            }
            ChatMessageDuration(
                startedAt: message.roundUsage?.startedAt ?? message.roundStartedAt ?? (hasBody ? bodyStartedAt : nil),
                endedAt: message.roundUsage?.finishedAt ?? (message.roundStartedAt == nil ? message.finishedAt : message.roundFinishedAt),
                live: !message.isFinished || (message.roundStartedAt != nil && message.roundFinishedAt == nil),
                keepsFullWidth: false
            )
            .layoutPriority(1)
            if let timestamp = message.timestamp {
                Text(chatTimeLabel(timestamp))
                    .font(.chat(chatMessageTimeFontSize))
                    .monospacedDigit()
                    .lineLimit(1)
                    .layoutPriority(1)
            }
            if let usage = message.roundUsage {
                let compactCount = AIProviderUsageFormat.compactTokenCount(usage.totalTokens)
                let count = usage.totalTokens.formatted(.number.locale(locale))
                let label = usage.finishedAt == nil ? "当前会话 %@ Token" : "本轮 %@ Token"
                Text(AppLanguage.localizedFormat("toks: %@", compactCount))
                    .font(.chat(.compact))
                    .monospacedDigit()
                    .lineLimit(1)
                    .layoutPriority(2)
                    .accessibilityLabel(AppLanguage.localizedFormat(label, count))
                    .accessibilityValue((usage.estimated ? "本地估算" : "厂商上报").localizedForApp)
                    .accessibilityIdentifier("chat-message-round-tokens")
            }
            if let usage = message.roundUsage, let speed = usage.tokensPerSecond {
                let estimated = usage.tokensPerSecondEstimated == true
                let amount = speed.formatted(.number.locale(locale))
                Text(verbatim: "\(amount) tok/s")
                    .font(.chat(.compact))
                    .monospacedDigit()
                    .lineLimit(1)
                    .layoutPriority(2)
                    .accessibilityValue((estimated ? "按流式输出估算的模型生成速度" : "模型生成速度").localizedForApp)
                    .accessibilityIdentifier("chat-message-tokens-per-second")
            }
            if showSessionID, let sessionID = message.sourceSessionID {
                ChatSessionIDLabel(sessionID: sessionID, selectSession: selectSession)
            }
        }
    }

    private var shellReply: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 5) {
                Text("💻").accessibilityHidden(true)
                Text("Shell").font(.chat(.detail, weight: .semibold))
            }
            .foregroundStyle(SophiaTheme.secondaryText)
            Divider().overlay(SophiaTheme.divider.opacity(0.7))
            images
            if !message.content.isEmpty {
                ShellMessageText(text: message.content)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(SophiaTheme.divider, lineWidth: 1))
        .shadow(color: Color.black.opacity(0.035), radius: 8, y: 2)
    }
}

private struct ShellMessageText: View {
    let text: String
    @ScaledMetric(relativeTo: .footnote) private var lineSpacing: CGFloat = 2.5

    var body: some View {
        Text(text)
            .font(.chat(.detail, design: .monospaced))
            .foregroundStyle(SophiaTheme.primaryText)
            .lineSpacing(lineSpacing)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct ChatFooterIcon: View {
    let systemName: String

    var body: some View {
        Image(systemName: systemName)
            .font(.chat(.detail, weight: .semibold))
            .frame(
                minWidth: SophiaChatMetrics.footerActionMinimumWidth,
                idealWidth: SophiaChatMetrics.footerActionSize, maxWidth: SophiaChatMetrics.footerActionSize
            )
            .frame(height: SophiaChatMetrics.footerActionSize)
            .contentShape(Rectangle())
    }
}

struct ChatMessageReplyButton: View {
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ChatFooterIcon(systemName: "arrowshape.turn.up.left")
        }
        .buttonStyle(.plain)
        .accessibilityLabel("回复")
        .accessibilityIdentifier(identifier)
    }
}

private struct AssistantTextSelectionSheet: View {
    @Environment(\.dismiss) private var dismiss
    let text: String

    var body: some View {
        NavigationStack {
            SelectableChatTextView(text: text)
                .background(SophiaTheme.canvas)
                .sophiaNavigationTitle("选择文本".localizedForApp)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("关闭") { dismiss() }
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
        }
    }
}

/// Assistant Markdown 会拆成标题、段落、列表和代码块分别渲染，SwiftUI 的选区无法跨越
/// 这些 `Text`。专用只读文本视图保留完整原文，让用户能跨块选择任意片段，同时继续使用
/// 系统的复制、查询和翻译菜单。
private struct SelectableChatTextView: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let textView = UITextView()
        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = true
        textView.alwaysBounceVertical = true
        textView.backgroundColor = .clear
        textView.adjustsFontForContentSizeCategory = true
        textView.font = SophiaTypeface.uiFont(.reading, scale: .chat)
        textView.textColor = UIColor(SophiaTheme.primaryText)
        textView.tintColor = UIColor(SophiaTheme.accent)
        textView.textContainerInset = UIEdgeInsets(top: 18, left: 16, bottom: 24, right: 16)
        textView.textContainer.lineFragmentPadding = 0
        textView.accessibilityIdentifier = "assistant-text-selection"
        return textView
    }

    func updateUIView(_ textView: UITextView, context: Context) {
        guard textView.text != text else { return }
        textView.text = text
    }
}

struct AIProviderIdentityIcon: View {
    @EnvironmentObject private var appModel: AppModel
    let iconUrl: String?
    @State private var loaded: (request: ChatImageLoader.IconRequest, image: UIImage?)?

    private var iconValue: String? {
        guard let value = iconUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }

    private var request: ChatImageLoader.IconRequest? {
        guard let value = iconValue,
              value.hasPrefix("http://") || value.hasPrefix("https://")
                || value.hasPrefix("data:image/") || value.hasPrefix("/api/v1/icon") else { return nil }
        return .init(path: value, namespace: appModel.authenticatedImageCacheNamespace, maxPixelSize: 20, kind: .aiProvider)
    }

    var body: some View {
        let request = request
        let image = request.flatMap { ChatImageLoader.shared.cachedIcon($0) }
            ?? (loaded?.request == request ? loaded?.image : nil)
        return Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else if request == nil, let icon = iconValue {
                Text(icon)
                    .font(.chat(.control))
            } else {
                Image(systemName: "sparkles")
                    .font(.chat(.detail, weight: .semibold))
            }
        }
        .frame(width: 20, height: 20)
        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        .accessibilityHidden(true)
        .task(id: appModel.phase == .connected ? request : nil) {
            guard appModel.phase == .connected, let request, request.namespace == appModel.authenticatedImageCacheNamespace,
                  let client = try? appModel.apiClient() else { return }
            let image = try? await ChatImageLoader.shared.icon(request) {
                try await client.fileData(path: request.path)
            }
            guard !Task.isCancelled, request.namespace == appModel.authenticatedImageCacheNamespace else { return }
            loaded = (request, image)
        }
    }
}

struct ThoughtMessageCard: View {
    let message: ChatMessage

    var body: some View {
        ThoughtPanel(
            text: message.content,
            isStreaming: !message.isFinished,
            startedAt: message.thinkingStartedAt ?? message.timestamp,
            finishedAt: message.thinkingFinishedAt ?? message.finishedAt
        )
        .accessibilityIdentifier("chat-thought-\(message.id)")
    }
}

private struct ThoughtPanel: View {
    let text: String
    let isStreaming: Bool
    let startedAt: Int64?
    let finishedAt: Int64?
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) { isExpanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "brain.head.profile")
                    Text(isStreaming ? "正在思考…".localizedForApp : "已思考".localizedForApp)
                    ChatMessageDuration(startedAt: startedAt, endedAt: finishedAt, live: isStreaming)
                    if isStreaming { StreamingDot(color: SophiaTheme.accent) }
                    ChatActivityChevron(isExpanded: isExpanded)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: chatCollapsibleHeaderMinHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(isExpanded ? "轻点收起思考内容" : "轻点展开思考内容")

            if isExpanded, !text.isEmpty {
                MarkdownMessageView(
                    text: isStreaming ? chatStreamingTail(text) : text,
                    tone: .thought,
                    isStreaming: isStreaming
                )
                .lineLimit(isStreaming ? 18 : nil)
                .chatActivityIndent()
            }
        }
        .font(.chat(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
    }
}

private struct ChatActivityChevron: View {
    let isExpanded: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .rotationEffect(.degrees(isExpanded ? 90 : 0))
            .font(.chat(.compact, weight: .semibold))
            .accessibilityHidden(true)
    }
}

private extension View {
    func chatActivityIndent() -> some View {
        padding(.leading, 12)
            .overlay(alignment: .leading) {
                Rectangle().fill(SophiaTheme.divider).frame(width: 1)
            }
            .padding(.leading, 8)
    }
}

private enum ChatToolKind: Hashable {
    case read, edit, search, webSearch, webFetch, command, other

    static let names: [String: Self] = [
        "read": .read, "readfile": .read, "fileread": .read,
        "edit": .edit, "editfile": .edit, "write": .edit, "writefile": .edit, "applypatch": .edit,
        "grep": .search, "glob": .search, "search": .search, "searchfiles": .search,
        "websearch": .webSearch, "searchweb": .webSearch,
        "webfetch": .webFetch, "readurlcontent": .webFetch, "browsernavigate": .webFetch,
        "bash": .command, "terminal": .command, "execcommand": .command, "runcommand": .command,
        "shell": .command, "runterminalcmd": .command,
    ]

    var icon: String {
        switch self {
        case .read: "eye"
        case .edit: "pencil"
        case .search: "magnifyingglass"
        case .webSearch, .webFetch: "globe"
        case .command: "terminal"
        case .other: "wrench"
        }
    }

    var verb: String {
        switch self {
        case .read: "读取".localizedForApp
        case .edit: "编辑".localizedForApp
        case .search: "搜索".localizedForApp
        case .webSearch: "搜索网页".localizedForApp
        case .webFetch: "访问网页".localizedForApp
        case .command: "执行命令".localizedForApp
        case .other: "工具调用".localizedForApp
        }
    }

    var targetKeys: [String] {
        switch self {
        case .read: ["file_path", "filePath", "path", "filename", "file"]
        case .edit: ["file_path", "filePath", "path", "target_file", "filename", "file"]
        case .search: ["pattern", "query", "regex", "path"]
        case .webSearch: ["query", "search_query", "q"]
        case .webFetch: ["url"]
        case .command: ["cmd", "command", "script"]
        case .other: ["title", "description", "query", "path", "url"]
        }
    }

    func summary(count: Int) -> String {
        let key: String
        switch self {
        case .read: key = "读取文件 %lld 次"
        case .edit: key = "编辑文件 %lld 次"
        case .search: key = "搜索 %lld 次"
        case .webSearch: key = "搜索网页 %lld 次"
        case .webFetch: key = "访问网页 %lld 次"
        case .command: key = "执行命令 %lld 次"
        case .other: key = "调用工具 %lld 次"
        }
        return AppLanguage.localizedFormat(key, Int64(count))
    }
}

private struct ChatToolActivity {
    let message: ChatMessage
    let name: String
    let kind: ChatToolKind

    init(_ message: ChatMessage) {
        self.message = message
        let rawName = message.toolName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        name = rawName == "undefined" || rawName == "null" ? "" : rawName
        let normalized = name.components(separatedBy: "__").last?.lowercased() ?? ""
        kind = ChatToolKind.names[normalized.filter { $0.isASCII && $0.isLetter }] ?? .other
    }

    var status: ChatMessage.ToolStatus {
        message.displayToolStatus
    }

    var target: String {
        guard let text = message.toolArguments, let input = Self.object(text) else { return "" }
        for key in kind.targetKeys {
            guard let value = input[key] as? String else { continue }
            let words = value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            if words.isEmpty { continue }
            if kind == .read || kind == .edit {
                return String((words.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last ?? Substring(words)).prefix(240))
            }
            return String(words.prefix(240))
        }
        return ""
    }

    var exitCode: Int? {
        struct Result: Decodable {
            let exitCode: Int?
            let exit_code: Int?
        }
        let text = message.content
        guard text.utf8.prefix(8_193).count <= 8_192, text.last(where: { !$0.isWhitespace }) == "}",
              let result = try? JSONDecoder().decode(Result.self, from: Data(text.utf8)) else { return nil }
        return result.exitCode ?? result.exit_code
    }

    private static func object(_ text: String) -> [String: Any]? {
        guard text.utf8.prefix(8_193).count <= 8_192, text.last(where: { !$0.isWhitespace }) == "}" else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
    }
}

private extension ChatMessage {
    var displayToolStatus: ToolStatus {
        toolStatus ?? (isFinished ? (isFailed ? .error : .success) : .processing)
    }
}

struct ChatReplyProcess {
    enum Phase {
        case thinking, tool, replying, waiting

        var title: String {
            switch self {
            case .thinking: "深度思考中".localizedForApp
            case .tool: "工具调用中".localizedForApp
            case .replying: "回复中".localizedForApp
            case .waiting: "等待模型输出".localizedForApp
            }
        }
    }

    var messageIDs: [String] = []
    var thoughts = 0
    var tools = 0
    var failures = 0
    var incomplete = 0
    var phase: Phase?
    var startedAt: Int64?
    var finishedAt: Int64?

    var title: String {
        phase?.title ?? "执行已结束".localizedForApp
    }
}

enum ChatTimelineRow: Identifiable {
    case message(ChatMessage, showThinking: Bool, showReplyFooter: Bool = true)
    case handoff(messageID: String, sessions: (from: String, to: String)?, providers: AIProviderHandoff?)
    case provider(messageID: String, identity: ChatReplyIdentity?)
    case tools([ChatMessage])
    case process(ChatReplyProcess, expanded: Bool)

    var id: String {
        switch self {
        case .message(let message, _, _): message.id
        case .handoff(let messageID, _, _): "handoff:\(messageID)"
        case .provider(let messageID, _): "provider:\(messageID)"
        case .tools(let tools): tools[0].id
        case .process(let process, _): "process:\(process.messageIDs[0])"
        }
    }

    var isExecutionActivity: Bool {
        switch self {
        case .process, .tools:
            true
        case .message(let message, let showThinking, _):
            message.kind == .thought || (message.kind == .assistant && showThinking
                && message.thinkingContent?.isEmpty == false && message.content.isEmpty && message.imagePaths.isEmpty)
        case .provider, .handoff:
            false
        }
    }

    func contains(messageID: String) -> Bool {
        switch self {
        case .message(let message, _, _): message.id == messageID
        case .provider, .handoff: false
        case .tools(let tools): tools.contains { $0.id == messageID }
        case .process(let process, let expanded): !expanded && process.messageIDs.contains(messageID)
        }
    }

    static func startOfTurn(_ messages: [ChatMessage], at index: Int, lowerBound: Int) -> Int {
        guard messages.indices.contains(index) else { return index }
        var start = index
        let sessionID = messages[start].sourceSessionID
        while start > lowerBound, messages[start].kind != .user {
            let earlier = messages[start - 1]
            if earlier.kind != .system, earlier.sourceSessionID != sessionID { break }
            start -= 1
        }
        return start
    }

    static func project(
        _ messages: [ChatMessage],
        openProcesses: Set<String>,
        hasUnloadedEarlier: Bool,
        isRunning: Bool,
        activeRoundStartedAt: Int64?,
        previousSessionID: String? = nil
    ) -> (rows: [Self], phase: ChatReplyProcess.Phase?, hasLiveProcess: Bool, lastSessionID: String?) {
        var rows: [Self] = []
        var turn: [ChatMessage] = []
        var turnSessionID: String?
        var lastSessionID = previousSessionID
        var mayStartMidTurn = hasUnloadedEarlier
        for message in messages {
            let changesSession = message.kind != .system && turnSessionID != message.sourceSessionID
            let isConfirmed = !message.isOptimistic || message.sessionOrder != nil
            let confirmedSessionID = message.kind != .system && !message.isRoundHeadPinned && isConfirmed
                ? message.sourceSessionID : nil
            let sessions: (from: String, to: String)? = if let from = lastSessionID, let to = confirmedSessionID,
                                                          !to.isEmpty, from != to {
                (from, to)
            } else {
                nil
            }
            if message.kind == .user || changesSession || sessions != nil {
                _ = appendTurn(turn, to: &rows, openProcesses: openProcesses, mayStartMidTurn: mayStartMidTurn)
                if !message.isRoundHeadPinned, message.kind == .user || !turn.isEmpty { mayStartMidTurn = false }
                turn = []
            }
            if sessions != nil || message.providerHandoff != nil {
                rows.append(.handoff(messageID: message.id, sessions: sessions, providers: message.providerHandoff))
            }
            if let to = confirmedSessionID, !to.isEmpty {
                lastSessionID = to
            }
            if message.kind == .user {
                rows.append(.message(message, showThinking: false))
            } else {
                turn.append(message)
            }
            if message.kind != .system {
                turnSessionID = message.sourceSessionID
            }
        }
        let process = appendTurn(
            turn, to: &rows, openProcesses: openProcesses,
            mayStartMidTurn: mayStartMidTurn, isRunning: isRunning, activeRoundStartedAt: activeRoundStartedAt
        )
        return (rows, process.phase, process.phase != nil && !process.messageIDs.isEmpty, lastSessionID)
    }

    private static func appendTurn(
        _ turn: [ChatMessage],
        to rows: inout [Self],
        openProcesses: Set<String>,
        mayStartMidTurn: Bool,
        isRunning: Bool = false,
        activeRoundStartedAt: Int64? = nil
    ) -> ChatReplyProcess {
        var process = ChatReplyProcess()
        var firstReply: ChatMessage?
        var lastReplyID: String?
        var summary: ChatMessage?
        var replyIdentity: ChatReplyIdentity?
        var firstReplyHasStart = false
        var lastActivityHasEnd = false
        var startedAt = Int64.max
        var finishedAt: Int64 = 0
        for message in turn {
            if message.roundUsage != nil, message.content.isEmpty, message.imagePaths.isEmpty {
                summary = message
                continue
            }
            let activityStart: Int64?
            let activityEnd: Int64?
            switch message.kind {
            case .tool:
                process.messageIDs.append(message.id)
                process.tools += 1
                switch message.displayToolStatus {
                case .processing: process.phase = .tool
                case .error: process.failures += 1
                case .placeholder: process.incomplete += 1
                case .success: break
                }
                activityStart = message.toolStartedAt
                activityEnd = message.finishedAt
            case .thought:
                process.messageIDs.append(message.id)
                process.thoughts += 1
                if !message.isFinished { process.phase = .thinking }
                activityStart = message.thinkingStartedAt ?? message.timestamp
                activityEnd = message.finishedAt ?? message.thinkingFinishedAt
            case .assistant:
                guard !message.isShellOutput else { continue }
                let hasBody = message.content.contains { !$0.isWhitespace } || !message.imagePaths.isEmpty
                if hasBody { lastReplyID = message.id }
                let hasThought = message.thinkingContent?.isEmpty == false
                if hasThought {
                    process.messageIDs.append(message.id)
                    process.thoughts += 1
                }
                if !message.isFinished { process.phase = .replying }
                guard hasBody || hasThought || !message.isFinished else { continue }
                activityStart = message.timestamp ?? message.thinkingStartedAt
                activityEnd = message.finishedAt ?? (hasBody ? nil : message.thinkingFinishedAt)
            case .user, .system:
                continue
            }

            if firstReply == nil {
                firstReply = message
                firstReplyHasStart = (activityStart ?? 0) > 0
            }
            replyIdentity = replyIdentity ?? message.replyIdentity
            if let activityStart, activityStart > 0 {
                startedAt = min(startedAt, activityStart)
            }
            lastActivityHasEnd = (activityEnd ?? 0) > 0
            if let activityEnd {
                finishedAt = max(finishedAt, activityEnd)
            }
        }

        let belongsToActiveRound = startedAt != .max && activeRoundStartedAt.map { startedAt >= $0 } == true
        let live = isRunning && (process.phase != nil || belongsToActiveRound)
        process.phase = live ? process.phase ?? .waiting : nil

        // A single span counts overlapping tools once. Wait for the round
        // head before showing a total for a partially loaded conversation.
        if !mayStartMidTurn, firstReplyHasStart, live || (lastActivityHasEnd && finishedAt >= startedAt) {
            process.startedAt = startedAt
            process.finishedAt = live ? nil : finishedAt
        }
        let firstActivity = process.messageIDs.first
        let expanded = process.messageIDs.contains(where: openProcesses.contains)
        var tools: [ChatMessage] = []
        for var message in turn {
            if message.id == summary?.id { continue }
            if message.id == firstReply?.id {
                rows.append(.provider(messageID: message.id, identity: replyIdentity))
            }
            if message.id == firstActivity { rows.append(.process(process, expanded: expanded)) }
            if message.kind == .tool {
                if expanded { tools.append(message) }
                continue
            }
            if message.kind == .thought && !expanded { continue }
            let isLastReply = message.id == lastReplyID
            if isLastReply {
                message.roundUsage = summary?.roundUsage ?? message.roundUsage
                message.roundStartedAt = live ? activeRoundStartedAt ?? process.startedAt : process.startedAt
                message.roundFinishedAt = process.finishedAt
            }
            if message.kind == .assistant, message.content.isEmpty, message.imagePaths.isEmpty,
               message.roundUsage == nil, !expanded || message.thinkingContent?.isEmpty != false { continue }
            if !tools.isEmpty {
                rows.append(.tools(tools))
                tools = []
            }
            let showReplyFooter = lastReplyID == nil || isLastReply || message.isShellOutput
            rows.append(.message(message, showThinking: expanded, showReplyFooter: showReplyFooter))
        }
        if !tools.isEmpty { rows.append(.tools(tools)) }
        if let summary, lastReplyID == nil, firstActivity != nil || (isRunning && !summary.isFinished) {
            rows.append(.message(summary, showThinking: false))
        }
        return process
    }
}

struct ReplyProcessDisclosure: View {
    let process: ChatReplyProcess
    let expanded: Bool
    let contentWidth: CGFloat
    let onToggle: () -> Void

    private var counts: [String] {
        var parts: [String] = []
        if process.thoughts > 0 {
            parts.append(AppLanguage.localizedFormat("思考 %lld 段", Int64(process.thoughts)))
        }
        if process.tools > 0 {
            parts.append(AppLanguage.localizedFormat("工具调用 %lld 次", Int64(process.tools)))
        }
        if process.failures > 0 {
            parts.append(AppLanguage.localizedFormat("%lld 次失败", Int64(process.failures)))
        }
        if process.incomplete > 0 {
            parts.append(AppLanguage.localizedFormat("%lld 次未完成", Int64(process.incomplete)))
        }
        return parts
    }

    var body: some View {
        let active = process.phase != nil
        let counts = counts

        Button(action: onToggle) {
            HStack(spacing: 10) {
                Group {
                    if active {
                        RunningBreathDot(color: SophiaTheme.accentDeep)
                    } else {
                        Image(systemName: "wrench").accessibilityHidden(true)
                    }
                }
                .frame(minWidth: 12)

                WrappingHStack(spacing: 10, rowSpacing: 4, rowAlignment: .center) {
                    Text(process.title)
                        .font(.chat(.control, weight: .semibold))
                        .foregroundStyle(active ? SophiaTheme.accentDeep : SophiaTheme.primaryText)
                        .fixedSize(horizontal: false, vertical: true)

                    if let startedAt = process.startedAt {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text("总耗时".localizedForApp)
                            ChatMessageDuration(startedAt: startedAt, endedAt: process.finishedAt, live: process.finishedAt == nil)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityElement(children: .combine)
                    }
                    if !counts.isEmpty {
                        WrappingHStack(spacing: 10, rowSpacing: 4, rowAlignment: .center) {
                            ForEach(counts, id: \.self) { count in
                                Text(count).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                ChatActivityChevron(isExpanded: expanded)
            }
            .font(.chat(.control))
            .foregroundStyle(SophiaTheme.secondaryText)
            .padding(.vertical, 8)
            .frame(minWidth: min(192, contentWidth), minHeight: chatCollapsibleHeaderMinHeight, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityHint(expanded ? "收起思考内容和工具调用".localizedForApp : "展开思考内容和工具调用".localizedForApp)
        .accessibilityIdentifier("chat-reply-process-\(process.messageIDs[0])")
    }
}

struct ToolActivityGroup: View {
    let messages: [ChatMessage]
    @Binding var openGroups: Set<String>
    @Binding var openCalls: Set<String>

    private var isExpanded: Bool { messages.contains { openGroups.contains($0.id) } }

    var body: some View {
        if messages.count == 1, let message = messages.first {
            toolRow(message)
        } else if let first = messages.first {
            VStack(alignment: .leading, spacing: 0) {
                summaryButton(id: first.id)
                if isExpanded {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(messages) { message in toolRow(message) }
                    }
                    .chatActivityIndent()
                }
            }
        }
    }

    private func summaryButton(id: String) -> some View {
        let activity = messages.map(ChatToolActivity.init)
        let running = activity.last { $0.status == .processing }
        let failed = activity.count(where: { $0.status == .error })
        let incomplete = activity.count(where: { $0.status == .placeholder })
        let summary = summary(for: activity, running: running)

        return Button {
            withAnimation(.easeInOut(duration: 0.18)) {
                if isExpanded {
                    openGroups.subtract(messages.map(\.id))
                } else {
                    openGroups.insert(id)
                }
            }
        } label: {
            HStack(spacing: 6) {
                if running != nil {
                    ProgressView().controlSize(.mini).tint(SophiaTheme.secondaryText)
                } else {
                    Image(systemName: "wrench")
                }
                Text(summary).lineLimit(1)
                if failed > 0 {
                    Text(AppLanguage.localizedFormat("%lld 次失败", Int64(failed)))
                }
                if incomplete > 0 {
                    Text(AppLanguage.localizedFormat("%lld 次未完成", Int64(incomplete)))
                }
                if running == nil && failed == 0 && incomplete == 0 {
                    Image(systemName: "checkmark").accessibilityHidden(true)
                }
                ChatActivityChevron(isExpanded: isExpanded)
                Spacer(minLength: 0)
            }
            .font(.chat(.control))
            .foregroundStyle(SophiaTheme.secondaryText)
            .frame(minHeight: chatCollapsibleHeaderMinHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-tool-group-\(id)")
    }

    private func summary(for activity: [ChatToolActivity], running: ChatToolActivity?) -> String {
        if let running {
            let name = running.name.isEmpty ? running.kind.verb : running.name
            return AppLanguage.localizedFormat("正在运行 %@ %@", name, running.target)
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        var kinds: [ChatToolKind] = []
        var counts: [ChatToolKind: Int] = [:]
        for call in activity where call.status == .success {
            if counts[call.kind] == nil { kinds.append(call.kind) }
            counts[call.kind, default: 0] += 1
        }
        return kinds.isEmpty
            ? ChatToolKind.other.summary(count: messages.count)
            : kinds.map { $0.summary(count: counts[$0, default: 0]) }.joined(separator: " · ")
    }

    private func toolRow(_ message: ChatMessage) -> some View {
        ToolCallCard(message: message, disclosure: Binding(
            get: { openCalls.contains(message.id) },
            set: { open in
                if open {
                    openCalls.insert(message.id)
                    if messages.count == 1 { openGroups.insert(message.id) }
                } else {
                    openCalls.remove(message.id)
                    if messages.count == 1 { openGroups.remove(message.id) }
                }
            }
        ))
        .accessibilityIdentifier("chat-message-\(message.id)")
    }
}

struct ToolCallCard: View {
    let message: ChatMessage
    var disclosure: Binding<Bool>?
    @State private var localExpanded = false

    var body: some View {
        let activity = ChatToolActivity(message)
        let status = activity.status
        let hasDetails = status == .processing || !message.content.isEmpty
            || message.toolArguments?.isEmpty == false || message.placeholderReason?.isEmpty == false
            || !message.imagePaths.isEmpty
        let isExpanded = hasDetails && (disclosure?.wrappedValue ?? localExpanded)
        let name = activity.kind == .other && !activity.name.isEmpty ? activity.name : activity.kind.verb
        let target = activity.target

        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    if let disclosure { disclosure.wrappedValue.toggle() }
                    else { localExpanded.toggle() }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: activity.kind.icon)
                    Text(name).lineLimit(1)
                    if !target.isEmpty {
                        Text(target).lineLimit(1).foregroundStyle(SophiaTheme.primaryText)
                    }
                    ChatMessageDuration(
                        startedAt: message.toolStartedAt,
                        endedAt: message.finishedAt,
                        live: status == .processing
                    )
                    if let exitCode = activity.exitCode {
                        Text(AppLanguage.localizedFormat("退出码 %lld", Int64(exitCode)))
                            .font(.chat(.compact))
                            .fixedSize()
                    }
                    statusIcon(status)
                    if hasDetails { ChatActivityChevron(isExpanded: isExpanded) }
                    Spacer(minLength: 0)
                }
                .font(.chat(.control))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(minHeight: chatCollapsibleHeaderMinHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!hasDetails)
            .accessibilityLabel([name, target, statusLabel(status)].filter { !$0.isEmpty }.joined(separator: "，"))
            .accessibilityHint(isExpanded ? "轻点收起详情" : "轻点展开参数和结果")
            .accessibilityIdentifier("chat-tool-\(message.id)")

            if isExpanded {
                details(status: status).chatActivityIndent()
            }
        }
    }

    private func details(status: ChatMessage.ToolStatus) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if status == .placeholder, let reason = message.placeholderReason, !reason.isEmpty {
                Text(AppLanguage.localizedFormat("未完成：%@", reason))
                    .font(.chat(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .textSelection(.enabled)
            }
            if let arguments = message.toolArguments, !arguments.isEmpty {
                ToolPayloadSection(title: "参数".localizedForApp, text: arguments, isStreaming: status == .processing)
            }
            if !message.content.isEmpty {
                ToolPayloadSection(title: "结果".localizedForApp, text: message.content, isStreaming: status == .processing)
            } else if status == .processing {
                Text("工具正在执行，结果会实时显示在这里…".localizedForApp)
                    .font(.chat(.detail))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            ForEach(message.imagePaths, id: \.self) { path in
                AuthenticatedMessageImage(path: path)
            }
        }
        .padding(.bottom, 6)
    }

    @ViewBuilder private func statusIcon(_ status: ChatMessage.ToolStatus) -> some View {
        switch status {
        case .processing:
            ProgressView().controlSize(.mini).tint(SophiaTheme.secondaryText)
        case .success:
            Image(systemName: "checkmark")
        case .error:
            Image(systemName: "xmark")
        case .placeholder:
            Image(systemName: "minus")
        }
    }

    private func statusLabel(_ status: ChatMessage.ToolStatus) -> String {
        switch status {
        case .processing: "运行中".localizedForApp
        case .success: "已完成".localizedForApp
        case .error: "执行失败".localizedForApp
        case .placeholder: "未完成".localizedForApp
        }
    }
}

struct ToolPayloadSection: View {
    let title: String
    let text: String
    var isStreaming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 7) {
                Text(title)
                    .font(.chat(.compact, weight: .bold, design: .monospaced))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .tracking(0.5)
                Spacer()
                CopyIconButton(text: text)
            }
            // 流式阶段禁止 JSON/Markdown 全量解析；完成后再走缓存并只计算一次。
            if isStreaming {
                MarkdownMessageView(
                    text: chatStreamingTail(text),
                    tone: .tool,
                    isStreaming: true
                )
                    .lineLimit(18)
                    .padding(12)
                    .background(SophiaTheme.canvas, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(SophiaTheme.divider.opacity(0.8)))
            } else if let formatted = ChatTextCache.prettyPrintedJSON(from: text) {
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(formatted)
                        .font(.chat(.detail, design: .monospaced))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(12)
                .background(SophiaTheme.canvas, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(SophiaTheme.divider.opacity(0.8)))
            } else {
                MarkdownMessageView(text: text, tone: .tool)
                    .padding(12)
                    .background(SophiaTheme.canvas, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(SophiaTheme.divider.opacity(0.8)))
            }
        }
    }
}

struct CopyIconButton: View {
    enum Appearance {
        case plain
        case filled
    }

    let text: String
    var appearance: Appearance = .filled
    var hitTarget: CGFloat = 26
    var minimumWidth: CGFloat? = nil
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
            Task {
                try? await Task.sleep(for: .seconds(1.2))
                copied = false
            }
        } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                .font(.chat(.detail, weight: .semibold))
                .foregroundStyle(copied ? SophiaTheme.accent : SophiaTheme.secondaryText)
                .frame(minWidth: minimumWidth ?? hitTarget, idealWidth: hitTarget, maxWidth: hitTarget)
                .frame(height: hitTarget)
                .contentShape(Rectangle())
                .background {
                    if appearance == .filled {
                        RoundedRectangle(cornerRadius: 6)
                            .fill(SophiaTheme.elevated.opacity(0.75))
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "已复制" : "复制内容")
    }
}

struct StreamingDot: View {
    let color: Color
    @State private var active = false

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 6, height: 6)
            .scaleEffect(active ? 1.35 : 0.8)
            .opacity(active ? 0.45 : 1)
            .animation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true), value: active)
            .onAppear { active = true }
            .accessibilityHidden(true)
    }
}

/// 复用同一个 formatter：`Date.formatted(date:time:)` 每次调用都要走一遍格式解析，
/// 而这个标签会出现在每条消息上。`DateFormatter` 非 Sendable，靠 `@MainActor` 隔离
/// —— 三处调用点都在视图 body 里。
@MainActor
private let chatTimeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = .autoupdatingCurrent
    formatter.timeStyle = .short
    formatter.dateStyle = .none
    return formatter
}()

@MainActor
func chatTimeLabel(_ timestamp: Int64) -> String {
    chatTimeFormatter.string(from: timestamp.sophiaDate)
}

func prettyPrintedJSON(_ text: String) -> String? {
    guard let data = text.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data),
          JSONSerialization.isValidJSONObject(object),
          let formatted = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]) else {
        return nil
    }
    return String(data: formatted, encoding: .utf8)
}

struct OutboxBubble: View {
    let item: LocalOutboxItem
    let contentWidth: CGFloat

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            HStack(spacing: 7) {
                Text("YOU")
                Text(item.statusTitle)
            }
            .font(.chat(.compact, weight: .bold, design: .monospaced))
            .foregroundStyle(SophiaTheme.onAccent)

            MarkdownMessageView(text: item.displayText, tone: .user)

            ForEach(Array(item.attachments.enumerated()), id: \.offset) { _, attachment in
                ChatAttachmentPreview(upload: attachment)
            }

            if let detail = item.failureDetail {
                Text(detail)
                    .font(.chat(.detail, design: .monospaced))
                    .foregroundStyle(SophiaTheme.failed)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(14)
        .frame(maxWidth: SophiaChatMetrics.userBubbleMaxWidth(contentWidth: contentWidth), alignment: .leading)
        .background(SophiaTheme.accent, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(item.isFailed ? SophiaTheme.failed.opacity(0.6) : SophiaTheme.onAccent.opacity(0.16), lineWidth: 1))
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct OutboxRow: View {
    let item: LocalOutboxItem
    let providerName: String?
    let retryDisabled: Bool
    let onCancel: () -> Void
    let onRetry: () -> Void
    let onRestore: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(item.summaryLine)
                    .font(.chat(.detail, weight: .semibold))
                    .foregroundStyle(item.isFailed ? SophiaTheme.failed : SophiaTheme.primaryText)
                    .lineLimit(1)
                if let providerName {
                    Text(providerName)
                        .font(.chat(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                }
                Spacer()
                Text(item.statusTitle)
                    .font(.chat(.compact, weight: .bold, design: .monospaced))
                    .foregroundStyle(item.isFailed ? SophiaTheme.failed : SophiaTheme.secondaryText)
            }

            if let detail = item.failureDetail {
                Text(detail)
                    .font(.chat(.compact, design: .monospaced))
                    .foregroundStyle(SophiaTheme.failed)
                    .lineLimit(3)
            }

            HStack {
                if item.isCancelable {
                    Button("取消待发送", action: onCancel)
                        .foregroundStyle(SophiaTheme.failed)
                }
                if item.isFailed {
                    Button("恢复到输入框", action: onRestore)
                    Button("重试发送", action: onRetry)
                        .disabled(retryDisabled)
                }
                Spacer()
            }
            .font(.chat(.detail))
        }
        .padding(12)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(item.isFailed ? SophiaTheme.failed.opacity(0.4) : SophiaTheme.divider, lineWidth: 1))
    }
}

struct ServerQueuePanel<Header: View, Rows: View>: View {
    @ViewBuilder let header: () -> Header
    @ViewBuilder let rows: () -> Rows

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        VStack(spacing: 0) {
            header()
            ScrollView {
                VStack(spacing: 0, content: rows)
            }
            .frame(maxHeight: 156)
            .fixedSize(horizontal: false, vertical: true)
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(SophiaTheme.surface, in: shape)
        .overlay { shape.strokeBorder(SophiaTheme.divider, lineWidth: 1).allowsHitTesting(false) }
    }
}

struct ServerQueueRow: View {
    let index: Int
    let item: QueuedJobMessage
    let aiProviders: [AIProviderSummary]
    var showsConfiguration = true
    var statusLabel: String? = nil
    let showsDivider: Bool
    let deleting: Bool
    var allowsDelete = true
    var deleteIdentifier: String? = nil
    let onShowError: () -> Void
    let onDelete: () -> Void

    private var details: String {
        var labels: [String] = []
        if showsConfiguration {
            let provider = item.aiProviderId ?? item.aiProviderType
            if let provider {
                labels.append(aiProviders.first { $0.aiProviderId == provider || $0.type == provider }?.displayName ?? provider)
            }
            labels.append(AIProviderConfigurationDisplay.modelName(item.modelId, aiProviderReference: provider, aiProviders: aiProviders)
                          ?? "默认模型".localizedForApp)
            labels.append(AIProviderConfigurationDisplay.thoughtLevelName(item.acpThoughtLevel, aiProviderReference: provider, aiProviders: aiProviders)
                          ?? "默认思考等级".localizedForApp)
        }
        if let statusLabel { labels.append(statusLabel) }
        return labels.joined(separator: " · ")
    }

    var body: some View {
        let message = ChatComposerReferences(item.summaryLine).display.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let details = details
        HStack(spacing: 9) {
            Text("\(index)")
                .font(.chat(.compact, design: .monospaced))
                .foregroundStyle(SophiaTheme.secondaryText)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                ServerQueueMessagePreview(text: message)
                    .foregroundStyle(item.state == "blocked" ? SophiaTheme.failed : SophiaTheme.primaryText)
                if !details.isEmpty {
                    Text(verbatim: details)
                        .font(.chat(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .lineLimit(1)
                        .layoutPriority(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !item.imagePaths.isEmpty {
                Image(systemName: "photo")
                    .font(.chat(.compact))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            if !item.fileAttachments.isEmpty {
                Image(systemName: "paperclip")
                    .font(.chat(.compact))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            if item.error?.isEmpty == false {
                Button(action: onShowError) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("查看排队错误")
            }
            Button(role: .destructive, action: onDelete) {
                Group {
                    if deleting { ProgressView() }
                    else { Image(systemName: "xmark").font(.chat(.compact, weight: .bold)) }
                }.frame(width: 30, height: 30)
            }
            .buttonStyle(.plain)
            .disabled(deleting || !allowsDelete)
            .accessibilityLabel("删除排队消息")
            .accessibilityIdentifier(deleteIdentifier ?? "chat-queue-delete-\(item.id)")
        }
        .padding(.leading, 12)
        .padding(.trailing, 8)
        .padding(.vertical, 7)
        .overlay(alignment: .bottom) {
            if showsDivider { Divider().overlay(SophiaTheme.divider) }
        }
        .accessibilityHint(item.error ?? "等待发送")
    }
}

private struct ServerQueueMessagePreview: View {
    let text: String
    private let dots = "...."

    var body: some View {
        let line = Text(verbatim: text)
        let attributes: [NSAttributedString.Key: Any] = [.font: SophiaTypeface.uiFont(.detail, scale: .chat)]
        let prefix = text.prefix(4)
        let minimumPreview = prefix.endIndex == text.endIndex ? text : String(prefix) + dots
        let minimumWidth = ceil((minimumPreview as NSString).size(withAttributes: attributes).width)
        ViewThatFits(in: .horizontal) {
            line.fixedSize(horizontal: true, vertical: false)
            line.hidden().overlay {
                GeometryReader { geometry in
                    Text(verbatim: shortened(to: geometry.size.width, attributes: attributes))
                        .fixedSize(horizontal: true, vertical: false)
                }
                .clipped()
            }
        }
        .font(.chat(.detail))
        .lineLimit(1)
        .frame(minWidth: minimumWidth, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: text))
    }

    private func shortened(to width: CGFloat, attributes: [NSAttributedString.Key: Any]) -> String {
        let available = floor(width) - ceil((dots as NSString).size(withAttributes: attributes).width)
        guard available > 0 else { return dots }
        let typesetter = CTTypesetterCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
        let count = CTTypesetterSuggestClusterBreak(typesetter, 0, available)
        return (text as NSString).substring(to: count).trimmingCharacters(in: .whitespaces) + dots
    }
}

struct AuthenticatedFile: View {
    @EnvironmentObject private var appModel: AppModel
    let attachment: FileAttachment
    @State private var downloading = false
    @State private var previewDocument: PreviewDocument?

    private struct PreviewDocument: Identifiable {
        let id = UUID()
        let url: URL
    }

    private var fileExtension: String {
        (attachment.name as NSString).pathExtension
    }

    private var fileIcon: (symbol: String, color: Color) {
        let type = UTType(filenameExtension: fileExtension) ?? attachment.mimeType.flatMap { UTType(mimeType: $0) }
        if type?.conforms(to: .image) == true { return ("photo", SophiaTheme.chartRose) }
        if type?.conforms(to: .spreadsheet) == true || type?.conforms(to: .json) == true {
            return ("tablecells", SophiaTheme.chartCyan)
        }
        if type?.conforms(to: .sourceCode) == true { return ("chevron.left.forwardslash.chevron.right", SophiaTheme.chartBlue) }
        if type?.conforms(to: .text) == true || type?.conforms(to: .pdf) == true {
            return ("doc.text", SophiaTheme.chartViolet)
        }
        return ("doc", SophiaTheme.secondaryText)
    }

    var body: some View {
        let icon = fileIcon
        Button { Task { await openFile() } } label: {
            HStack(spacing: 10) {
                Image(systemName: icon.symbol)
                    .font(.chat(.control, weight: .semibold))
                    .foregroundStyle(icon.color)
                    .frame(width: 34, height: 34)
                    .background(icon.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(attachment.name).font(.chat(.control, weight: .semibold)).lineLimit(1)
                    Text(fileMeta).font(.chat(.compact)).foregroundStyle(SophiaTheme.secondaryText)
                }
                Spacer(minLength: 6)
                Group {
                    if downloading { ProgressView().controlSize(.small).tint(SophiaTheme.accentDeep) }
                    else { Image(systemName: "arrow.down.to.line").font(.chat(.detail, weight: .semibold)) }
                }
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityHidden(true)
            }
            .foregroundStyle(SophiaTheme.primaryText)
            .padding(8)
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(SophiaTheme.divider))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(AppLanguage.localizedFormat("打开文件 %@", attachment.name))
        .disabled(downloading || appModel.phase != .connected)
        .sophiaSheet(item: $previewDocument) { document in
            LocalFilePreview(url: document.url)
                .sophiaSheetStyle()
        }
    }

    private var fileMeta: String {
        let size = attachment.size.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) }
        let kind = fileExtension.isEmpty || fileExtension.count > 8 ? "文件".localizedForApp : fileExtension.uppercased()
        return [kind, size].compactMap { $0 }.joined(separator: " · ")
    }

    @MainActor private func openFile() async {
        downloading = true
        defer { downloading = false }
        do {
            let data = try await appModel.apiClient().fileData(path: attachment.path, downloadName: attachment.name)
            let safeName = attachment.name.replacingOccurrences(of: "/", with: "-")
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(safeName.isEmpty ? UUID().uuidString : safeName)
            try data.write(to: url, options: .atomic)
            previewDocument = PreviewDocument(url: url)
        } catch {
            appModel.present(error)
        }
    }
}
