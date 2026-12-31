# Sophia

Sophia 是面向自托管 Sophia 实例的 SwiftUI 客户端。应用通过 HTTP 和 SSE 连接后端，AI 提供商、终端和文件操作在选定的执行环境中运行。

## 当前功能

- **连接与登录**。设置页和连接页可切换已保存的服务器。一次连接一个后端，切回仍有有效会话的服务器时直接进入应用。使用用户名、密码及已开启的两步验证登录，登录态由系统 Cookie 保存。
- **首页、任务和收藏**。连接后进入对话首页，可向单个或多个 Agent 发消息。任务列表、收藏会话、终端和文件浏览器使用可展开的底部面板。任务列表支持分页、筛选、置顶、重命名、删除、停止及生成只读分享链接。会话收藏按账号与 Web 同步。
- **对话**。在同一个模型配置入口选择 AI 提供商、模型与思考等级，可为下一条消息选择执行环境和目录。使用 SSE 展示 Markdown、代码、思考内容、工具调用、图片和完整错误，上翻可分页加载历史。后端持久化已受理的排队消息，支持取消待发送或恢复暂停的队列。发送失败时可以恢复草稿或重试。
- **附件**。支持照片库、相机和系统文件。在其他应用的「用其他应用打开」或「文件」App 的「打开方式」中选 Sophia 可直接进入对话。只提供分享的应用可选「添加到 Sophia」，再切回应用查看待发附件。切换对话时附件随输入框保留，点击发送后上传。图片缩略图可进入标记，支持画笔、贴纸、文字、裁剪和马赛克。
- **Graph 与定时任务**。从全局工作流库启动任务，由第一个新建会话的 Prompt 的 Agent 提供执行环境和默认目录。可查看运行进度、节点会话与 Shell 输出，停止、恢复或结束澄清讨论。可创建 Prompt 或 Graph 定时器，查看执行历史并打开关联任务。
- **执行环境与目录**。在设置中配对或管理远端环境，为 Agent 设置环境、工作目录模板和默认 AI 配置。按权限打开对应环境的文件浏览器和终端，预览、下载和编辑文件。文本保存时检查并发修改。文件面板可打开「项目约定」中配置的 `AGENTS.md` 或 `AGENTS.local.md`。
- **AI 提供商与统计**。按环境管理支持的安装、升级、登录、环境变量和代理。Codex 账号支持导入、设备码登录、切换和恢复，账号库按执行环境与 Web 共用。统计可按 7/30/90 天、全部或自定义范围查看 Agent、模型和工具用量，也可按环境查看系统资源。
- **任务提醒与推送阅读**。自托管 APNs 任务提醒可打开对应对话或图工作流，设置页可查看登记状态与推送正文。推送阅读器支持调整主题、字体、字号和行距。
- **启动与后台同步**。缓存 Agent、任务摘要和对话首页最近的消息。再次打开时可以先看缓存、写草稿，连接并确认权限后才能发送。首页按服务端版本同步新增、修改和删除，较早的历史按需加载。退出登录或切换服务器时清除首页消息缓存。离开活跃场景时停止对话 SSE，回到前台后重新读取快照并恢复事件流。

## 环境

- macOS
- Xcode 26 或更新版本
- iOS 26.0 或更新版本
- CocoaPods 1.15 或更新版本
- 可从设备访问的 Sophia 服务地址

项目使用 CocoaPods 管理 iOS 依赖。当前应用仍只使用 Apple 系统框架，CocoaPods 用于统一维护 workspace 和后续依赖接入。

## 运行

1. 在仓库根目录运行 `make pod-install`。
2. 在 macOS 上打开 `Sophia.xcworkspace`，不要直接打开 `Sophia.xcodeproj`。
3. 在 Sophia 和 SophiaShare target 的 Signing & Capabilities 中选择同一个开发团队，并为两者启用同一个 App Group。使用自有 Bundle ID 时，让 SophiaShare 的 Bundle ID 以主应用的 Bundle ID 为前缀，并将工程的 `QUARTET_SHARE_APP_GROUP` 设为团队注册的共享组。
4. 连接 iPhone，选择设备并运行。
5. 首次启动时确认服务地址并登录。新实例需要先在 Web 页面创建管理员。

## 配置任务推送

已有安装使用原有的 `quartet/` 和 `var/quartet/` 路径。已有 Apple Developer 的 `.p8` 后，具备系统管理权限的账号可在 Sophia Web 的「设置 → 通知与集成 → APNs 推送」上传并启用密钥。页面会显示原有手工配置，支持即时切换、停用、删除本地密钥或向自己已登记的匹配设备发送测试。

具备系统管理权限的账号可在 Web 的「设置 → 通知与集成 → APNs 推送」和 iOS 的「设置 → 通知与集成 → APNs 已登记设备」查看设备、登记 ID 及所属账号。

1. 在自己的 Apple Developer Team 下注册 App ID，开启 Push Notifications 并创建授权该 Bundle ID 的 APNs 密钥。开发签名使用沙箱，TestFlight 构建使用生产环境。 [Apple 令牌认证](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) · [签名环境](https://developer.apple.com/documentation/bundleresources/entitlements/aps-environment)
2. 以 Sophia 后端运行账号创建 `$LOCAL_MEMORY/var/sophia/secrets/apns/`，将下载的 `.p8` 放入其中。在 macOS 和 Linux 上设置目录权限 `0700`、私钥权限 `0600`。默认文件名为 `AuthKey_<Key ID>.p8`。将私钥目录和 `$LOCAL_MEMORY/var/sophia/state/apns/` 排除在 Git 和跨机器同步之外。
3. 在 `$LOCAL_MEMORY/sophia/config/apns.json` 写入部署参数。以下值是占位符，每个后端配置一套 Bundle ID 和环境。可选的 `keyFile` 使用私钥目录中的文件名或绝对路径。

   ```json
   {
     "teamId": "YOURTEAMID",
     "keyId": "YOURKEYID0",
     "bundleId": "com.example.sophia",
     "environment": "development"
   }
   ```

4. 在 Xcode 中为 Sophia target 选择自己的签名团队和 Bundle ID，并打开 Automatically manage signing，让 Xcode 刷新包含推送权限的描述文件。真机 Debug 默认使用 `development`，Release 默认为 TestFlight 等分发场景使用 `production`。如果使用开发签名运行 Release，请将 `QUARTET_APNS_ENVIRONMENT` 覆盖为 `development`。只需本地提醒的真机构建可以将 `QUARTET_APNS_ENTITLEMENTS` 和 `QUARTET_APNS_ENVIRONMENT` 设为空，并在签名设置中关闭 Push Notifications 能力。
5. 手工配置保存后重启 Sophia 后端。在真机登录，于「设置 → 通知与集成」开启「任务提醒」、允许系统通知，并查看登记状态。用同一账号在 Web 发起任务并锁屏验证。点击通知时，手机需能通过已保存的服务地址访问后端。

后端未配置 APNs 时，已开启任务提醒且拥有系统权限的设备可以使用本地提醒。远程任务提醒发给本次执行的发起账号，标题显示 Job 名称。每台设备独立开启任务提醒。 [任务推送方案](../docs/feature/feature-2026-11-29-ios-task-push.md)

「推送消息」显示当前账号的归档，默认打开未读列表。点按通知可查看正文，已下载的正文可离线阅读。Web 侧同一账号可在 Reader 查看归档。 [Web 阅读器](../README.zh-CN.md#阅读器)

## 测试

- `make pod-install`：安装或同步 CocoaPods 依赖并更新 workspace。
- `make build-ios`：同步 CocoaPods 依赖后构建真机 Debug 版本。
- `make test-ios`：同步 CocoaPods 依赖后，无签名构建 iOS Simulator 版本。
- `make e2e-ios` 默认创建临时 iPhone 17 Pro 模拟器，串行运行 UI 测试，结束后关闭并删除这台临时设备。
- 用 `IOS_TEST_DESTINATION` 指定已有设备时，脚本保留该设备。`IOS_ONLY_TEST` 可以指定 Xcode 的单个测试标识符。
- 同一 macOS 用户通过 Make 发起的构建和测试共享构建锁，多个工作目录也会排队。

## 验证边界

模拟器 E2E 默认使用隔离的 Debug 数据，覆盖连接、任务筛选、对话、Graph、AI 提供商和设置等路径。相机和照片权限、APNs 真机投递、弱网、锁屏与长期后台挂起需要在真实环境验收。真实 AI 提供商登录和跨端并发场景使用可信测试后端验证。
