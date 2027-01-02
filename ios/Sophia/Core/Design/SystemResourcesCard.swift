import SwiftUI

struct SystemResourcesCard: View {
    enum Placement {
        case card
        case toolbar
        case composer
    }

    private struct SummaryMetric {
        let title: String
        let icon: String
        let usage: Double?
        let caption: String?
        var accessibilityValue: String? = nil
    }

    @EnvironmentObject private var model: AppModel
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let environmentID: String?
    var parentRefreshRevision = 0
    var placement: Placement = .card

    @State private var sampledReport: SystemStatsReport?
    @State private var isLoading = false
    @State private var errorDetail: String?
    @State private var refreshRevision = 0
    @State private var requestSequence: UInt64 = 0
    @State private var namespace = ""
    @State private var presentedError: PresentedError?
    @State private var isDetailsExpanded = false

    private var currentNamespace: String { "\(model.serverAddress)|\(model.connectionRevision)|\(environmentID ?? "")" }
    private var refreshKey: String { "\(currentNamespace)|\(scenePhase)|\(parentRefreshRevision)|\(refreshRevision)" }
    private var report: SystemStatsReport? { namespace == currentNamespace ? sampledReport : nil }

    private var collectionError: String? {
        guard namespace == currentNamespace else { return nil }
        let details = ([errorDetail].compactMap { $0 } + (report?.errors ?? [])).joined(separator: "\n\n")
        return details.isEmpty ? nil : details
    }

    var body: some View {
        Group {
            switch placement {
            case .card:
                card
            case .toolbar, .composer:
                resourceSummary
            }
        }
        .task(id: refreshKey) {
            guard !Task.isCancelled else { return }
            let scope = currentNamespace
            if namespace != scope {
                namespace = scope
                sampledReport = nil
                errorDetail = nil
                isLoading = false
                presentedError = nil
            }
            guard scenePhase == .active, let environmentID else { return }
            while !Task.isCancelled {
                let started = ContinuousClock.now
                await load(environmentID: environmentID, scope: scope)
                do {
                    try await Task.sleep(until: started.advanced(by: .seconds(5)), clock: .continuous)
                } catch { return }
            }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 8) {
            cardHeader
            cardMetrics
            if isDetailsExpanded {
                Divider().overlay(SophiaTheme.divider)
                resourceDetails
            }
            errorButton
        }
        .statsCard(contentPadding: 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("stats-system-resources")
        .sophiaSheet(item: $presentedError) { error in
            ErrorDetailView(error: error)
        }
    }

    @ViewBuilder private var errorButton: some View {
        if let detail = collectionError {
            Button {
                presentedError = PresentedError(title: "机器资源采集失败", detail: detail)
            } label: {
                Label("机器资源采集失败", systemImage: "exclamationmark.circle.fill")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.failed)
                    .frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("stats-system-error")
        }
    }

    private var cardHeader: some View {
        HStack(spacing: 8) {
            Label("机器资源", systemImage: "desktopcomputer")
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
            Spacer(minLength: 8)
            if isLoading {
                ProgressView()
                    .controlSize(.small)
                    .tint(SophiaTheme.accent)
            }
            Button { isDetailsExpanded.toggle() } label: {
                HStack(spacing: 4) {
                    Text("详情")
                    Image(systemName: isDetailsExpanded ? "chevron.up" : "chevron.down")
                }
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(detailsAccessibilityValue)
            .accessibilityIdentifier("stats-system-details")
            refreshButton
        }
    }

    private var cardMetrics: some View {
        metricsLayout {
            resourceMetric(
                title: "CPU", icon: "cpu", usage: report?.cpu?.usagePercent,
                detail: report?.cpu.map {
                    String(format: "%d 个逻辑核心".localized(in: locale), $0.logicalCores)
                }
            )
            resourceMetric(
                title: "内存", icon: "memorychip", usage: report?.memory?.usagePercent,
                detail: report?.memory.map { compactCapacity(used: $0.usedBytes, total: $0.totalBytes) },
                accessibilityDetail: report?.memory.map { capacity(used: $0.usedBytes, total: $0.totalBytes) }
            )
            resourceMetric(
                title: "磁盘", icon: "internaldrive", usage: report?.disk?.usagePercent,
                detail: report?.disk.map { compactCapacity(used: $0.usedBytes, total: $0.totalBytes) },
                accessibilityDetail: report?.disk.map { capacity(used: $0.usedBytes, total: $0.totalBytes) }
            )
        }
    }

    private var resourceSummary: some View {
        let metrics = summaryMetrics
        return Button {
            sophiaDismissKeyboard()
            isDetailsExpanded = true
        } label: {
            Group {
                if placement == .composer {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 4) {
                            ForEach(metrics, id: \.icon) { metric in
                                composerMetric(metric, showsReading: true)
                            }
                        }
                        .fixedSize(horizontal: true, vertical: false)
                        HStack(spacing: 4) {
                            ForEach(metrics, id: \.icon) { metric in
                                composerMetric(metric, showsReading: false)
                            }
                        }
                    }
                } else {
                    HStack(spacing: 4) {
                        ForEach(metrics, id: \.icon) { metric in
                            let usage = metric.usage ?? 0
                            UsageRing(percent: usage, color: usageColor(usage), diameter: 20) {
                                summaryIcon(metric.icon, size: 10)
                            }
                        }
                    }
                    .fixedSize(horizontal: true, vertical: false)
                }
            }
            .padding(.horizontal, placement == .composer ? 4 : 0)
            .frame(minWidth: 44, minHeight: 44)
            .overlay(alignment: .topTrailing) {
                if collectionError != nil {
                    Image(systemName: "exclamationmark.circle.fill")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 10, height: 10)
                        .foregroundStyle(SophiaTheme.failed)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(collectionError == nil ? Text("机器资源") : Text("机器资源采集失败"))
        .accessibilityValue(metrics.map { "\($0.title) \($0.accessibilityValue ?? $0.caption ?? unavailableText)" }.joined(separator: " · "))
        .accessibilityHint("查看用量详情")
        .accessibilityIdentifier("stats-system-summary")
        .sophiaSheet(isPresented: $isDetailsExpanded) { resourcePanel }
    }

    private func summaryIcon(_ icon: String, size: CGFloat) -> some View {
        Image(systemName: icon)
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .foregroundStyle(SophiaTheme.secondaryText)
    }

    private func composerMetric(_ metric: SummaryMetric, showsReading: Bool) -> some View {
        let usage = metric.usage ?? 0
        return HStack(spacing: 2) {
            summaryIcon(metric.icon, size: 11)
            if showsReading {
                Text(verbatim: metric.caption ?? "—")
                    .font(.chat(.compact, weight: .medium))
                    .monospacedDigit()
                    .lineLimit(1)
                    .foregroundStyle(SophiaTheme.primaryText)
            }
        }
        .frame(minWidth: 11, maxWidth: showsReading ? nil : .infinity)
        .padding(.bottom, 5)
        .overlay(alignment: .bottom) {
            GeometryReader { geometry in
                Capsule().fill(SophiaTheme.divider)
                    .overlay(alignment: .leading) {
                        Capsule().fill(usageColor(usage))
                            .frame(width: geometry.size.width * min(100, max(0, usage)) / 100)
                    }
            }
            .frame(height: 2)
            .accessibilityHidden(true)
        }
    }

    private var resourcePanel: some View {
        NavigationStack {
            VStack(spacing: 6) {
                panelHeader.padding(.horizontal, 16)
                ScrollView {
                    VStack(spacing: 8) {
                        let cpu = report?.cpu
                        let memory = report?.memory
                        panelMetric(
                            title: "CPU".localized(in: locale), icon: "cpu", usage: cpu?.usagePercent,
                            detail: cpu?.model, trailingDetail: cpu.map {
                                String(format: "%d 个逻辑核心".localized(in: locale), $0.logicalCores)
                            }
                        )
                        panelMetric(
                            title: "内存".localized(in: locale), icon: "memorychip", usage: memory?.usagePercent,
                            detail: memory.map { capacity(used: $0.usedBytes, total: $0.totalBytes) },
                            trailingDetail: memory.map { available($0.availableBytes) }
                        )
                        if let report, !report.storageVolumes.isEmpty {
                            ForEach(report.storageVolumes, id: \.path) { disk in
                                panelDiskMetric(disk, in: report)
                            }
                        } else {
                            panelMetric(title: "磁盘".localized(in: locale), icon: "internaldrive", usage: nil)
                        }
                        errorButton.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 16)
                }
                .accessibilityIdentifier("stats-system-panel")
            }
            .sophiaSheetRoot(Text("机器资源")) { isDetailsExpanded = false }
            .toolbarBackground(SophiaTheme.canvas, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { isDetailsExpanded = false } label: {
                        Image(systemName: "xmark")
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")
                    .accessibilityIdentifier("stats-system-panel-close")
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .sophiaSheet(item: $presentedError) { error in
                ErrorDetailView(error: error)
            }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .sophiaSheetStyle()
    }

    private func panelDiskMetric(_ disk: SystemDiskStats, in report: SystemStatsReport) -> some View {
        let volumeName = report.diskTitle(disk, locale: locale)
        let title = disk.path == report.disk?.path || volumeName == disk.path ? "磁盘".localized(in: locale) : volumeName
        let usage = disk.usageUnavailable == true ? nil : disk.usagePercent
        let detail: String? = if usage != nil {
            capacity(used: disk.usedBytes, total: disk.totalBytes)
        } else {
            disk.totalBytes > 0 ? bytes(disk.totalBytes) : nil
        }
        return panelMetric(title: title, icon: "internaldrive", usage: usage,
                           path: disk.path.isEmpty ? nil : disk.path,
                           detail: detail, trailingDetail: usage.map { _ in available(disk.availableBytes) })
    }

    private var panelHeader: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 6))
        return HStack(spacing: 8) {
            layout {
                if let environmentID {
                    let environmentLabel: LocalizedStringKey = environmentID == "local" ? "本机" : "执行环境"
                    Text(environmentLabel)
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.accentDeep)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(SophiaTheme.planBadgeBackground, in: .rect(cornerRadius: 8))
                    let subtitle = [report?.hostname ?? "", "每 5 秒更新".localized(in: locale)].filter { !$0.isEmpty }
                    Text(verbatim: subtitle.joined(separator: " · "))
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            refreshButton
        }
    }

    private func panelMetric(title: String, icon: String, usage: Double?, path: String? = nil,
                             detail: String? = nil, trailingDetail: String? = nil) -> some View {
        let leading = detail.flatMap { $0.isEmpty ? nil : $0 }
        let trailing = trailingDetail ?? (usage == nil ? unavailableText : nil)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: icon)
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .accessibilityHidden(true)
                panelMetricLabel(title, path: path)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(usage.map(percent) ?? "—")
                    .font(.sophia(.control, weight: .semibold))
                    .monospacedDigit()
                    .fixedSize(horizontal: true, vertical: false)
            }
            .foregroundStyle(SophiaTheme.primaryText)

            if let usage {
                ProgressView(value: min(100, max(0, usage)), total: 100)
                    .tint(usageColor(usage))
                    .accessibilityLabel(path.map { "\(title) · \($0)" } ?? title)
            }
            Group {
                if let leading, let trailing {
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            Text(verbatim: leading).fixedSize(horizontal: true, vertical: false)
                            Spacer(minLength: 8)
                            Text(verbatim: trailing).fixedSize(horizontal: true, vertical: false)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: leading)
                            Text(verbatim: trailing)
                        }
                    }
                } else if let detail = leading ?? trailing {
                    Text(verbatim: detail)
                }
            }
            .font(.sophia(.compact))
            .foregroundStyle(SophiaTheme.secondaryText)
            .monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .statsCard(stroke: SophiaTheme.fieldBorder, contentPadding: 12)
    }

    @ViewBuilder private func panelMetricLabel(_ title: String, path: String?) -> some View {
        let name = Text(verbatim: title).font(.sophia(.detail, weight: .semibold))
        if let path {
            let mountPath = Text(verbatim: path)
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    name.fixedSize(horizontal: true, vertical: false)
                    mountPath.fixedSize(horizontal: true, vertical: false)
                }
                VStack(alignment: .leading, spacing: 2) {
                    name
                    mountPath.fixedSize(horizontal: false, vertical: true)
                }
            }
        } else {
            name
        }
    }

    private var summaryMetrics: [SummaryMetric] {
        let disk = report?.disk.flatMap { $0.usageUnavailable == true ? nil : $0 }
        let diskAvailable = disk.map {
            (Double($0.availableBytes) / 1_000_000_000)
                .formatted(.number.precision(.fractionLength(0)).locale(locale))
        }
        return [
            SummaryMetric(
                title: "CPU".localized(in: locale), icon: "cpu", usage: report?.cpu?.usagePercent,
                caption: report?.cpu.map { percent($0.usagePercent.rounded()) }
            ),
            SummaryMetric(
                title: "内存".localized(in: locale), icon: "memorychip", usage: report?.memory?.usagePercent,
                caption: report?.memory.map { percent($0.usagePercent.rounded()) }
            ),
            SummaryMetric(
                title: "磁盘".localized(in: locale), icon: "internaldrive", usage: disk?.usagePercent,
                caption: diskAvailable.map { "\($0)G" },
                accessibilityValue: diskAvailable.map { String(format: "可用 %@".localized(in: locale), "\($0) GB") }
            ),
        ]
    }

    private var detailsAccessibilityValue: String {
        (isDetailsExpanded ? "已展开" : "已收起").localized(in: locale)
    }

    private var refreshButton: some View {
        SophiaRefreshButton(title: "刷新机器资源", isLoading: isLoading && placement != .card) { refreshRevision &+= 1 }
            .disabled(isLoading || environmentID == nil)
            .accessibilityIdentifier("stats-system-refresh")
    }

    private var metricsLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
    }

    private func usageColor(_ usage: Double) -> Color {
        if usage >= 90 { return SophiaTheme.failed }
        if usage >= 75 { return SophiaTheme.warning }
        return SophiaTheme.accent
    }

    private var unavailableText: String {
        (isLoading && report == nil ? "正在采集…" : "不可用").localized(in: locale)
    }

    private func percent(_ usage: Double) -> String {
        (usage / 100).formatted(.percent.precision(.fractionLength(0...1)).locale(locale))
    }

    private func resourceMetric(title: String, icon: String, usage: Double?, detail: String?, accessibilityDetail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Label(title.localized(in: locale), systemImage: icon)
                .font(.sophia(.compact, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
            Text(usage.map(percent) ?? "—")
                .font(.sophia(.headline, weight: .semibold, design: .monospaced))
                .foregroundStyle(SophiaTheme.primaryText)
            if let usage {
                ProgressView(value: min(100, max(0, usage)), total: 100)
                    .tint(usageColor(usage))
                    .accessibilityLabel(title.localized(in: locale))
            }
            Text(detail ?? unavailableText)
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
                .monospacedDigit()
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(accessibilityDetail ?? detail ?? unavailableText)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var resourceDetails: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("执行环境 · 每 5 秒更新")
            if let report, !report.hostname.isEmpty {
                Text(report.hostname)
            }
            if let cpu = report?.cpu {
                if !cpu.model.isEmpty { Text(cpu.model) }
            }
            if let memory = report?.memory {
                Text("内存")
                    .foregroundStyle(SophiaTheme.primaryText)
                Text(capacity(used: memory.usedBytes, total: memory.totalBytes))
                Text(available(memory.availableBytes))
            }
            if let report {
                ForEach(report.storageVolumes, id: \.path) { disk in
                    diskDetails(report.diskTitle(disk, locale: locale), disk)
                }
            }
            if let sampledAt = report?.sampledAt, let date = sampleDate(sampledAt) {
                Text(String(format: "更新于 %@".localized(in: locale), date.formatted(.dateTime.hour().minute().second().locale(locale))))
            }
        }
        .font(.sophia(.detail))
        .foregroundStyle(SophiaTheme.secondaryText)
        .monospacedDigit()
        .textSelection(.enabled)
    }

    private func diskDetails(_ title: String, _ disk: SystemDiskStats) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: title)
                .foregroundStyle(SophiaTheme.primaryText)
            if disk.usageUnavailable == true {
                Text(diskSummary(disk))
            } else {
                Text("\(capacity(used: disk.usedBytes, total: disk.totalBytes)) · \(percent(disk.usagePercent))")
                Text(available(disk.availableBytes))
            }
            Text(disk.path)
                .font(.sophia(.compact, design: .monospaced))
        }
    }

    private func diskSummary(_ disk: SystemDiskStats) -> String {
        if disk.usageUnavailable == true {
            return disk.totalBytes > 0 ? "\(bytes(disk.totalBytes)) · \(unavailableText)" : unavailableText
        }
        return "\(compactCapacity(used: disk.usedBytes, total: disk.totalBytes)) · \(percent(disk.usagePercent))"
    }

    private func byteParts(_ value: UInt64) -> (value: String, unit: String) {
        let units = ["B", "KiB", "MiB", "GiB", "TiB"]
        let index = value > 0 ? min(Int(log(Double(value)) / log(1024)), units.count - 1) : 0
        let number = (Double(value) / pow(1024, Double(index))).formatted(.number.precision(.fractionLength(0...1)).locale(locale))
        return (number, units[index])
    }

    private func bytes(_ value: UInt64) -> String {
        let parts = byteParts(value)
        return "\(parts.value) \(parts.unit)"
    }

    private func compactCapacity(used: UInt64, total: UInt64) -> String {
        let usedParts = byteParts(used)
        let totalParts = byteParts(total)
        return usedParts.unit == totalParts.unit
            ? "\(usedParts.value) / \(totalParts.value) \(totalParts.unit)"
            : "\(usedParts.value) \(usedParts.unit) / \(totalParts.value) \(totalParts.unit)"
    }

    private func sampleDate(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private func capacity(used: UInt64, total: UInt64) -> String {
        String(format: "已用 %@ / 共 %@".localized(in: locale), bytes(used), bytes(total))
    }

    private func available(_ value: UInt64) -> String {
        String(format: "可用 %@".localized(in: locale), bytes(value))
    }

    private func load(environmentID: String, scope: String) async {
        requestSequence &+= 1
        let sequence = requestSequence
        isLoading = true
        defer {
            if sequence == requestSequence, scope == currentNamespace { isLoading = false }
        }
        do {
            let loaded = try await model.fetchSystemStats(environmentID: environmentID)
            guard !Task.isCancelled, sequence == requestSequence, scope == currentNamespace else { return }
            sampledReport = loaded
            errorDetail = nil
        } catch {
            guard !Task.isCancelled, sequence == requestSequence, scope == currentNamespace else { return }
            errorDetail = (error as? APIError)?.detail ?? String(describing: error)
        }
    }
}

extension View {
    func statsCard(
        stroke: Color = SophiaTheme.divider,
        contentPadding: CGFloat = 16
    ) -> some View {
        padding(contentPadding)
            .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(stroke, lineWidth: 1)
            )
    }
}
