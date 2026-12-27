import SwiftUI

struct ScheduledTasksView: View {
    struct Selection {
        var tab: ScheduledTasksTab = .plans
        var executionFilters = TimerHistoryFilters()

        mutating func showHistory(scheduleID: String) {
            executionFilters = TimerHistoryFilters(scheduleID: scheduleID)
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
                    environments: environments,
                    filters: $selection.executionFilters,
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
        .sheet(isPresented: $isCreating) {
            editor(schedule: nil)
                .presentationDetents([.large])
                .sophiaSheetStyle()
        }
        .sheet(item: $editingSchedule) {
            editor(schedule: $0)
                .presentationDetents([.large])
                .sophiaSheetStyle()
        }
        .sheet(item: $actionSchedule, onDismiss: {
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
        .sheet(item: $pendingEnable) { schedule in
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
                Text([environmentName(schedule.environmentId), schedule.agentId, schedule.workdir, schedule.aiProviderId, schedule.modelId].compactMap { $0 }.joined(separator: " · "))
                if let revision = schedule.providerRevision { Text(revision) }
                Text([schedule.runAt ?? schedule.cronExpr, schedule.timeZone, schedule.endDate].compactMap { $0 }.joined(separator: " · "))
            }
            .presentationDetents([.medium, .large])
            .sophiaSheetStyle()
        }
        .sheet(item: $error) {
            ErrorDetailView(error: $0)
        }
    }

    private var tabs: some View {
        Picker("定时任务", selection: $selection.tab) {
            Text("定时器").tag(ScheduledTasksTab.plans)
            Text("执行记录").tag(ScheduledTasksTab.executions)
        }
        .sophiaAdaptiveSegmentedPicker()
        .accessibilityIdentifier("timer-tabs")
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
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
                        HStack(alignment: .firstTextBaseline) {
                            Text("全部任务")
                                .font(.sophia(.detail, weight: .semibold))
                                .accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 8)
                            Text("\(schedules.count) 个")
                                .font(.sophia(.compact).monospacedDigit())
                        }
                        .foregroundStyle(SophiaTheme.secondaryText)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(SophiaTheme.elevated.opacity(0.48))
                        Divider().overlay(SophiaTheme.divider)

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
                                    .padding(.leading, 12)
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
            canExecute: canExecute,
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
                HStack(alignment: .top, spacing: 11) {
                    TimerRecordIcon(kind: schedule.kind)

                    VStack(alignment: .leading, spacing: 3) {
                        titleLayout {
                            Text(schedule.name)
                                .font(.sophia(.control, weight: .semibold))
                                .foregroundStyle(SophiaTheme.primaryText)
                                .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            SophiaRecordStatus(title: timerPlanStatus(schedule), tint: statusColor)
                                .layoutPriority(1)
                        }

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
                    Button { onOpenJob(latestJobID) } label: {
                        Group {
                            if isOpeningLatestJob {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(SophiaTheme.accentDeep)
                            } else {
                                Image(systemName: "arrow.up.right")
                                    .font(.sophia(.detail, weight: .semibold))
                                    .foregroundStyle(SophiaTheme.accentDeep)
                                    .padding(7)
                                    .background(SophiaTheme.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 7))
                            }
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(isOpeningLatestJob)
                    .accessibilityLabel(AppLanguage.localizedFormat("查看%@最近执行的 Job", schedule.name))
                    .accessibilityIdentifier("schedule-latest-job-\(schedule.id)")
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

    private var scheduleAccessibilityLabel: String {
        var values = [schedule.name, workflowName, timerPlan(schedule), timerPlanStatus(schedule)]
        if let nextRunAt = schedule.nextRunAt, schedule.enabled {
            values.append(AppLanguage.localizedFormat("下次 %@", scheduleDate(nextRunAt, zone: schedule.timeZone)))
        } else if schedule.runCount > 0 {
            values.append(AppLanguage.localizedFormat("已运行 %lld 次", Int64(schedule.runCount)))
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
            .foregroundStyle(isPrompt ? SophiaTheme.secondaryText : SophiaTheme.accentDeep)
            .frame(width: 32, height: 32)
            .background(
                isPrompt ? SophiaTheme.elevated : SophiaTheme.accent.opacity(0.10),
                in: RoundedRectangle(cornerRadius: 8)
            )
            .accessibilityHidden(true)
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
        .sheet(item: $error) { ErrorDetailView(error: $0) }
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
                Button("查看完整错误") { error = PresentedError(title: "查看完整错误".localizedForApp, detail: detail) }
                    .buttonStyle(.plain)
                    .foregroundStyle(SophiaTheme.failed)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("schedule-trigger-error")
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
            Text([environmentName, schedule.workdir, schedule.aiProviderId, schedule.modelId].compactMap { $0 }.joined(separator: " · "))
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
    let schedule: ScheduleInfo?
    let workflows: [GraphWorkflowSummary]
    let warnings: [GraphWorkflowWarning]
    let environments: [ExecutionEnvironmentInfo]
    let agents: [AgentSummary]
    let canExecute: (String?) -> Bool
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

    init(
        schedule: ScheduleInfo?,
        workflows: [GraphWorkflowSummary],
        warnings: [GraphWorkflowWarning],
        environments: [ExecutionEnvironmentInfo],
        agents: [AgentSummary],
        canExecute: @escaping (String?) -> Bool,
        onPreview: @escaping (ScheduleMutationRequest) async throws -> ScheduleInfo,
        onSave: @escaping (ScheduleMutationRequest) async throws -> Void
    ) {
        self.schedule = schedule
        self.workflows = workflows
        self.warnings = warnings
        self.environments = environments
        self.agents = agents
        self.canExecute = canExecute
        self.onPreview = onPreview
        self.onSave = onSave
        _name = State(initialValue: schedule?.name ?? "")
        let initialCron = schedule?.cronExpr.isEmpty == false ? schedule?.cronExpr ?? "0 9 * * *" : "0 9 * * *"
        _cronExpr = State(initialValue: initialCron)
        _frequency = State(initialValue: ["0 * * * *", "0 9 * * *", "0 9 * * 1"].contains(initialCron) ? initialCron : "")
        _enabled = State(initialValue: schedule?.enabled ?? true)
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
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    if let preview {
                        editorCard("确认执行配置", systemImage: "checkmark.circle") {
                            Text(preview.name)
                            Text(preview.prompt ?? [selectedWorkflow?.name ?? preview.graphWorkflowId, preview.workflowVersion].compactMap { $0 }.joined(separator: " · "))
                            Text([environmentName(preview.environmentId), agentName(preview.agentId), preview.workdir, preview.aiProviderId, preview.modelId].compactMap { $0 }.joined(separator: " · "))
                            if let revision = preview.providerRevision { Text(revision) }
                            Text([timerPlan(preview), preview.timeZone, preview.endDate].compactMap { $0 }.joined(separator: " · "))
                            LabeledContent("最大并发", value: String(preview.maxConcurrent ?? 1))
                            LabeledContent("最大执行次数", value: String(preview.maxRuns ?? 0))
                            if preview.kind == "prompt" { LabeledContent("运行超时", value: String(preview.timeout ?? 0)) }
                            Button("返回编辑") { self.preview = nil; pendingRequest = nil }
                                .accessibilityIdentifier("schedule-back-to-edit")
                        }
                    } else {
                        editorCard("任务", systemImage: "calendar.badge.clock") {
                            editorTextField("任务名称", text: $name, identifier: "schedule-name")
                            Picker("执行类型", selection: $kind) {
                                Text("Graph Workflow").tag("graph")
                                Text("Prompt").tag("prompt")
                            }
                            .sophiaAdaptiveSegmentedPicker()
                            .accessibilityIdentifier("schedule-kind")
                            if kind == "graph" {
                                selectionField(title: "Graph Workflow", value: workflows.first { $0.id == graphWorkflowId }?.name ?? graphWorkflowId,
                                               identifier: "schedule-workflow-picker") { picker = .workflow }
                            } else {
                                selectionField(title: "Agent", value: agentName(agentId) ?? agentId,
                                               identifier: "schedule-agent-picker") { picker = .agent }
                                TextField("Prompt", text: $prompt, axis: .vertical)
                                    .font(.sophia(.control))
                                    .padding(12)
                                    .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12))
                                    .accessibilityIdentifier("schedule-prompt")
                            }
                            cardDivider
                            Toggle("在本机启用", isOn: $enabled)
                                .font(.sophia(.control, weight: .medium))
                                .foregroundStyle(SophiaTheme.primaryText)
                                .toggleStyle(SophiaCheckmarkToggleStyle())
                                .disabled(!canExecute(kind) && schedule?.enabled != true)
                                .accessibilityIdentifier("schedule-enabled")
                        }

                        editorCard("执行计划", systemImage: "clock") {
                            Picker("执行计划", selection: $single) {
                                Text("重复").tag(false)
                                Text("单次").tag(true)
                            }
                            .sophiaAdaptiveSegmentedPicker()
                            .accessibilityIdentifier("schedule-timing")
                            editorTextField("时区（留空使用后端默认）", text: $timeZone, identifier: "schedule-time-zone")
                            if single {
                                SophiaDateFieldPair {
                                    SophiaCalendarDateField(
                                        title: "计划日期",
                                        selection: $runAt,
                                        identifier: "schedule-once",
                                        timeZone: scheduleTimeZone
                                    )
                                    SophiaTimeField(title: "计划时间", selection: $runAt, identifier: "schedule-once-time")
                                        .environment(\.timeZone, scheduleTimeZone)
                                }
                            } else {
                                Picker("重复频率", selection: $frequency) {
                                    Text("每小时").tag("0 * * * *")
                                    Text("每天 09:00").tag("0 9 * * *")
                                    Text("每周一 09:00").tag("0 9 * * 1")
                                    Text("自定义 Cron").tag("")
                                }
                                .font(.sophia(.control))
                                .accessibilityIdentifier("schedule-frequency")
                                if frequency.isEmpty {
                                    editorTextField("Cron 表达式", text: $cronExpr, identifier: "schedule-cron", monospaced: true)
                                }
                                SophiaCalendarDateField(
                                    title: "结束日期",
                                    value: $endDate,
                                    identifier: "schedule-end-date",
                                    timeZone: scheduleTimeZone
                                )
                                editorTextField("最大执行次数", text: $maxRuns, identifier: "schedule-max-runs")
                            }
                        }

                        editorCard("执行策略", systemImage: "slider.horizontal.3") {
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
                    }
                    if !warnings.isEmpty { warningsCard }
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 18)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(SophiaTheme.canvas)
            .sophiaNavigationTitle(schedule == nil ? "新增定时任务" : "编辑定时任务")
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button { save() } label: {
                    HStack(spacing: 8) {
                        if isSaving { ProgressView().tint(SophiaTheme.onAccent) }
                        Text(isSaving ? "正在保存…" : preview != nil && schedule?.enabled != true ? "确认并启用" : "保存定时任务")
                            .font(.sophia(.control, weight: .semibold))
                    }
                    .foregroundStyle(SophiaTheme.onAccent)
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
                    .background(SophiaTheme.accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(!isValid || isSaving)
                .opacity(!isValid || isSaving ? 0.45 : 1)
                .accessibilityIdentifier("schedule-save")
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(.ultraThinMaterial)
            }
            .interactiveDismissDisabled(isSaving)
        }
        .sheet(item: $error) {
            ErrorDetailView(error: $0)
        }
        .onChange(of: kind) { _, newKind in
            if schedule == nil { enabled = canExecute(newKind) }
        }
        .onChange(of: frequency) { _, rule in if !rule.isEmpty { cronExpr = rule } }
        .onAppear { if schedule == nil { enabled = canExecute(kind) } }
        .sheet(item: $picker) { target in
            switch target {
            case .workflow:
                SophiaChoiceSheet(
                    title: "选择 Graph Workflow",
                    choices: workflows.map { SophiaChoice(id: $0.id, title: $0.name) },
                    selection: $graphWorkflowId,
                    accessibilityPrefix: "schedule-workflow-option"
                )
                .presentationDetents([.medium, .large])
                .sophiaSheetStyle()
            case .agent:
                SophiaChoiceSheet(
                    title: "选择 Agent",
                    choices: agents.map { SophiaChoice(id: $0.id, title: $0.displayName) },
                    selection: $agentId,
                    accessibilityPrefix: "schedule-agent-option"
                )
                .presentationDetents([.medium, .large])
                .sophiaSheetStyle()
            }
        }
    }

    private func environmentName(_ id: String?) -> String {
        guard let id, id != "local" else { return "本机".localizedForApp }
        return environments.first { $0.id == id }?.displayName ?? id
    }

    private var selectedWorkflow: GraphWorkflowSummary? { workflows.first { $0.id == graphWorkflowId } }
    private var scheduleTimeZone: TimeZone { TimeZone(identifier: timeZone) ?? .current }

    private func agentName(_ id: String?) -> String? {
        agents.first { $0.id == id }?.displayName ?? id
    }

    private var isValid: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        (single || !cronExpr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) &&
        (kind == "graph" ? !graphWorkflowId.isEmpty : (!agentId.isEmpty && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)) &&
        (single || maxRuns.isEmpty || Int(maxRuns).map { $0 >= 0 } == true)

    }

    private func editorCard<Content: View>(_ title: String, systemImage: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(title.localizedForApp, systemImage: systemImage)
                .font(.sophia(.regular, weight: .semibold))
                .foregroundStyle(SophiaTheme.primaryText)
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SophiaTheme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(SophiaTheme.divider.opacity(0.8)))
    }

    private func editorTextField(_ title: String, text: Binding<String>, identifier: String, monospaced: Bool = false) -> some View {
        let localizedTitle = title.localizedForApp
        return VStack(alignment: .leading, spacing: 6) {
            Text(localizedTitle)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
            TextField(localizedTitle, text: text, prompt: Text(localizedTitle).foregroundColor(SophiaTheme.secondaryText))
                .font(monospaced ? .sophia(.control, weight: .medium, design: .monospaced) : .sophia(.control, weight: .medium))
                .foregroundStyle(SophiaTheme.primaryText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .frame(minHeight: 48)
                .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityIdentifier(identifier)
        }
    }

    private func selectionField(
        title: String,
        value: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title.localizedForApp)
                .font(.sophia(.detail, weight: .semibold))
                .foregroundStyle(SophiaTheme.secondaryText)
            Button(action: action) {
                HStack {
                    Text(value.isEmpty ? "请选择".localizedForApp : value)
                        .font(.sophia(.control, weight: .medium))
                        .foregroundStyle(value.isEmpty ? SophiaTheme.secondaryText : SophiaTheme.primaryText)
                        .lineLimit(2)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.sophia(.compact, weight: .bold))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .frame(minHeight: 48)
                .background(SophiaTheme.elevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(identifier)
        }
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
        isSaving = true
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = scheduleTimeZone
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
        let isPrompt = kind == "prompt"
        let sameWorkflow = schedule != nil && schedule?.kind != "prompt" && schedule?.graphWorkflowId == graphWorkflowId
        // Empty strings clear old overrides on edit. A legacy workflow may still use its saved binding.
        let clearsOverrides = schedule != nil && (isPrompt || !sameWorkflow)
        let request = ScheduleMutationRequest(
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            cronExpr: single ? "" : cronExpr.trimmingCharacters(in: .whitespacesAndNewlines),
            enabled: enabled,
            graphWorkflowId: isPrompt ? "" : graphWorkflowId,
            agentId: isPrompt ? agentId : clearsOverrides ? "" : nil,
            workdir: clearsOverrides ? "" : nil,
            maxConcurrent: maxConcurrent,
            timeout: isPrompt ? timeout : 0,
            kind: kind, prompt: isPrompt ? prompt : "",
            aiProviderId: clearsOverrides ? "" : nil, modelId: clearsOverrides ? "" : nil,
            runAt: single ? formatter.string(from: runAt) : "", timeZone: timeZone,
            endDate: single ? "" : endDate, maxRuns: single ? 0 : Int(maxRuns) ?? 0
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

private enum SchedulePickerTarget: String, Identifiable {
    case workflow
    case agent
    var id: String { rawValue }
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

struct TimerHistoryFilters: Equatable {
    var scheduleID = ""
    var agentID = ""
    var environmentID = ""
    var status = ""
}

private struct TimerHistoryQuery: Equatable {
    let filters: TimerHistoryFilters
    let connectionRevision: UInt64
}

private struct TimerHistoryView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let schedules: [ScheduleInfo]
    let environments: [ExecutionEnvironmentInfo]
    @Binding var filters: TimerHistoryFilters
    let openingJobID: String?
    let openJob: (String) -> Void

    @State private var executions: [TimerExecution] = []
    @State private var loadedQuery: TimerHistoryQuery?
    @State private var nextCursor = ""
    @State private var requestID = UUID()
    @State private var isLoading = true
    @State private var error: PresentedError?
    @State private var filter: TimerHistoryFilter?

    private var query: TimerHistoryQuery {
        TimerHistoryQuery(filters: filters, connectionRevision: model.connectionRevision)
    }

    private var visibleExecutions: [TimerExecution] {
        loadedQuery == query ? executions : []
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                filterBar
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
            .padding(.top, 4)
            .padding(.bottom, 12)
        }
        .refreshable { await load(reset: true) }
        .task(id: query) {
            if loadedQuery != query { await load(reset: true) }
        }
        .sheet(item: $filter) { field in
            SophiaChoiceSheet(title: field.title, choices: choices(field), selection: binding(field),
                                accessibilityPrefix: "timer-history-choice")
                .presentationDetents([.medium, .large])
                .sophiaSheetStyle()
        }
        .sheet(item: $error) {
            ErrorDetailView(error: $0)
        }
    }

    private var filterBar: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            filterButton(
                filters.scheduleID.isEmpty
                    ? "全部定时器".localizedForApp
                    : schedules.first { $0.id == filters.scheduleID }?.name ?? filters.scheduleID,
                field: .schedule, isActive: !filters.scheduleID.isEmpty
            )
            filterButton(
                filters.agentID.isEmpty
                    ? "全部Agent".localizedForApp
                    : model.agents.first { $0.id == filters.agentID }?.displayName ?? filters.agentID,
                field: .agent, isActive: !filters.agentID.isEmpty
            )
            if environments.count > 1 || !filters.environmentID.isEmpty {
                ExecutionEnvironmentPicker(environments: environments, selection: $filters.environmentID,
                                           allowsAll: true, identifier: "timer-filter-environment",
                                           choiceIdentifier: "timer-history-choice")
            }
            filterButton(
                filters.status.isEmpty ? "全部状态".localizedForApp : timerExecutionStatus(filters.status),
                field: .status, isActive: !filters.status.isEmpty
            )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func filterButton(_ title: String, field: TimerHistoryFilter, isActive: Bool) -> some View {
        Button { filter = field } label: {
            HStack(spacing: 5) {
                Text(title)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                Image(systemName: "chevron.down")
                    .font(.sophia(.compact, weight: .semibold))
            }
            .font(.sophia(.detail, weight: .medium))
            .foregroundStyle(isActive ? SophiaTheme.accentDeep : SophiaTheme.secondaryText)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(isActive ? SophiaTheme.accent.opacity(0.12) : SophiaTheme.surface, in: Capsule())
            .overlay {
                Capsule().strokeBorder(isActive ? SophiaTheme.accent.opacity(0.3) : SophiaTheme.divider)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(LocalizedStringKey(field.title)))
        .accessibilityValue(Text(title))
        .accessibilityIdentifier("timer-filter-\(field.rawValue)")
    }

    private func choices(_ field: TimerHistoryFilter) -> [SophiaChoice] {
        let all = SophiaChoice(id: "", title: "全部".localizedForApp)
        switch field {
        case .schedule: return [all] + schedules.map { SophiaChoice(id: $0.id, title: $0.name) }
        case .agent: return [all] + model.agents.map { SophiaChoice(id: $0.id, title: $0.displayName) }
        case .status:
            let values = [
                "accepted", "dispatching", "pending", "running", "awaitingInput", "recovering",
                "completed", "failed", "stopped", "timedOut", "interrupted", "skipped", "missed"
            ]
            return [all] + values.map { SophiaChoice(id: $0, title: timerExecutionStatus($0)) }
        }
    }

    private func binding(_ field: TimerHistoryFilter) -> Binding<String> {
        switch field {
        case .schedule: return $filters.scheduleID
        case .agent: return $filters.agentID
        case .status: return $filters.status
        }
    }

    private var executionList: some View {
        let rows = visibleExecutions
        return LazyVStack(spacing: 0) {
            ForEach(rows) { execution in
                TimerExecutionRow(
                    execution: execution,
                    timeZone: execution.configuration?.timeZone ?? schedules.first { $0.id == execution.scheduleId }?.timeZone,
                    isOpeningJob: openingJobID != nil && openingJobID == execution.linkedJobID,
                    openJob: openJob,
                    showError: { detail in
                        error = PresentedError(title: "查看完整错误".localizedForApp, detail: detail)
                    }
                )
                if execution.id != rows.last?.id {
                    Divider().overlay(SophiaTheme.divider)
                        .padding(.leading, 12)
                }
            }
        }
        .sophiaRecordListStyle()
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
                scheduleId: requestedQuery.filters.scheduleID, agentId: requestedQuery.filters.agentID,
                status: requestedQuery.filters.status, cursor: reset ? "" : nextCursor,
                environmentID: requestedQuery.filters.environmentID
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

private struct TimerExecutionRow: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let execution: TimerExecution
    let timeZone: String?
    let isOpeningJob: Bool
    let openJob: (String) -> Void
    let showError: (String) -> Void

    var body: some View {
        let titleLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 6))
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                TimerRecordIcon(kind: execution.kind)
                VStack(alignment: .leading, spacing: 3) {
                    titleLayout {
                        Text(execution.name)
                            .font(.sophia(.control, weight: .semibold))
                            .foregroundStyle(SophiaTheme.primaryText)
                            .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        TimerExecutionBadge(status: execution.status)
                    }
                    Text(execution.metadata(agents: model.agents))
                        .font(.sophia(.compact))
                        .foregroundStyle(SophiaTheme.secondaryText)
                }
            }

            HStack(alignment: .center, spacing: 4) {
                executionTimes
                    .frame(maxWidth: .infinity, alignment: .leading)
                if model.can("job.read"), let jobID = execution.linkedJobID {
                    Button { openJob(jobID) } label: {
                        Group {
                            if isOpeningJob {
                                ProgressView().controlSize(.small).tint(SophiaTheme.accentDeep)
                            } else {
                                Image(systemName: "arrow.up.right")
                                    .font(.sophia(.detail, weight: .semibold))
                                    .foregroundStyle(SophiaTheme.accentDeep)
                                    .padding(7)
                                    .background(SophiaTheme.accent.opacity(0.10), in: RoundedRectangle(cornerRadius: 7))
                            }
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(isOpeningJob)
                    .accessibilityLabel("打开 Job")
                    .accessibilityIdentifier("timer-open-job-\(execution.id)")
                }
            }

            let errors = [execution.error, execution.detailsError].compactMap { $0 }.filter { !$0.isEmpty }
            if !errors.isEmpty {
                Button { showError(errors.joined(separator: "\n\n")) } label: {
                    Label("查看完整错误", systemImage: "exclamationmark.circle")
                        .font(.sophia(.detail, weight: .medium))
                        .foregroundStyle(SophiaTheme.failed)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("timer-execution-error-\(execution.id)")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("timer-execution-\(execution.id)")
    }

    private var executionTimes: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 12) {
                timeFields
            }
            .fixedSize(horizontal: true, vertical: false)

            VStack(alignment: .leading, spacing: 6) {
                timeFields
            }
        }
    }

    @ViewBuilder
    private var timeFields: some View {
        timeField("触发时间", timestamp: execution.triggeredAt)
        timeField("开始时间", timestamp: execution.startedAt)
        timeField("结束时间", timestamp: execution.finishedAt)
    }

    private func timeField(_ title: LocalizedStringKey, timestamp: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.sophia(.compact))
                .foregroundStyle(SophiaTheme.secondaryText)
            Text(timerExecutionDate(timestamp, zone: timeZone))
                .font(.sophia(.compact, weight: .semibold).monospacedDigit())
                .foregroundStyle(SophiaTheme.primaryText)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct TimerExecutionBadge: View {
    let status: String

    var body: some View {
        SophiaRecordStatus(
            title: timerExecutionStatus(status),
            tint: SophiaTheme.statusColor(status),
            isRunning: status == "running"
        )
        .layoutPriority(1)
    }
}

private extension TimerExecution {
    var linkedJobID: String? {
        guard detailsError == nil, let jobId, !jobId.isEmpty else { return nil }
        return jobId
    }

    func metadata(agents: [AgentSummary]) -> String {
        let kindTitle = kind == "prompt" ? "Prompt" : "Graph Workflow"
        let triggerTitle: String
        switch trigger {
        case "manual": triggerTitle = "立即运行".localizedForApp
        case "legacy": triggerTitle = "存量记录".localizedForApp
        default: triggerTitle = "自动运行".localizedForApp
        }
        let agentName = agents.first { $0.id == agentId }?.displayName ?? agentId
        return [kindTitle, triggerTitle, agentName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

private func timerExecutionDate(_ value: String?, zone: String?) -> String {
    guard let value, !value.isEmpty else { return "—" }
    guard let date = timerDateValue(value) else { return value }
    let timeZone = zone.flatMap(TimeZone.init(identifier:)) ?? .current
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = calendar
    formatter.timeZone = timeZone
    formatter.dateFormat = calendar.isDate(date, equalTo: .now, toGranularity: .year)
        ? "MM-dd HH:mm:ss"
        : "yyyy-MM-dd HH:mm:ss"
    return formatter.string(from: date)
}

private enum TimerHistoryFilter: String, Identifiable {
    case schedule, agent, status
    var id: String { rawValue }
    var title: String {
        switch self {
        case .schedule: "选择定时器"
        case .agent: "选择运行空间"
        case .status: "选择执行状态"
        }
    }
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
