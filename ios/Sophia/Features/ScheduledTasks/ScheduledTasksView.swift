import SwiftUI

struct ScheduledTasksView: View {
    struct Selection {
        var tab: ScheduledTasksTab = .plans
        var historyScheduleID = ""

        mutating func showHistory(scheduleID: String) {
            historyScheduleID = scheduleID
            tab = .executions
        }
    }

    @EnvironmentObject private var model: AppModel
    @Binding var selection: Selection
    let openingJobID: String?
    let openJob: (String) -> Void

    @State private var environments: [ExecutionEnvironmentInfo] = []
    @State private var schedules: [ScheduleInfo] = []
    @State private var workflows: [GraphWorkflowSummary] = []
    @State private var warnings: [GraphWorkflowWarning] = []
    @State private var isLoading = true
    @State private var editingSchedule: ScheduleInfo?
    @State private var isCreating = false
    @State private var actionSchedule: ScheduleInfo?
    @State private var pendingEditSchedule: ScheduleInfo?
    @State private var pendingHistoryScheduleID: String?
    @State private var operationMessage: String?
    @State private var error: PresentedError?
    @State private var pendingEnable: ScheduleInfo?
    @State private var runIntents: [String: String] = [:]

    var body: some View {
        Group {
            switch selection.tab {
            case .plans:
                plans
            case .executions:
                TimerHistoryView(
                    schedules: schedules,
                    scheduleID: $selection.historyScheduleID,
                    openingJobID: openingJobID,
                    openJob: openJob
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SophiaTheme.canvas)
        .sophiaNavigationTitle("定时任务")
        .sophiaPlainNavigationBackButton()
        .safeAreaInset(edge: .top, spacing: 0) {
            tabs
        }
        .toolbar {
            if selection.tab == .plans, model.can("schedule.write") {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { isCreating = true } label: {
                        Image(systemName: "plus")
                            .font(.sophia(.regular, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accent)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("新增定时任务")
                    .accessibilityIdentifier("schedule-add")
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .task(id: model.connectionRevision) {
            if let result = try? await model.executionEnvironments(), !Task.isCancelled {
                environments = result
            }
        }
        .task(id: selection.tab) {
            if selection.tab == .plans { await load() }
        }
        .navigationDestination(isPresented: $isCreating) {
            editor(schedule: nil)
        }
        .sophiaSheet(item: $editingSchedule) { schedule in
            NavigationStack { editor(schedule: schedule) }
                .presentationDetents([.large])
                .sophiaSheetStyle()
        }
        .sophiaSheet(item: $actionSchedule, onDismiss: {
            if let pending = pendingEditSchedule {
                pendingEditSchedule = nil
                editingSchedule = pending
            }
            if let scheduleID = pendingHistoryScheduleID {
                pendingHistoryScheduleID = nil
                selection.showHistory(scheduleID: scheduleID)
            }
        }) { schedule in
            ScheduleActionsSheet(
                schedule: schedule,
                workflowName: workflowName(for: schedule),
                agentName: model.agents.first { $0.id == schedule.agentId }?.displayName ?? schedule.agentId,
                environmentName: environmentName(schedule.environmentId),
                canWrite: model.can("schedule.write"),
                canRun: model.can("schedule.execute") && canExecute(schedule.kind) &&
                    schedule.planState != "ended",
                canEnable: canExecute(schedule.kind) && schedule.approvalPreview != nil,
                onHistory: {
                    pendingHistoryScheduleID = schedule.id
                    actionSchedule = nil
                },
                onRun: {
                    actionSchedule = nil
                    run(schedule)
                },
                onToggle: {
                    actionSchedule = nil
                    if schedule.enabled { toggle(schedule) } else { pendingEnable = schedule }
                },
                onEdit: {
                    pendingEditSchedule = schedule
                    actionSchedule = nil
                },
                onDelete: {
                    actionSchedule = nil
                    delete(schedule)
                }
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(item: $pendingEnable) { schedule in
            SophiaConfirmationPanel(
                title: Text("确认执行配置"), confirmTitle: Text("确认并启用"),
                confirmIdentifier: "schedule-confirm-enable", cancelIdentifier: "schedule-cancel-enable",
                onCancel: { pendingEnable = nil },
                onConfirm: {
                    pendingEnable = nil
                    toggle(schedule)
                }
            ) {
                Text(schedule.name).font(.sophia(.regular, weight: .semibold))
                Text(schedule.prompt ?? [workflowName(for: schedule), schedule.workflowVersion].compactMap { $0 }.joined(separator: " · "))
                Text([
                    environmentName(schedule.environmentId), schedule.agentId, schedule.workdir, schedule.aiProviderId,
                    AIProviderConfigurationDisplay.modelLabel(schedule.modelId)
                ].compactMap { $0 }.joined(separator: " · "))
                if let revision = schedule.providerRevision { Text(revision) }
                Text([schedule.runAt ?? schedule.cronExpr, schedule.timeZone, schedule.endDate].compactMap { $0 }.joined(separator: " · "))
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(item: $error) {
            ErrorDetailView(error: $0)
        }
    }

    private var tabs: some View {
        SophiaSegmentedPicker(title: Text("定时任务"), selection: $selection.tab, options: [
            .init(.plans, Text("定时器"), identifier: "timer-tabs-plans"),
            .init(.executions, Text("执行记录"), identifier: "timer-tabs-executions"),
        ])
        .accessibilityIdentifier("timer-tabs")
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 2)
        .background(SophiaTheme.canvas)
    }

    @ViewBuilder
    private var plans: some View {
        if isLoading, schedules.isEmpty {
            VStack(spacing: 12) {
                ProgressView().controlSize(.large).tint(SophiaTheme.accent)
                Text("正在加载定时任务…")
                    .font(.sophia(.control))
                    .foregroundStyle(SophiaTheme.secondaryText)
            }
            .accessibilityIdentifier("schedule-loading")
        } else if schedules.isEmpty {
            ContentUnavailableView {
                Label("暂无定时任务", systemImage: "calendar.badge.clock")
            } description: {
                Text("创建定时任务，按计划运行 Prompt 或图工作流。")
            } actions: {
                if model.can("schedule.write") {
                    Button("新增定时任务") { isCreating = true }
                        .accessibilityIdentifier("schedule-empty-add")
                }
            }
            .accessibilityIdentifier("schedule-empty")
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let operationMessage {
                        Label(operationMessage, systemImage: "checkmark.circle.fill")
                            .font(.sophia(.detail, weight: .semibold))
                            .foregroundStyle(SophiaTheme.success)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 10)
                            .accessibilityIdentifier("schedule-operation-status")
                    }

                    LazyVStack(spacing: 0) {
                        ForEach(schedules) { schedule in
                            let latestJobID = model.can("job.read") ? schedule.latestJob?.jobId : nil
                            ScheduleCard(
                                schedule: schedule,
                                workflowName: workflowName(for: schedule),
                                latestJobID: latestJobID,
                                isOpeningLatestJob: latestJobID != nil && openingJobID == latestJobID,
                                onOpenJob: openJob,
                                onShowActions: { actionSchedule = schedule }
                            )
                            if schedule.id != schedules.last?.id {
                                Divider().overlay(SophiaTheme.divider)
                                    .padding(.horizontal, 12)
                            }
                        }
                    }
                    .sophiaRecordListStyle()
                    .padding(.horizontal, 16)
                    .padding(.top, operationMessage == nil ? 4 : 0)
                }
                .padding(.bottom, 12)
            }
            .refreshable { await load() }
        }
    }

    private func editor(schedule: ScheduleInfo?) -> some View {
        ScheduleEditorView(
            schedule: schedule,
            workflows: workflows,
            warnings: warnings,
            environments: environments,
            agents: model.agents,
            canReadWorkflows: model.can("workflow.read"),
            canExecute: canExecute,
            onPlanPreview: { plan in try await model.apiClient().previewSchedulePlan(plan) },
            onPreview: { request in try await model.apiClient().previewSchedule(id: schedule?.id, body: request) },
            onSave: { request in try await save(schedule, request: request) }
        )
    }

    @MainActor
    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let client = try model.apiClient()
            let response = try await client.schedules()
            guard !Task.isCancelled else { return }
            schedules = response.schedules.sorted { $0.updatedAt > $1.updatedAt }
            if model.can("workflow.read") {
                let workflowsResponse = try await client.graphWorkflows()
                guard !Task.isCancelled else { return }
                workflows = workflowsResponse.workflows.sorted {
                    $0.name.localizedStandardCompare($1.name) == .orderedAscending
                }
                warnings = workflowsResponse.warnings ?? []
            }
        } catch {
            guard !Task.isCancelled else { return }
            present(error, summary: "定时任务加载失败")
        }
    }

    @MainActor
    private func save(_ existing: ScheduleInfo?, request: ScheduleMutationRequest) async throws {
        let client = try model.apiClient()
        let saved: ScheduleInfo
        if let existing {
            saved = try await client.updateSchedule(id: existing.id, body: request)
            operationMessage = "已更新“\(saved.name)”"
        } else {
            saved = try await client.createSchedule(request)
            operationMessage = "已创建“\(saved.name)”"
        }
        upsert(saved)
    }

    private func toggle(_ schedule: ScheduleInfo) {
        Task { @MainActor in
            do {
                let updated = try await model.apiClient().setTimerEnabled(
                    id: schedule.id, enabled: !schedule.enabled, approval: schedule.approvalPreview
                )
                upsert(updated)
                operationMessage = AppLanguage.localizedFormat(updated.enabled ? "已在本机启用“%@”" : "已在本机停用“%@”", updated.name)
            } catch { present(error, summary: "切换任务状态失败") }
        }
    }

    private func environmentName(_ id: String?) -> String {
        guard let id, id != "local" else { return "本机".localizedForApp }
        return environments.first { $0.id == id }?.displayName ?? id
    }

    private func run(_ schedule: ScheduleInfo) {
        Task { @MainActor in
            do {
                let intent = runIntents[schedule.id] ?? UUID().uuidString
                runIntents[schedule.id] = intent
                let response = try await model.apiClient().runSchedule(id: schedule.id, intent: intent, expectedApproval: schedule.approvalPreview)
                runIntents.removeValue(forKey: schedule.id)
                operationMessage = response.jobId.map { "已触发“\(schedule.name)” · Job \($0)" } ?? "已触发“\(schedule.name)”"
                let responseList = try await model.apiClient().schedules()
                schedules = responseList.schedules.sorted { $0.updatedAt > $1.updatedAt }
            } catch { present(error, summary: "立即运行失败") }
        }
    }

    private func delete(_ schedule: ScheduleInfo) {
        Task { @MainActor in
            do {
                try await model.apiClient().deleteSchedule(id: schedule.id)
                schedules.removeAll { $0.id == schedule.id }
                operationMessage = "已删除“\(schedule.name)”"
            } catch { present(error, summary: "删除定时任务失败") }
        }
    }

    private func upsert(_ schedule: ScheduleInfo) {
        if let index = schedules.firstIndex(where: { $0.id == schedule.id }) {
            schedules[index] = schedule
        } else {
            schedules.insert(schedule, at: 0)
        }
        schedules.sort { $0.updatedAt > $1.updatedAt }
    }

    private func workflowName(for schedule: ScheduleInfo) -> String {
        if schedule.kind == "prompt" { return "Prompt" }
        guard let id = schedule.graphWorkflowId, !id.isEmpty else { return "未绑定工作流".localizedForApp }
        return workflows.first(where: { $0.id == id })?.name ?? id
    }

    private func canExecute(_ kind: String?) -> Bool {
        model.can(kind == "prompt" ? "job.execute" : "workflow.execute")
    }

    private func present(_ caught: Error, summary: String) {
        if let apiError = caught as? APIError {
            error = PresentedError(title: apiError.summary, detail: apiError.detail)
        } else {
            error = PresentedError(title: summary, detail: String(describing: caught))
        }
    }
}

enum ScheduledTasksTab {
    case plans, executions
}

private struct ScheduleCard: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let schedule: ScheduleInfo
    let workflowName: String
    let latestJobID: String?
    let isOpeningLatestJob: Bool
    let onOpenJob: (String) -> Void
    let onShowActions: () -> Void

    var body: some View {
        let titleLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 6))
        let actionsLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 0))
            : AnyLayout(HStackLayout(spacing: 0))
        HStack(spacing: 0) {
            Button(action: onShowActions) {
                HStack(alignment: .top, spacing: 8) {
                    TimerRecordIcon(kind: schedule.kind)

                    VStack(alignment: .leading, spacing: 3) {
                        titleLayout {
                            Text(schedule.name)
                                .font(.sophia(.control, weight: .semibold))
                                .foregroundStyle(SophiaTheme.primaryText)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            SophiaRecordStatus(title: timerPlanStatus(schedule), tint: statusColor, emphasized: false)
                                .layoutPriority(1)
                        }

                        if (schedule.nextRunAt != nil && schedule.enabled) || schedule.runCount > 0 || schedule.lastStatus != nil {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 10) { activityFields }
                                    .fixedSize(horizontal: true, vertical: false)
                                VStack(alignment: .leading, spacing: 2) { activityFields }
                            }
                        }

                        Text([timerPlan(schedule), workflowName].filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(.sophia(.compact))
                            .foregroundStyle(SophiaTheme.secondaryText)
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                    }
                }
                .padding(.leading, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(scheduleAccessibilityLabel)
            .accessibilityHint("点按打开任务操作")
            .accessibilityIdentifier("schedule-row-\(schedule.name)")

            actionsLayout {
                if let latestJobID {
                    TimerJobButton(
                        isOpening: isOpeningLatestJob,
                        label: Text(AppLanguage.localizedFormat("查看%@最近执行的 Job", schedule.name)),
                        identifier: "schedule-latest-job-\(schedule.id)"
                    ) { onOpenJob(latestJobID) }
                }

                Button(action: onShowActions) {
                    Image(systemName: "ellipsis")
                        .font(.sophia(.control, weight: .semibold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(schedule.name) 的任务操作")
                .accessibilityIdentifier("schedule-more-\(schedule.name)")
            }
        }
        .padding(.trailing, 4)
    }

    @ViewBuilder
    private var activityFields: some View {
        if let nextRunAt = schedule.nextRunAt, schedule.enabled {
            Label {
                Text("下次 \(scheduleDate(nextRunAt, zone: schedule.timeZone))")
                    .monospacedDigit()
            } icon: {
                Image(systemName: "clock")
            }
            .font(.sophia(.compact, weight: .semibold))
            .foregroundStyle(SophiaTheme.primaryText)
            .fixedSize(horizontal: false, vertical: true)
        } else if schedule.runCount > 0 {
            Text("已运行 \(schedule.runCount) 次")
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
        }
        if let lastStatus = schedule.lastStatus, !lastStatus.isEmpty {
            TimerExecutionBadge(status: lastStatus)
        }
    }

    private var scheduleAccessibilityLabel: String {
        var values = [schedule.name, workflowName, timerPlan(schedule), timerPlanStatus(schedule)]
        if let nextRunAt = schedule.nextRunAt, schedule.enabled {
            values.append(AppLanguage.localizedFormat("下次 %@", scheduleDate(nextRunAt, zone: schedule.timeZone)))
        } else if schedule.runCount > 0 {
            values.append(AppLanguage.localizedFormat("已运行 %lld 次", Int64(schedule.runCount)))
        }
        if let lastStatus = schedule.lastStatus, !lastStatus.isEmpty {
            values.append(timerExecutionStatus(lastStatus))
        }
        return values.joined(separator: "，")
    }

    private var statusColor: Color {
        switch schedule.planState {
        case "ended": SophiaTheme.stopped
        default: schedule.enabled ? SophiaTheme.accentDeep : SophiaTheme.stopped
        }
    }
}

private struct TimerRecordIcon: View {
    let kind: String?

    var body: some View {
        let isPrompt = kind == "prompt"
        Image(systemName: isPrompt ? "terminal" : "point.3.connected.trianglepath.dotted")
            .font(.sophia(.control, weight: .semibold))
            .foregroundStyle(isPrompt ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
            .frame(width: 28, height: 28)
            .background(SophiaTheme.elevated.opacity(0.5), in: .rect(cornerRadius: 7))
            .overlay { RoundedRectangle(cornerRadius: 7).strokeBorder(SophiaTheme.divider) }
            .accessibilityHidden(true)
    }
}

private struct TimerJobButton: View {
    let isOpening: Bool
    let label: Text
    let identifier: String
    var showsTitle = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if showsTitle {
                    label
                } else {
                    Image(systemName: "arrow.up.right")
                }
            }
            .font(.sophia(.detail, weight: showsTitle ? .regular : .semibold))
            .foregroundStyle(SophiaTheme.accentDeep)
            .opacity(isOpening ? 0 : 1)
            .overlay {
                if isOpening {
                    ProgressView().controlSize(.small).tint(SophiaTheme.accentDeep)
                }
            }
            .frame(minWidth: 44, minHeight: 44, alignment: showsTitle ? .leading : .center)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isOpening)
        .accessibilityLabel(label)
        .accessibilityIdentifier(identifier)
    }
}

private enum ScheduleActionContent {
    case actions
    case deleteConfirmation
    case runConfirmation
}

private struct ScheduleActionsSheet: View {
    let schedule: ScheduleInfo
    let workflowName: String
    let agentName: String?
    let environmentName: String
    let canWrite: Bool
    let canRun: Bool
    let canEnable: Bool
    let onHistory: () -> Void
    let onRun: () -> Void
    let onToggle: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void
    @State private var content: ScheduleActionContent = .actions
    @State private var error: PresentedError?

    var body: some View {
        NavigationStack {
            ScrollView {
                Group {
                    switch content {
                    case .actions: actions
                    case .deleteConfirmation: deleteConfirmation
                    case .runConfirmation: runConfirmation
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .background(SophiaTheme.canvas)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Text(schedule.name)
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                }
            }
        }
        .sophiaSheet(item: $error) { ErrorDetailView(error: $0) }
        .animation(.snappy(duration: 0.28), value: content)
    }

    private var actions: some View {
        VStack(spacing: 12) {
            VStack(spacing: 0) {
                actionRow(title: "执行记录", systemImage: "clock.arrow.circlepath",
                          tint: SophiaTheme.accentDeep, identifier: "schedule-action-history",
                          action: onHistory)
                if canRun {
                    divider
                    actionRow(
                        title: "立即运行",
                        systemImage: "play.fill",
                        tint: SophiaTheme.accent,
                        identifier: "schedule-action-run",
                        showsDisclosure: false,
                        action: {
                            if let id = schedule.environmentId, id != "local" {
                                content = .runConfirmation
                            } else {
                                onRun()
                            }
                        }
                    )
                }
                if canWrite {
                    divider
                    if schedule.enabled || canEnable {
                        actionRow(
                            title: schedule.enabled ? "在本机停用任务" : "在本机启用任务",
                            systemImage: schedule.enabled ? "pause.fill" : "play.circle.fill",
                            tint: SophiaTheme.warning,
                            identifier: "schedule-action-toggle",
                            showsDisclosure: false,
                            action: onToggle
                        )
                        divider
                    }
                    actionRow(
                        title: "编辑任务",
                        systemImage: "pencil",
                        tint: SophiaTheme.accentDeep,
                        identifier: "schedule-action-edit",
                        action: onEdit
                    )
                }
            }
            .sophiaRecordListStyle()

            summary

            if canWrite {
                actionRow(
                    title: "删除任务",
                    systemImage: "trash.fill",
                    tint: SophiaTheme.failed,
                    isDestructive: true,
                    identifier: "schedule-action-delete"
                ) {
                    content = .deleteConfirmation
                }
                .background(SophiaTheme.failed.opacity(0.07), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(SophiaTheme.failed.opacity(0.18)))
            }
        }
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 8) {
            if schedule.kind == "prompt" {
                if let agentName { LabeledContent("Agent", value: agentName) }
                if let prompt = schedule.prompt {
                    Text(prompt).textSelection(.enabled)
                }
            } else {
                LabeledContent("Graph Workflow", value: workflowName)
            }
            LabeledContent("执行计划", value: [timerPlan(schedule), schedule.timeZone].compactMap { $0 }.joined(separator: " · "))
            LabeledContent("运行次数", value: "\(schedule.runCount) / \(schedule.runAt != nil ? "1" : schedule.maxRuns.map(String.init) ?? "∞")")
            LabeledContent("最大并发", value: String(schedule.maxConcurrent ?? 1))
            if schedule.kind == "prompt", let timeout = schedule.timeout, timeout > 0 {
                LabeledContent("运行超时", value: "\(timeout)")
            }
            if let endDate = schedule.endDate { LabeledContent("结束日期", value: endDate) }
            if let reason = schedule.stateReason { Text(reason).foregroundStyle(SophiaTheme.secondaryText) }
            if let detail = schedule.lastTriggerError, !detail.isEmpty {
                SophiaErrorRow(title: "定时器触发失败", preview: detail, identifier: "schedule-trigger-error") {
                    error = PresentedError(title: "定时器触发失败", detail: detail)
                }
            }
            Divider().overlay(SophiaTheme.divider)
            DisclosureGroup("定时器详情") {
                VStack(alignment: .leading, spacing: 6) {
                    LabeledContent("定时器标识", value: schedule.id)
                    LabeledContent("创建时间", value: scheduleDate(schedule.createdAt, zone: schedule.timeZone))
                    LabeledContent("更新时间", value: scheduleDate(schedule.updatedAt, zone: schedule.timeZone))
                }
                .textSelection(.enabled)
                .padding(.top, 8)
            }
            .frame(minHeight: 44)
            .accessibilityIdentifier("schedule-metadata")
        }
        .font(.sophia(.detail))
        .foregroundStyle(SophiaTheme.primaryText)
        .padding(12)
        .sophiaRecordListStyle()
    }

    private var runConfirmation: some View {
        SophiaConfirmationPanel(
            title: Text("确认执行配置"), confirmTitle: Text("立即运行"),
            confirmIdentifier: "schedule-run-confirm", cancelIdentifier: "schedule-run-cancel",
            onCancel: { content = .actions }, onConfirm: onRun
        ) {
            Text([
                environmentName, schedule.workdir, schedule.aiProviderId,
                AIProviderConfigurationDisplay.modelLabel(schedule.modelId)
            ].compactMap { $0 }.joined(separator: " · "))
            if let revision = schedule.providerRevision { Text(revision) }
        }
    }

    private var deleteConfirmation: some View {
        SophiaConfirmationPanel(
            title: Text("确定删除这个定时任务？"), confirmTitle: Text("确认删除"), cancelTitle: Text("保留任务"),
            tone: .destructive, confirmIdentifier: "schedule-delete-confirm", cancelIdentifier: "schedule-delete-cancel",
            onCancel: { content = .actions }, onConfirm: onDelete
        ) {
            Text("仅删除调度规则，已产生的历史运行记录会保留。此操作无法撤销。")
        }
        .clipShape(.rect(cornerRadius: 18))
    }

    private var divider: some View {
        Divider().overlay(SophiaTheme.divider).padding(.leading, 54)
    }

    private func actionRow(
        title: String,
            systemImage: String,
        tint: Color,
        isDestructive: Bool = false,
        identifier: String,
        showsDisclosure: Bool = true,
        action: @escaping () -> Void
    ) -> some View {
        Button(role: isDestructive ? .destructive : nil, action: action) {
            HStack(spacing: 12) {
                Image(systemName: systemImage)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 30, height: 30)
                    .background(tint.opacity(0.11), in: Circle())
                Text(title.localizedForApp)
                    .font(.sophia(.control, weight: .semibold))
                    .foregroundStyle(isDestructive ? SophiaTheme.failed : SophiaTheme.primaryText)
                Spacer(minLength: 8)
                if showsDisclosure {
                    Image(systemName: "chevron.right")
                        .font(.sophia(.compact, weight: .bold))
                        .foregroundStyle(SophiaTheme.secondaryText.opacity(0.7))
                }
            }
            .padding(.horizontal, 13)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }

}

private struct ScheduleEditorView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.locale) private var locale
    private static let frequencies = [
        SophiaChoice(id: "0 * * * *", title: "每小时"),
        SophiaChoice(id: "0 9 * * *", title: "每天 09:00"),
        SophiaChoice(id: "0 9 * * 1", title: "每周一 09:00"),
        SophiaChoice(id: "", title: "自定义 Cron"),
    ]

    let schedule: ScheduleInfo?
    let workflows: [GraphWorkflowSummary]
    let warnings: [GraphWorkflowWarning]
    let environments: [ExecutionEnvironmentInfo]
    let agents: [AgentSummary]
    let canReadWorkflows: Bool
    let canExecute: (String?) -> Bool
    let onPlanPreview: (SchedulePlanQuery) async throws -> SchedulePlanPreview
    let onPreview: (ScheduleMutationRequest) async throws -> ScheduleInfo
    let onSave: (ScheduleMutationRequest) async throws -> Void

    @State private var name: String
    @State private var cronExpr: String
    @State private var frequency: String
    @State private var enabled: Bool
    @State private var graphWorkflowId: String
    @State private var kind: String
    @State private var prompt: String
    @State private var single: Bool
    @State private var runAt: Date
    @State private var timeZone: String
    @State private var endDate: String
    @State private var maxRuns: String
    @State private var preview: ScheduleInfo?
    @State private var pendingRequest: ScheduleMutationRequest?
    @State private var agentId: String
    @State private var maxConcurrent: Int
    @State private var timeout: Int
    @State private var isSaving = false
    @State private var error: PresentedError?
    @State private var picker: SchedulePickerTarget?
    @State private var backendTimeZone: String?
    @State private var planPreview: (query: SchedulePlanQuery, value: SchedulePlanPreview)?
    @State private var planError: (query: SchedulePlanQuery, error: PresentedError)?

    init(
        schedule: ScheduleInfo?,
        workflows: [GraphWorkflowSummary],
        warnings: [GraphWorkflowWarning],
        environments: [ExecutionEnvironmentInfo],
        agents: [AgentSummary],
        canReadWorkflows: Bool,
        canExecute: @escaping (String?) -> Bool,
        onPlanPreview: @escaping (SchedulePlanQuery) async throws -> SchedulePlanPreview,
        onPreview: @escaping (ScheduleMutationRequest) async throws -> ScheduleInfo,
        onSave: @escaping (ScheduleMutationRequest) async throws -> Void
    ) {
        self.schedule = schedule
        self.workflows = workflows
        self.warnings = warnings
        self.environments = environments
        self.agents = agents
        self.canReadWorkflows = canReadWorkflows
        self.canExecute = canExecute
        self.onPlanPreview = onPlanPreview
        self.onPreview = onPreview
        self.onSave = onSave
        _name = State(initialValue: schedule?.name ?? "")
        let initialCron = schedule?.cronExpr.isEmpty == false ? schedule?.cronExpr ?? "0 9 * * *" : "0 9 * * *"
        _cronExpr = State(initialValue: initialCron)
        _frequency = State(initialValue: Self.frequencies.contains { $0.id == initialCron } ? initialCron : "")
        _enabled = State(initialValue: schedule?.enabled ?? canExecute("graph"))
        _graphWorkflowId = State(initialValue: schedule?.graphWorkflowId ?? "")
        _kind = State(initialValue: schedule?.kind ?? "graph")
        _prompt = State(initialValue: schedule?.prompt ?? "")
        _single = State(initialValue: schedule?.runAt != nil)
        _runAt = State(initialValue: schedule?.runAt.flatMap(timerDateValue) ?? Date().addingTimeInterval(3600))
        _timeZone = State(initialValue: schedule?.timeZone ?? "")
        _endDate = State(initialValue: schedule?.endDate ?? "")
        _maxRuns = State(initialValue: schedule?.maxRuns.map(String.init) ?? "")
        _agentId = State(initialValue: schedule?.kind == "prompt" ? schedule?.agentId ?? "" : "")
        _maxConcurrent = State(initialValue: max(schedule?.maxConcurrent ?? 1, 1))
        _timeout = State(initialValue: max(schedule?.timeout ?? 0, 0))
    }

    var body: some View {
        let plan = currentPlan
        ScrollView {
            VStack(spacing: 12) {
                if let preview {
                    confirmation(preview)
                } else {
                    form(plan: plan)
                    saveButton
                }
                if !warnings.isEmpty { warningsCard }
            }
            .frame(maxWidth: 560)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 18)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(SophiaTheme.canvas)
        .sophiaNavigationTitle(schedule == nil ? "新增定时任务" : "编辑定时任务")
        .modifier(ScheduleEditorBackButton(isPushed: schedule == nil, isSaving: isSaving))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if preview != nil {
                saveButton
                    .frame(maxWidth: 560)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .background(SophiaTheme.canvas)
            }
        }
        .toolbar {
            if preview == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton("执行策略", icon: "slider.horizontal.3", identifier: "schedule-advanced") {
                        showPicker(.advanced)
                    }
                    .disabled(isSaving)
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
        .interactiveDismissDisabled(isSaving)
        .sophiaSheet(item: $error) { ErrorDetailView(error: $0) }
        .sophiaSheet(item: $picker) { target in
            pickerContent(target)
                .presentationDetents([.medium, .large])
                .sophiaSheetStyle()
        }
        .task(id: plan) { await loadPlanPreview(plan) }
        .onChange(of: kind) { _, newKind in
            if schedule == nil { enabled = canExecute(newKind) }
        }
        .onChange(of: frequency) { _, rule in
            if !rule.isEmpty { cronExpr = rule }
        }
    }

    private func form(plan: SchedulePlanQuery) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                formIcon("pencil")
                TextField("任务名称", text: $name)
                    .font(.sophia(.control))
                    .foregroundStyle(SophiaTheme.primaryText)
                    .accessibilityIdentifier("schedule-name")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 50)
            .sophiaRecordListStyle()

            SophiaSegmentedPicker(title: Text("执行类型"), selection: $kind, options: [
                .init("graph", Text("Graph Workflow"), identifier: "schedule-kind-graph"),
                .init("prompt", Text("Prompt"), identifier: "schedule-kind-prompt"),
            ])
            .accessibilityIdentifier("schedule-kind")

            VStack(spacing: 0) {
                if kind == "graph" {
                    selectionRow("工作流模板", icon: "point.3.connected.trianglepath.dotted", value: selectedWorkflow?.name ?? graphWorkflowId,
                                 identifier: "schedule-workflow-picker", target: .workflow)
                    rowDivider
                    selectionRow("工作流配置", icon: "slider.horizontal.3",
                                 value: selectedWorkflow.map { AppLanguage.localizedFormat("%lld 个节点", $0.nodeCount) } ?? "—",
                                 identifier: "schedule-workflow-configuration", target: .workflowConfiguration)
                        .disabled(graphWorkflowId.isEmpty || !canReadWorkflows)
                } else {
                    selectionRow("Agent", icon: "person.crop.circle", value: agentName(agentId) ?? "",
                                 identifier: "schedule-agent-picker", target: .agent)
                    rowDivider
                    TextField("Prompt", text: $prompt, axis: .vertical)
                        .font(.sophia(.control))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .lineLimit(2...6)
                        .padding(14)
                        .accessibilityIdentifier("schedule-prompt")
                }
            }
            .sophiaRecordListStyle(cornerRadius: 18)
            .padding(.top, 3)

            VStack(alignment: .leading, spacing: 10) {
                Text("执行计划")
                    .font(.sophia(.detail, weight: .semibold))
                    .foregroundStyle(SophiaTheme.secondaryText)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.horizontal, 6)

                SophiaSegmentedPicker(title: Text("执行计划"), selection: $single, options: [
                    .init(false, Text("重复"), identifier: "schedule-timing-repeat"),
                    .init(true, Text("单次"), identifier: "schedule-timing-single"),
                ])
                .accessibilityIdentifier("schedule-timing")

                VStack(spacing: 0) {
                    if single {
                        SophiaDateFieldPair {
                            SophiaCalendarDateField(
                                title: "计划日期", selection: $runAt, identifier: "schedule-once",
                                timeZone: scheduleTimeZone
                            )
                            SophiaTimeField(title: "计划时间", selection: $runAt, identifier: "schedule-once-time")
                                .environment(\.timeZone, scheduleTimeZone)
                        }
                        .padding(14)
                    } else {
                        let title = Self.frequencies.first { $0.id == frequency }?.title ?? "自定义 Cron"
                        selectionRow("计划", icon: "calendar.badge.clock", value: title.localizedForApp,
                                     identifier: "schedule-frequency", target: .frequency)
                        if frequency.isEmpty {
                            rowDivider
                            formRow("Cron", icon: "chevron.left.forwardslash.chevron.right") {
                                TextField("Cron 表达式", text: $cronExpr)
                                    .font(.sophia(.detail, design: .monospaced))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                    .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                                    .accessibilityIdentifier("schedule-cron")
                            }
                        }
                    }
                    rowDivider
                    selectionRow("时区", icon: "globe", value: timeZoneLabel,
                                 identifier: "schedule-time-zone", target: .timeZone)
                }
                .sophiaRecordListStyle(cornerRadius: 18)
                .padding(.top, 3)
            }
            .padding(.top, 4)

            planNotice(plan)
        }
        .disabled(isSaving)
    }

    private func confirmation(_ preview: ScheduleInfo) -> some View {
        editorCard("确认执行配置", systemImage: "checkmark.circle", titleIdentifier: "schedule-confirmation-heading") {
            Text(preview.name)
            Text(preview.prompt ?? [selectedWorkflow?.name ?? preview.graphWorkflowId, preview.workflowVersion].compactMap { $0 }.joined(separator: " · "))
            Text([
                environmentName(preview.environmentId), agentName(preview.agentId), preview.workdir, preview.aiProviderId,
                AIProviderConfigurationDisplay.modelLabel(preview.modelId)
            ].compactMap { $0 }.joined(separator: " · "))
            if let revision = preview.providerRevision { Text(revision) }
            Text([timerPlan(preview), preview.timeZone, preview.endDate].compactMap { $0 }.joined(separator: " · "))
            LabeledContent("最大并发", value: String(preview.maxConcurrent ?? 1))
            LabeledContent("最大执行次数", value: String(preview.maxRuns ?? 0))
            if preview.kind == "prompt" { LabeledContent("运行超时", value: String(preview.timeout ?? 0)) }
            Button("返回编辑") {
                self.preview = nil
                pendingRequest = nil
            }
            .disabled(isSaving)
            .accessibilityIdentifier("schedule-back-to-edit")
        }
    }

    private var saveButton: some View {
        Button { save() } label: {
            HStack(spacing: 8) {
                if isSaving { ProgressView().tint(SophiaTheme.onAccent) }
                Text(LocalizedStringKey(saveTitle))
                    .font(.sophia(.control, weight: .semibold))
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(SophiaTheme.onAccent)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(SophiaTheme.accent, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(!isValid || isSaving)
        .opacity(isSaving || !isValid ? 0.45 : 1)
        .accessibilityIdentifier("schedule-save")
    }

    private var saveTitle: String {
        if isSaving { return "正在保存…" }
        if preview != nil { return schedule?.enabled == true ? "保存定时任务" : "确认并启用" }
        return enabled && canExecute(kind) ? "确认执行配置" : "保存定时任务"
    }

    @ViewBuilder
    private func planNotice(_ plan: SchedulePlanQuery) -> some View {
        if let planError, planError.query == plan {
            SophiaErrorRow(title: planError.error.title, preview: planError.error.detail, identifier: "schedule-plan-error") {
                error = planError.error
            }
        } else if let planPreview, planPreview.query == plan {
            let reachedLimit = !single && (Int(maxRuns) ?? 0) > 0 && (schedule?.runCount ?? 0) >= (Int(maxRuns) ?? 0)
            let label = reachedLimit ? nil : planPreview.value.nextRunAt.map {
                nextRunLabel($0, zone: planPreview.value.timeZone)
            }
            Text(label ?? "没有后续执行时间。".localizedForApp)
                .font(.sophia(.detail))
                .foregroundStyle(label == nil ? SophiaTheme.secondaryText : SophiaTheme.accentDeep)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .background(SophiaTheme.accent.opacity(0.06), in: RoundedRectangle(cornerRadius: 15))
                .accessibilityIdentifier("schedule-next-run")
        }
    }

    private func nextRunLabel(_ timestamp: Int64, zone: String) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = TimeZone(identifier: zone) ?? scheduleTimeZone
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        formatter.doesRelativeDateFormatting = true
        let date = Date(timeIntervalSince1970: Double(timestamp) / 1000)
        let template = enabled ? "下次执行时间为%@。" : "启用后将于%@执行。"
        return AppLanguage.localizedFormat(template, formatter.string(from: date))
    }

    private func loadPlanPreview(_ query: SchedulePlanQuery) async {
        guard !query.cronExpr.isEmpty || !query.runAt.isEmpty else { return }
        do {
            try await Task.sleep(for: .milliseconds(300))
            while !Task.isCancelled {
                let value = try await onPlanPreview(query)
                guard !Task.isCancelled else { return }
                if query.timeZone.isEmpty { backendTimeZone = value.timeZone }
                planError = nil
                planPreview = (query, value)
                guard let nextRunAt = value.nextRunAt else { return }
                let remaining = Double(nextRunAt) / 1000 - Date.now.timeIntervalSince1970
                try await Task.sleep(for: .seconds(max(1, remaining)))
            }
        } catch {
            guard !Task.isCancelled else { return }
            planError = (query, presented(error, summary: "执行计划预览失败"))
        }
    }

    private func showPicker(_ target: SchedulePickerTarget) {
        sophiaDismissKeyboard()
        picker = target
    }

    @ViewBuilder
    private func pickerContent(_ target: SchedulePickerTarget) -> some View {
        switch target {
        case .workflow:
            SophiaChoiceSheet(
                title: "选择 Graph Workflow",
                choices: workflows.map {
                    SophiaChoice(id: $0.id, title: $0.name, detail: AppLanguage.localizedFormat("%lld 个节点", $0.nodeCount))
                },
                selection: $graphWorkflowId,
                accessibilityPrefix: "schedule-workflow-option",
                statusMessage: workflows.isEmpty ? "暂无工作流" : nil
            )
        case .workflowConfiguration:
            ScheduleWorkflowConfiguration(workflowID: graphWorkflowId)
        case .agent:
            SophiaChoiceSheet(
                title: "选择 Agent",
                choices: agents.map { SophiaChoice(id: $0.id, title: $0.displayName) },
                selection: $agentId,
                accessibilityPrefix: "schedule-agent-option"
            )
        case .frequency:
            SophiaChoiceSheet(
                title: "选择计划", choices: Self.frequencies, selection: $frequency,
                accessibilityPrefix: "schedule-frequency-option"
            )
        case .timeZone:
            ScheduleTimeZonePicker(selection: $timeZone, backendTimeZone: backendTimeZone)
        case .advanced:
            advancedSettings
        }
    }

    private var advancedSettings: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 12) {
                        Toggle("在本机启用", isOn: $enabled)
                            .font(.sophia(.control, weight: .medium))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .toggleStyle(SophiaCheckmarkToggleStyle())
                            .disabled(!canExecute(kind) && schedule?.enabled != true)
                            .accessibilityIdentifier("schedule-enabled")
                        if !single {
                            cardDivider
                            SophiaCalendarDateField(
                                title: "结束日期", value: $endDate, identifier: "schedule-end-date", timeZone: scheduleTimeZone
                            )
                            editorTextField("最大执行次数", text: $maxRuns, identifier: "schedule-max-runs")
                        }
                        cardDivider
                        strategyControl(title: "最大并发", detail: "允许同时运行的任务数",
                                        valueText: "\(maxConcurrent)", value: $maxConcurrent, range: 1...32,
                                        identifier: "schedule-max-concurrent")
                        if kind == "prompt" {
                            cardDivider
                            strategyControl(title: "运行超时", detail: "设为 0 时不限制运行时间",
                                            valueText: timeout == 0 ? "不限制" : "\(timeout) 分钟",
                                            value: $timeout, range: 0...525600, identifier: "schedule-timeout")
                        }
                    }
                    .padding(14)
                    .sophiaRecordListStyle(cornerRadius: 18)
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("执行策略")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    toolbarButton("完成", icon: "checkmark", identifier: "schedule-advanced-done") { picker = nil }
                }
                .sharedBackgroundVisibility(.hidden)
            }
        }
    }

    private func environmentName(_ id: String?) -> String {
        guard let id, id != "local" else { return "本机".localizedForApp }
        return environments.first { $0.id == id }?.displayName ?? id
    }

    private var selectedWorkflow: GraphWorkflowSummary? { workflows.first { $0.id == graphWorkflowId } }
    private var timeZoneLabel: String {
        if !timeZone.isEmpty { return timeZone }
        return backendTimeZone ?? "后端默认".localizedForApp
    }

    private var scheduleTimeZone: TimeZone {
        TimeZone(identifier: timeZone.isEmpty ? backendTimeZone ?? "" : timeZone) ?? .current
    }

    private var currentPlan: SchedulePlanQuery {
        SchedulePlanQuery(
            cronExpr: single ? "" : (frequency.isEmpty ? cronExpr : frequency).trimmingCharacters(in: .whitespacesAndNewlines),
            runAt: single ? formattedRunAt : "",
            timeZone: timeZone,
            endDate: single ? "" : endDate
        )
    }

    private var formattedRunAt: String {
        if let saved = schedule?.runAt, (schedule?.timeZone ?? "") == timeZone, timerDateValue(saved) == runAt {
            return saved
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = scheduleTimeZone
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
        return formatter.string(from: runAt)
    }

    private func agentName(_ id: String?) -> String? {
        agents.first { $0.id == id }?.displayName ?? id
    }

    private var isValid: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (single || !currentPlan.cronExpr.isEmpty) &&
        (kind == "graph" ? !graphWorkflowId.isEmpty : (!agentId.isEmpty && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)) &&
        (single || maxRuns.isEmpty || Int(maxRuns).map { $0 >= 0 } == true)
    }

    private func editorCard<Content: View>(
        _ title: String, systemImage: String, titleIdentifier: String = "", @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(LocalizedStringKey(title), systemImage: systemImage)
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(titleIdentifier)
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sophiaRecordListStyle(cornerRadius: 18)
    }

    private func editorTextField(_ title: String, text: Binding<String>, identifier: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(LocalizedStringKey(title))
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
            TextField(LocalizedStringKey(title), text: text)
                .font(.sophia(.control))
                .foregroundStyle(SophiaTheme.primaryText)
                .keyboardType(.numberPad)
                .padding(.horizontal, 14)
                .frame(minHeight: 48)
                .sophiaFieldSurface()
                .accessibilityIdentifier(identifier)
        }
    }

    private var rowDivider: some View {
        cardDivider.padding(.horizontal, 14)
    }

    private func formIcon(_ name: String) -> some View {
        Image(systemName: name)
            .font(.sophia(.headline, weight: .medium))
            .foregroundStyle(SophiaTheme.accentDeep)
            .frame(width: 24)
            .accessibilityHidden(true)
    }

    private func formRow<Value: View>(
        _ title: LocalizedStringKey, icon: String, @ViewBuilder value: () -> Value
    ) -> some View {
        HStack(spacing: 10) {
            formIcon(icon)
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 5) {
                    Text(title)
                    value()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text(title)
                    .layoutPriority(1)
                Spacer(minLength: 2)
                value()
            }
        }
        .font(.sophia(.control))
        .foregroundStyle(SophiaTheme.primaryText)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 54)
        .contentShape(Rectangle())
    }

    private func selectionRow(
        _ title: LocalizedStringKey, icon: String, value: String, identifier: String, target: SchedulePickerTarget
    ) -> some View {
        let displayValue = value.isEmpty ? "请选择".localizedForApp : value
        return Button { showPicker(target) } label: {
            formRow(title, icon: icon) {
                HStack(spacing: 8) {
                    Text(verbatim: displayValue)
                        .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.right")
                        .font(.sophia(.compact, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(verbatim: displayValue))
        .accessibilityIdentifier(identifier)
    }

    private func strategyControl(
        title: String,
        detail: String,
        valueText: String,
        value: Binding<Int>,
        range: ClosedRange<Int>,
        identifier: String
    ) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                strategyDescription(title: title, detail: detail)
                Spacer(minLength: 8)
                strategyValueControl(valueText: valueText, value: value, range: range, title: title)
            }

            VStack(alignment: .leading, spacing: 4) {
                strategyDescription(title: title, detail: detail)
                strategyValueControl(valueText: valueText, value: value, range: range, title: title)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .frame(minHeight: 52)
        .accessibilityIdentifier(identifier)
    }

    private func strategyDescription(title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title.localizedForApp)
                .font(.sophia(.control, weight: .medium))
                .foregroundStyle(SophiaTheme.primaryText)
            Text(detail.localizedForApp)
                .font(.sophia(.detail))
                .foregroundStyle(SophiaTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func strategyValueControl(
        valueText: String,
        value: Binding<Int>,
        range: ClosedRange<Int>,
        title: String
    ) -> some View {
        HStack(spacing: 0) {
            strategyButton(
                systemImage: "minus",
                accessibilityLabel: "减少\(title)",
                isEnabled: value.wrappedValue > range.lowerBound
            ) {
                value.wrappedValue = max(range.lowerBound, value.wrappedValue - 1)
            }

            Text(valueText.localizedForApp)
                .font(.sophia(.control, weight: .semibold, design: .monospaced))
                .foregroundStyle(SophiaTheme.primaryText)
                .multilineTextAlignment(.center)
                .frame(minWidth: 54)

            strategyButton(
                systemImage: "plus",
                accessibilityLabel: "增加\(title)",
                isEnabled: value.wrappedValue < range.upperBound
            ) {
                value.wrappedValue = min(range.upperBound, value.wrappedValue + 1)
            }
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private func strategyButton(
        systemImage: String,
        accessibilityLabel: String,
        isEnabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.sophia(.control, weight: .semibold))
                .foregroundStyle(SophiaTheme.accentDeep)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.3)
        .accessibilityLabel(accessibilityLabel)
    }

    private var warningsCard: some View {
        editorCard("工作流读取警告", systemImage: "exclamationmark.triangle.fill") {
            ForEach(warnings, id: \.self) { warning in
                Text("\(warning.file)：\(warning.error)")
                    .font(.sophia(.detail, design: .monospaced))
                    .foregroundStyle(SophiaTheme.warning)
            }
        }
    }

    private var cardDivider: some View { Divider().overlay(SophiaTheme.divider) }

    private func save() {
        guard isValid, !isSaving else { return }
        sophiaDismissKeyboard()
        isSaving = true
        let plan = currentPlan
        let isPrompt = kind == "prompt"
        let sameWorkflow = schedule != nil && schedule?.kind != "prompt" && schedule?.graphWorkflowId == graphWorkflowId
        // Empty strings clear old overrides on edit. A legacy workflow may still use its saved binding.
        let clearsOverrides = schedule != nil && (isPrompt || !sameWorkflow)
        let request = ScheduleMutationRequest(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            cronExpr: plan.cronExpr,
            enabled: enabled,
            graphWorkflowId: isPrompt ? "" : graphWorkflowId,
            agentId: isPrompt ? agentId : clearsOverrides ? "" : nil,
            workdir: clearsOverrides ? "" : nil,
            maxConcurrent: maxConcurrent,
            timeout: isPrompt ? timeout : 0,
            kind: kind, prompt: isPrompt ? prompt : "",
            aiProviderId: clearsOverrides ? "" : nil, modelId: clearsOverrides ? "" : nil,
            runAt: plan.runAt, timeZone: plan.timeZone,
            endDate: plan.endDate, maxRuns: single ? 0 : Int(maxRuns) ?? 0
        )
        Task { @MainActor in
            defer { isSaving = false }
            do {
                if let pendingRequest {
                    try await onSave(pendingRequest)
                    dismiss()
                } else if request.enabled && canExecute(kind) {
                    let resolved = try await onPreview(request)
                    var resolvedRequest = request
                    resolvedRequest.expectedApproval = resolved.approvalPreview
                    preview = resolved
                    pendingRequest = resolvedRequest
                } else {
                    try await onSave(request)
                    dismiss()
                }
            } catch {
                self.error = presented(error, summary: "保存定时任务失败")
            }
        }
    }

    private func presented(_ caught: Error, summary: String) -> PresentedError {
        if let apiError = caught as? APIError { return PresentedError(title: apiError.summary, detail: apiError.detail) }
        return PresentedError(title: summary, detail: String(describing: caught))
    }
}

private struct ScheduleEditorBackButton: ViewModifier {
    let isPushed: Bool
    let isSaving: Bool

    func body(content: Content) -> some View {
        if isPushed {
            content.sophiaPlainNavigationBackButton(isEnabled: !isSaving)
        } else {
            content
        }
    }
}

private enum SchedulePickerTarget: String, Identifiable {
    case workflow
    case workflowConfiguration
    case agent
    case frequency
    case timeZone
    case advanced

    var id: String { rawValue }
}

private struct ScheduleTimeZonePicker: View {
    @Binding var selection: String
    let backendTimeZone: String?
    @State private var search = ""

    var body: some View {
        SophiaChoiceSheet(
            title: "选择时区",
            choices: choices,
            selection: $selection,
            accessibilityPrefix: "schedule-zone-option",
            statusMessage: choices.isEmpty ? "未找到匹配的时区" : nil,
            header: AnyView(
                TextField("搜索时区", text: $search)
                    .font(.sophia(.control))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .sophiaFieldSurface()
                    .accessibilityIdentifier("schedule-zone-search")
            )
        )
    }

    private var choices: [SophiaChoice] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let zones = TimeZone.knownTimeZoneIdentifiers.sorted()
        if query.isEmpty {
            let preferred = Array(Set([selection, TimeZone.current.identifier, "UTC"]).subtracting([""])).sorted()
            let defaultChoice = SophiaChoice(id: "", title: "后端默认", detail: backendTimeZone)
            return [defaultChoice] + (preferred + zones.filter { !preferred.contains($0) }).map { SophiaChoice(id: $0, title: $0) }
        }
        let matches = zones.filter { $0.localizedCaseInsensitiveContains(query) }
        let exact = TimeZone(identifier: query) != nil && !matches.contains(query) ? [query] : []
        return (exact + matches).map { SophiaChoice(id: $0, title: $0) }
    }
}

private struct ScheduleWorkflowConfiguration: View {
    @EnvironmentObject private var model: AppModel
    let workflowID: String
    @State private var workflow: GraphWorkflow?
    @State private var loadError: PresentedError?
    @State private var error: PresentedError?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let workflow {
                        Text(workflow.name)
                            .font(.sophia(.regular, weight: .semibold))
                            .accessibilityAddTraits(.isHeader)
                        if workflow.config.nodes.isEmpty {
                            Text("暂无节点")
                                .font(.sophia(.detail))
                                .foregroundStyle(SophiaTheme.secondaryText)
                        } else {
                            LazyVStack(spacing: 0) {
                                ForEach(workflow.config.nodes) { node in
                                    nodeRow(node)
                                    if node.id != workflow.config.nodes.last?.id {
                                        Divider().overlay(SophiaTheme.divider).padding(.horizontal, 14)
                                    }
                                }
                            }
                            .sophiaRecordListStyle(cornerRadius: 18)
                        }
                    } else if let loadError {
                        SophiaErrorRow(title: loadError.title, preview: loadError.detail,
                                       identifier: "schedule-workflow-configuration-error") { error = loadError }
                    } else {
                        ProgressView("正在读取工作流配置…")
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(16)
            }
            .foregroundStyle(SophiaTheme.primaryText)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle("工作流配置")
        }
        .task(id: workflowID) {
            do {
                let loaded = try await model.apiClient().graphWorkflow(id: workflowID)
                guard !Task.isCancelled else { return }
                workflow = loaded
            } catch {
                guard !Task.isCancelled else { return }
                let detail = (error as? APIError)?.detail ?? String(describing: error)
                loadError = PresentedError(title: "读取工作流配置失败", detail: detail)
            }
        }
        .sophiaSheet(item: $error) { ErrorDetailView(error: $0) }
    }

    private func nodeRow(_ node: GraphNode) -> some View {
        let detail = node.config?.prompt ?? node.config?.script ?? node.config?.condition ?? node.config?.untilCondition
        return HStack(alignment: .top, spacing: 10) {
            GraphNodeBadge(type: node.type)
            VStack(alignment: .leading, spacing: 4) {
                Text(node.displayName)
                    .font(.sophia(.control, weight: .semibold))
                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }
}

@MainActor
private func scheduleDate(_ milliseconds: Int64, zone: String? = nil) -> String {
    timerDateLabel(Date(timeIntervalSince1970: Double(milliseconds) / 1000), zone: zone)
}

private func timerDateValue(_ value: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: value) { return date }
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.date(from: value)
}

private func timerDateLabel(_ date: Date, zone: String?) -> String {
    let formatter = DateFormatter()
    formatter.dateStyle = .medium
    formatter.timeStyle = .short
    if let zone, let location = TimeZone(identifier: zone) { formatter.timeZone = location }
    return formatter.string(from: date)
}

private func timerPlan(_ schedule: ScheduleInfo) -> String {
    guard let value = schedule.runAt, let date = timerDateValue(value) else { return schedule.cronExpr }
    return timerDateLabel(date, zone: schedule.timeZone)
}

private func timerPlanStatus(_ schedule: ScheduleInfo) -> String {
    switch schedule.planState {
    case "ended": return "已结束".localizedForApp
    default: return (schedule.enabled ? "本机已启用" : "本机已停用").localizedForApp
    }
}

private struct TimerHistoryQuery: Equatable {
    let scheduleID: String
    let connectionRevision: UInt64
}

private struct TimerHistoryView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let schedules: [ScheduleInfo]
    @Binding var scheduleID: String
    let openingJobID: String?
    let openJob: (String) -> Void

    @State private var executions: [TimerExecution] = []
    @State private var loadedQuery: TimerHistoryQuery?
    @State private var nextCursor = ""
    @State private var requestID = UUID()
    @State private var isLoading = true
    @State private var error: PresentedError?
    @State private var isChoosingSchedule = false
    @State private var selectedExecution: TimerExecution?

    private var query: TimerHistoryQuery {
        TimerHistoryQuery(scheduleID: scheduleID, connectionRevision: model.connectionRevision)
    }

    private var visibleExecutions: [TimerExecution] {
        loadedQuery == query ? executions : []
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                scheduleFilterButton
                if !visibleExecutions.isEmpty {
                    executionList
                }
                if isLoading {
                    ProgressView()
                        .tint(SophiaTheme.accent)
                        .frame(maxWidth: .infinity, minHeight: 44)
                } else if visibleExecutions.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.sophia(.headline))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .accessibilityHidden(true)
                        Text("暂无执行记录")
                            .font(.sophia(.detail))
                            .foregroundStyle(SophiaTheme.secondaryText)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
                    .sophiaRecordListStyle()
                } else if !nextCursor.isEmpty {
                    Button {
                        Task { await load(reset: false) }
                    } label: {
                        Text("加载更多")
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.accentDeep)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("timer-load-more")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 12)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                SophiaRefreshButton(
                    systemImage: "arrow.triangle.2.circlepath", isLoading: isLoading, showsBackground: false
                ) {
                    Task { await load(reset: true) }
                }
                .accessibilityIdentifier("timer-history-refresh")
            }
            .sharedBackgroundVisibility(.hidden)
        }
        .refreshable { await load(reset: true) }
        .task(id: query) {
            if loadedQuery != query { await load(reset: true) }
        }
        .sophiaSheet(isPresented: $isChoosingSchedule) {
            SophiaChoiceSheet(
                title: "选择定时器", choices: scheduleChoices, selection: $scheduleID,
                accessibilityPrefix: "timer-history-choice"
            )
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sophiaSheet(item: $selectedExecution) { execution in
            TimerExecutionDetailSheet(execution: execution, calendar: executionCalendar(for: execution))
        }
        .sophiaSheet(item: $error) {
            ErrorDetailView(error: $0)
        }
    }

    private var scheduleFilterButton: some View {
        let title = !scheduleID.isEmpty
            ? schedules.first { $0.id == scheduleID }?.name ?? scheduleID
            : "全部定时器".localizedForApp
        return Button { isChoosingSchedule = true } label: {
            HStack(spacing: 10) {
                Image(systemName: "line.3.horizontal.decrease")
                    .foregroundStyle(SophiaTheme.accentDeep)
                    .accessibilityHidden(true)
                Text(title)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.down")
                    .font(.sophia(.compact, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .font(.sophia(.regular))
            .foregroundStyle(SophiaTheme.primaryText)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44)
            .sophiaRecordListStyle()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("选择定时器")
        .accessibilityValue(Text(title))
        .accessibilityIdentifier("timer-filter-schedule")
    }

    private var scheduleChoices: [SophiaChoice] {
        let all = SophiaChoice(id: "", title: "全部".localizedForApp)
        return [all] + schedules.map { SophiaChoice(id: $0.id, title: $0.name) }
    }

    private var executionList: some View {
        LazyVStack(spacing: 12) {
            ForEach(visibleExecutions) { execution in
                TimerExecutionCard(
                    execution: execution,
                    calendar: executionCalendar(for: execution),
                    isOpeningJob: openingJobID != nil && openingJobID == execution.linkedJobID,
                    openJob: openJob,
                    showDetails: { selectedExecution = execution }
                )
            }
        }
    }

    private func executionCalendar(for execution: TimerExecution) -> Calendar {
        let zone = execution.configuration?.timeZone ?? schedules.first { $0.id == execution.scheduleId }?.timeZone
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone.flatMap(TimeZone.init(identifier:)) ?? .current
        return calendar
    }

    @MainActor
    private func load(reset: Bool) async {
        let requestedQuery = query
        guard reset || (!isLoading && loadedQuery == requestedQuery && !nextCursor.isEmpty) else { return }
        let id = UUID()
        requestID = id
        isLoading = true
        defer { if requestID == id { isLoading = false } }
        do {
            let client = try model.apiClient()
            let page = try await client.timerExecutions(
                scheduleId: requestedQuery.scheduleID, cursor: reset ? "" : nextCursor
            )
            guard requestID == id, query == requestedQuery, !Task.isCancelled else { return }
            if reset {
                executions = page.executions
            } else {
                let existingIDs = Set(executions.map(\.id))
                executions.append(contentsOf: page.executions.filter { !existingIDs.contains($0.id) })
            }
            loadedQuery = requestedQuery
            nextCursor = page.nextCursor
        } catch {
            guard requestID == id, query == requestedQuery, !Task.isCancelled else { return }
            if let apiError = error as? APIError {
                self.error = PresentedError(title: apiError.summary, detail: apiError.detail)
            } else {
                self.error = PresentedError(title: "定时任务加载失败".localizedForApp, detail: String(describing: error))
            }
        }
    }
}

private struct TimerExecutionCard: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.locale) private var locale
    let execution: TimerExecution
    let calendar: Calendar
    let isOpeningJob: Bool
    let openJob: (String) -> Void
    let showDetails: () -> Void

    var body: some View {
        let started = timerExecutionDate(execution.startedAt, calendar: calendar, summaryLocale: locale)
        VStack(alignment: .leading, spacing: 0) {
            TimerExecutionHeader(execution: execution)
                .padding(.bottom, 15)

            VStack(spacing: 6) {
                TimerExecutionField(title: "触发方式", value: execution.triggerTitle)
                TimerExecutionField(title: "开始时间", value: Text(started.display), spokenValue: Text(started.full))
            }
            .padding(.bottom, 15)

            Divider().overlay(SophiaTheme.divider)
            actions
        }
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .sophiaRecordListStyle(cornerRadius: 18)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("timer-execution-\(execution.id)")
    }

    private var actions: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 12))
        let showsError = execution.hasError || (execution.graphErrorJobID != nil && model.can("job.read"))
        let title: LocalizedStringKey = showsError ? "查看完整错误" : "查看任务详情"
        return layout {
            if model.can("job.read"), let jobID = execution.linkedJobID {
                TimerJobButton(
                    isOpening: isOpeningJob, label: Text("打开 Job"), identifier: "timer-open-job-\(execution.id)", showsTitle: true
                ) { openJob(jobID) }
            }

            Button(action: showDetails) {
                HStack(spacing: 10) {
                    Text(title)
                        .font(.sophia(.detail))
                        .foregroundStyle(SophiaTheme.accentDeep)
                    Image(systemName: "chevron.right")
                        .font(.sophia(.compact, weight: .semibold))
                        .foregroundStyle(SophiaTheme.primaryText)
                        .accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(showsError ? "timer-execution-error-\(execution.id)" : "timer-execution-details-\(execution.id)")
        }
    }
}

private struct TimerExecutionHeader: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let execution: TimerExecution

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        let isRunning = execution.status == "running"
        let tint = isRunning || execution.status == "completed"
            ? SophiaTheme.accentDeep : SophiaTheme.statusColor(execution.status)
        layout {
            Text(execution.name)
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 4) {
                if isRunning { RunningBreathDot(color: tint, diameter: 5) }
                Text(timerExecutionStatus(execution.status))
                    .font(.sophia(.detail, weight: .medium))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(tint.opacity(0.10), in: .rect(cornerRadius: 8))
            .layoutPriority(1)
        }
    }
}

private struct TimerExecutionField: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: LocalizedStringKey
    let value: Text
    var spokenValue: Text? = nil

    var body: some View {
        let stacked = dynamicTypeSize.isAccessibilitySize
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        layout {
            Text(title)
                .foregroundStyle(SophiaTheme.secondaryText)
                .layoutPriority(1)
            value
                .foregroundStyle(SophiaTheme.primaryText)
                .multilineTextAlignment(stacked ? .leading : .trailing)
                .frame(maxWidth: .infinity, alignment: stacked ? .leading : .trailing)
                .accessibilityLabel(spokenValue ?? value)
        }
        .font(.sophia(.detail))
        .accessibilityElement(children: .combine)
    }
}

private struct TimerExecutionDetailSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var graphError: PresentedError?
    @State private var isLoadingGraphError = true
    let execution: TimerExecution
    let calendar: Calendar

    private var graphErrorJobID: String? {
        model.can("job.read") ? execution.graphErrorJobID : nil
    }

    var body: some View {
        if let error = execution.presentedError ?? graphError {
            ErrorDetailView(error: error, footer: AnyView(details))
        } else {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if graphErrorJobID != nil {
                            if isLoadingGraphError {
                                ProgressView().tint(SophiaTheme.accentDeep)
                            } else {
                                Text("暂无错误详情")
                                    .font(.sophia(.detail))
                                    .foregroundStyle(SophiaTheme.secondaryText)
                            }
                        }
                        details
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                }
                .sophiaSheetRoot(Text("执行详情")) { dismiss() }
            }
            .sophiaResizableSheetStyle { dismiss() }
            .task(id: model.connectionRevision) { await loadGraphError() }
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 8) {
            TimerExecutionHeader(execution: execution)
                .padding(.bottom, 4)
            TimerExecutionField(title: "执行类型", value: execution.kind == "prompt" ? Text("Prompt") : Text("图工作流"))
            if let agentID = execution.agentId, !agentID.isEmpty {
                let agentName = model.agents.first { $0.id == agentID }?.displayName ?? agentID
                TimerExecutionField(title: "Agent", value: Text(verbatim: agentName))
            }
            TimerExecutionField(title: "触发方式", value: execution.triggerTitle)
            timeField("触发时间", timestamp: execution.triggeredAt)
            timeField("开始时间", timestamp: execution.startedAt)
            timeField("结束时间", timestamp: execution.finishedAt)
        }
        .padding(14)
        .sophiaRecordListStyle()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("timer-history-detail")
    }

    private func timeField(_ title: LocalizedStringKey, timestamp: String?) -> some View {
        TimerExecutionField(title: title, value: Text(timerExecutionDate(timestamp, calendar: calendar).full))
    }

    private func loadGraphError() async {
        guard let jobID = graphErrorJobID else { return }
        let revision = model.connectionRevision
        isLoadingGraphError = true
        defer {
            if !Task.isCancelled, model.connectionRevision == revision { isLoadingGraphError = false }
        }
        do {
            let response = try await model.graphRunStatus(jobID: jobID)
            guard !Task.isCancelled, model.connectionRevision == revision else { return }
            let detail = [response.run?.lastError?.fullDetail, response.progress?.lastError, response.run?.progress?.lastError]
                .compactMap { $0 }.first { !$0.isEmpty }
            if let detail { graphError = PresentedError(title: "定时任务执行错误", detail: detail) }
        } catch {
            guard !Task.isCancelled, model.connectionRevision == revision else { return }
            if let apiError = error as? APIError {
                graphError = PresentedError(title: apiError.summary, detail: apiError.detail)
            } else {
                graphError = PresentedError(title: "定时任务执行错误", detail: String(describing: error))
            }
        }
    }
}

private struct TimerExecutionBadge: View {
    let status: String

    var body: some View {
        SophiaRecordStatus(
            title: timerExecutionStatus(status),
            tint: SophiaTheme.statusColor(status),
            isRunning: status == "running",
            emphasized: status != "completed" && status != "stopped"
        )
        .layoutPriority(1)
    }
}

private extension TimerExecution {
    var linkedJobID: String? {
        guard detailsError == nil, let jobId, !jobId.isEmpty else { return nil }
        return jobId
    }

    var triggerTitle: Text {
        switch trigger {
        case "automatic": Text("定时触发")
        case "manual": Text("手动触发")
        case "legacy": Text("存量记录")
        default: Text(verbatim: trigger.isEmpty ? "—" : trigger)
        }
    }

    var hasError: Bool { error?.isEmpty == false || detailsError?.isEmpty == false }

    var graphErrorJobID: String? {
        guard !hasError, kind == "graph", status == "failed" || status == "timedOut" else { return nil }
        return linkedJobID
    }

    var presentedError: PresentedError? {
        guard hasError else { return nil }
        let title = error?.isEmpty == false ? "定时任务执行错误" : "执行记录异常"
        let detail = [error, detailsError].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        return PresentedError(title: title, detail: detail)
    }
}

private func timerExecutionDate(
    _ value: String?, calendar: Calendar, summaryLocale: Locale? = nil
) -> (display: String, full: String) {
    guard let value, !value.isEmpty else { return ("—", "—") }
    guard let date = timerDateValue(value) else { return (value, value) }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = calendar
    formatter.timeZone = calendar.timeZone
    formatter.dateFormat = calendar.isDate(date, equalTo: .now, toGranularity: .year)
        ? "MM-dd HH:mm:ss"
        : "yyyy-MM-dd HH:mm:ss"
    let full = formatter.string(from: date)
    guard let locale = summaryLocale else { return (full, full) }

    formatter.dateFormat = "HH:mm"
    let time = formatter.string(from: date)
    if calendar.isDateInToday(date) {
        return (String(format: "今天 %@".localized(in: locale), time), full)
    }
    if calendar.isDateInYesterday(date) {
        return (String(format: "昨天 %@".localized(in: locale), time), full)
    }
    let dayFormat = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        .month(.abbreviated).day()
    return ("\(date.formatted(dayFormat)) \(time)", full)
}

private func timerExecutionStatus(_ status: String) -> String {
    switch status {
    case "accepted": "已受理".localizedForApp
    case "dispatching": "正在启动".localizedForApp
    case "pending": "待启动".localizedForApp
    case "running": "运行中".localizedForApp
    case "awaitingInput": "等待人工".localizedForApp
    case "recovering": "等待恢复".localizedForApp
    case "completed": "已完成".localizedForApp
    case "failed": "失败".localizedForApp
    case "stopped": "已停止".localizedForApp
    case "timedOut": "已超时".localizedForApp
    case "interrupted": "已中断".localizedForApp
    case "missed": "已错过".localizedForApp
    case "skipped": "并发跳过".localizedForApp
    default: status
    }
}
