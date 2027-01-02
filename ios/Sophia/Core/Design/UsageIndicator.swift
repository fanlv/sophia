import SwiftUI

struct UsageRing<Label: View>: View {
    let percent: Double
    let color: Color
    let diameter: CGFloat
    @ViewBuilder let label: () -> Label

    var body: some View {
        let used = min(100, max(0, percent))
        let width = diameter * 3 / 22
        ZStack {
            Circle().strokeBorder(SophiaTheme.divider, lineWidth: width)
            if used > 0 {
                Circle()
                    .trim(from: 0, to: used / 100)
                    .stroke(color, style: StrokeStyle(lineWidth: width, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .padding(width / 2)
            }
            label().frame(width: diameter - 2 * width)
        }
        .frame(width: diameter, height: diameter)
    }
}

struct QuotaMeter: View {
    let percent: Double

    static func color(_ percent: Double) -> Color {
        percent >= 80 ? SophiaTheme.failed : percent >= 50 ? SophiaTheme.warning : SophiaTheme.success
    }

    var body: some View {
        ProgressView(value: min(100, max(0, percent)), total: 100)
            .progressViewStyle(.linear)
            .tint(Self.color(percent))
            .accessibilityHidden(true)
    }
}

struct UsageIndicator: View {
    enum Kind {
        case window, spending
    }

    enum Style {
        case composer
        case account
        case bar
        case detail
    }

    let label: String
    let percent: Double?
    let title: String
    var value: String? = nil
    var caption: String? = nil
    var footnote: String? = nil
    var showsPercentage = true
    var lines: [String] = []
    var kind: Kind = .window
    let identifier: String
    var style: Style = .composer
    var onActivate: (() -> Void)? = nil

    @Environment(\.locale) private var locale
    @State private var showsTip = false

    private var used: Double { min(100, max(0, percent ?? 0)) }

    private var fillColor: Color { QuotaMeter.color(used) }

    var body: some View {
        if style == .detail {
            bar.accessibilityElement(children: .combine)
        } else {
            indicatorButton
        }
    }

    private var indicatorButton: some View {
        Button {
            if let onActivate { onActivate() } else { showsTip = true }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                if kind == .spending {
                    spending
                } else {
                    switch style {
                    case .composer, .account: compact
                    case .bar, .detail: bar
                    }
                }
                if let footnote {
                    Text(footnote)
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .monospacedDigit()
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(minWidth: 44, minHeight: 44, alignment: style == .account ? .leading : .center)
            .frame(maxWidth: style == .account && kind == .spending ? .infinity : nil, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue([AIProviderUsageFormat.trimmed(value), footnote].compactMap { $0 }.joined(separator: " · "))
        .accessibilityHint((onActivate == nil ? "查看用量详情" : "切换 Codex 账号").localized(in: locale))
        .accessibilityIdentifier(identifier)
        .popover(isPresented: $showsTip, arrowEdge: .bottom) {
            let content = VStack(alignment: .leading, spacing: 6) {
                Text(title)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.primaryText)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)

            ViewThatFits(in: .vertical) {
                content
                ScrollView { content }
            }
            .frame(width: 220)
            .presentationCompactAdaptation(.popover)
            .presentationBackground(SophiaTheme.surface)
        }
    }

    private var compact: some View {
        let labelInRing = style == .composer && percent != nil && label.count <= 3
        return HStack(spacing: 4) {
            if percent != nil {
                let accountColor = used >= 100 ? SophiaTheme.failed : used >= 80 ? SophiaTheme.warning : SophiaTheme.success
                UsageRing(percent: used, color: style == .account ? accountColor : fillColor, diameter: labelInRing ? 20 : 18) {
                    if labelInRing {
                        Text(label)
                            .font(.chat(.tiny, weight: .semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                    }
                }
            }
            if !labelInRing {
                Text(label).foregroundStyle(SophiaTheme.secondaryText)
            }
            if let caption {
                Text(caption)
                    .fontWeight(.semibold)
                    .monospacedDigit()
                    .foregroundStyle(style == .composer && used >= 80 ? fillColor : SophiaTheme.primaryText)
            }
        }
        .font(style == .composer ? .chat(.detail) : .sophia(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var spending: some View {
        let name = Text(label).foregroundStyle(SophiaTheme.secondaryText)
        let amount = caption.map { Text($0).fontWeight(.semibold) }
        let progress = HStack(spacing: 4) {
            if let percent {
                UsageRing(percent: percent, color: fillColor, diameter: 18) { EmptyView() }
                Text(AIProviderUsageFormat.percent(percent, locale: locale))
                    .foregroundStyle(used >= 80 ? fillColor : SophiaTheme.primaryText)
            }
        }
        return Group {
            if style == .account {
                let figures = HStack(spacing: 5) {
                    amount
                    if percent != nil { progress }
                }
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        name
                        Spacer(minLength: 0)
                        figures
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        name
                        figures
                    }
                }
            } else {
                let amounts = HStack(spacing: 5) {
                    if !label.isEmpty { name }
                    amount
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 7) {
                        amounts
                        progress
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        amounts
                        progress
                    }
                }
            }
        }
        .font(style == .composer ? .chat(.detail) : .sophia(.compact))
        .foregroundStyle(SophiaTheme.primaryText)
        .monospacedDigit()
        .fixedSize(horizontal: false, vertical: true)
    }

    private var bar: some View {
        let name = Text(label)
        let percentage = (showsPercentage ? percent : nil).map {
            Text(AIProviderUsageFormat.usedLabel(AIProviderUsageFormat.percent($0, locale: locale), locale: locale))
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .monospacedDigit()
        }
        return VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    name
                    Spacer(minLength: 0)
                    percentage
                }
                VStack(alignment: .leading, spacing: 2) {
                    name
                    percentage
                }
            }
            if percent != nil {
                ProgressView(value: used, total: 100)
                    .progressViewStyle(.linear)
                    .tint(fillColor)
                    .accessibilityHidden(true)
            }
            if let caption {
                Text(caption)
                    .monospacedDigit()
            }
        }
        .font(.sophia(.compact))
        .foregroundStyle(SophiaTheme.secondaryText)
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct CodexUsageIndicators: View {
    let usage: CodexAIProviderUsage
    let identifierPrefix: String
    var spendIdentifier: String? = nil
    var style: UsageIndicator.Style = .composer
    var onActivate: (() -> Void)? = nil

    @Environment(\.locale) private var locale

    private var showsQuotaProgress: Bool { !AIProviderUsageFormat.isCodexEnterprisePlan(usage.planType) }

    var body: some View {
        if style == .account {
            VStack(alignment: .leading, spacing: 2) {
                if let spend = usage.spendLimit { spendIndicator(spend) }
                if usage.showsResetCredits {
                    WrappingHStack(spacing: 12, rowSpacing: 4, rowAlignment: .center, distributeEvenly: true) {
                        windows
                        resetCreditIndicator
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SophiaTheme.fieldFill, in: .rect(cornerRadius: 10))
        } else {
            windows
            if let spend = usage.spendLimit { spendIndicator(spend) }
        }
    }

    @ViewBuilder
    private var windows: some View {
        if let window = usage.primaryWindow { windowIndicator(window, key: "primary") }
        if let window = usage.secondaryWindow { windowIndicator(window, key: "secondary") }
    }

    @ViewBuilder
    private var resetCreditIndicator: some View {
        let title = AppLanguage.localizedFormat("重置卡 %d 张", usage.resetCredits)
        let identifier = "\(identifierPrefix)-reset-credits"
        let expiries = usage.resetCreditExpiries ?? []
        if expiries.isEmpty {
            Text(title)
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .accessibilityIdentifier(identifier)
        } else {
            UsageIndicator(
                label: title,
                percent: nil,
                title: title,
                lines: expiries.map {
                    AppLanguage.localizedFormat("%@ 到期", AIProviderUsageFormat.quotaDate($0, includesDate: true))
                },
                identifier: identifier,
                style: .account
            )
        }
    }

    private func windowIndicator(_ window: AIProviderUsageWindow, key: String) -> some View {
        let compact = style == .composer || style == .account
        let duration = window.durationLabel
        let label = compact && (style == .composer || !duration.isEmpty)
            ? duration : AIProviderUsageFormat.codexWindowLabel(window.limitWindowSeconds, locale: locale)
        let title = label.isEmpty ? "额度窗口".localized(in: locale) : label
        let percent = showsQuotaProgress ? window.usedPercent : nil
        let amount = percent.map { AIProviderUsageFormat.percent($0, locale: locale) }
        let used = amount.map { AIProviderUsageFormat.usedLabel($0, locale: locale) }
        let remaining = percent.map {
            AppLanguage.localizedFormat("剩余 %@", AIProviderUsageFormat.percent(100 - $0, locale: locale))
        }
        let reset = window.resetTimestamp.map {
            let date = AIProviderUsageFormat.quotaDate($0, includesDate: window.limitWindowSeconds >= 86_400)
            return String(format: "%@ 重置".localized(in: locale), locale: locale, date)
        }
        return UsageIndicator(
            label: label.isEmpty ? "—" : label,
            percent: style == .bar ? window.usedPercent : percent,
            title: title,
            value: used,
            caption: compact ? amount : reset,
            footnote: style == .account ? reset : nil,
            showsPercentage: showsQuotaProgress,
            lines: [used, style == .account ? remaining : nil, reset].compactMap { $0 },
            identifier: "\(identifierPrefix)-\(key)",
            style: style, onActivate: onActivate
        )
    }

    private func spendIndicator(_ spend: CodexAIProviderSpendLimit) -> some View {
        let display = CodexSpendDisplay(spend, locale: locale, showsPercentage: showsQuotaProgress, wholeUnitsInSummary: style == .composer)
        let used = display.percentLabel.map { AIProviderUsageFormat.usedLabel($0, locale: locale) }
        let remaining = style == .account ? display.remainingLine : nil
        let unavailable = used == nil && display.summary == nil && remaining == nil ? "暂未提供用量".localized(in: locale) : nil
        let footnote = style == .account ? [remaining, display.resetLine].compactMap { $0 }.joined(separator: " · ") : ""
        let label = style == .account || spend.reached == true ? display.title : ""
        let caption = display.summary ?? unavailable
        let value = [used, caption].compactMap { $0 }.joined(separator: " · ")
        return UsageIndicator(
            label: label,
            percent: display.usedPercent,
            title: display.title,
            value: value,
            caption: style == .detail && !display.lines.isEmpty ? display.lines.joined(separator: " · ") : caption,
            footnote: footnote.isEmpty ? nil : footnote,
            lines: [remaining, used, unavailable].compactMap { $0 } + display.lines,
            kind: .spending,
            identifier: spendIdentifier ?? "\(identifierPrefix)-spend",
            style: style, onActivate: onActivate
        )
    }
}
