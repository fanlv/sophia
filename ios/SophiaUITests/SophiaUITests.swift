import XCTest
import UIKit

@MainActor
final class SophiaUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUpWithError() throws {
        continueAfterFailure = false
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .landscapeLeft
        }
    }

    func testOnboardingValidatesAddressAndShowsCompleteError() {
        app.launchArguments = ["--ui-testing-onboarding"]
        app.launch()

        let server = app.textFields["connection-server"]
        XCTAssertTrue(server.waitForExistence(timeout: 5))
        server.tap()
        server.clearAndTypeText("not-a-url")
        app.textFields["connection-username"].tap()
        app.textFields["connection-username"].typeText("admin")
        app.secureTextFields["connection-password"].tap()
        app.secureTextFields["connection-password"].typeText("test-password")
        app.buttons["connection-submit"].tap()

        let errorSheet = app.navigationBars["服务地址无效"]
        XCTAssertTrue(errorSheet.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "当前值：not-a-url")).firstMatch.exists)
        let copy = app.buttons["error-detail-copy"]
        XCTAssertTrue(copy.exists)
        copy.tap()
        XCTAssertEqual(copy.label, "已复制")
        app.dismissSheet(using: errorSheet)
        XCTAssertTrue(server.waitForExistence(timeout: 2))
    }

    func testDashboardNavigationAndAgentMentions() {
        launchDashboard()

        XCTAssertFalse(app.tabBars.firstMatch.exists)
        let title = app.buttons["home-agent-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let sidebarToggle = app.buttons["group-chat-sidebar-toggle"]
        let usesWorkspace = sidebarToggle.exists
        let homeBar = app.navigationBars["Sophia Studio"]
        let controls: XCUIElement = usesWorkspace ? app : homeBar
        let connectionStatus = controls.buttons["connection-status-button"]
        let settings = controls.buttons["home-settings-button"]
        let compact = controls.buttons["home-compact-messages"]
        XCTAssertEqual(title.label, "Sophia Studio")
        XCTAssertTrue(title.isHittable)
        XCTAssertTrue(connectionStatus.exists)
        XCTAssertTrue(settings.isHittable)
        XCTAssertTrue(compact.isHittable)
        if usesWorkspace {
            XCTAssertLessThan(sidebarToggle.frame.midX, title.frame.midX)
            XCTAssertLessThan(compact.frame.midY, connectionStatus.frame.midY)
            XCTAssertLessThan(connectionStatus.frame.midY, settings.frame.midY)
        } else {
            XCTAssertLessThan(title.frame.midX, compact.frame.midX)
            XCTAssertEqual(compact.frame.midY, settings.frame.midY, accuracy: 1)
            XCTAssertEqual(settings.frame.midX - compact.frame.midX, 44, accuracy: 2)
            XCTAssertEqual(homeBar.buttons.count, 4)
        }
        XCTAssertFalse(app.buttons["new-conversation-button"].exists)

        let workflow = app.buttons["new-graph-workflow-button"]
        XCTAssertFalse(app.buttons["home-more-menu"].exists)
        var previousFrame: CGRect?
        let shortcutIDs = usesWorkspace ? [
            "new-graph-workflow-button", "home-scheduled-tasks-button", "home-stats-button",
            "task-list-button", "chat-agent-files", "chat-terminal"
        ] : [
            "task-list-button", "new-graph-workflow-button", "home-scheduled-tasks-button", "home-stats-button",
            "chat-terminal", "chat-agent-files"
        ]
        for identifier in shortcutIDs {
            let button = app.buttons[identifier]
            XCTAssertTrue(button.exists, identifier)
            if !usesWorkspace { XCTAssertGreaterThanOrEqual(button.frame.minY, homeBar.frame.maxY - 1) }
            if let previousFrame {
                XCTAssertTrue(button.frame.midY > previousFrame.midY + 1 ||
                    (abs(button.frame.midY - previousFrame.midY) <= 1 && button.frame.minX >= previousFrame.maxX - 1), identifier)
            }
            previousFrame = button.frame
        }
        XCTAssertTrue(app.buttons["chat-terminal"].isEnabled)
        XCTAssertTrue(app.buttons["chat-agent-files"].isEnabled)
        workflow.tap()
        let workflowBack = app.navigationBars["创建 Graph Workflow 任务"].buttons["返回"]
        XCTAssertTrue(workflowBack.waitForExistence(timeout: 3))
        workflowBack.tap()
        XCTAssertTrue(workflow.waitForExistence(timeout: 3))
        XCTAssertFalse(app.navigationBars["任务列表"].exists)

        XCTAssertFalse(app.buttons["new-task-configuration"].exists)
        XCTAssertTrue(app.buttons["stats-system-summary"].exists)
        XCTAssertFalse(app.staticTexts["优化 iOS 交互体验"].exists)

        let composer = app.textViews["group-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 3))
        checkComposerLayout(
            editor: composer,
            environmentID: "group-chat-execution-environment",
            historyID: "group-chat-message-history",
            attachmentID: "group-chat-attachment",
            sendID: "group-chat-send"
        )
        XCTAssertFalse(app.buttons["group-chat-agent-selector"].exists)
        XCTAssertFalse(app.buttons["group-chat-mention-button"].exists)
        composer.tap()
        composer.typeText("@")
        let mentionLab = app.buttons["group-chat-composer-agent-agent-lab"]
        XCTAssertTrue(mentionLab.waitForExistence(timeout: 3))
        mentionLab.tap()
        XCTAssertEqual(composer.value as? String, "@实验室 ")
        composer.typeText("@")
        let mentionStudio = app.buttons["group-chat-composer-agent-agent-studio"]
        XCTAssertTrue(mentionStudio.waitForExistence(timeout: 3))
        mentionStudio.tap()
        XCTAssertEqual(composer.value as? String, "@实验室 @Sophia Studio ")

        connectionStatus.tap()
        XCTAssertTrue(app.navigationBars["连接状态"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.staticTexts["连接正常"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["connection-server-build-time"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["connection-build-commit-time"].exists)
    }

    func testComposerOpensMachineResourcesSheet() {
        launchDashboard()

        let summary = app.buttons["stats-system-summary"]
        let sheet = app.navigationBars["机器资源"]
        XCTAssertTrue(summary.waitForExistence(timeout: 5))
        let readings = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "CPU 24% · 内存 42% · 磁盘 可用 373 GB"), object: summary
        )
        XCTAssertEqual(XCTWaiter.wait(for: [readings], timeout: 3), .completed)
        for position in [0.15, 0.5, 0.85] {
            summary.coordinate(withNormalizedOffset: CGVector(dx: position, dy: 0.5)).tap()
            XCTAssertTrue(sheet.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["Apple M4"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["内存"].exists)
            XCTAssertTrue(app.staticTexts["磁盘"].exists)
            XCTAssertTrue(app.staticTexts["/System/Volumes/Data"].isHittable)

            let refresh = app.buttons["stats-system-refresh"]
            XCTAssertTrue(refresh.isHittable)
            refresh.tap()
            XCTAssertTrue(app.staticTexts["23.7%"].exists)
            sheet.buttons["stats-system-panel-close"].tap()
            XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
        }
    }

    func testHomeOmitsJobDetails() {
        launchDashboard()
        let jobDetails = app.buttons["job-details-button"]
        XCTAssertFalse(jobDetails.exists)

        openStudioConversationHome()
        XCTAssertFalse(jobDetails.exists)
    }

    func testTaskListNavigationAndAgentFilter() {
        launchDashboard()

        app.openTaskList()
        let listBar = app.navigationBars["任务列表"]
        XCTAssertFalse(listBar.buttons["connection-status-button"].exists)
        XCTAssertFalse(listBar.buttons["stats-system-summary"].exists)
        XCTAssertFalse(listBar.buttons["new-graph-workflow-button"].exists)
        XCTAssertFalse(app.buttons["dashboard-new-conversation"].exists)
        XCTAssertFalse(app.buttons["jobs-push-messages"].exists)
        XCTAssertFalse(app.searchFields.firstMatch.exists)
        XCTAssertTrue(app.staticTexts["优化 iOS 交互体验"].exists)
        XCTAssertTrue(app.staticTexts["发布前检查流水线"].exists)
        XCTAssertFalse(app.staticTexts["组件回归检查"].exists)
        XCTAssertFalse(app.scrollViews["task-list-scroll"].staticTexts["连接正常"].exists)

        let agentSelector = listBar.buttons["agent-selector"]
        let hideScheduledJobs = listBar.buttons["hide-scheduled-jobs-toggle"]
        XCTAssertTrue(agentSelector.isHittable)
        XCTAssertTrue(hideScheduledJobs.isHittable)
        XCTAssertLessThan(agentSelector.frame.maxX, listBar.frame.midX)
        XCTAssertGreaterThan(hideScheduledJobs.frame.minX, listBar.frame.midX)
        XCTAssertEqual(hideScheduledJobs.label, "显示定时任务")
        hideScheduledJobs.tap()
        XCTAssertTrue(app.staticTexts["组件回归检查"].waitForExistence(timeout: 2))
        XCTAssertEqual(hideScheduledJobs.label, "隐藏定时任务")

        agentSelector.tap()
        app.buttons["agent-filter-agent-lab"].tap()
        XCTAssertTrue(app.staticTexts["组件回归检查"].waitForExistence(timeout: 2))
        XCTAssertFalse(app.staticTexts["优化 iOS 交互体验"].exists)

        agentSelector.tap()
        app.buttons["agent-filter-all"].tap()
        XCTAssertTrue(app.staticTexts["发布前检查流水线"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.staticTexts["优化 iOS 交互体验"].exists)

        hideScheduledJobs.tap()
        XCTAssertTrue(app.staticTexts["组件回归检查"].waitForNonExistence(timeout: 2))
        XCTAssertEqual(hideScheduledJobs.label, "显示定时任务")

        app.closeTaskList()
        XCTAssertTrue(app.textViews["group-chat-composer"].waitForExistence(timeout: 3))
    }

    func testDashboardCompactJobRowActions() {
        launchDashboard()

        app.openTaskList()
        let row = app.buttons["job-job-chat-running"]
        XCTAssertTrue(row.label.contains("运行中"))
        let more = app.buttons["job-more-job-chat-running"]
        XCTAssertTrue(more.exists)
        more.tap()
        XCTAssertTrue(app.buttons["job-action-pin"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.buttons["job-action-rename"].exists)
        XCTAssertTrue(app.buttons["job-action-delete"].exists)
    }

    func testConversationAndSettingsFlows() {
        launchDashboard()
        openStudioConversationHome()

        let homeBar = app.navigationBars["优化 iOS 交互体验"]
        let title = homeBar.staticTexts["home-conversation-title"]
        let settings = homeBar.buttons["home-settings-button"]
        let newConversation = homeBar.buttons["new-conversation-button"]
        XCTAssertTrue(settings.waitForExistence(timeout: 3))
        XCTAssertTrue(newConversation.exists)
        XCTAssertLessThan(newConversation.frame.midX, settings.frame.midX)
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertEqual(title.label, "优化 iOS 交互体验")
        XCTAssertEqual(homeBar.buttons.count, 3)
        XCTAssertFalse(app.descendants(matching: .any)["main-tab-bar"].exists)
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        XCTAssertTrue(app.textViews["chat-composer"].exists)
        XCTAssertTrue(app.buttons["chat-send"].isHittable)
        let timeline = app.scrollViews["chat-timeline"]
        let agentContext = app.buttons["agent-footer"]
        XCTAssertFalse(app.buttons["home-more-menu"].exists)
        XCTAssertFalse(app.buttons["new-task-agent-files"].exists)
        XCTAssertFalse(app.buttons["new-task-terminal"].exists)
        for identifier in [
            "task-list-button", "new-graph-workflow-button", "home-scheduled-tasks-button", "home-stats-button",
            "chat-terminal", "chat-agent-files"
        ] {
            let button = app.buttons[identifier]
            XCTAssertTrue(button.isHittable)
            XCTAssertGreaterThanOrEqual(button.frame.minY, homeBar.frame.maxY - 1)
        }
        let firstUserMessage = app.descendants(matching: .any)["chat-message-preview-user"]
        XCTAssertTrue(timeline.exists)
        XCTAssertTrue(agentContext.exists)
        XCTAssertTrue(firstUserMessage.exists)
        let firstMessageTopGap = firstUserMessage.frame.minY - agentContext.frame.maxY
        if firstMessageTopGap >= 44 {
            let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            attachment.name = "聊天页首条消息顶部间距"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        XCTAssertLessThan(
            firstMessageTopGap,
            44,
            "内容不足一屏时，第一条用户消息应紧接 Agent 信息。Agent \(agentContext.frame)，消息 \(firstUserMessage.frame)"
        )
        XCTAssertTrue(app.staticTexts["已完成第一轮检查。运行状态和操作反馈都已同步。"].exists)
        XCTAssertTrue(app.staticTexts["本机 · TraeCode · GPT-5.6 · 标准"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["ASSISTANT"].exists)
        XCTAssertTrue(timeline.descendants(matching: .any)["AI 正在思考"].firstMatch.exists)
        XCTAssertFalse(app.staticTexts["当前轮次运行中，新消息会保存到服务端队列并按顺序发送。"].exists)
        app.terminate()
        app.launchArguments.append("--preserve-ui-test-defaults")
        app.launch()
        XCTAssertTrue(app.textViews["group-chat-composer"].waitForExistence(timeout: 5))
        openStudioConversationHome()

        XCTAssertTrue(app.staticTexts["home-conversation-title"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["home-conversation-title"].label, "优化 iOS 交互体验")
        XCTAssertTrue(app.staticTexts["已完成第一轮检查。运行状态和操作反馈都已同步。"].exists)
        XCTAssertTrue(app.textViews["chat-composer"].exists)
        XCTAssertFalse(app.buttons["job-job-chat-running"].exists)

        let agentFooter = app.buttons["agent-footer"]
        agentFooter.tap()
        XCTAssertEqual(app.buttons["home-agent-agent-studio"].value as? String, "已选择")
        app.buttons["home-agent-agent-lab"].tap()
        XCTAssertTrue(app.textViews["new-conversation-message"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.scrollViews["chat-timeline"].exists)
        XCTAssertTrue(agentFooter.label.contains("实验室"))
        agentFooter.tap()
        XCTAssertEqual(app.buttons["home-agent-agent-lab"].value as? String, "已选择")
        app.buttons["home-agent-agent-studio"].tap()
        XCTAssertTrue(app.staticTexts["home-conversation-title"].waitForExistence(timeout: 5))

        app.openHomeAction("home-settings-button")
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["https://quartet.example.test/"].exists)
        let taskPush = app.descendants(matching: .any).matching(identifier: "settings-task-push-toggle").firstMatch
        let pushMessages = app.buttons["settings-push-messages"]
        XCTAssertTrue(taskPush.exists, app.debugDescription)
        XCTAssertTrue(taskPush.label.contains("已停用"))
        XCTAssertEqual(taskPush.frame.height, pushMessages.frame.height, accuracy: 1)
        pushMessages.tap()
        XCTAssertTrue(app.navigationBars["推送消息"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["暂无推送消息"].exists)
        let unread = app.buttons["push-messages-read-filter-unread"]
        XCTAssertTrue(unread.exists)
        unread.tap()
        XCTAssertTrue(app.staticTexts["暂无未读推送消息"].exists)
        app.buttons["push-messages-read-filter-read"].tap()
        XCTAssertTrue(app.staticTexts["暂无已读推送消息"].exists)
        XCTAssertFalse(app.searchFields.firstMatch.exists)
        app.navigationBars.buttons["返回"].tap()
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))
        let logout = app.buttons["settings-logout"]
        for _ in 0..<4 where !logout.isHittable { app.swipeUp() }
        XCTAssertTrue(logout.isHittable)
        logout.tap()
        let confirmLogout = app.buttons["settings-logout-confirm"]
        XCTAssertTrue(confirmLogout.waitForExistence(timeout: 3))
        confirmLogout.tap()
        XCTAssertTrue(app.buttons["connection-submit"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.textFields["connection-server"].value as? String, "https://quartet.example.test/")
        XCTAssertEqual(app.textFields["connection-username"].value as? String, "admin")
        XCTAssertEqual(app.secureTextFields["connection-password"].value as? String, "请输入密码")
    }

    func testExecutionEnvironmentSettingsHasOneBackButton() {
        launchDashboard()
        app.openHomeAction("home-settings-button")
        let settingsBar = app.navigationBars["设置"]
        XCTAssertTrue(settingsBar.waitForExistence(timeout: 3))

        let entry = app.buttons["settings-execution-environments"]
        for _ in 0..<4 where !entry.isHittable { app.swipeUp() }
        XCTAssertTrue(entry.isHittable)
        entry.tap()

        let bar = app.navigationBars["执行环境"]
        XCTAssertTrue(bar.waitForExistence(timeout: 3))
        let backButtons = bar.buttons.matching(identifier: "返回")
        XCTAssertEqual(backButtons.count, 1)
        XCTAssertTrue(app.buttons["execution-environment-local"].waitForExistence(timeout: 3))
        backButtons.firstMatch.tap()
        XCTAssertTrue(settingsBar.waitForExistence(timeout: 3))
    }

    func testLongChatFirstMessageStartsNearNavigationBar() {
        app.launchArguments = ["--ui-testing-chat-layout"]
        app.launch()

        openRunningChat()

        let navigationBar = app.navigationBars["优化 iOS 交互体验"]
        let agentContext = app.buttons["agent-footer"]
        let timeline = app.scrollViews["chat-timeline"]
        let firstUserMessage = app.descendants(matching: .any)["chat-message-preview-user"]
        XCTAssertTrue(navigationBar.waitForExistence(timeout: 5))
        XCTAssertTrue(agentContext.exists)
        XCTAssertTrue(timeline.exists)
        XCTAssertTrue(firstUserMessage.exists)

        // 长对话默认从最新消息打开；滚到最顶部后再检查首条消息，
        // 覆盖真机截图中「顶部翻页哨兵把消息下推」的实际路径。
        for _ in 0..<8 {
            timeline.swipeDown()
        }

        let firstMessageTopGap = firstUserMessage.frame.minY - agentContext.frame.maxY
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "长对话首条消息顶部间距"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertGreaterThanOrEqual(firstMessageTopGap, -1)
        XCTAssertLessThan(
            firstMessageTopGap,
            44,
            "长对话滚到顶部后，第一条用户消息应贴近 Agent 信息。Agent \(agentContext.frame)，消息 \(firstUserMessage.frame)"
        )
    }

    func testGroupChatBackToBottomAndAutomaticHistory() {
        app.launchArguments = ["--ui-testing-group-chat-history"]
        app.launch()

        let timeline = app.scrollViews["group-chat-timeline"]
        let latest = app.staticTexts["Group timeline message 30"]
        let firstRecent = app.staticTexts["Group timeline message 11"]
        let earlier = app.staticTexts["Group timeline message 10"]
        let back = app.buttons["group-chat-back-to-bottom"]
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        XCTAssertTrue(latest.isHittable)
        XCTAssertFalse(back.exists)
        XCTAssertFalse(earlier.exists)

        timeline.swipeDown(velocity: .slow)
        XCTAssertTrue(back.waitForExistence(timeout: 3))
        XCTAssertEqual(back.label, "回到底部")
        let readingOffset = latest.frame.minY - timeline.frame.minY
        let keyboard = app.keyboards.firstMatch
        app.textViews["group-chat-composer"].tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 3))
        tapEmptyHomeActionBar()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 3))
        XCTAssertEqual(latest.frame.minY - timeline.frame.minY, readingOffset, accuracy: 8)
        XCTAssertTrue(back.exists)
        back.tap()
        XCTAssertTrue(latest.isHittable)
        XCTAssertFalse(back.exists)

        for _ in 0..<5 {
            timeline.swipeDown(velocity: .fast)
            if earlier.waitForExistence(timeout: 2) { break }
        }
        XCTAssertTrue(earlier.waitForExistence(timeout: 5))
        XCTAssertTrue(firstRecent.isHittable)
        XCTAssertLessThan(firstRecent.frame.minY - timeline.frame.minY, 60)
        timeline.swipeDown(velocity: .slow)
        XCTAssertTrue(earlier.isHittable)
        back.tap()
        XCTAssertTrue(latest.isHittable)
        XCTAssertFalse(back.exists)
    }

    func testGroupChatKeepsLatestMessageAlignedWhenKeyboardCloses() {
        app.launchArguments = ["--ui-testing-group-chat-keyboard"]
        app.launch()

        let timeline = app.scrollViews["group-chat-timeline"]
        let latest = app.buttons["chat-reply-process-job-30:session-30:reply-30:tool:tool-1"]
        let composer = app.textViews["group-chat-composer"]
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["running-chat-session-session-30"].exists)
        XCTAssertFalse(app.buttons["running-chat-sessions-view-all"].exists)
        XCTAssertTrue(latest.isHittable)
        let originalBottom = timeline.frame.maxY
        let originalGap = originalBottom - latest.frame.maxY

        for byDragging in [false, true] {
            composer.tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 3))
            XCTAssertLessThan(timeline.frame.maxY, originalBottom - 100)
            XCTAssertTrue(latest.isHittable)
            if byDragging {
                let start = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98))
                start.press(forDuration: 0.05, thenDragTo: end)
            } else {
                tapEmptyHomeActionBar()
            }
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 3))

            XCTAssertEqual(timeline.frame.maxY, originalBottom, accuracy: 8)
            XCTAssertEqual(timeline.frame.maxY - latest.frame.maxY, originalGap, accuracy: 8)
            XCTAssertTrue(latest.isHittable)
            XCTAssertFalse(app.buttons["group-chat-back-to-bottom"].exists)
        }
    }

    private func tapEmptyHomeActionBar() {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: app.frame.width - 5, dy: app.buttons["task-list-button"].frame.midY - app.frame.minY
        )).tap()
    }

    func testGroupChatFillsShortHistoryWithoutASwipe() {
        app.launchArguments = ["--ui-testing-group-chat-short-history"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Group timeline message 30"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Group timeline message 10"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["group-chat-back-to-bottom"].exists)
        let process = app.buttons["chat-reply-process-job-30:session-30:reply-30:tool:tool-1"]
        XCTAssertTrue(process.waitForExistence(timeout: 3))
        XCTAssertTrue(process.label.contains("工具调用中"))
        XCTAssertTrue(process.label.contains("工具调用 7 次"))
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "首页工具调用摘要"
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }

    func testIPadWorkspaceKeepsDraftWhenTogglingSidebar() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["--ui-testing-group-chat-keyboard"]
        app.launch()

        let toggle = app.buttons["group-chat-sidebar-toggle"]
        let sidebar = app.descendants(matching: .any)["group-chat-sidebar"].firstMatch
        let timeline = app.scrollViews["group-chat-timeline"]
        let composerCard = app.descendants(matching: .any)["group-chat-composer-card"].firstMatch
        let composer = app.textViews["group-chat-composer"]
        let runningSession = app.buttons["running-chat-session-session-30"]
        let buildTime = sidebar.descendants(matching: .any)["sidebar-server-build-time"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        // Match the simulated display to the app before comparing element frames.
        XCUIDevice.shared.orientation = .landscapeLeft
        if toggle.label == "展开侧栏" { toggle.tap() }
        XCTAssertTrue(runningSession.waitForExistence(timeout: 5))
        XCTAssertTrue(buildTime.exists)
        let expandedSidebarWidth = sidebar.frame.width
        XCTAssertEqual(timeline.frame.minX, sidebar.frame.maxX, accuracy: 1)
        XCTAssertEqual(composerCard.frame.minX - timeline.frame.minX, 9, accuracy: 1)
        XCTAssertEqual(app.frame.maxX - composerCard.frame.maxX, 9, accuracy: 1)

        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "iPad workspace"
        screenshot.lifetime = .keepAlways
        add(screenshot)

        composer.tap()
        composer.typeText("iPad draft")
        toggle.tap()
        XCTAssertTrue(runningSession.waitForNonExistence(timeout: 3))
        XCTAssertFalse(buildTime.exists)
        XCTAssertLessThan(sidebar.frame.width, expandedSidebarWidth)
        XCTAssertEqual(composerCard.frame.minX - timeline.frame.minX, 9, accuracy: 1)
        XCTAssertEqual(app.frame.maxX - composerCard.frame.maxX, 9, accuracy: 1)
        XCTAssertEqual(composer.value as? String, "iPad draft")
        XCTAssertTrue(app.buttons["running-chat-sessions-view-all"].isHittable)
        toggle.tap()
        XCTAssertTrue(runningSession.waitForExistence(timeout: 3))
        XCTAssertEqual(composer.value as? String, "iPad draft")
    }

    func testGroupChatReplyDeleteIsReachableWithTokenUsage() {
        app.launchArguments = ["--ui-testing-group-chat-keyboard"]
        app.launch()

        let timeline = app.scrollViews["group-chat-timeline"]
        let tokens = timeline.staticTexts["chat-message-round-tokens"]
        let select = timeline.buttons["assistant-select-text"]
        let delete = timeline.buttons["group-chat-delete-job-30:session-30:reply-30"]
        XCTAssertTrue(tokens.waitForExistence(timeout: 5))
        XCTAssertTrue(select.isHittable)
        XCTAssertTrue(delete.isHittable)
        XCTAssertLessThanOrEqual(tokens.frame.maxY, select.frame.minY)
        XCTAssertEqual(delete.frame.midY, select.frame.midY, accuracy: 1)
        XCTAssertLessThan(select.frame.maxX, delete.frame.minX)
        XCTAssertLessThanOrEqual(delete.frame.maxX, timeline.frame.maxX)
        XCTAssertGreaterThanOrEqual(delete.frame.width, 24)
        XCTAssertGreaterThanOrEqual(delete.frame.height, 44)

        delete.tap()
        XCTAssertTrue(app.buttons["job-delete-confirm"].waitForExistence(timeout: 3))
        app.buttons["job-delete-cancel"].tap()
    }

    func testCompactGroupChatShowsQuestionAndReplyInOneCard() {
        app.launchArguments = ["--ui-testing-group-chat-short-history"]
        app.launch()

        let timeline = app.scrollViews["group-chat-timeline"]
        let navigator = app.buttons["group-chat-user-message-navigation"]
        XCTAssertTrue(navigator.waitForExistence(timeout: 5))
        app.buttons["home-compact-messages"].tap()

        let preview = timeline.buttons["group-chat-preview-job-30:session-30:message-30"]
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        let usesWorkspace = app.buttons["group-chat-sidebar-toggle"].exists
        let columnInset = !usesWorkspace && UIDevice.current.userInterfaceIdiom == .pad ? max(0, (timeline.frame.width - 780) / 2) : 0
        XCTAssertEqual(preview.frame.minX - timeline.frame.minX, columnInset + (usesWorkspace ? 9 : 14), accuracy: 1)
        XCTAssertEqual(timeline.frame.maxX - preview.frame.maxX, columnInset + (usesWorkspace ? 9 : 26), accuracy: 1)
        XCTAssertTrue(preview.label.contains("Group timeline message 30"))
        XCTAssertTrue(preview.label.contains("我会先检查现有界面"))
        XCTAssertTrue(preview.label.contains("运行中"))
        XCTAssertFalse(timeline.buttons["group-chat-preview-job-30:session-30:reply-30"].exists)
        XCTAssertTrue(navigator.isHittable)

        preview.tap()
        let openConversation = timeline.buttons["group-chat-open-job-30:session-30:message-30"]
        XCTAssertTrue(openConversation.waitForExistence(timeout: 3))
    }

    func testGroupChatNavigatorLoadsEarlierMessagesOnScroll() {
        app.launchArguments = ["--ui-testing-group-chat-history"]
        app.launch()

        let trigger = app.buttons["group-chat-user-message-navigation"]
        let list = app.scrollViews["group-chat-user-message-navigation-list"]
        let composer = app.textViews["group-chat-composer"]
        XCTAssertTrue(trigger.waitForExistence(timeout: 5))
        XCTAssertTrue(composer.exists)
        let usesWorkspace = app.buttons["group-chat-sidebar-toggle"].exists
        func entry(_ number: Int) -> XCUIElement {
            list.buttons["group-chat-user-message-navigation-job-\(number):session-\(number):message-\(number)"]
        }
        func swipeDownInList() {
            if usesWorkspace {
                // XCTest can report an empty gesture area for a scroll view inside a popover.
                let frame = list.frame
                let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
                    dx: frame.midX - app.frame.minX, dy: frame.minY - app.frame.minY + 20
                ))
                let end = start.withOffset(CGVector(dx: 0, dy: frame.height - 40))
                start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0)
            } else {
                list.swipeDown(velocity: .fast)
            }
        }
        if usesWorkspace {
            XCTAssertLessThanOrEqual(trigger.frame.maxY, app.scrollViews["group-chat-timeline"].frame.minY)
        } else {
            XCTAssertGreaterThan(trigger.frame.height, 60)
            XCTAssertEqual(trigger.frame.maxX, app.frame.maxX, accuracy: 1)
            let initialY = trigger.frame.midY
            let handle = trigger.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            handle.press(forDuration: 0.05, thenDragTo: handle.withOffset(CGVector(dx: -12, dy: -100)))
            XCTAssertEqual(trigger.frame.midY, initialY - 100, accuracy: 8)
            XCTAssertEqual(trigger.frame.maxX, app.frame.maxX, accuracy: 1)
            XCTAssertFalse(list.exists)
        }

        let composerLocation = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: composer.frame.midX - app.frame.minX,
            dy: composer.frame.midY - app.frame.minY
        ))

        trigger.tap()
        XCTAssertTrue(list.waitForExistence(timeout: 3))
        XCTAssertTrue(entry(30).isHittable)
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "群聊用户消息导航"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        composerLocation.tap()
        XCTAssertTrue(list.waitForNonExistence(timeout: 3))
        XCTAssertFalse(app.keyboards.firstMatch.exists)

        trigger.tap()
        XCTAssertTrue(entry(30).waitForExistence(timeout: 3))
        let firstRecent = entry(11)
        let earlier = entry(10)
        XCTAssertFalse(earlier.exists)
        for _ in 0..<5 {
            swipeDownInList()
            if earlier.waitForExistence(timeout: 2) { break }
        }
        XCTAssertTrue(earlier.exists)
        XCTAssertTrue(firstRecent.isHittable)
        XCTAssertEqual(firstRecent.frame.minY, list.frame.minY, accuracy: 8)

        let oldest = entry(1)
        for _ in 0..<3 {
            swipeDownInList()
            if oldest.isHittable { break }
        }
        XCTAssertTrue(oldest.isHittable)
        oldest.tap()
        XCTAssertFalse(list.exists)
        XCTAssertTrue(app.scrollViews["group-chat-timeline"].staticTexts["Group timeline message 1"].isHittable)
    }

    func testAIProviderManagementMoreMenuAndSingleUpgrade() {
        launchDashboard()

        app.openHomeAction("home-settings-button")
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))

        XCTAssertTrue(app.staticTexts["AI 提供商"].exists)
        XCTAssertTrue(app.buttons["settings-ai-provider-catalog"].exists)
        XCTAssertFalse(app.buttons["settings-codex-accounts"].exists)
        XCTAssertTrue(app.buttons["settings-ai-provider-environment"].exists)
        XCTAssertFalse(app.buttons["settings-ai-provider-defaults"].exists)
        XCTAssertTrue(app.buttons["settings-ai-provider-roles"].exists)

        app.buttons["settings-ai-provider-catalog"].tap()
        XCTAssertTrue(app.navigationBars["AI 提供商账户"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["ai-provider-catalog-upgrade-all"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["ai-provider-catalog-search"].exists)
        XCTAssertTrue(app.staticTexts["2 个可更新"].exists)

        let toggle = app.buttons["ai-provider-catalog-toggle-trae"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 3))
        XCTAssertTrue((toggle.value as? String)?.contains("已安装") == true)
        XCTAssertFalse(app.buttons["ai-provider-catalog-upgrade-trae"].exists)
        toggle.tap()
        XCTAssertTrue(app.buttons["ai-provider-catalog-upgrade-trae"].waitForExistence(timeout: 3))

        let more = app.buttons["ai-provider-catalog-more-trae"]
        XCTAssertTrue(more.waitForExistence(timeout: 3))
        more.tap()
        let upgradeAction = app.buttons["ai-provider-catalog-action-upgrade"]
        XCTAssertTrue(upgradeAction.waitForExistence(timeout: 3))
        upgradeAction.tap()
        XCTAssertTrue(app.staticTexts["升级这个 AI 提供商？"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["ai-provider-catalog-confirm"].exists)
        app.buttons["ai-provider-catalog-confirm"].tap()
        XCTAssertTrue(app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "升级成功")
        ).firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["ai-provider-catalog-upgrade-all"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["1 个可更新"].exists)
    }

    func testAIProviderManagementSettingsDestinationsAndKeyboard() {
        launchDashboard()
        app.openHomeAction("home-settings-button")
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.tabBars.firstMatch.exists)

        openAIProviderSettings("settings-ai-provider-environment", title: "环境变量")
        let valueField = app.textFields["ai-provider-env-value-field"].firstMatch
        XCTAssertTrue(valueField.waitForExistence(timeout: 5))
        valueField.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        valueField.typeText("/e2e")
        XCTAssertTrue((valueField.value as? String)?.contains("/e2e") == true)

        // The editor content is horizontally inset, so this point is blank canvas rather than a control.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
        XCTAssertTrue(
            app.keyboards.firstMatch.waitForNonExistence(timeout: 3),
            "点击输入框外空白后键盘应消失"
        )
        XCTAssertTrue(valueField.isHittable)

        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))

        openAIProviderSettings("settings-ai-provider-roles", title: "角色分工")
        XCTAssertTrue(app.buttons["ai-provider-role-titleGeneration-agent"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))

        openAIProviderSettings("settings-ai-provider-catalog", title: "AI 提供商账户")
        XCTAssertTrue(app.buttons["ai-provider-catalog-check-versions"].waitForExistence(timeout: 5))
    }

    func testAIProviderManagementUpgradeAll() {
        launchDashboard()
        app.openHomeAction("home-settings-button")
        XCTAssertTrue(app.navigationBars["设置"].waitForExistence(timeout: 3))
        app.buttons["settings-ai-provider-catalog"].tap()
        XCTAssertTrue(app.navigationBars["AI 提供商账户"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["ai-provider-catalog-upgrade-all"].waitForExistence(timeout: 5))

        app.buttons["ai-provider-catalog-upgrade-all"].tap()
        XCTAssertTrue(app.staticTexts["更新全部 AI 提供商？"].waitForExistence(timeout: 3))
        let confirmation = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "TraeCode", "Codex")
        ).firstMatch
        XCTAssertTrue(confirmation.exists)
        XCTAssertFalse(confirmation.label.contains("Manual AI Provider"))
        app.buttons["ai-provider-catalog-confirm"].tap()
        XCTAssertTrue(app.staticTexts["批量更新完成：2 个成功，0 个失败。"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.descendants(matching: .any)["ai-provider-catalog-result-trae"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["ai-provider-catalog-result-codex"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["ai-provider-catalog-result-manual-ai-provider"].exists)
        XCTAssertTrue(app.buttons["ai-provider-catalog-upgrade-all"].isEnabled == false)
    }

    func testAIProviderManagementUpgradeAllContinuesAndStopsOnConflict() {
        app.launchArguments = ["--ui-testing-ai-provider-upgrade-failures"]
        app.launch()
        XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 5))
        app.openHomeAction("home-settings-button")
        openAIProviderSettings("settings-ai-provider-catalog", title: "AI 提供商账户")
        XCTAssertTrue(app.staticTexts["3 个可更新"].waitForExistence(timeout: 5))

        app.buttons["ai-provider-catalog-upgrade-all"].tap()
        XCTAssertTrue(app.staticTexts["更新全部 AI 提供商？"].waitForExistence(timeout: 3))
        app.buttons["ai-provider-catalog-confirm"].tap()

        XCTAssertTrue(app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "模拟网络错误：保留完整错误并继续后续 AI 提供商。")
        ).firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "HTTP 409")
        ).firstMatch.exists)
        XCTAssertTrue(app.descendants(matching: .any)["检测到另一个安装任务正在执行，已停止剩余更新。"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["ai-provider-catalog-result-after-conflict"].exists)
    }

    private func openAIProviderSettings(_ identifier: String, title: String) {
        let entry = app.buttons[identifier]
        XCTAssertTrue(entry.waitForExistence(timeout: 3))
        entry.tap()
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 3))
    }

    func testWorkflowEdgeSwipeBackToConversationHomeThenOpensStats() {
        launchDashboard()
        openStudioConversationHome()

        for _ in 0..<3 {
            app.openHomeAction("new-graph-workflow-button")
            XCTAssertTrue(app.navigationBars["创建 Graph Workflow 任务"].buttons["返回"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["home-settings-button"].exists)

            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: end)

            XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["home-conversation-title"].exists)

            app.openHomeAction("home-stats-button")
            XCTAssertTrue(app.navigationBars["使用统计"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["stats-usage-total"].waitForExistence(timeout: 3))
            app.navigationBars.buttons["返回"].tap()
            XCTAssertTrue(app.textViews["chat-composer"].waitForExistence(timeout: 3))
        }
    }

    func testOpeningChatDoesNotExposeBlackBottomBackground() {
        launchDashboard()

        openRunningChat()
        XCTAssertTrue(app.textViews["chat-composer"].waitForExistence(timeout: 2))
        // Sample several frames so a transient gap beneath the composer is visible.
        let rects = [
            CGRect(x: 0.05, y: 0.955, width: 0.25, height: 0.03),
            CGRect(x: 0.70, y: 0.955, width: 0.25, height: 0.03)
        ]
        var darkest: (index: Int, luminance: CGFloat, screenshot: XCUIScreenshot)?
        for index in 0..<12 {
            let shot = XCUIScreen.main.screenshot()
            let luminance = shot.averageLuminance(inNormalizedRects: rects)
            if darkest == nil || luminance < darkest!.luminance {
                darkest = (index, luminance, shot)
            }
        }

        guard let darkest else {
            return XCTFail("未能采集到聊天页截图")
        }

        let attachment = XCTAttachment(screenshot: darkest.screenshot)
        attachment.name = "聊天页底部最暗帧 #\(darkest.index)"
        attachment.lifetime = .keepAlways
        add(attachment)

        XCTAssertGreaterThan(
            darkest.luminance,
            0.10,
            "聊天页底部安全区在进入过程中露出了窗口背景（最暗帧 #\(darkest.index)，亮度 \(darkest.luminance)）"
        )
    }

    func testStatsReturnsToHomeWithEdgeSwipe() {
        launchDashboard()

        app.openHomeAction("home-stats-button")
        XCTAssertTrue(app.navigationBars["使用统计"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["stats-usage-total"].waitForExistence(timeout: 3))

        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: end)

        XCTAssertTrue(app.textViews["group-chat-composer"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["new-conversation-button"].exists)
    }

    func testChatComposerConfigurationAndAgentFooter() {
        launchDashboard()

        openRunningChat()
        XCTAssertTrue(app.buttons["chat-message-history"].exists)
        XCTAssertFalse(app.staticTexts["历史会话"].exists)
        let agentFooter = app.buttons["agent-footer"]
        XCTAssertTrue(agentFooter.isHittable)
        XCTAssertTrue(agentFooter.label.contains("Sophia Studio"))
        let agentContext = agentFooter.value as? String ?? ""
        XCTAssertTrue(agentContext.contains("/agent/quartet"))
        XCTAssertTrue(agentContext.contains("main"))
        let editor = app.textViews["chat-composer"]
        XCTAssertLessThanOrEqual(agentFooter.frame.maxY, editor.frame.minY)
        checkComposerLayout(
            editor: editor,
            environmentID: "chat-execution-environment",
            historyID: "chat-message-history",
            attachmentID: "chat-attachment-menu",
            sendID: "chat-send",
            configurationID: "chat-model-configuration",
            stopID: "chat-stop",
            screenshot: "Conversation"
        )

        let configuration = app.buttons["chat-model-configuration"]
        XCTAssertTrue(configuration.isEnabled)
        configuration.tap()
        let modelOption = app.buttons["chat-model-configuration-model-option-gpt-5.4"]
        XCTAssertTrue(modelOption.waitForExistence(timeout: 3))
        let panel = app.navigationBars["模型配置"]
        XCTAssertTrue(panel.exists)
        let favoriteModel = app.buttons["chat-model-configuration-model-option-favorite-gpt-5.4"]
        app.buttons["chat-model-configuration-model-option-star-gpt-5.4"].tap()
        XCTAssertTrue(favoriteModel.waitForExistence(timeout: 2))
        favoriteModel.tap()
        app.buttons["chat-model-configuration-thoughtLevel-tab"].tap()
        let high = app.buttons["chat-model-configuration-thoughtLevel-option-high"]
        XCTAssertTrue(high.waitForExistence(timeout: 2))
        high.tap()
        XCTAssertTrue(panel.exists)
        let close = panel.buttons["chat-model-configuration-close"]
        XCTAssertEqual(close.label, "完成")
        close.tap()
        XCTAssertTrue(panel.waitForNonExistence(timeout: 3))
        let selected = configuration.value as? String ?? ""
        XCTAssertTrue(selected.contains("GPT-5.4"))
        XCTAssertTrue(selected.contains("深入"))

        configuration.tap()
        XCTAssertTrue(favoriteModel.waitForExistence(timeout: 3))
        app.buttons["chat-model-configuration-model-option-favorite-star-gpt-5.4"].tap()
        XCTAssertTrue(favoriteModel.waitForNonExistence(timeout: 2))
        close.tap()

        app.buttons["chat-message-history"].tap()
        let preset = app.buttons["message-preset-ios-ui-test-review"]
        XCTAssertTrue(preset.waitForExistence(timeout: 2))
        preset.tap()
        let updated = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", "GPT-5.6"), object: configuration)
        XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 3), .completed)
        XCTAssertTrue((configuration.value as? String ?? "").contains("深入"))
    }

    func testChatAttachmentMenuAnchorsAboveComposerButton() {
        launchDashboard()

        openRunningChat()

        let attachmentMenu = app.buttons["chat-attachment-menu"]
        XCTAssertTrue(attachmentMenu.exists)
        let attachmentAnchorFrame = attachmentMenu.frame
        attachmentMenu.tap()

        let cameraAction = app.popovers.buttons["相机"]
        let photoLibraryAction = app.popovers.buttons["相册"]
        let fileAction = app.popovers.buttons["文件"]
        XCTAssertTrue(cameraAction.waitForExistence(timeout: 2))
        XCTAssertTrue(photoLibraryAction.exists)
        XCTAssertTrue(fileAction.exists)
        XCTAssertLessThan(fileAction.frame.maxY, attachmentAnchorFrame.minY)
        XCTAssertLessThan(fileAction.frame.minX, attachmentAnchorFrame.midX)
        XCTAssertGreaterThan(fileAction.frame.maxX, attachmentAnchorFrame.midX)

        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.08)).tap()
        XCTAssertFalse(fileAction.waitForExistence(timeout: 1))
    }

    func testUsageStatsShowsDashboard() {
        launchDashboard()

        app.openHomeAction("home-stats-button")
        XCTAssertTrue(app.navigationBars["使用统计"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["stats-usage-total"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["每日费用"].exists)
        let modes = app.buttons["stats-mode"]
        let range = app.buttons["stats-range-menu"]
        XCTAssertTrue(modes.isHittable)
        XCTAssertTrue(range.isHittable)
        XCTAssertFalse(app.buttons["stats-environment"].exists)
        XCTAssertFalse(app.buttons["stats-agent"].exists)
        XCTAssertFalse(app.buttons["stats-ai-provider"].exists)

        range.tap()
        app.tapMenuOption("stats-range-custom", label: "自定义")
        XCTAssertTrue(app.buttons["stats-custom-from"].isHittable)
        XCTAssertTrue(app.buttons["stats-custom-to"].isHittable)
        range.tap()
        app.tapMenuOption("stats-range-30d", label: "30 天")
        XCTAssertFalse(app.buttons["stats-custom-from"].exists)

        modes.tap()
        app.buttons["stats-mode-tokens"].tap()
        XCTAssertTrue(app.staticTexts["每日 Token"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.descendants(matching: .any)["stats-period-detail"].exists)
        range.tap()
        app.tapMenuOption("stats-range-24h", label: "过去 24 小时")
        XCTAssertTrue(app.staticTexts["每小时 Token"].waitForExistence(timeout: 3))
        let views = [
            ("duration", "每小时耗时"),
            ("turns", "每小时 Turn"),
            ("tools", "每小时工具调用"),
            ("cache", "每小时缓存命中率"),
            ("agents", "每小时Agent用量")
        ]
        for (mode, chartTitle) in views {
            modes.tap()
            app.buttons["stats-mode-\(mode)"].tap()
            XCTAssertTrue(app.staticTexts[chartTitle].waitForExistence(timeout: 3))
        }
        let chart = app.descendants(matching: .any)["stats-usage-chart"]
        let periodToggle = app.buttons["stats-detail-period-toggle"]
        XCTAssertFalse(periodToggle.exists)
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.45)).tap()
        XCTAssertTrue((chart.value as? String)?.contains("Turn 6") == true, "Chart selection: \(String(describing: chart.value))")
        app.buttons["stats-agent-metric-tokens"].tap()
        XCTAssertTrue((chart.value as? String)?.contains("总 Token 4.7K") == true)
        app.buttons["stats-agent-metric-tools"].tap()
        XCTAssertTrue((chart.value as? String)?.contains("工具调用 13") == true, "Chart selection: \(String(describing: chart.value))")

        for _ in 0..<3 where !periodToggle.isHittable { app.swipeUp() }
        XCTAssertEqual(periodToggle.label, "仅看这一小时")
        periodToggle.tap()
        XCTAssertEqual(periodToggle.label, "返回整个区间")
        periodToggle.tap()
        XCTAssertTrue(app.staticTexts["stats-detail-scope"].exists)

        for _ in 0..<3 where !range.isHittable { app.swipeDown() }
        XCTAssertEqual(range.value as? String, "过去 24 小时")
        range.tap()
        app.tapMenuOption("stats-range-7d", label: "7 天")
        XCTAssertTrue(app.staticTexts["每日Agent用量"].waitForExistence(timeout: 3))
        XCTAssertFalse(periodToggle.exists)
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.45)).tap()
        XCTAssertTrue((chart.value as? String)?.contains("工具调用 13") == true)
        XCTAssertFalse(app.descendants(matching: .any)["stats-usage-detail"].exists)
    }

    func testUsageStatsEnglishLocalization() {
        app.launchArguments = ["--ui-testing-dashboard", "--ui-testing-language-en"]
        app.launch()

        XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 5))
        app.openHomeAction("home-stats-button")
        XCTAssertTrue(app.navigationBars["Usage Statistics"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["stats-usage-total"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["Daily cost"].exists)
        let modes = app.buttons["stats-mode"]
        modes.tap()
        app.buttons["stats-mode-duration"].tap()
        XCTAssertTrue(app.staticTexts["Daily Duration"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["Total time"].exists)
        XCTAssertTrue(app.buttons["stats-series-model:gpt-5.4"].exists)
        XCTAssertTrue(app.buttons["stats-series-model:gpt-5.6"].exists)

        let dailyTrends = [
            ("turns", "Daily Turns", ["agent-lab", "agent-studio"]),
            ("tools", "Daily Tool Calls", ["tool:exec_command", "tool:apply_patch", "tool:view_image"]),
            ("cache", "Daily cache hit rate", ["model:gpt-5.4", "model:gpt-5.6"])
        ]
        for (mode, title, series) in dailyTrends {
            modes.tap()
            app.buttons["stats-mode-\(mode)"].tap()
            XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 3))
            for id in series {
                XCTAssertTrue(app.buttons["stats-series-\(id)"].exists, id)
            }
        }
        let chart = app.descendants(matching: .any)["stats-usage-chart"]
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.45)).tap()
        XCTAssertEqual(app.buttons["stats-series-model:gpt-5.6"].value as? String, "25.9%")
        XCTAssertEqual(app.buttons["stats-series-model:gpt-5.4"].value as? String, "—")

        modes.tap()
        app.buttons["stats-mode-tokens"].tap()
        XCTAssertTrue(app.staticTexts["Daily tokens"].waitForExistence(timeout: 3))
        let imageEstimate = app.staticTexts["Image estimate"].firstMatch
        for _ in 0..<4 where !imageEstimate.exists { app.swipeUp() }
        XCTAssertTrue(imageEstimate.exists)
        XCTAssertFalse(app.staticTexts["总耗时"].exists)
        XCTAssertFalse(app.staticTexts["总计"].exists)
    }

    func testIPadProjectConventionsUsesStandardSheetWidth() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad)
        launchDashboard()

        app.openHomeAction("home-project-conventions")
        let titleBar = app.navigationBars["项目约定"]
        XCTAssertTrue(titleBar.waitForExistence(timeout: 5))
        XCTAssertEqual(titleBar.frame.width, 800, accuracy: 2)

        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = "项目约定弹窗"
        screenshot.lifetime = .keepAlways
        add(screenshot)

        titleBar.buttons["project-conventions-close"].tap()
        XCTAssertTrue(titleBar.waitForNonExistence(timeout: 3))
    }

    func testTaskListScrollsInSheet() {
        app.launchArguments = ["--ui-testing-long-task-list"]
        app.launch()

        app.openTaskList()
        let titleBar = app.navigationBars["任务列表"]
        let scrollView = app.scrollViews["task-list-scroll"]
        XCTAssertTrue(scrollView.exists)
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertEqual(titleBar.frame.width, 800, accuracy: 2)
            XCTAssertEqual(scrollView.frame.maxY - titleBar.frame.minY, 640, accuracy: 22)
        } else if app.frame.height > app.frame.width {
            let initialTop = titleBar.frame.minY
            XCTAssertGreaterThan(initialTop, app.frame.minY + app.frame.height / 3)

            let header = titleBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
            let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))
            header.press(forDuration: 0.05, thenDragTo: top)
            XCTAssertLessThan(titleBar.frame.minY, initialTop - 80)
        }
        let targetJob = app.buttons["job-job-task-list-14"]
        for _ in 0..<12 {
            if targetJob.isHittable, targetJob.frame.maxY <= scrollView.frame.maxY + 1 { break }
            scrollView.swipeUp()
        }
        XCTAssertTrue(targetJob.waitForExistence(timeout: 2))
        XCTAssertTrue(targetJob.isHittable)

        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = "任务列表弹窗底部"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertLessThanOrEqual(
            targetJob.frame.maxY,
            scrollView.frame.maxY + 1,
            "最后一条任务应完整滚入弹窗可见区域"
        )
        app.closeTaskList()
    }

    func testVoiceInputRetriesAndAppendsToTheCurrentDraft() {
        app.launchArguments = ["--ui-testing-voice-input"]
        app.launch()

        openStudioConversationHome()
        let newConversation = app.buttons["new-conversation-button"]
        XCTAssertTrue(newConversation.waitForExistence(timeout: 5))
        newConversation.tap()
        let newDraft = app.textViews["new-conversation-message"]
        XCTAssertTrue(newDraft.waitForExistence(timeout: 5))
        newDraft.tap()
        newDraft.typeText("已有草稿")

        let microphone = app.buttons["chat-voice-input"]
        let recorder = app.navigationBars["语音输入"]
        microphone.tap()
        XCTAssertTrue(recorder.waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["voice-recording-timer"].exists)
        app.buttons["voice-recording-stop"].tap()
        XCTAssertTrue(app.buttons["voice-transcription-retry"].waitForExistence(timeout: 3))
        app.buttons["voice-recording-error"].tap()
        XCTAssertTrue(app.staticTexts["Synthetic transcription failure."].waitForExistence(timeout: 3))
        app.dismissSheet(using: app.navigationBars["语音转写失败"])
        app.buttons["voice-transcription-retry"].tap()

        XCTAssertTrue(recorder.waitForNonExistence(timeout: 3))
        XCTAssertEqual(newDraft.value as? String, "已有草稿\n这是一段测试语音。")
        XCTAssertFalse(app.scrollViews["chat-timeline"].exists)

        openRunningChat()
        let chatDraft = app.textViews["chat-composer"]
        XCTAssertTrue(chatDraft.waitForExistence(timeout: 5))
        microphone.tap()
        XCTAssertTrue(recorder.waitForExistence(timeout: 3))
        app.buttons["voice-recording-cancel"].tap()
        XCTAssertTrue(recorder.waitForNonExistence(timeout: 3))
        XCTAssertEqual(chatDraft.label, "输入消息，用 # 引用文件")
        XCTAssertEqual(chatDraft.value as? String, "")

        microphone.tap()
        XCTAssertTrue(app.buttons["voice-recording-stop"].waitForExistence(timeout: 3))
        app.buttons["voice-recording-stop"].tap()
        XCTAssertTrue(app.buttons["voice-transcription-retry"].waitForExistence(timeout: 3))
        app.buttons["voice-transcription-retry"].tap()
        XCTAssertTrue(recorder.waitForNonExistence(timeout: 3))
        XCTAssertEqual(chatDraft.value as? String, "这是一段测试语音。")
        XCTAssertFalse(app.staticTexts["这是一段测试语音。"].exists)
    }

    func testCreatesANewConversationFromPrimaryAction() {
        launchDashboard()

        openStudioConversationHome()
        app.buttons["new-conversation-button"].tap()
        let message = app.textViews["new-conversation-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 3))
        let configuration = app.buttons["new-task-model-configuration"]
        XCTAssertTrue(configuration.waitForExistence(timeout: 3))
        let selected = configuration.value as? String ?? ""
        XCTAssertTrue(selected.contains("TraeCode"))
        XCTAssertTrue(selected.contains("GPT-5.6"))
        let agentFooter = app.buttons["agent-footer"]
        XCTAssertTrue(agentFooter.exists)
        XCTAssertLessThanOrEqual(agentFooter.frame.maxY, message.frame.minY)
        checkComposerLayout(
            editor: message,
            environmentID: "new-task-execution-environment",
            historyID: "new-task-message-history",
            attachmentID: "new-task-attachment-menu",
            sendID: "new-conversation-create",
            configurationID: "new-task-model-configuration",
            screenshot: "Home"
        )

        configuration.tap()
        let panel = app.navigationBars["模型配置"]
        XCTAssertTrue(panel.waitForExistence(timeout: 3))
        app.buttons["new-task-model-configuration-aiProvider-tab"].tap()
        app.buttons["new-task-model-configuration-aiProvider-option-trae"].tap()
        app.buttons["new-task-model-configuration-model-tab"].tap()
        let model = app.buttons["new-task-model-configuration-model-option-gpt-5.4"]
        XCTAssertTrue(model.waitForExistence(timeout: 3))
        model.tap()
        XCTAssertTrue(panel.exists)
        app.dismissSheet(using: panel)
        XCTAssertTrue((configuration.value as? String ?? "").contains("GPT-5.4"))
        XCTAssertFalse(app.scrollViews["chat-timeline"].exists)

        let prompt = "验证新建对话主路径"
        message.tap()
        message.typeText(prompt)
        app.buttons["new-conversation-create"].tap()

        XCTAssertTrue(app.textViews["chat-composer"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts[prompt].exists)

        app.buttons["new-conversation-button"].tap()
        XCTAssertTrue(message.waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts[prompt].exists)
        app.buttons["new-task-message-history"].tap()
        let historyItem = app.buttons[prompt]
        XCTAssertTrue(historyItem.waitForExistence(timeout: 2))
        historyItem.tap()
        XCTAssertEqual(message.value as? String, prompt)
    }

    func testOpeningStatsWhileCreatingKeepsTheNewConversationOnHome() {
        app.launchArguments = ["--ui-testing-delayed-create"]
        app.launch()

        openStudioConversationHome()
        let newConversation = app.buttons["new-conversation-button"]
        XCTAssertTrue(newConversation.waitForExistence(timeout: 5))
        newConversation.tap()
        let message = app.textViews["new-conversation-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        message.tap()
        let prompt = "验证打开统计后的新任务"
        message.typeText(prompt)
        app.buttons["new-conversation-create"].tap()

        app.openHomeAction("home-stats-button")
        XCTAssertTrue(app.navigationBars["使用统计"].waitForExistence(timeout: 3))

        app.navigationBars.buttons["返回"].tap()
        XCTAssertTrue(app.textViews["chat-composer"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[prompt].exists)
    }

    func testImageEditorTopLeftCropHandleMovesDiagonally() {
        app.launchArguments = ["--ui-testing-image-editor"]
        app.launch()

        openStudioConversationHome()
        app.buttons["new-conversation-button"].tap()
        let editImage = app.buttons["编辑图片"]
        XCTAssertTrue(editImage.waitForExistence(timeout: 5))
        editImage.tap()
        let cropTool = app.buttons["裁剪"]
        XCTAssertTrue(cropTool.waitForExistence(timeout: 5))
        cropTool.tap()

        let topLeftHandle = app.otherElements["image-crop-handle-top-left"].firstMatch
        XCTAssertTrue(topLeftHandle.waitForExistence(timeout: 3))
        let initialFrame = topLeftHandle.frame
        XCTAssertEqual(initialFrame.width, 68, accuracy: 1)
        XCTAssertEqual(initialFrame.height, 68, accuracy: 1)
        XCTAssertGreaterThanOrEqual(initialFrame.minX, 0)

        let start = topLeftHandle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let destination = app.coordinate(withNormalizedOffset: CGVector(
            dx: (initialFrame.midX + 80) / app.frame.width,
            dy: (initialFrame.midY + 80) / app.frame.height
        ))
        start.press(forDuration: 0.1, thenDragTo: destination)

        let movedFrame = topLeftHandle.frame
        XCTAssertGreaterThan(movedFrame.midX, initialFrame.midX + 50, "左上角控制点应横向跟随拖动")
        XCTAssertGreaterThan(movedFrame.midY, initialFrame.midY + 50, "左上角控制点应纵向跟随拖动")
    }

    func testNewConversationAppliesConfiguredMessages() {
        launchDashboard()
        openStudioConversationHome()
        app.buttons["new-conversation-button"].tap()
        XCTAssertTrue(app.textViews["new-conversation-message"].waitForExistence(timeout: 5))
        app.buttons["new-task-message-history"].tap()
        XCTAssertTrue(app.navigationBars["预置消息与历史"].waitForExistence(timeout: 2))
        XCTAssertTrue(app.staticTexts["配置消息"].exists)
        XCTAssertTrue(app.buttons["message-preset-ios-ui-test-review"].exists)
        XCTAssertTrue(app.buttons["message-preset-ios-ui-test-summary"].exists)
        app.buttons["检查当前改动"].tap()

        let message = app.textViews["new-conversation-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 2))
        XCTAssertEqual(message.value as? String, "请检查当前 Agent 的改动并给出风险清单。")

        app.buttons["new-task-message-history"].tap()
        app.buttons["总结进展"].tap()
        XCTAssertEqual(
            app.textViews["new-conversation-message"].value as? String,
            "请检查当前 Agent 的改动并给出风险清单。\n\n请总结当前进展、遗留问题和下一步建议。"
        )

        app.buttons["new-task-message-history"].tap()
        XCTAssertTrue(app.navigationBars["预置消息与历史"].waitForExistence(timeout: 2))
        let appendedPreset = app.buttons["总结进展"]
        XCTAssertTrue(appendedPreset.waitForExistence(timeout: 2))
        appendedPreset.tap()
        XCTAssertEqual(
            app.textViews["new-conversation-message"].value as? String,
            "请检查当前 Agent 的改动并给出风险清单。\n\n请总结当前进展、遗留问题和下一步建议。\n\n请总结当前进展、遗留问题和下一步建议。"
        )
    }

    func testGraphRunShowsProgressAndHumanAction() {
        launchDashboard()

        app.openTaskList()
        app.buttons["job-job-graph-waiting"].tap()
        let graphBar = app.navigationBars["发布前检查流水线"]
        XCTAssertTrue(graphBar.buttons["job-details-button"].waitForExistence(timeout: 5))
        for identifier in ["task-list-button", "graph-terminal", "graph-run-files"] {
            XCTAssertFalse(graphBar.buttons[identifier].exists, identifier)
        }
        XCTAssertTrue(app.staticTexts["等待人工讨论"].exists)
        XCTAssertTrue(app.staticTexts["2/4"].exists)
        XCTAssertTrue(app.staticTexts["人工确认发布"].exists)

        graphBar.buttons["返回"].tap()
        XCTAssertTrue(app.navigationBars["任务列表"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["job-job-graph-waiting"].exists)

        app.buttons["job-job-graph-waiting"].tap()
        let session = app.buttons["graph-session-session-review"]
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        session.tap()
        XCTAssertTrue(app.scrollViews["chat-timeline"].waitForExistence(timeout: 5))
        app.navigationBars.buttons["返回"].tap()
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        graphBar.buttons["返回"].tap()
        XCTAssertTrue(app.navigationBars["任务列表"].waitForExistence(timeout: 5))
        app.buttons["job-job-chat-running"].tap()
        let conversation = app.navigationBars["优化 iOS 交互体验"]
        XCTAssertTrue(conversation.buttons["返回"].waitForExistence(timeout: 5))
        for identifier in ["task-list-button", "chat-terminal", "chat-agent-files"] {
            XCTAssertFalse(conversation.buttons[identifier].exists, identifier)
        }
        let composer = app.textViews["chat-composer"]
        XCTAssertTrue(composer.exists)
        XCTAssertFalse(app.buttons["home-settings-button"].exists)
        let jobDetails = conversation.buttons["job-details-button"]
        XCTAssertTrue(jobDetails.isHittable)
        jobDetails.tap()
        XCTAssertTrue(app.buttons["job-web-link"].waitForExistence(timeout: 5))
        conversation.buttons["返回"].tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        conversation.buttons["返回"].tap()
        XCTAssertTrue(app.navigationBars["任务列表"].waitForExistence(timeout: 5))

        app.openTaskList()
        app.buttons["job-job-graph-waiting"].tap()
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        session.tap()
        let agentFooter = app.buttons["agent-footer"]
        XCTAssertTrue(agentFooter.waitForExistence(timeout: 5))
        agentFooter.tap()
        app.buttons["home-agent-agent-lab"].tap()
        XCTAssertTrue(app.textViews["new-conversation-message"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["任务列表"].exists)
    }

    func testLiveBackendNewConversationStreamsAssistantMessage() throws {
        guard ProcessInfo.processInfo.environment["QUARTET_LIVE_E2E"] == "1" else {
            throw XCTSkip("Set QUARTET_LIVE_E2E=1 to run against the configured real backend.")
        }

        app.launch()
        let message = app.textViews["group-chat-composer"]
        XCTAssertTrue(message.waitForExistence(timeout: 30))
        let prompt = "请从 1 数到 100，每个数字单独一行，最后输出 IOS_E2E_STREAM_OK。不要使用工具。"
        message.tap()
        message.typeText(prompt)
        app.buttons["group-chat-send"].tap()

        XCTAssertTrue(app.staticTexts[prompt].waitForExistence(timeout: 15))
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "IOS_E2E_STREAM_OK")).firstMatch
                .waitForExistence(timeout: 180)
        )
    }

    func testLiveBackendOpensExistingChatWithoutError() throws {
        guard ProcessInfo.processInfo.environment["QUARTET_LIVE_E2E"] == "1" else {
            throw XCTSkip("Set QUARTET_LIVE_E2E=1 to run against the configured real backend.")
        }

        app.launch()
        guard app.buttons["home-settings-button"].waitForExistence(timeout: 30) else {
            if app.buttons["connection-submit"].exists {
                throw XCTSkip("The device has no reusable Sophia login session.")
            }
            XCTFail("The live Sophia dashboard did not become available.")
            return
        }

        app.openTaskList()
        let jobButtons = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH 'job-' AND NOT identifier BEGINSWITH 'job-more-'")
        )
        XCTAssertTrue(jobButtons.firstMatch.waitForExistence(timeout: 30))

        var openedChat = false
        for index in 0..<jobButtons.count {
            jobButtons.element(boundBy: index).tap()
            if app.textViews["chat-composer"].waitForExistence(timeout: 8) {
                openedChat = true
                break
            }
            if app.buttons["error-detail-copy"].exists {
                XCTFail("Opening an existing Job presented an error detail sheet.")
                return
            }
            app.navigationBars.buttons.element(boundBy: 0).tap()
            XCTAssertTrue(app.navigationBars["任务列表"].waitForExistence(timeout: 5))
        }

        XCTAssertTrue(openedChat, "No interactive chat was available in the live Job list.")
        XCTAssertFalse(app.buttons["error-detail-copy"].exists)
    }

    func testLiveBackendMessagePagination() throws {
        let env = ProcessInfo.processInfo.environment
        let server = env["QUARTET_SERVER"] ?? "http://127.0.0.1:8090/"
        guard let jobLabel = env["QUARTET_PAGINATION_JOB_LABEL"], !jobLabel.isEmpty,
              let earliestText = env["QUARTET_PAGINATION_EARLIEST_TEXT"], !earliestText.isEmpty else {
            throw XCTSkip("Set QUARTET_PAGINATION_JOB_LABEL and QUARTET_PAGINATION_EARLIEST_TEXT for a seeded chat.")
        }

        app.launch()

        let serverField = app.textFields["connection-server"]
        if serverField.waitForExistence(timeout: 5) {
            guard let username = env["QUARTET_USER"], !username.isEmpty,
                  let password = env["QUARTET_PASS"], !password.isEmpty else {
                throw XCTSkip("Set QUARTET_USER and QUARTET_PASS to log in to the test backend.")
            }
            serverField.tap()
            serverField.clearAndTypeText(server)

            let userField = app.textFields["connection-username"]
            userField.tap()
            userField.clearAndTypeText(username)

            let passField = app.secureTextFields["connection-password"]
            passField.tap()
            passField.typeText(password)

            app.buttons["connection-submit"].tap()
            let httpConfirm = app.buttons["继续连接"]
            if httpConfirm.waitForExistence(timeout: 4) {
                httpConfirm.tap()
            }
        }

        XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 20))

        app.openTaskList()
        let targetJob = app.buttons.matching(
            NSPredicate(format: "label CONTAINS %@", jobLabel)
        ).firstMatch
        XCTAssertTrue(targetJob.waitForExistence(timeout: 10), "Target node job not found in dashboard")
        targetJob.tap()

        XCTAssertTrue(app.textViews["chat-composer"].waitForExistence(timeout: 15))

        let earliestMessage = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", earliestText)
        ).firstMatch

        XCTAssertFalse(earliestMessage.exists, "The earliest message should not be visible before pagination")

        // Scroll up to trigger automatic loading of earlier messages
        for _ in 0..<20 {
            if earliestMessage.exists { break }
            app.swipeDown()
            Thread.sleep(forTimeInterval: 0.4)
        }

        XCTAssertTrue(earliestMessage.waitForExistence(timeout: 10), "Earliest page messages were not automatically loaded after scrolling up")
    }

    func testTimerExecutionsAndJobOnIsolatedBackend() throws {
        guard let address = ProcessInfo.processInfo.environment["QUARTET_TIMER_E2E_URL"] else {
            throw XCTSkip("Provide a seeded isolated backend through QUARTET_TIMER_E2E_URL.")
        }
        app.launchArguments = ["--ui-testing-live-onboarding"]
        app.launch()
        let server = app.textFields["connection-server"]
        XCTAssertTrue(server.waitForExistence(timeout: 10))
        server.clearAndTypeText(address)
        app.textFields["connection-username"].tap()
        app.textFields["connection-username"].typeText("timer-admin")
        app.secureTextFields["connection-password"].tap()
        app.secureTextFields["connection-password"].typeText("Timer-Test-Password-1")
        app.buttons["connection-submit"].tap()
        let confirmHTTP = app.buttons["connection-http-confirm"]
        if confirmHTTP.waitForExistence(timeout: 5) { confirmHTTP.tap() }
        app.openHomeAction("home-scheduled-tasks-button", timeout: 30)
        let planAction = app.buttons["schedule-more-Native timer E2E"]
        XCTAssertTrue(planAction.waitForExistence(timeout: 10))
        XCTAssertTrue(waitForLabel(app.buttons["schedule-row-Native timer E2E"], toContain: "本机已启用"))
        XCTAssertFalse(app.buttons["timer-all-sessions"].exists)

        let latestJob = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "schedule-latest-job-")).firstMatch
        XCTAssertTrue(latestJob.waitForExistence(timeout: 5))
        latestJob.tap()
        XCTAssertTrue(app.buttons["job-details-button"].waitForExistence(timeout: 10))
        app.navigationBars.buttons["返回"].tap()
        XCTAssertTrue(latestJob.waitForExistence(timeout: 5))

        let plans = app.buttons["timer-tabs-plans"]
        let executions = app.buttons["timer-tabs-executions"]
        executions.tap()
        let record = app.otherElements.matching(NSPredicate(format: "identifier BEGINSWITH %@", "timer-execution-")).firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 10))
        XCTAssertTrue(app.navigationBars["定时任务"].exists)
        app.buttons["timer-history-refresh"].tap()

        let failure = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "timer-execution-error-")).firstMatch
        XCTAssertTrue(failure.waitForExistence(timeout: 5))
        failure.tap()
        let diagnostics = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "native-timer-failure")).firstMatch
        XCTAssertTrue(diagnostics.waitForExistence(timeout: 5))
        let copy = app.buttons["error-detail-copy"]
        copy.tap()
        XCTAssertEqual(copy.label, "已复制")
        app.dismissSheet(using: app.navigationBars["定时任务执行错误"])

        XCTAssertTrue(record.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "手动触发")).firstMatch.exists)
        let executionID = String(record.identifier.dropFirst("timer-execution-".count))
        record.buttons["timer-execution-details-\(executionID)"].tap()
        let detailNavigation = app.navigationBars["执行详情"]
        let details = app.otherElements["timer-history-detail"]
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        for label in ["触发时间", "开始时间", "结束时间"] {
            let time = details.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
            XCTAssertTrue(time.exists)
            XCTAssertNotNil(time.label.range(of: #"\b\d{2}-\d{2} \d{2}:\d{2}:\d{2}\b"#, options: .regularExpression))
        }
        app.dismissSheet(using: detailNavigation)

        let openJob = app.buttons["timer-open-job-\(executionID)"]
        let scheduleFilter = app.buttons["timer-filter-schedule"]
        let filters = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "timer-filter-"))
        XCTAssertEqual(filters.count, 1)
        XCTAssertEqual(scheduleFilter.value as? String, "全部定时器")
        XCTAssertTrue(openJob.exists)

        plans.tap()
        XCTAssertTrue(planAction.waitForExistence(timeout: 5))
        planAction.tap()
        let historyAction = app.buttons["schedule-action-history"]
        XCTAssertTrue(historyAction.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["schedule-action-sessions"].exists)
        historyAction.tap()
        XCTAssertTrue(scheduleFilter.waitForExistence(timeout: 5))
        XCTAssertEqual(scheduleFilter.value as? String, "Native timer E2E")
        XCTAssertTrue(openJob.waitForExistence(timeout: 10))
        openJob.tap()
        XCTAssertTrue(app.buttons["job-details-button"].waitForExistence(timeout: 10))
        let session = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "graph-session-")).firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 10))
        if !session.isHittable { app.swipeUp() }
        session.tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat-timeline"].firstMatch.waitForExistence(timeout: 10))
        let output = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "native-timer-marker")).firstMatch
        XCTAssertTrue(output.waitForExistence(timeout: 15))
    }

    func testLiveBackendScheduledTaskCRUD() throws {
        #if !LIVE_SCHEDULE_E2E
            throw XCTSkip("Set QUARTET_LIVE_E2E=1 to run against the configured real backend.")
        #endif

        let originalName = "IOS_E2E_SCHEDULE_\(Int(Date().timeIntervalSince1970))"
        let updatedName = originalName + "_EDITED"
        app.launch()

        guard app.buttons["home-settings-button"].waitForExistence(timeout: 30) else {
            if app.buttons["connection-submit"].exists {
                throw XCTSkip("The device has no reusable Sophia login session.")
            }
            return XCTFail("The live Sophia dashboard did not become available.")
        }

        app.openHomeAction("home-scheduled-tasks-button")
        XCTAssertTrue(app.navigationBars["定时任务"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["schedule-add"].waitForExistence(timeout: 15))
        removeLiveScheduleArtifacts(prefix: "IOS_E2E_SCHEDULE_")
        removeLiveScheduleJobs(prefix: "IOS_E2E_SCHEDULE_")
        addTeardownBlock { [self] in
            removeLiveScheduleArtifacts(prefix: "IOS_E2E_SCHEDULE_")
            removeLiveScheduleJobs(prefix: "IOS_E2E_SCHEDULE_")
        }
        app.buttons["schedule-add"].tap()

        XCTAssertTrue(app.navigationBars["新增定时任务"].waitForExistence(timeout: 5))
        let nameField = app.textFields["schedule-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 5))
        nameField.tap()
        nameField.typeText(originalName)

        app.buttons["schedule-workflow-picker"].tap()
        let workflow = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'schedule-workflow-option-'")
        ).firstMatch
        guard workflow.waitForExistence(timeout: 10) else {
            throw XCTSkip("The live backend has no saved Graph Workflow available for schedule creation.")
        }
        workflow.tap()

        let save = app.buttons["schedule-save"]
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.descendants(matching: .any)["schedule-confirmation-heading"].firstMatch.waitForExistence(timeout: 10))
        save.tap()
        XCTAssertTrue(app.staticTexts[originalName].waitForExistence(timeout: 20))

        app.buttons["schedule-more-\(originalName)"].tap()
        XCTAssertTrue(app.buttons["schedule-action-edit"].waitForExistence(timeout: 5))
        app.buttons["schedule-action-edit"].tap()
        XCTAssertTrue(app.navigationBars["编辑定时任务"].waitForExistence(timeout: 5))
        let editName = app.textFields["schedule-name"]
        editName.clearAndTypeText(updatedName)
        app.buttons["schedule-save"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["schedule-confirmation-heading"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["schedule-save"].tap()
        XCTAssertTrue(app.staticTexts[updatedName].waitForExistence(timeout: 20))

        app.buttons["schedule-more-\(updatedName)"].tap()
        app.buttons["schedule-action-toggle"].tap()
        let updatedRow = app.buttons["schedule-row-\(updatedName)"]
        XCTAssertTrue(updatedRow.waitForExistence(timeout: 15))
        XCTAssertTrue(waitForLabel(updatedRow, toContain: "已停用"))

        app.buttons["schedule-more-\(updatedName)"].tap()
        app.buttons["schedule-action-toggle"].tap()
        app.buttons["schedule-confirm-enable"].tap()
        XCTAssertTrue(waitForLabel(updatedRow, toContain: "已启用"))

        app.buttons["schedule-more-\(updatedName)"].tap()
        XCTAssertTrue(app.buttons["schedule-action-run"].waitForExistence(timeout: 5))
        app.buttons["schedule-action-run"].tap()
        XCTAssertTrue(app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH '已触发'")
        ).firstMatch.waitForExistence(timeout: 30))

        app.buttons["schedule-more-\(updatedName)"].tap()
        app.buttons["schedule-action-delete"].tap()
        XCTAssertTrue(app.buttons["schedule-delete-confirm"].waitForExistence(timeout: 5))
        app.buttons["schedule-delete-confirm"].tap()
        XCTAssertFalse(app.staticTexts[updatedName].waitForExistence(timeout: 15))
    }

    func testCleanupLiveScheduledTaskArtifacts() throws {
        #if !LIVE_SCHEDULE_E2E
            throw XCTSkip("Compile with LIVE_SCHEDULE_E2E to clean real-backend test artifacts.")
        #endif

        app.launch()
        guard app.buttons["home-settings-button"].waitForExistence(timeout: 30) else {
            throw XCTSkip("The device has no reusable Sophia login session.")
        }
        app.openHomeAction("home-scheduled-tasks-button")
        guard app.navigationBars["定时任务"].waitForExistence(timeout: 10) else { return }
        removeLiveScheduleArtifacts(prefix: "IOS_E2E_SCHEDULE_")
        removeLiveScheduleJobs(prefix: "IOS_E2E_SCHEDULE_")
    }

    private func waitForLabel(_ element: XCUIElement, toContain text: String, timeout: TimeInterval = 15) -> Bool {
        let predicate = NSPredicate(format: "label CONTAINS %@", text)
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: element)], timeout: timeout) == .completed
    }

    private func removeLiveScheduleArtifacts(prefix: String) {
        if !app.navigationBars["定时任务"].exists {
            app.terminate()
            app.launch()
            guard app.buttons["home-settings-button"].waitForExistence(timeout: 20) else { return }
            app.openHomeAction("home-scheduled-tasks-button")
            guard app.navigationBars["定时任务"].waitForExistence(timeout: 10) else { return }
        }

        for _ in 0..<10 {
            let menu = app.buttons.matching(
                NSPredicate(format: "identifier BEGINSWITH %@", "schedule-more-" + prefix)
            ).firstMatch
            guard menu.waitForExistence(timeout: 2) else { break }
            menu.tap()
            guard app.buttons["schedule-action-delete"].waitForExistence(timeout: 3) else { break }
            app.buttons["schedule-action-delete"].tap()
            guard app.buttons["schedule-delete-confirm"].waitForExistence(timeout: 3) else { break }
            app.buttons["schedule-delete-confirm"].tap()
            _ = menu.waitForNonExistence(timeout: 10)
        }
    }

    private func removeLiveScheduleJobs(prefix: String) {
        app.terminate()
        app.launch()
        guard app.buttons["home-settings-button"].waitForExistence(timeout: 20) else { return }
        app.openTaskList()
        let scheduledVisibility = app.buttons["hide-scheduled-jobs-toggle"]
        if scheduledVisibility.waitForExistence(timeout: 5), scheduledVisibility.label.contains("显示定时任务") {
            scheduledVisibility.tap()
        }

        for _ in 0..<10 {
            let actions = app.buttons.matching(
                NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", prefix, "任务操作")
            ).firstMatch
            guard actions.waitForExistence(timeout: 2) else { break }
            actions.tap()
            guard app.buttons["job-action-delete"].waitForExistence(timeout: 3) else { break }
            app.buttons["job-action-delete"].tap()
            guard app.buttons["job-delete-confirm"].waitForExistence(timeout: 3) else { break }
            app.buttons["job-delete-confirm"].tap()
            _ = actions.waitForNonExistence(timeout: 10)
        }
        if scheduledVisibility.exists, scheduledVisibility.label.contains("隐藏定时任务") {
            scheduledVisibility.tap()
        }

        app.closeTaskList()
        app.openHomeAction("home-scheduled-tasks-button")
        _ = app.navigationBars["定时任务"].waitForExistence(timeout: 10)
    }

    private func checkComposerLayout(
        editor: XCUIElement, environmentID: String, historyID: String, attachmentID: String, sendID: String,
        configurationID: String? = nil, stopID: String? = nil, screenshot: String? = nil
    ) {
        XCTAssertFalse(app.staticTexts["AI 提供商版本 v1.0.0"].exists)
        XCTAssertFalse(app.buttons["刷新 AI 提供商用量"].exists)

        let identifiers = [environmentID, "stats-system-summary", historyID, "chat-voice-input", attachmentID]
            + (stopID.map { [$0] } ?? []) + [sendID]
        let controls = identifiers.map { app.buttons[$0] }
        let row = controls[0].frame
        for (identifier, control) in zip(identifiers, controls) {
            XCTAssertTrue(control.exists, identifier)
            XCTAssertEqual(control.frame.midY, row.midY, accuracy: 2, identifier)
            XCTAssertGreaterThanOrEqual(control.frame.minX, app.frame.minX, identifier)
            XCTAssertLessThanOrEqual(control.frame.maxX, app.frame.maxX, identifier)
        }
        let frames = controls.dropFirst(2).map(\.frame)
        for frame in frames {
            XCTAssertEqual(frame.width, frame.height, accuracy: 1)
            XCTAssertGreaterThanOrEqual(frame.width, 33)
            XCTAssertLessThanOrEqual(frame.width, 49)
        }
        for (previous, next) in zip(frames, frames.dropFirst()) {
            XCTAssertEqual(next.minX - previous.maxX, 4, accuracy: 1)
        }
        let trailingInset = editor.frame.maxX - app.buttons[sendID].frame.maxX
        XCTAssertGreaterThanOrEqual(trailingInset, -1)
        XCTAssertLessThanOrEqual(trailingInset, 8)
        XCTAssertLessThanOrEqual(editor.frame.maxY, row.minY + 1)
        if let configurationID {
            let configuration = app.buttons[configurationID]
            XCTAssertTrue(configuration.waitForExistence(timeout: 3))
            if UIDevice.current.userInterfaceIdiom == .pad && configuration.frame.midY < row.maxY {
                XCTAssertEqual(configuration.frame.midY, row.midY, accuracy: 2)
                XCTAssertLessThanOrEqual(configuration.frame.maxX, controls[2].frame.minX)
            } else {
                XCTAssertGreaterThanOrEqual(configuration.frame.minY + 1, row.maxY)
            }
        }

        guard let screenshot else { return }
        let screenshotAttachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshotAttachment.name = screenshot
        screenshotAttachment.lifetime = .keepAlways
        add(screenshotAttachment)
    }

    private func openRunningChat() {
        app.openTaskList()
        let job = app.buttons["job-job-chat-running"]
        XCTAssertTrue(job.waitForExistence(timeout: 5))
        job.tap()
        XCTAssertTrue(app.navigationBars["优化 iOS 交互体验"].buttons["返回"].waitForExistence(timeout: 5))
    }

    private func openStudioConversationHome() {
        openRunningChat()
        let agentFooter = app.buttons["agent-footer"]
        XCTAssertTrue(agentFooter.waitForExistence(timeout: 5))
        agentFooter.tap()
        let studio = app.buttons["home-agent-agent-studio"]
        XCTAssertTrue(studio.waitForExistence(timeout: 3))
        studio.tap()
        XCTAssertTrue(app.staticTexts["home-conversation-title"].waitForExistence(timeout: 5))
    }

    private func launchDashboard() {
        app.launchArguments = ["--ui-testing-dashboard"]
        app.launch()
        XCTAssertTrue(app.textViews["group-chat-composer"].waitForExistence(timeout: 5))
    }
}

@MainActor
private extension XCUIApplication {
    func openHomeAction(_ identifier: String, timeout: TimeInterval = 5) {
        let entry = buttons[identifier]
        XCTAssertTrue(entry.waitForExistence(timeout: timeout))
        entry.tap()
    }

    func openTaskList() {
        if navigationBars["任务列表"].exists { return }
        let entry = buttons["task-list-button"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        XCTAssertTrue(navigationBars["任务列表"].waitForExistence(timeout: 5))
    }

    func closeTaskList() {
        let listBar = navigationBars["任务列表"]
        if listBar.exists { dismissSheet(using: listBar) }
    }

    func tapMenuOption(_ identifier: String, label: String) {
        // Native Picker menu rows can expose only their title to UI automation.
        let option = buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", identifier, label)).firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 3))
        option.tap()
    }

    func dismissSheet(using navigationBar: XCUIElement) {
        let sheetTop = navigationBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
        let bottom = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98))
        sheetTop.press(forDuration: 0.05, thenDragTo: bottom)
        XCTAssertTrue(navigationBar.waitForNonExistence(timeout: 3))
    }
}

private extension XCUIElement {
    func clearAndTypeText(_ text: String) {
        tap()
        press(forDuration: 0.8)
        let application = XCUIApplication()
        if application.menuItems["全选"].waitForExistence(timeout: 1) {
            application.menuItems["全选"].tap()
        } else if application.menuItems["Select All"].waitForExistence(timeout: 1) {
            application.menuItems["Select All"].tap()
        } else if let stringVal = value as? String, !stringVal.isEmpty {
            let deleteString = String(repeating: XCUIKeyboardKey.delete.rawValue, count: max(stringVal.count, 40))
            typeText(deleteString)
        }
        typeText(text)
    }
}

private extension XCUIScreenshot {
    func averageLuminance(inNormalizedRects normalizedRects: [CGRect]) -> CGFloat {
        guard let image = UIImage(data: pngRepresentation)?.cgImage else {
            return 0
        }

        let width = image.width
        let height = image.height
        let bytesPerPixel = 4
        let bytesPerRow = width * bytesPerPixel
        var pixels = [UInt8](repeating: 0, count: height * bytesPerRow)
        guard let context = CGContext(
            data: &pixels,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return 0
        }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

        var luminance: CGFloat = 0
        var sampleCount = 0
        for normalizedRect in normalizedRects {
            let minX = max(0, min(width - 1, Int(CGFloat(width) * normalizedRect.minX)))
            let maxX = max(minX, min(width - 1, Int(CGFloat(width) * normalizedRect.maxX)))
            let minY = max(0, min(height - 1, Int(CGFloat(height) * normalizedRect.minY)))
            let maxY = max(minY, min(height - 1, Int(CGFloat(height) * normalizedRect.maxY)))

            for y in minY...maxY {
                for x in minX...maxX {
                    let offset = y * bytesPerRow + x * bytesPerPixel
                    let red = CGFloat(pixels[offset]) / 255
                    let green = CGFloat(pixels[offset + 1]) / 255
                    let blue = CGFloat(pixels[offset + 2]) / 255
                    luminance += red * 0.2126 + green * 0.7152 + blue * 0.0722
                    sampleCount += 1
                }
            }
        }

        guard sampleCount > 0 else { return 0 }
        return luminance / CGFloat(sampleCount)
    }
}
import XCTest
import UIKit

/// Temporary README screenshot capture. Drives the real app against a live
/// backend supplied through TEST_RUNNER_* environment variables and writes PNGs
/// into the runner's temporary directory, printing every path it wrote.
@MainActor
final class SophiaScreenshotCapture: XCTestCase {
    private let app = XCUIApplication()

    private var outputDirectory: URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("quartet-shots", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func capture(_ name: String, settle: TimeInterval = 1.6) {
        Thread.sleep(forTimeInterval: settle)
        let shot = XCUIScreen.main.screenshot()
        let url = outputDirectory.appendingPathComponent("\(name).png")
        do {
            try shot.pngRepresentation.write(to: url)
            print("QUARTET_SHOT_WROTE \(url.path)")
        } catch {
            print("QUARTET_SHOT_FAILED \(name) \(error)")
        }
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testCaptureReadmeScreenshots() throws {
        guard ProcessInfo.processInfo.environment["QUARTET_CAPTURE_SCREENSHOTS"] == "1" else {
            throw XCTSkip("Set QUARTET_CAPTURE_SCREENSHOTS=1 to run screenshot capture.")
        }
        let env = ProcessInfo.processInfo.environment
        let server = env["QUARTET_SHOT_SERVER"] ?? "http://127.0.0.1:8090/"
        continueAfterFailure = true
        app.launch()

        let serverField = app.textFields["connection-server"]
        if serverField.waitForExistence(timeout: 20) {
            guard let username = env["QUARTET_SHOT_USER"], !username.isEmpty,
                  let password = env["QUARTET_SHOT_PASS"], !password.isEmpty else {
                throw XCTSkip("Set QUARTET_SHOT_USER and QUARTET_SHOT_PASS to log in to the test backend.")
            }
            serverField.tap()
            serverField.press(forDuration: 0.9)
            if app.menuItems["全选"].waitForExistence(timeout: 1.2) {
                app.menuItems["全选"].tap()
            } else if app.menuItems["Select All"].waitForExistence(timeout: 1.2) {
                app.menuItems["Select All"].tap()
            }
            serverField.typeText(server)

            let userField = app.textFields["connection-username"]
            userField.tap()
            userField.typeText(username)

            let passField = app.secureTextFields["connection-password"]
            passField.tap()
            passField.typeText(password)

            capture("ios-connect", settle: 0.8)

            app.buttons["connection-submit"].tap()
            let httpConfirm = app.buttons["继续连接"]
            if httpConfirm.waitForExistence(timeout: 4) {
                httpConfirm.tap()
            }
        }

        XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 90), "dashboard did not load")
        Thread.sleep(forTimeInterval: 4)
        capture("ios-home")

        app.buttons["agent-footer"].tap()
        capture("ios-agents", settle: 1.2)
        app.swipeDown()

        // First interactive chat in the list.
        app.openTaskList()
        let jobButtons = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH 'job-' AND NOT identifier BEGINSWITH 'job-more-'")
        )
        var openedChat = false
        for index in 0..<min(jobButtons.count, 6) {
            let job = jobButtons.element(boundBy: index)
            guard job.exists, job.isHittable else { continue }
            job.tap()
            if app.textViews["chat-composer"].waitForExistence(timeout: 12) {
                openedChat = true
                Thread.sleep(forTimeInterval: 3)
                capture("ios-chat")
                app.swipeUp()
                capture("ios-chat-detail", settle: 1.2)
                break
            }
            if app.navigationBars.buttons.count > 0 {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
            _ = app.navigationBars["任务列表"].waitForExistence(timeout: 5)
        }
        XCTAssertTrue(openedChat, "no interactive chat could be opened")
        app.openTaskList()

        // Graph run: scheduled jobs are hidden by default, so reveal them first.
        let scheduledToggle = app.buttons["hide-scheduled-jobs-toggle"]
        if scheduledToggle.waitForExistence(timeout: 5), scheduledToggle.label.contains("显示定时任务") {
            scheduledToggle.tap()
            Thread.sleep(forTimeInterval: 2)
        }
        let graphJobs = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH 'job-' AND NOT identifier BEGINSWITH 'job-more-'")
        )
        for index in 0..<min(graphJobs.count, 8) {
            let job = graphJobs.element(boundBy: index)
            guard job.exists, job.isHittable, job.label.contains("巡检") else { continue }
            job.tap()
            Thread.sleep(forTimeInterval: 4)
            capture("ios-graph")
            app.swipeUp()
            capture("ios-graph-detail", settle: 1.4)
            if app.navigationBars.buttons.count > 0 {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
            _ = app.buttons["home-settings-button"].waitForExistence(timeout: 8)
            break
        }

        // Scheduled tasks.
        app.closeTaskList()
        app.openHomeAction("home-scheduled-tasks-button")
        Thread.sleep(forTimeInterval: 3)
        capture("ios-schedules")
        app.navigationBars.buttons["返回"].tap()

        // Usage statistics.
        app.openHomeAction("home-stats-button")
        Thread.sleep(forTimeInterval: 4)
        capture("ios-stats")
        app.swipeUp()
        capture("ios-stats-detail", settle: 1.4)
        app.navigationBars.buttons["返回"].tap()

        // Settings.
        app.openHomeAction("home-settings-button")
        Thread.sleep(forTimeInterval: 2.5)
        capture("ios-settings")

        // New conversation composer on Home.
        app.navigationBars.buttons["返回"].tap()
        if app.buttons["new-conversation-button"].waitForExistence(timeout: 6) {
            app.buttons["new-conversation-button"].tap()
            Thread.sleep(forTimeInterval: 3)
            capture("ios-new-task")
        }

        print("QUARTET_SHOT_DIR \(outputDirectory.path)")
    }

    /// Short follow-up pass for the utility pages. Assumes the app already holds a
    /// stored connection from a previous capture run.
    func testCaptureUtilityPageScreenshots() throws {
        guard ProcessInfo.processInfo.environment["QUARTET_CAPTURE_SCREENSHOTS"] == "1" else {
            throw XCTSkip("Set QUARTET_CAPTURE_SCREENSHOTS=1 to run screenshot capture.")
        }
        continueAfterFailure = true
        app.launch()

        XCTAssertTrue(app.buttons["home-settings-button"].waitForExistence(timeout: 60), "dashboard did not load")
        Thread.sleep(forTimeInterval: 3)

        app.openHomeAction("home-scheduled-tasks-button")
        Thread.sleep(forTimeInterval: 3)
        capture("ios-schedules")
        app.navigationBars.buttons["返回"].tap()

        app.openHomeAction("home-stats-button")
        Thread.sleep(forTimeInterval: 4)
        capture("ios-stats")
        app.navigationBars.buttons["返回"].tap()

        app.openHomeAction("home-settings-button")
        Thread.sleep(forTimeInterval: 2.5)
        capture("ios-settings")

        print("QUARTET_SHOT_DIR \(outputDirectory.path)")
    }
}
