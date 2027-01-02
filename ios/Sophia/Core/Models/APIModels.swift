import Foundation

struct StorageItem: Decodable, Identifiable, Sendable {
    let id: String
    let kind: String
    let name: String?
    let path: String?
    let resolvedPath: String?
    let bytes: Int64?
    let cleanupBytes: Int64?
    let missing: Bool?
    let pathOnly: Bool?
    let cachedAt: String?
    let error: String?
}

struct StorageOverview: Decodable, Sendable {
    let code: Int
    let root: String
    let items: [StorageItem]
    let agents: [StorageCleanupAgent]?
    let scannedAt: String?
    let refreshing: Bool?
    let error: String?

    var hasMeasurements: Bool { scannedAt != nil || refreshing == nil }
}

struct StorageCleanupAgent: Decodable, Identifiable, Sendable {
    let id: String
    let title: String

    var displayName: String { title.isEmpty ? id : title }
}

struct StorageCleanupRequest: Encodable, Sendable {
    let ids: [String]
}

struct StorageCleanupResult: Decodable, Identifiable, Sendable {
    let id: String
    let removedBytes: Int64
    let removedFiles: Int
    let error: String?
}

struct StorageCleanupResponse: Decodable, Sendable {
    let code: Int
    let results: [StorageCleanupResult]
}

enum StorageHistoryTarget: String, Encodable, Identifiable, Sendable {
    case tasks, uploads
    case pushMessages = "push-messages"

    var id: String { rawValue }

    var permission: String {
        switch self {
        case .tasks: "job.manage"
        case .uploads: "file.write"
        case .pushMessages: "system.manage"
        }
    }

    var actionTitle: String {
        switch self {
        case .tasks: "按日期清理会话"
        case .uploads: "按日期清理附件"
        case .pushMessages: "按日期清理推送消息"
        }
    }
}

struct StorageHistoryRequest: Encodable, Sendable {
    let target: StorageHistoryTarget
    let agentId: String?
    let beforeDate: String
    var snapshot: String?
}

struct StorageHistoryPreview: Decodable, Sendable {
    let code: Int
    let count: Int
    let bytes: Int64
    let skippedCount: Int
    let snapshot: String
}

struct StorageHistoryCleanupResult: Decodable, Sendable {
    let code: Int
    let removedCount: Int
    let removedBytes: Int64
    let skippedCount: Int
    let error: String?
}

struct CodexAccount: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let note: String
    let authType: String
    let email: String?
    let accountId: String?
    let agentId: String?
    let hasConfig: Bool
    let model: String?
    let provider: String?
    let createdAt: Int64
    let updatedAt: Int64
    let lastUsedAt: Int64?

    enum CodingKeys: String, CodingKey {
        case id, name, note, email, model, provider
        case authType = "auth_type", accountId = "account_id", agentId = "agent_id"
        case hasConfig = "has_config", createdAt = "created_at", updatedAt = "updated_at", lastUsedAt = "last_used_at"
    }
}

struct CodexAccountCurrent: Decodable, Sendable {
    let home: String
    let account: CodexAccount?
    let managedId: String?
    let status: String
    let hasAuth: Bool
    let hasConfig: Bool
    let configApplied: Bool
    let error: String?
    let blockedReason: String?
    let availability: String
    let validationError: String?
    let validatedAt: Int64?

    enum CodingKeys: String, CodingKey {
        case home, account, status, error, availability
        case managedId = "managed_id", hasAuth = "has_auth", hasConfig = "has_config", configApplied = "config_applied"
        case blockedReason = "blocked_reason", validationError = "validation_error", validatedAt = "validated_at"
    }
}

struct CodexAccountOperation: Decodable, Identifiable, Sendable {
    let id: String
    let action: String
    let accountId: String?
    let status: String
    let error: String?
    let finishedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, action, status, error
        case accountId = "account_id", finishedAt = "finished_at"
    }
}

struct CodexAccountsResponse: Decodable, Sendable {
    let code: Int
    let revision: String
    let liveRevision: String
    let accounts: [CodexAccount]
    let current: CodexAccountCurrent
    let hasBackup: Bool
    let operations: [CodexAccountOperation]
    let activeLogin: CodexAccountLogin?
    let warning: String?

    enum CodingKeys: String, CodingKey {
        case code, revision, accounts, current, operations, warning
        case liveRevision = "live_revision", hasBackup = "has_backup", activeLogin = "active_login"
    }
}

struct CodexAccountUsageResponse: Decodable, Sendable {
    let code: Int
    let usage: CodexAIProviderUsage
    let resetCards: [CodexResetCard]?
    let resetCardsError: String?

    enum CodingKeys: String, CodingKey {
        case code, usage
        case resetCards = "reset_cards", resetCardsError = "reset_cards_error"
    }
}

struct CodexResetCard: Decodable, Sendable {
    let id: String
    let expiresAt: Int64?
    let neverExpires: Bool?

    enum CodingKeys: String, CodingKey {
        case id
        case expiresAt = "expires_at"
        case neverExpires = "never_expires"
    }
}

struct CodexAccountResetRequest: Encodable, Sendable {
    let liveRevision: String
    let creditId: String
    let operationId: String

    enum CodingKeys: String, CodingKey {
        case liveRevision = "live_revision", creditId = "credit_id", operationId = "operation_id"
    }
}

struct CodexAccountResetResponse: Decodable, Sendable {
    let code: Int
    let outcome: String
    let windowsReset: Int

    enum CodingKeys: String, CodingKey {
        case code, outcome
        case windowsReset = "windows_reset"
    }
}

struct CodexAccountMutation: Encodable, Sendable {
    var revision: String?
    var liveRevision: String?
    var operationId: String = UUID().uuidString
    var name: String = ""
    var note: String = ""
    var authJson: String?
    var configToml: String?
    var removeConfig: Bool = false
    var applyConfig: Bool = false
    var force: Bool? = nil

    enum CodingKeys: String, CodingKey {
        case revision, name, note, force
        case liveRevision = "live_revision", operationId = "operation_id"
        case authJson = "auth_json", configToml = "config_toml", removeConfig = "remove_config", applyConfig = "apply_config"
    }
}

struct CodexAccountLogin: Decodable, Sendable {
    let id: String
    let name: String
    let status: String
    let output: String
    let error: String?
    let accountId: String?

    enum CodingKeys: String, CodingKey {
        case id, name, status, output, error
        case accountId = "account_id"
    }
}

struct CodexAccountLoginResponse: Decodable, Sendable {
    let code: Int
    let login: CodexAccountLogin
}

struct HealthResponse: Decodable, Equatable, Sendable {
    let status: String
    let time: String?
    let buildTime: String?
    let buildCommitTime: String?
    let instanceId: String?
    let authState: String
    let authError: String?

    var formattedBuildTime: String? { Self.formatBuildTimestamp(buildTime) }
    var formattedBuildCommitTime: String? { Self.formatBuildTimestamp(buildCommitTime) }

    private static func formatBuildTimestamp(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty, value.lowercased() != "unknown" else { return nil }
        guard let date = ISO8601DateFormatter().date(from: value) else { return value }

        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .autoupdatingCurrent
        formatter.dateFormat = "MM/dd HH:mm"
        return formatter.string(from: date)
    }
}

struct AuthUser: Decodable, Sendable {
    let id: String
    let username: String
    let displayName: String
    let roleIds: [String]
    let status: String
    let mustChangePassword: Bool
    let totpEnabled: Bool?
    let createdBy: String?
}

struct AuthPrincipal: Decodable, Sendable {
    let user: AuthUser
    let permissions: [String]
    let csrfToken: String
}

struct LoginPasswordChange: Encodable, Sendable {
    let currentPassword: String
    let newPassword: String
}

struct TaskPushRegistration: Encodable, Sendable {
    let deviceToken: String
    let deviceModel: String
    let bundleId: String
    let environment: String
    let language: String
    let revokeToken: String
}

struct TaskPushRegistrationStatus: Decodable, Sendable {
    let available: Bool
    let bindingId: String?
    let configurationError: String?
    let deliveryError: String?
}

struct APNSDeviceRegistration: Decodable, Identifiable, Sendable {
    let id: String
    let deviceModel: String?
    let userId: String
    let username: String?
    let displayName: String?
    let bundleId: String
    let environment: String
    let updatedAt: String

    var account: String {
        let name = username ?? userId
        guard let displayName, !displayName.isEmpty, displayName != name else { return name }
        return "\(displayName) (\(name))"
    }
}

struct APNSDeviceSettings: Decodable, Sendable {
    let devices: [APNSDeviceRegistration]
    let configurationError: String?
}

struct APNSSettingsResponse: Decodable, Sendable {
    let code: Int
    let status: APNSDeviceSettings
}

struct PushMessageSummary: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let createdAt: Int64
    var readAt: Int64?

    var date: Date { Date(timeIntervalSince1970: Double(createdAt) / 1_000) }
}

struct PushMessage: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let createdAt: Int64
    var content: String
    let outline: [PushMessageHeading]?
    var readAt: Int64?
    var markdownSource: String? = nil

    var date: Date { Date(timeIntervalSince1970: Double(createdAt) / 1_000) }
    var summary: PushMessageSummary { PushMessageSummary(id: id, title: title, createdAt: createdAt, readAt: readAt) }
}

struct PushMessageHeading: Codable, Sendable {
    let id: String
    let title: String
    let level: Int
}

struct PushMessagePage: Decodable, Sendable {
    let messages: [PushMessageSummary]
    let nextCursor: String?
    let revision: String?
    let unchanged: Bool?
}

struct PushMessageReadRequest: Codable, Equatable, Sendable {
    let createdAt: Int64
    let readAt: Int64
}

struct LoginRequest: Encodable, Sendable {
    let username: String
    let password: String
    let loginNonce: String
}

struct TOTPChallenge: Decodable, Sendable, Error {
    let challenge: String
    let expiresAt: String
}

struct TOTPLoginRequired: Error, Sendable {
    let challenge: TOTPChallenge
    let nonce: String
    let server: URL
}

struct TOTPVerification: Encodable, Sendable {
    let challenge: String
    let loginNonce: String?
    let code: String
}

struct TOTPEnrollment: Decodable, Sendable {
    let challenge: String
    let expiresAt: String
    let secret: String
    let qrPng: Data
}

struct TOTPManageRequest: Encodable, Sendable {
    let currentPassword: String
    let code: String
}

struct TOTPChangeResponse: Decodable, Sendable {
    let principal: AuthPrincipal
    let recoveryCodes: [String]?
}

struct WebRestartResponse: Decodable, Sendable {
    let code: Int
    let msg: String?
    let logPath: String?

    enum CodingKeys: String, CodingKey {
        case code
        case msg
        case logPath = "log_path"
    }
}

struct SystemStatsReport: Decodable, Sendable {
    let hostname: String
    let sampledAt: String
    let cpu: SystemCPUStats?
    let memory: SystemMemoryStats?
    let disk: SystemDiskStats?
    let dataDisk: SystemDiskStats?
    let errors: [String]
    var platform: String? = nil
    var platformVersion: String? = nil
    var kernelVersion: String? = nil
    var disks: [SystemDiskStats]? = nil

    var storageVolumes: [SystemDiskStats] {
        disks ?? [disk, dataDisk].compactMap { $0 }
    }

    func diskTitle(_ volume: SystemDiskStats, locale: Locale) -> String {
        if volume.path == disk?.path { return "系统盘".localized(in: locale) }
        if let name = volume.name, !name.isEmpty { return name }
        if volume.path == dataDisk?.path { return "Sophia 数据盘".localized(in: locale) }
        return volume.path
    }
}

struct SystemCPUStats: Decodable, Sendable {
    let model: String
    let logicalCores: Int
    let usagePercent: Double
}

struct SystemMemoryStats: Decodable, Sendable {
    let totalBytes: UInt64
    let usedBytes: UInt64
    let availableBytes: UInt64
    let usagePercent: Double
}

struct SystemDiskStats: Decodable, Sendable {
    let path: String
    let totalBytes: UInt64
    let usedBytes: UInt64
    let availableBytes: UInt64
    let usagePercent: Double
    var filesystem: String? = nil
    var solidState: Bool? = nil
    var name: String? = nil
    var device: String? = nil
    var usageUnavailable: Bool? = nil
}

struct UsageStatsReport: Decodable, Sendable {
    let range: UsageStatsRange
    let byAgent: [UsageStatsAgentRow]
    let byModel: [UsageStatsModelRow]
    let byTool: [UsageStatsToolRow]
    let daily: [UsageStatsDailyRow]
    let previous: UsageStatsPreviousTotals?
    let note: String
    let failed: Bool?
    let error: String?
    var dashboard: UsageDashboardReport?
    var activity: UsageActivityReport?
    var aiProviders: [String: UsageDashboardAIProvider]?
    var aiProviderError: String?
    var comparisonError: String?
}

struct UsageActivityReport: Decodable, Sendable {
    let hourly: Bool
    let totals: UsageStatsSectionTotals
    let periods: [UsageActivityPeriod]
    let aiProviderTokens: [String: Int]
    let sessions: Int?
    var partial: Bool?
    let detailedTurns: Int
}

struct UsageActivityPeriod: Decodable, Identifiable, Sendable {
    let startAt: Int64
    let date: String
    let totals: UsageStatsSectionTotals
    let models: [String: UsageStatsSectionTotals]?
    let aiProviderTokens: [String: Int]?
    let agents: [UsageStatsAgentRow]?
    let tools: [UsageStatsToolRow]?
    var partial: Bool?
    let detailedTurns: Int

    var id: Int64 { startAt }
}

struct UsageDashboardReport: Decodable, Sendable {
    let hourly: Bool
    let totals: UsageDashboardTotals
    let aiProviders: [String: UsageDashboardTotals]
    let models: [UsageDashboardModel]
    let periods: [UsageDashboardPeriod]
    var pricingRefreshing: Bool? = nil
    let pricingError: String?
}

struct UsageDashboardTotals: Decodable, Sendable {
    let tokens: Int
    let sessions: Int?
    let breakdown: UsageDashboardBreakdown?
    let cost: UsageDashboardCost?

    static let empty = Self(tokens: 0, sessions: nil, breakdown: nil, cost: nil)
}

struct UsageDashboardBreakdown: Decodable, Sendable {
    let input: Int
    let cacheRead: Int
    let cacheWrite: Int
    let output: Int
}

struct UsageDashboardCost: Decodable, Sendable {
    let total: Double
    let input: Double
    let cacheRead: Double
    let cacheWrite: Double
    let output: Double
    let cacheSavings: Double?
    let pricedTokens: Int
}

struct UsageDashboardModel: Decodable, Sendable {
    let aiProviderId: String
    let modelId: String
    let totals: UsageDashboardTotals

    private enum CodingKeys: String, CodingKey { case aiProviderId, modelId }

    init(aiProviderId: String, modelId: String, totals: UsageDashboardTotals) {
        self.aiProviderId = aiProviderId
        self.modelId = modelId
        self.totals = totals
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        aiProviderId = try container.decode(String.self, forKey: .aiProviderId)
        modelId = try container.decode(String.self, forKey: .modelId)
        totals = try UsageDashboardTotals(from: decoder)
    }
}

struct UsageDashboardPeriod: Decodable, Identifiable, Sendable {
    let startAt: Int64
    let date: String
    let aiProviders: [String: UsageDashboardTotals]?
    let totals: UsageDashboardTotals
    var id: Int64 { startAt }

    private enum CodingKeys: String, CodingKey { case startAt, date, aiProviders }

    init(startAt: Int64, date: String, aiProviders: [String: UsageDashboardTotals]?, totals: UsageDashboardTotals) {
        self.startAt = startAt
        self.date = date
        self.aiProviders = aiProviders
        self.totals = totals
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        startAt = try container.decode(Int64.self, forKey: .startAt)
        date = try container.decode(String.self, forKey: .date)
        aiProviders = try container.decodeIfPresent([String: UsageDashboardTotals].self, forKey: .aiProviders)
        totals = try UsageDashboardTotals(from: decoder)
    }
}

struct UsageDashboardAIProvider: Decodable, Sendable {
    let displayName: String
    let iconUrl: String?
}

struct UsageStatsRange: Decodable, Hashable, Sendable {
    let from: String
    let to: String
}

struct UsageStatsTokenTotals: Decodable, Hashable, Sendable {
    let total: Int
    let reported: Int
    let input: Int
    let output: Int
    let cachedRead: Int
    let cachedWrite: Int
    let reasoning: Int
    let imageEstimate: Int
    let estimated: Int
    let reportedTurns: Int
    let estimatedTurns: Int
    let assistant: Int
    let thought: Int
    let toolCall: Int

    init(
        total: Int,
        reported: Int = 0,
        input: Int = 0,
        output: Int = 0,
        cachedRead: Int = 0,
        cachedWrite: Int = 0,
        reasoning: Int = 0,
        imageEstimate: Int = 0,
        estimated: Int = 0,
        reportedTurns: Int = 0,
        estimatedTurns: Int = 0,
        assistant: Int = 0,
        thought: Int = 0,
        toolCall: Int = 0
    ) {
        self.total = total
        self.reported = reported
        self.input = input
        self.output = output
        self.cachedRead = cachedRead
        self.cachedWrite = cachedWrite
        self.reasoning = reasoning
        self.imageEstimate = imageEstimate
        self.estimated = estimated
        self.reportedTurns = reportedTurns
        self.estimatedTurns = estimatedTurns
        self.assistant = assistant
        self.thought = thought
        self.toolCall = toolCall
    }

    private enum CodingKeys: String, CodingKey {
        case total, reported, input, output, cachedRead, cachedWrite, reasoning, imageEstimate
        case estimated, reportedTurns, estimatedTurns, assistant, thought, toolCall
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        total = try values.decode(Int.self, forKey: .total)
        reported = try values.decodeIfPresent(Int.self, forKey: .reported) ?? 0
        input = try values.decodeIfPresent(Int.self, forKey: .input) ?? 0
        output = try values.decodeIfPresent(Int.self, forKey: .output) ?? 0
        cachedRead = try values.decodeIfPresent(Int.self, forKey: .cachedRead) ?? 0
        cachedWrite = try values.decodeIfPresent(Int.self, forKey: .cachedWrite) ?? 0
        reasoning = try values.decodeIfPresent(Int.self, forKey: .reasoning) ?? 0
        imageEstimate = try values.decodeIfPresent(Int.self, forKey: .imageEstimate) ?? 0
        estimated = try values.decodeIfPresent(Int.self, forKey: .estimated) ?? 0
        reportedTurns = try values.decodeIfPresent(Int.self, forKey: .reportedTurns) ?? 0
        estimatedTurns = try values.decodeIfPresent(Int.self, forKey: .estimatedTurns) ?? 0
        assistant = try values.decodeIfPresent(Int.self, forKey: .assistant) ?? 0
        thought = try values.decodeIfPresent(Int.self, forKey: .thought) ?? 0
        toolCall = try values.decodeIfPresent(Int.self, forKey: .toolCall) ?? 0
    }
}

protocol UsageStatsTotals {
    var totalMs: Int64 { get }
    var turnCount: Int { get }
    var assistantCount: Int { get }
    var thoughtCount: Int { get }
    var toolCallCount: Int { get }
    var tokens: UsageStatsTokenTotals { get }
}

struct UsageStatsSectionTotals: Decodable, Hashable, Sendable, UsageStatsTotals {
    let totalMs: Int64
    let turnCount: Int
    let assistantCount: Int
    let thoughtCount: Int
    let toolCallCount: Int
    let tokens: UsageStatsTokenTotals
}

struct UsageStatsAgentRow: Decodable, Identifiable, Hashable, Sendable, UsageStatsTotals {
    let agentId: String
    let agentName: String?
    let deleted: Bool?
    let totalMs: Int64
    let turnCount: Int
    let assistantCount: Int
    let thoughtCount: Int
    let toolCallCount: Int
    let tokens: UsageStatsTokenTotals

    var id: String { agentId }
}

struct UsageStatsModelRow: Decodable, Identifiable, Hashable, Sendable, UsageStatsTotals {
    let modelId: String
    let modelName: String?
    let totalMs: Int64
    let turnCount: Int
    let assistantCount: Int
    let thoughtCount: Int
    let toolCallCount: Int
    let tokens: UsageStatsTokenTotals

    var id: String { modelId }
}

struct UsageStatsToolRow: Decodable, Identifiable, Hashable, Sendable {
    let toolKey: String
    let count: Int
    let totalMs: Int64

    var id: String { toolKey }
}

struct UsageStatsDailyRow: Decodable, Identifiable, Hashable, Sendable, UsageStatsTotals {
    let date: String
    let totalMs: Int64
    let turnCount: Int
    let assistantCount: Int
    let thoughtCount: Int
    let toolCallCount: Int
    let tokens: UsageStatsTokenTotals
    let models: [String: UsageStatsSectionTotals]?
    let modelNames: [String: String]?

    var id: String { date }
}

struct UsageStatsPreviousTotals: Decodable, Hashable, Sendable {
    let totalMs: Int64
    let turnCount: Int
    let toolCallCount: Int
    let tokensTotal: Int
    let cacheHitRate: Double?
    let agentCount: Int
    var partial: Bool?
}

struct AgentSummary: Codable, Identifiable, Hashable, Sendable {
    let id: String
    var version: UInt64
    var title: String
    var description: String
    var workdir: String
    var defaultAIProvider: String?
    var defaultModel: String?
    var color: String?
    var favorite: Bool
    var sortOrder: Int
    var createdAt: Int64
    var updatedAt: Int64
    var defaultThoughtLevel: String?
    var avatarUrl: String?
    var isMain: Bool? = nil
    var environmentId: String? = nil
    var bindingVersion: UInt64? = nil
    var workdirTemplate: String? = nil
    var workdirError: String? = nil
    var defaultAcpMode: String? = nil

    var isMainAgent: Bool { isMain == true }

    var displayName: String {
        title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? id : title
    }
}

struct ExecutionEnvironmentInfo: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let hostname: String?
    let peerIp: String?
    let os: String?
    let arch: String?
    let user: String?
    let version: String?
    let status: String
    let lastSeen: Int64?
    let roots: [String]?
    let capabilities: [String]?
    var canExecute: Bool? = nil
    var icon: String? = nil
    var defaultIcon: String? = nil

    var displayName: String { id == "local" ? "本机".localizedForApp : name }

    var displayStatus: String {
        switch status {
        case "online": "在线".localizedForApp
        case "offline": "离线".localizedForApp
        case "disabled": "已停用".localizedForApp
        case "revoked": "已撤销".localizedForApp
        default: status
        }
    }
}

struct ExecutionEnvironmentsResponse: Decodable, Sendable {
    let environments: [ExecutionEnvironmentInfo]
}

struct ProjectConventionDirectory: Codable, Equatable, Identifiable, Sendable {
    let environmentId: String
    let path: String

    var id: String { "\(environmentId):\(path)" }
}

struct ProjectConventionDirectoriesResponse: Decodable, Sendable {
    struct Group: Identifiable {
        let id: String
        let environment: ExecutionEnvironmentInfo?
        let directories: [ProjectConventionDirectory]
    }

    let directories: [ProjectConventionDirectory]
    let environments: [ExecutionEnvironmentInfo]

    var directoryGroups: [Group] {
        let groups = Dictionary(grouping: directories, by: \.environmentId)
        var seen = Set<String>()
        return directories.compactMap { directory in
            let id = directory.environmentId
            guard seen.insert(id).inserted, let group = groups[id] else { return nil }
            return Group(id: id, environment: environments.first { $0.id == id }, directories: group)
        }
    }
}

struct ProjectConventionOrderChange: Encodable {
    struct Entry: Encodable {
        let environmentId: String
        var path: String? = nil
    }

    let entry: Entry
    let anchor: Entry
    let after: Bool
}

struct ExecutionEnvironmentPairingCode: Decodable, Sendable {
    let code: String
    let expiresAt: Int64
    let installUrl: String?
    let installCommand: String?
}

struct ExecutionEnvironmentUpdate: Encodable, Sendable {
    var name: String? = nil
    var icon: String? = nil
    var roots: [String]? = nil
    var disabled: Bool? = nil
    var grants: [String: [String]]? = nil
}

struct ExecutionEnvironmentDetail: Decodable, Sendable {
    let environment: ExecutionEnvironmentInfo
    let grants: [String: [String]]?
    let agentIds: [String]
    let runningJobs: Int?
    let queuedMessages: Int?
    let pendingCleanup: Int?
    let timers: Int?
    let fileShares: Int?
    let operations: [String: Int]?
    let timerError: String?
    let events: [ExecutionEnvironmentEvent]?
}

struct ExecutionEnvironmentEvent: Decodable, Sendable {
    let at: Int64
    let kind: String
}

struct AgentsResponse: Decodable, Sendable {
    let agents: [AgentSummary]
    let warnings: [String]?
}

struct AgentDetails: Decodable, Identifiable, Sendable {
    let summary: AgentSummary
    let instructions: String
    var id: String { summary.id }

    private enum CodingKeys: String, CodingKey { case instructions }

    init(from decoder: Decoder) throws {
        summary = try AgentSummary(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        instructions = try values.decode(String.self, forKey: .instructions)
    }
}

struct AgentDefaultWorkdirResponse: Decodable, Sendable {
    let code: Int
    let workdir: String
}

struct AgentWorkdirLookup: Hashable, Sendable {
    enum Source: Hashable, Sendable {
        case agent(id: String, template: String)
        case draft(String)
    }

    let environmentID: String
    let source: Source
    let connectionRevision: UInt64

    static func forAgent(_ agent: AgentSummary?, environmentID: String, revision: UInt64) -> Self? {
        guard let agent, let template = agent.workdirTemplate else { return nil }
        return Self(environmentID: environmentID, source: .agent(id: agent.id, template: template), connectionRevision: revision)
    }

    static func isTemplate(_ value: String) -> Bool {
        value.range(of: #"\$\$|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*"#, options: .regularExpression) != nil
    }
}

struct AgentWorkdirResolution: Sendable {
    var workdir: String? = nil
    var error: String? = nil
}

struct SaveAgentRequest: Encodable, Sendable {
    let expectedVersion: UInt64?
    let title: String
    let description: String
    let workdir: String
    let defaultAIProvider: String
    let defaultModel: String
    let defaultThoughtLevel: String
    let instructions: String
    let avatarBase64: String?
    var environmentId: String? = nil
    var defaultAcpMode: String? = nil
}

struct ManusSessionState: Decodable, Sendable {
    struct Step: Decodable, Sendable {
        let content: String
        let status: String
    }
    struct Confirmation: Decodable, Identifiable, Sendable {
        let id: String
        let kind: String
        let description: String?
        let command: String?
        let directory: String?
        let options: [String]?
        let multiple: Bool?
        let url: String
    }
    let plan: [Step]?
    let pending: Confirmation?
}

struct ManusDecision: Encodable, Sendable {
    let id: String
    let action: String
    let text: String?
}

struct AgentFavoriteRequest: Encodable, Sendable {
    let favorite: Bool
}

struct AgentReorderRequest: Encodable, Sendable {
    let agentIds: [String]
}

struct JobAgentIdentity: Codable, Hashable, Sendable {
    let id: String
    let name: String
    let avatarUrl: String?
    let color: String?
    let deleted: Bool?
}

struct DirectoryFileEntry: Decodable, Identifiable, Hashable, Sendable {
    let name: String
    let size: Int64
    let modTime: String

    var id: String { name }
}

struct DirectoryListingResponse: Decodable, Sendable {
    let code: Int
    let current: String
    let parent: String?
    let dirs: [String]
    let files: [DirectoryFileEntry]
    let visibleDirs: [String]
    let visibleFiles: [DirectoryFileEntry]

    private enum CodingKeys: String, CodingKey {
        case code
        case current
        case parent
        case dirs
        case files
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        code = try values.decode(Int.self, forKey: .code)
        current = try values.decode(String.self, forKey: .current)
        parent = try values.decodeIfPresent(String.self, forKey: .parent)
        let directories = try values.decodeIfPresent([String].self, forKey: .dirs) ?? []
        let entries = try values.decodeIfPresent([DirectoryFileEntry].self, forKey: .files) ?? []
        dirs = directories.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        files = entries.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        visibleDirs = dirs.contains { $0.hasPrefix(".") } ? dirs.filter { !$0.hasPrefix(".") } : dirs
        visibleFiles = files.contains { $0.name.hasPrefix(".") } ? files.filter { !$0.name.hasPrefix(".") } : files
    }
}

/// `POST /api/v1/read-file` 的响应。二进制文件和超过 1MB 的文件不会返回原始内容：
/// 后端在 `content` 里放一段说明文本，并置起 `binary` / `truncated` / `tooLarge`。
/// 所以写回磁盘之前必须先看这几个标记，否则会把说明文本当成文件内容存进去。
struct FileContentResponse: Decodable, Sendable {
    let code: Int
    let content: String
    let size: Int64?
    let truncated: Bool?
    let binary: Bool?
    let tooLarge: Bool?
    let version: String?

    /// `content` 是文件的完整 UTF-8 正文，可以安全地展示、编辑并原样写回。
    var isCompleteText: Bool {
        binary != true && truncated != true && tooLarge != true
    }
}

struct TimerJobReference: Codable, Hashable, Sendable {
    let jobId: String
    let executionId: String
    let agentId: String?
}

struct ScheduleInfo: Codable, Identifiable, Hashable, Sendable {
    let id: String
    var name: String
    var enabled: Bool
    var cronExpr: String
    var kind: String?
    var prompt: String?
    var aiProviderId: String?
    var modelId: String?
    var runAt: String?
    var timeZone: String?
    var endDate: String?
    var maxRuns: Int?
    var planState: String?
    var stateReason: String?
    var workflowVersion: String?
    var approvalPreview: String?
    var environmentId: String? = nil
    var providerRevision: String? = nil
    var graphWorkflowId: String?
    var agentId: String?
    var workdir: String?
    var maxConcurrent: Int?
    var timeout: Int?
    var lastRunAt: Int64?
    var lastRunJobID: String?
    var lastStatus: String?
    var latestJob: TimerJobReference?
    var lastTriggerError: String?
    var nextRunAt: Int64?
    var runCount: Int
    var createdAt: Int64
    var updatedAt: Int64
}

struct ScheduleListResponse: Decodable, Sendable {
    let schedules: [ScheduleInfo]
}

struct ScheduleCreateResponse: Decodable, Sendable {
    let schedule: ScheduleInfo
}

struct SchedulePlanQuery: Equatable, Sendable {
    let cronExpr: String
    let runAt: String
    let timeZone: String
    let endDate: String
}

struct SchedulePlanPreview: Decodable, Sendable {
    let timeZone: String
    let nextRunAt: Int64?
}

struct ScheduleMutationRequest: Encodable, Sendable {
    let name: String
    let cronExpr: String
    let enabled: Bool
    let graphWorkflowId: String
    let agentId: String?
    let workdir: String?
    let maxConcurrent: Int
    let timeout: Int
    var kind: String?
    var prompt: String?
    var aiProviderId: String?
    var modelId: String?
    var runAt: String?
    var timeZone: String?
    var endDate: String?
    var maxRuns: Int?
    var expectedApproval: String?
}

struct TimerActivationRequest: Encodable, Sendable {
    let enabled: Bool
    let expectedApproval: String?
}

struct TimerRunRequest: Encodable, Sendable {
    let clientRequestId: String
    var expectedApproval: String? = nil
}

struct TimerExecution: Decodable, Identifiable, Hashable, Sendable {
    struct Configuration: Decodable, Hashable, Sendable {
        let timeZone: String?
    }
    let id: String
    let scheduleId: String
    let name: String
    let kind: String
    let agentId: String?
    let jobId: String?
    var environmentId: String? = nil
    let trigger: String
    let status: String
    let error: String?
    let detailsError: String?
    let triggeredAt: String?
    let startedAt: String?
    let finishedAt: String?
    let configuration: Configuration?
}

struct TimerExecutionPage: Decodable, Sendable {
    let executions: [TimerExecution]
    let nextCursor: String
}

struct ScheduleRunResponse: Decodable, Sendable {
    let status: String
    let jobId: String?
}

struct GitBranchResponse: Decodable, Sendable {
    let code: Int
    let branch: String
}

struct AIProviderSummary: Codable, Identifiable, Hashable, Sendable {
    struct Modes: Codable, Hashable, Sendable {
        let availableModes: [AIProviderOption]
        let currentModeId: String
    }

    var modes: Modes? = nil
    func manusDeviceID(_ selected: String, defaultID: String? = nil) -> String? {
        let trimmedDefault = defaultID?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedDefault = trimmedDefault?.isEmpty == false ? trimmedDefault : nil
        guard id == "manus", let modes, !modes.availableModes.isEmpty else {
            return id == "manus" ? normalizedDefault : nil
        }
        if modes.availableModes.contains(where: { $0.id == selected }) { return selected }
        if let normalizedDefault, modes.availableModes.contains(where: { $0.id == normalizedDefault }) {
            return normalizedDefault
        }
        return modes.currentModeId
    }

    static func formatManusDeviceName(_ rawName: String) -> (title: String, detail: String?) {
        let separator = " · "
        let desktopPrefix = "Desktop\(separator)"
        let cloudPrefix = "Cloud Computer\(separator)"
        if rawName.hasPrefix(desktopPrefix) {
            let device = rawName.dropFirst(desktopPrefix.count)
            if let divider = device.range(of: separator) {
                let host = String(device[..<divider.lowerBound])
                let path = String(device[divider.upperBound...])
                if let folder = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last {
                    return ("\(host) • \(folder)", path)
                }
                return (host, path.isEmpty ? nil : path)
            }
            return (String(device), nil)
        }
        if rawName.hasPrefix(cloudPrefix) {
            return (String(rawName.dropFirst(cloudPrefix.count)), nil)
        }
        return (rawName, nil)
    }

    let aiProviderId: String
    let type: String
    let modelId: String
    let displayName: String
    let availability: String?
    let available: Bool
    let refreshing: Bool?
    let error: String?
    let models: AIProviderModelState?
    let thoughtLevels: AIProviderThoughtLevelState?
    /// ACP 环境变量的存储键。内置 AI 提供商用 serve 命令派生，自定义 AI 提供商就是 AIProviderID；
    /// 缺失时回退到 `type`，与 Web 端的读取顺序一致。
    var envKey: String? = nil
    var iconUrl: String? = nil

    var id: String { aiProviderId }
    /// 环境变量设置页按这个键读写；后端保存时仍以 AIProviderID 为路径参数。
    var environmentKey: String {
        guard let envKey, !envKey.isEmpty else { return type }
        return envKey
    }
    var isValidationPending: Bool {
        availability == "pending_validation" || availability == "validating" || refreshing == true
    }

    var availabilityLabel: String {
        switch availability {
        case "pending_validation": "等待验证".localizedForApp
        case "validating": "正在验证".localizedForApp
        case "available": "可用".localizedForApp
        case "unavailable": "不可用".localizedForApp
        default: (available ? "可用" : "状态未知").localizedForApp
        }
    }

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case type
        case modelId = "model_id"
        case displayName = "display_name"
        case availability
        case available
        case refreshing
        case error
        case models, modes
        case thoughtLevels
        case envKey = "env_key"
        case iconUrl = "icon_url"
    }
}

struct AIProviderModelState: Codable, Hashable, Sendable {
    let availableModels: [AIProviderModel]
    let currentModelId: String
}

struct AIProviderModel: Codable, Identifiable, Hashable, Sendable {
    let modelId: String
    let name: String
    let description: String?
    let group: String?
    var id: String { modelId }

    init(modelId: String, name: String, description: String? = nil, group: String? = nil) {
        self.modelId = modelId
        self.name = name
        self.description = description
        self.group = group
    }
}

struct AIProviderThoughtLevelState: Codable, Hashable, Sendable {
    let availableThoughtLevels: [AIProviderOption]
    let currentThoughtLevelId: String
}

enum ACPConfigTarget: String, Encodable, Equatable, Sendable {
    case model
    case thoughtLevel
}

struct SetACPConfigRequest: Encodable, Sendable {
    let environmentId: String?
    let target: ACPConfigTarget
    let sessionId: String?
    let aiProviderType: String?
    let model: String?
    let thoughtLevel: String?

    init(
        target: ACPConfigTarget,
        sessionId: String? = nil,
        aiProviderType: String? = nil,
        model: String? = nil,
        thoughtLevel: String? = nil,
        environmentId: String? = nil
    ) {
        self.environmentId = environmentId
        self.target = target
        self.sessionId = sessionId
        self.aiProviderType = aiProviderType
        self.model = model
        self.thoughtLevel = thoughtLevel
    }
}

struct SetACPConfigResponse: Decodable, Sendable {
    let code: Int
    let models: AIProviderModelState?
    let thoughtLevels: AIProviderThoughtLevelState?
}

struct AIProviderOption: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let description: String?
}

enum AIProviderConfigurationDisplay {
    static func modelLabel(_ value: String?) -> String? {
        guard let value = displayValue(value) else { return nil }
        guard let range = value.range(of: "^opencode\\s*/\\s*", options: [.regularExpression, .caseInsensitive]) else {
            return value
        }
        return displayValue(String(value[range.upperBound...]))
    }

    static func modelName(
        _ modelID: String?,
        aiProviderReference: String?,
        aiProviders: [AIProviderSummary]
    ) -> String? {
        guard let modelID = displayValue(modelID) else { return nil }
        let candidates = matchingAIProviders(aiProviderReference, in: aiProviders)
        let name = candidates
            .lazy
            .compactMap { aiProvider in
                aiProvider.models?.availableModels.first(where: { $0.modelId == modelID })?.name
            }
            .compactMap { modelLabel($0) }
            .first
        return name ?? modelLabel(modelID)
    }

    static func thoughtLevelName(
        _ thoughtLevelID: String?,
        aiProviderReference: String?,
        aiProviders: [AIProviderSummary],
        preferredOptions: [AIProviderOption] = []
    ) -> String? {
        guard let thoughtLevelID = displayValue(thoughtLevelID) else { return nil }
        if let name = displayValue(preferredOptions.first(where: { $0.id == thoughtLevelID })?.name) {
            return name
        }
        let name = matchingAIProviders(aiProviderReference, in: aiProviders)
            .lazy
            .compactMap { aiProvider in
                aiProvider.thoughtLevels?.availableThoughtLevels.first(where: { $0.id == thoughtLevelID })?.name
            }
            .compactMap { displayValue($0) }
            .first
        return name ?? thoughtLevelID
    }

    private static func matchingAIProviders(
        _ reference: String?,
        in aiProviders: [AIProviderSummary]
    ) -> [AIProviderSummary] {
        guard let reference = displayValue(reference) else { return aiProviders }
        return aiProviders.filter { $0.aiProviderId == reference || $0.type == reference }
    }

    private static func displayValue(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else { return nil }
        return trimmed
    }
}

struct AIProviderListResponse: Decodable, Sendable {
    let code: Int
    let aiProviderList: [AIProviderSummary]
    let workdir: String
    let jobEnable: Bool

    enum CodingKeys: String, CodingKey {
        case code
        case aiProviderList = "ai_provider_list"
        case workdir
        case jobEnable = "job_enable"
    }
}

struct AIProviderUsageResponse: Codable, Hashable, Sendable {
    let code: Int
    let type: String
    let codex: CodexAIProviderUsage?
    let claude: ClaudeAIProviderUsage?
    let antigravity: AntigravityAIProviderUsage?
    let kimi: KimiAIProviderUsage?
    let qoder: QoderAIProviderUsage?
    let cursor: CursorAIProviderUsage?
    let codebuddy: CodeBuddyAIProviderUsage?
    let manus: ManusAIProviderUsage?

    /// 只有被请求的那个 provider 会有值，所以构造时只写关心的那一个。
    init(
        code: Int,
        type: String,
        codex: CodexAIProviderUsage? = nil,
        claude: ClaudeAIProviderUsage? = nil,
        antigravity: AntigravityAIProviderUsage? = nil,
        kimi: KimiAIProviderUsage? = nil,
        qoder: QoderAIProviderUsage? = nil,
        cursor: CursorAIProviderUsage? = nil,
        codebuddy: CodeBuddyAIProviderUsage? = nil,
        manus: ManusAIProviderUsage? = nil
    ) {
        self.code = code
        self.type = type
        self.codex = codex
        self.claude = claude
        self.antigravity = antigravity
        self.kimi = kimi
        self.qoder = qoder
        self.cursor = cursor
        self.codebuddy = codebuddy
        self.manus = manus
    }
}

struct AIProviderUsageWindow: Codable, Hashable, Sendable {
    let usedPercent: Double
    let limitWindowSeconds: Int64
    let resetAfterSeconds: Int64
    let resetAt: Int64

    enum CodingKeys: String, CodingKey {
        case usedPercent = "used_percent"
        case limitWindowSeconds = "limit_window_seconds"
        case resetAfterSeconds = "reset_after_seconds"
        case resetAt = "reset_at"
    }
}

struct CodexAIProviderUsage: Codable, Hashable, Sendable {
    let email: String?
    let planType: String?
    let version: String?
    let primaryWindow: AIProviderUsageWindow?
    let secondaryWindow: AIProviderUsageWindow?
    let spendLimit: CodexAIProviderSpendLimit?
    let resetCredits: Int
    let resetCreditExpiries: [Int64]?

    var hasQuotaDetails: Bool { primaryWindow != nil || secondaryWindow != nil || spendLimit != nil }

    var showsResetCredits: Bool { resetCredits > 0 || primaryWindow != nil || secondaryWindow != nil }

    enum CodingKeys: String, CodingKey {
        case email
        case planType = "plan_type"
        case version
        case primaryWindow = "primary_window"
        case secondaryWindow = "secondary_window"
        case spendLimit = "spend_limit"
        case resetCredits = "reset_credits"
        case resetCreditExpiries = "reset_credit_expiries"
    }
}

struct CodexAIProviderSpendLimit: Codable, Hashable, Sendable {
    let unit: String?
    let limit: Double?
    let used: Double?
    let remaining: Double?
    let usedPercent: Double?
    let resetAt: Int64?
    let reached: Bool?

    enum CodingKeys: String, CodingKey {
        case unit, limit, used, remaining, reached
        case usedPercent = "used_percent", resetAt = "reset_at"
    }
}

struct ClaudeAIProviderUsage: Codable, Hashable, Sendable {
    let planType: String?
    let rateLimitTier: String?
    let version: String?
    let fiveHour: AIProviderUsageWindow?
    let sevenDay: AIProviderUsageWindow?
    let sevenDayOpus: AIProviderUsageWindow?
    let weeklyScoped: [ClaudeScopedAIProviderUsageWindow]?
    let extraUsage: ClaudeExtraAIProviderUsage?

    enum CodingKeys: String, CodingKey {
        case planType = "plan_type"
        case rateLimitTier = "rate_limit_tier"
        case version
        case fiveHour = "five_hour"
        case sevenDay = "seven_day"
        case sevenDayOpus = "seven_day_opus"
        case weeklyScoped = "weekly_scoped"
        case extraUsage = "extra_usage"
    }
}

struct ClaudeScopedAIProviderUsageWindow: Codable, Hashable, Sendable {
    let label: String
    let usedPercent: Double
    let limitWindowSeconds: Int64
    let resetAfterSeconds: Int64
    let resetAt: Int64

    var window: AIProviderUsageWindow {
        AIProviderUsageWindow(
            usedPercent: usedPercent,
            limitWindowSeconds: limitWindowSeconds,
            resetAfterSeconds: resetAfterSeconds,
            resetAt: resetAt
        )
    }

    enum CodingKeys: String, CodingKey {
        case label
        case usedPercent = "used_percent"
        case limitWindowSeconds = "limit_window_seconds"
        case resetAfterSeconds = "reset_after_seconds"
        case resetAt = "reset_at"
    }

    init(
        label: String,
        usedPercent: Double,
        limitWindowSeconds: Int64,
        resetAfterSeconds: Int64,
        resetAt: Int64
    ) {
        self.label = label
        self.usedPercent = usedPercent
        self.limitWindowSeconds = limitWindowSeconds
        self.resetAfterSeconds = resetAfterSeconds
        self.resetAt = resetAt
    }
}

struct ClaudeExtraAIProviderUsage: Codable, Hashable, Sendable {
    let enabled: Bool
    let monthlyLimit: Double?
    let usedCredits: Double?
    let currency: String?

    enum CodingKeys: String, CodingKey {
        case enabled = "is_enabled"
        case monthlyLimit = "monthly_limit"
        case usedCredits = "used_credits"
        case currency
    }
}

struct AntigravityAIProviderUsage: Codable, Hashable, Sendable {
    let version: String?
    let claudeWeekly: AIProviderUsageWindow?
    let claude5h: AIProviderUsageWindow?
    let geminiWeekly: AIProviderUsageWindow?
    let gemini5h: AIProviderUsageWindow?

    enum CodingKeys: String, CodingKey {
        case version
        case claudeWeekly = "claude_weekly"
        case claude5h = "claude_5h"
        case geminiWeekly = "gemini_weekly"
        case gemini5h = "gemini_5h"
    }
}

struct KimiAIProviderUsage: Codable, Hashable, Sendable {
    let version: String?
    let parallelLimit: Int64?
    let weekly: AIProviderUsageWindow?
    let fiveHour: AIProviderUsageWindow?
    let total: AIProviderUsageWindow?

    enum CodingKeys: String, CodingKey {
        case version
        case parallelLimit = "parallel_limit"
        case weekly
        case fiveHour = "five_hour"
        case total
    }
}

struct QoderAIProviderUsage: Codable, Hashable, Sendable {
    let version: String?
    let planType: String?
    let unit: String?
    let total: Double
    let used: Double
    let remaining: Double
    let usedPercent: Double
    let expiresAt: Int64?
    let quotaExceeded: Bool

    enum CodingKeys: String, CodingKey {
        case version
        case planType = "plan_type"
        case unit
        case total
        case used
        case remaining
        case usedPercent = "used_percent"
        case expiresAt = "expires_at"
        case quotaExceeded = "quota_exceeded"
    }
}

/// Cursor 的三个套餐窗口共用月度账单周期：primary 是套餐总量，secondary 是 Auto 通道，
/// tertiary 是 API 通道；grokBotWindow 在账号没有 Grok Bot 权限时为空。
struct CursorAIProviderUsage: Codable, Hashable, Sendable {
    let version: String?
    let membershipType: String?
    let primaryWindow: AIProviderUsageWindow?
    let secondaryWindow: AIProviderUsageWindow?
    let tertiaryWindow: AIProviderUsageWindow?
    let grokBotWindow: AIProviderUsageWindow?

    enum CodingKeys: String, CodingKey {
        case version
        case membershipType = "membership_type"
        case primaryWindow = "primary_window"
        case secondaryWindow = "secondary_window"
        case tertiaryWindow = "tertiary_window"
        case grokBotWindow = "grok_bot_window"
    }
}

/// CodeBuddy 的月度额度与当月已用金额（人民币）。额度为“-”这类特殊状态时 `quota` 为空，
/// 此时 `remaining` / `usedPercent` 也一并为空，只能展示原始文本。
struct CodeBuddyAIProviderUsage: Codable, Hashable, Sendable {
    let version: String?
    let username: String?
    let quotaText: String?
    let costText: String?
    let quota: Double?
    let cost: Double?
    let remaining: Double?
    let usedPercent: Double?

    enum CodingKeys: String, CodingKey {
        case version
        case username
        case quotaText = "quota_text"
        case costText = "cost_text"
        case quota
        case cost
        case remaining
        case usedPercent = "used_percent"
    }
}

/// Manus 当前用户在聊天栏展示的个人消费快照：manus-acp 版本号、JWT 邮箱，
/// 以及通过会话 JWT 获取的今天 / 本周 / 本月美元消耗。
struct ManusAIProviderUsage: Codable, Hashable, Sendable {
    struct InternalCost: Codable, Hashable, Sendable {
        let month: String
        let dayCostUSD: Double?
        let weekCostUSD: Double?
        let monthCostUSD: Double?

        enum CodingKeys: String, CodingKey {
            case month
            case dayCostUSD = "day_cost_usd"
            case weekCostUSD = "week_cost_usd"
            case monthCostUSD = "month_cost_usd"
        }
    }

    let version: String?
    let email: String?
    let internalCost: InternalCost?

    enum CodingKeys: String, CodingKey {
        case version
        case email
        case internalCost = "internal_cost"
    }
}

struct AIProviderVersionResponse: Codable, Hashable, Sendable {
    let code: Int
    let version: String?
}

struct AIProviderEnvironmentSettingsResponse: Decodable, Sendable {
    struct Settings: Decodable, Sendable {
        /// ACP 环境变量按环境键分组，键与 `AIProviderSummary.environmentKey` 对应。
        let acpEnvVars: [String: [AIProviderEnvironmentItem]]?

        enum CodingKeys: String, CodingKey {
            case acpEnvVars = "acp_env_vars"
        }
    }

    let code: Int
    let settings: Settings
}

/// 任意 JSON 值。用在“必须整份回传、又不该在客户端穷举字段”的接口上：客户端只改自己
/// 负责的键，其余键按读到的原样送回，后端新增字段时也不会被清成零值。
enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    /// 整数单独一支：`acp_env_versions` 这类 int64 若走 Double 回传成 `1.0`，后端会解析失败。
    case int(Int64)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int64.self) {
            self = .int(value)
        } else if let value = try? container.decode(Double.self) {
            self = .double(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "无法解析该 JSON 值：既不是 null、布尔、数字、字符串，也不是数组或对象。"
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .int(let value): try container.encode(value)
        case .double(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    var stringValue: String? {
        guard case .string(let value) = self else { return nil }
        return value
    }

    var boolValue: Bool? {
        guard case .bool(let value) = self else { return nil }
        return value
    }
}

/// `GET /api/v1/config/settings/get` 的原始响应。
struct SettingsSnapshotResponse: Decodable, Sendable {
    let code: Int
    let msg: String?
    let settings: [String: JSONValue]?
}

struct SettingsSaveResponse: Decodable, Sendable {
    let code: Int
    let msg: String?
    let fileLinkOrigin: String

    enum CodingKeys: String, CodingKey {
        case code, msg
        case fileLinkOrigin = "file_link_origin"
    }
}

/// “用户配置”页负责的实例设置。
struct UserConfig: Sendable {
    var avatarURL: String
    var fileLinkOrigin: String
    var debugHandoffPrompts: Bool

    private static let avatarURLKey = "avatar_url"
    private static let fileLinkOriginKey = "file_link_origin"
    private static let debugHandoffPromptsKey = "debug_handoff_prompts"

    init(avatarURL: String = "", fileLinkOrigin: String = "", debugHandoffPrompts: Bool = false) {
        self.avatarURL = avatarURL
        self.fileLinkOrigin = fileLinkOrigin
        self.debugHandoffPrompts = debugHandoffPrompts
    }

    init(snapshot: [String: JSONValue]) {
        self.init(
            avatarURL: snapshot[Self.avatarURLKey]?.stringValue ?? "",
            fileLinkOrigin: snapshot[Self.fileLinkOriginKey]?.stringValue ?? "",
            debugHandoffPrompts: snapshot[Self.debugHandoffPromptsKey]?.boolValue ?? false
        )
    }

    func valuesForSave(includeFileLinkOrigin: Bool, includeDebugHandoffPrompts: Bool) -> [String: JSONValue] {
        var values: [String: JSONValue] = [
            Self.avatarURLKey: .string(avatarURL),
        ]
        if includeFileLinkOrigin {
            values[Self.fileLinkOriginKey] = .string(fileLinkOrigin)
        }
        if includeDebugHandoffPrompts {
            values[Self.debugHandoffPromptsKey] = .bool(debugHandoffPrompts)
        }
        return values
    }
}

struct ShellNotificationConfig: Equatable, Sendable {
    var script: String
    var skipWhenWatched: Bool

    private static let scriptKey = "end_hook_script"
    private static let skipWhenWatchedKey = "end_hook_skip_when_watched"

    init(script: String = "", skipWhenWatched: Bool = true) {
        self.script = script
        self.skipWhenWatched = skipWhenWatched
    }

    init(snapshot: [String: JSONValue]) {
        self.init(
            script: snapshot[Self.scriptKey]?.stringValue ?? "",
            skipWhenWatched: snapshot[Self.skipWhenWatchedKey]?.boolValue ?? true
        )
    }

    func changes(from saved: Self) -> [String: JSONValue] {
        var values: [String: JSONValue] = [:]
        if script != saved.script {
            values[Self.scriptKey] = .string(script)
        }
        if skipWhenWatched != saved.skipWhenWatched {
            values[Self.skipWhenWatchedKey] = .bool(skipWhenWatched)
        }
        return values
    }
}

struct MessagePreset: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String?
    let content: String
    var aiProviderId: String? = nil
    var modelId: String? = nil
    var thoughtLevel: String? = nil

    var hasConfiguration: Bool {
        aiProviderId?.isEmpty == false || modelId?.isEmpty == false || thoughtLevel?.isEmpty == false
    }

    static func aiProvider(in providers: [AIProviderSummary], matching id: String) -> AIProviderSummary? {
        providers.first { $0.aiProviderId == id || $0.type == id }
    }

    static func supportsModel(_ id: String, in provider: AIProviderSummary) -> Bool {
        guard !id.isEmpty else { return false }
        return provider.models?.availableModels.contains { $0.modelId == id } == true
            || provider.models?.currentModelId == id || provider.modelId == id
    }
}

struct MessagePresetConfig: Decodable, Sendable {
    let schemaVersion: Int
    let messages: [MessagePreset]
}

/// 保存时回传读取到的 revision，避免覆盖其他客户端提交的修改。
struct MessagePresetsResponse: Decodable, Sendable {
    let code: Int
    let revision: String
    let config: MessagePresetConfig
}

struct SaveMessagePresetsRequest: Encodable, Sendable {
    let revision: String
    let messages: [MessagePreset]
}

// MARK: - 技能列表

/// 一个已安装的技能，字段与 `skills ls --json` 的输出对齐。
struct SkillInfo: Decodable, Identifiable, Hashable, Sendable {
    let name: String
    let path: String
    let scope: String
    /// skills CLI 回报的是 AI 提供商展示名（“Claude Code”），不是安装时用的 slug。
    let aiProviders: [String]?
    let source: String?
    let sourceUrl: String?
    let sourceType: String?

    /// 同名技能可以同时存在于两个作用域，列表复用要连 scope 和路径一起算。
    var id: String { "\(scope):\(path.isEmpty ? name : path)" }

    var isGlobal: Bool { scope == "global" }
}

/// `ready` 为 false 表示后端还没跑完首次 `skills ls`，此时的空列表不能当成“没有技能”。
/// `error` 是最近一次读取失败的完整原文，可能与缓存中的旧列表同时出现。
struct SkillListResponse: Decodable, Sendable {
    let code: Int
    let skills: [SkillInfo]?
    let ready: Bool?
    let error: String?
}

struct SkillFindResult: Decodable, Identifiable, Hashable, Sendable {
    let name: String
    let installs: String
    let url: String

    var id: String { name }
}

struct SkillFindResponse: Decodable, Sendable {
    let code: Int
    let results: [SkillFindResult]?
}

/// 安装 / 卸载 / 更新的统一响应，`output` 是清洗过的命令输出。
struct SkillCommandResponse: Decodable, Sendable {
    let code: Int
    let msg: String?
    let output: String?
}

struct SkillAddRequest: Encodable, Sendable {
    let package: String
    let global: Bool
    let agentId: String
    let aiProviders: [String]
    var environmentId: String? = nil
}

struct SkillRemoveRequest: Encodable, Sendable {
    let name: String
    let global: Bool
    let agentId: String
    var environmentId: String? = nil
}

struct SkillUpdateRequest: Encodable, Sendable {
    let global: Bool
    let agentId: String
    var environmentId: String? = nil
}

struct ProjectToolsInstallResult: Decodable, Hashable, Sendable {
    let command: String
    let output: String
    let exitCode: Int
    let durationMs: Int64

    enum CodingKeys: String, CodingKey {
        case command
        case output
        case exitCode = "exit_code"
        case durationMs = "duration_ms"
    }
}

struct ProjectToolsInstallResponse: Decodable, Sendable {
    let code: Int
    let result: ProjectToolsInstallResult?
}

struct JobSummary: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let modelId: String?
    let aiProviderId: String?
    let acpMode: String?
    let acpThoughtLevel: String?
    let status: String
    let graphStatus: String?
    let mode: String?
    let agentId: String?
    let workdir: String?
    let createdAt: Int64
    let updatedAt: Int64
    let pinnedAt: Int64?
    let sessionCount: Int
    let scheduleId: String?
    let shareToken: String?
    let environmentId: String?
    let agentBindingVersion: UInt64?

    init(
        id: String,
        title: String,
        modelId: String?,
        status: String,
        mode: String?,
        agentId: String?,
        workdir: String?,
        createdAt: Int64,
        updatedAt: Int64,
        pinnedAt: Int64?,
        sessionCount: Int,
        scheduleId: String?,
        shareToken: String?,
        aiProviderId: String? = nil,
        acpMode: String? = nil,
        acpThoughtLevel: String? = nil,
        environmentId: String? = nil,
        agentBindingVersion: UInt64? = nil,
        graphStatus: String? = nil
    ) {
        self.environmentId = environmentId
        self.agentBindingVersion = agentBindingVersion
        self.id = id
        self.title = title
        self.modelId = modelId
        self.aiProviderId = aiProviderId
        self.acpMode = acpMode
        self.acpThoughtLevel = acpThoughtLevel
        self.status = status
        self.graphStatus = graphStatus
        self.mode = mode
        self.agentId = agentId
        self.workdir = workdir
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.pinnedAt = pinnedAt
        self.sessionCount = sessionCount
        self.scheduleId = scheduleId
        self.shareToken = shareToken
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, modelId, aiProviderId, acpMode, acpThoughtLevel, status, graphStatus, mode
        case agentId, workdir, createdAt, updatedAt, pinnedAt, sessionCount
        case scheduleId, shareToken, environmentId, agentBindingVersion
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        modelId = try values.decodeIfPresent(String.self, forKey: .modelId)
        aiProviderId = try values.decodeIfPresent(String.self, forKey: .aiProviderId)
        acpMode = try values.decodeIfPresent(String.self, forKey: .acpMode)
        acpThoughtLevel = try values.decodeIfPresent(String.self, forKey: .acpThoughtLevel)
        status = try values.decode(String.self, forKey: .status)
        graphStatus = try values.decodeIfPresent(String.self, forKey: .graphStatus)
        mode = try values.decodeIfPresent(String.self, forKey: .mode)
        agentId = try values.decodeIfPresent(String.self, forKey: .agentId)
        workdir = try values.decodeIfPresent(String.self, forKey: .workdir)
        createdAt = try values.decode(Int64.self, forKey: .createdAt)
        updatedAt = try values.decode(Int64.self, forKey: .updatedAt)
        pinnedAt = try values.decodeIfPresent(Int64.self, forKey: .pinnedAt)
        sessionCount = try values.decodeIfPresent(Int.self, forKey: .sessionCount) ?? 0
        scheduleId = try values.decodeIfPresent(String.self, forKey: .scheduleId)
        shareToken = try values.decodeIfPresent(String.self, forKey: .shareToken)
        environmentId = try values.decodeIfPresent(String.self, forKey: .environmentId)
        agentBindingVersion = try values.decodeIfPresent(UInt64.self, forKey: .agentBindingVersion)
    }

    var displayTitle: String {
        title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "未命名 Job".localizedForApp : title
    }

    var statusLabel: String {
        switch status {
        case "pending": "等待中".localizedForApp
        case "running": "运行中".localizedForApp
        case "completed": "已完成".localizedForApp
        case "failed": "失败".localizedForApp
        case "stopped": "已停止".localizedForApp
        default: status
        }
    }

    var modeLabel: String {
        switch mode {
        case "graph": "GRAPH"
        default: "CHAT"
        }
    }

    func updating(
        title: String? = nil,
        status: String? = nil,
        updatedAt: Int64? = nil
    ) -> JobSummary {
        JobSummary(
            id: id,
            title: title ?? self.title,
            modelId: modelId,
            status: status ?? self.status,
            mode: mode,
            agentId: agentId,
            workdir: workdir,
            createdAt: createdAt,
            updatedAt: updatedAt ?? self.updatedAt,
            pinnedAt: pinnedAt,
            sessionCount: sessionCount,
            scheduleId: scheduleId,
            shareToken: shareToken,
            aiProviderId: aiProviderId,
            acpMode: acpMode,
            acpThoughtLevel: acpThoughtLevel,
            environmentId: environmentId,
            agentBindingVersion: agentBindingVersion,
            graphStatus: graphStatus
        )
    }
}

struct JobsPage: Decodable, Sendable {
    let jobs: [JobSummary]
    let nextCursor: String?
    let hasMore: Bool
    let version: Int64?
    var activeJobs: [JobSummary]? = nil
}

struct JobShareResponse: Decodable, Sendable {
    let shareToken: String
}

struct JobDetail: Decodable, Identifiable, Sendable {
    let id: String
    let title: String
    let titleGenerationError: String?
    let canRetryTitleGeneration: Bool
    let status: String
    let mode: String
    let groupChat: Bool
    let agentId: String
    let workdir: String?
    let environmentId: String?
    let agentBindingVersion: UInt64?
    let scheduleId: String?
    let createdAt: String
    let updatedAt: String
    let startedAt: Int64?
    let finishedAt: Int64?
    let totalTurnDurationMs: Int64
    let serverTime: Int64?
    let graphRunId: String?
    let sessionIds: [String]?
    var sessionTimeline: [String]? = nil
    let graphSessionIds: [String]?
    let progress: JobRunProgress?
    let lastRunOutcome: String?
    let firstModelId: String?
    let initialAIProviderId: String?
    let initialAcpMode: String?
    let initialAcpThoughtLevel: String?
    let lastEventSeq: UInt64
    let agent: JobAgentIdentity?

    var isActive: Bool { status == "running" || status == "pending" }

    var orderedSessions: [String] { sessionTimeline ?? sessionIds ?? [] }

    var sessionCount: Int { (sessionIds?.count ?? 0) + (graphSessionIds?.count ?? 0) }

    var summary: JobSummary {
        func milliseconds(_ timestamp: String) -> Int64 {
            let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            let date = (try? format.parse(timestamp)) ?? (try? Date.ISO8601FormatStyle().parse(timestamp))
            return Int64((date?.timeIntervalSince1970 ?? 0) * 1_000)
        }
        return JobSummary(
            id: id, title: title, modelId: firstModelId, status: status, mode: mode,
            agentId: agentId, workdir: workdir, createdAt: milliseconds(createdAt),
            updatedAt: milliseconds(updatedAt), pinnedAt: nil, sessionCount: sessionCount,
            scheduleId: scheduleId, shareToken: nil, aiProviderId: initialAIProviderId,
            acpMode: initialAcpMode, acpThoughtLevel: initialAcpThoughtLevel,
            environmentId: environmentId, agentBindingVersion: agentBindingVersion
        )
    }

    var latestRunLastError: String? {
        progress?.lastError
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, status, mode, groupChat, agentId, workdir, scheduleId, environmentId, agentBindingVersion
        case titleGenerationError, canRetryTitleGeneration
        case createdAt, updatedAt, startedAt, finishedAt, totalTurnDurationMs, serverTime, graphRunId
        case sessionIds, graphSessionIds, progress, lastRunOutcome, firstModelId
        case initialAIProviderId, initialAcpMode, initialAcpThoughtLevel, lastEventSeq, agent
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
        titleGenerationError = try values.decodeIfPresent(String.self, forKey: .titleGenerationError)
        canRetryTitleGeneration = try values.decodeIfPresent(Bool.self, forKey: .canRetryTitleGeneration) ?? false
        status = try values.decode(String.self, forKey: .status)
        mode = try values.decode(String.self, forKey: .mode)
        groupChat = try values.decodeIfPresent(Bool.self, forKey: .groupChat) ?? false
        agentId = try values.decode(String.self, forKey: .agentId)
        workdir = try values.decodeIfPresent(String.self, forKey: .workdir)
        environmentId = try values.decodeIfPresent(String.self, forKey: .environmentId)
        agentBindingVersion = try values.decodeIfPresent(UInt64.self, forKey: .agentBindingVersion)
        scheduleId = try values.decodeIfPresent(String.self, forKey: .scheduleId)
        createdAt = try values.decode(String.self, forKey: .createdAt)
        updatedAt = try values.decode(String.self, forKey: .updatedAt)
        startedAt = try values.decodeIfPresent(Int64.self, forKey: .startedAt)
        finishedAt = try values.decodeIfPresent(Int64.self, forKey: .finishedAt)
        totalTurnDurationMs = try values.decodeIfPresent(Int64.self, forKey: .totalTurnDurationMs) ?? 0
        serverTime = try values.decodeIfPresent(Int64.self, forKey: .serverTime)
        graphRunId = try values.decodeIfPresent(String.self, forKey: .graphRunId)
        sessionIds = try values.decodeIfPresent([String].self, forKey: .sessionIds)
        graphSessionIds = try values.decodeIfPresent([String].self, forKey: .graphSessionIds)
        progress = try values.decodeIfPresent(JobRunProgress.self, forKey: .progress)
        lastRunOutcome = try values.decodeIfPresent(String.self, forKey: .lastRunOutcome)
        firstModelId = try values.decodeIfPresent(String.self, forKey: .firstModelId)
        initialAIProviderId = try values.decodeIfPresent(String.self, forKey: .initialAIProviderId)
        initialAcpMode = try values.decodeIfPresent(String.self, forKey: .initialAcpMode)
        initialAcpThoughtLevel = try values.decodeIfPresent(String.self, forKey: .initialAcpThoughtLevel)
        lastEventSeq = try values.decodeIfPresent(UInt64.self, forKey: .lastEventSeq) ?? 0
        agent = try values.decodeIfPresent(JobAgentIdentity.self, forKey: .agent)
    }

}

struct JobRunProgress: Decodable, Sendable {
    let lastError: String?
    let persistWarnings: [String]?
}

struct SessionMessagesResponse: Decodable, Sendable {
    let sessionId: String?
    var sessionOrder: Int? = nil
    let modelId: String
    let type: String?
    let messages: [HistoryMessage]
    let workdir: String?
    let acpMode: String?
    let acpThoughtLevel: String?
    let manusEnvironment: String?
    let aiProviders: [String: AIProviderDisplayInfo]?
    let page: MessagePageInfo?
}

struct MessagePageInfo: Decodable, Sendable {
    let hasMoreBefore: Bool
    let beforeCursor: String?
}

struct TokenUsage: Codable, Equatable, Sendable {
    let totalTokens: Int
    let estimated: Bool
}

struct RoundUsage: Codable, Hashable, Sendable {
    struct Cost: Codable, Hashable, Sendable {
        let amount: Double
        let currency: String
        let delta: Double?
    }
    var cost: Cost? = nil
    var providerAccountId: String? = nil
    let id: String
    let startedAt: Int64?
    let finishedAt: Int64?
    let totalTokens: Int
    let estimated: Bool
    var tokensPerSecond: Int? = nil
    var tokensPerSecondEstimated: Bool? = nil
}

struct AIProviderDisplayInfo: Decodable, Hashable, Sendable {
    let aiProviderId: String
    let displayName: String
    let iconUrl: String
    let deleted: Bool
}

struct ResolveAIProviderDisplayInfoResponse: Decodable, Sendable {
    let aiProviders: [String: AIProviderDisplayInfo]
}

struct ResolveAIProviderDisplayInfoRequest: Encodable, Sendable {
    let ids: [String]
}

struct HistoryMessage: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let role: String
    let content: String
    let reasoningContent: String?
    let toolCallId: String?
    let toolCalls: [HistoryToolCall]?
    let imageUrls: [String]?
    let fileAttachments: [FileAttachment]?
    let isShellOutput: Bool?
    let isThinking: Bool?
    let failed: Bool?
    let placeholder: Bool?
    let placeholderReason: String?
    let startedAt: Int64?
    let finishedAt: Int64?
    let thoughtStartedAt: Int64?
    let thoughtFinishedAt: Int64?
    let roundUsage: RoundUsage?
    let handoffPrompt: HandoffPromptReference?
    let providerHandoff: AIProviderHandoff?
    let environmentHandoff: ExecutionEnvironmentHandoff?
    let environmentId: String?
    let workdir: String?
    var replyTo: String? = nil
    var replyToSessionId: String? = nil
    var quote: String? = nil
}

struct ExecutionEnvironmentHandoff: Decodable, Hashable, Sendable {
    let fromEnvironmentId: String
    let toEnvironmentId: String
}

struct AIProviderHandoff: Decodable, Hashable, Sendable {
    let fromAIProviderId: String
    let toAIProviderId: String
}

struct HandoffPromptReference: Codable, Hashable, Sendable {
    let sessionId: String
    let messageId: String
}

struct HandoffPromptResponse: Decodable, Sendable {
    let prompt: String
}

struct HistoryToolCall: Decodable, Hashable, Sendable {
    let id: String
    let name: String
    let arguments: String
}

struct ChatReplyIdentity: Hashable, Sendable {
    let aiProviderReference: String?
    let aiProviderName: String?
    let iconUrl: String?
    let modelID: String?
    let thoughtLevelID: String?
    var environmentID: String? = nil
    var manusEnvironment: String? = nil
}

struct ChatMessageReply: Hashable, Sendable {
    let messageID: String
    let sessionID: String
    let quote: String
    var environmentID: String? = nil
    var workdir: String? = nil
}

struct ChatMessage: Identifiable, Hashable, Sendable {
    enum Kind: Hashable, Sendable {
        case user
        case assistant
        case thought
        case tool
        case system
    }

    enum ToolStatus: String, Hashable, Sendable {
        case processing = "Processing"
        case success = "Success"
        case error = "Error"
        case placeholder = "Placeholder"

        init(serverValue: String?) {
            switch serverValue?.lowercased() {
            case "success": self = .success
            case "error": self = .error
            case "placeholder": self = .placeholder
            default: self = .processing
            }
        }
    }

    let id: String
    var kind: Kind
    var content: String
    var detail: String?
    var isFinished: Bool
    var isFailed: Bool
    var timestamp: Int64?
    var imagePaths: [String]
    var fileAttachments: [FileAttachment]
    var finishedAt: Int64?
    var thinkingContent: String?
    var thinkingStartedAt: Int64?
    var thinkingFinishedAt: Int64?
    var isShellOutput: Bool
    var toolCallID: String?
    var toolName: String?
    var toolArguments: String?
    var toolStartedAt: Int64?
    var toolStatus: ToolStatus?
    var placeholderReason: String?
    var replyIdentity: ChatReplyIdentity?
    var isOptimistic: Bool
    var sourceSessionID: String?
    var sessionOrder: Int? = nil
    var reply: ChatMessageReply? = nil
    /// True for the stand-in copy of the user message that opened the round the
    /// loaded window is showing. The real record is already on disk but sits
    /// above the newest page, so no page can position this copy: it is pinned to
    /// the front of the window until backwards paging brings the real record in.
    var isRoundHeadPinned: Bool
    var roundUsage: RoundUsage?
    var roundStartedAt: Int64?
    var roundFinishedAt: Int64?
    var handoffPrompt: HandoffPromptReference?
    var providerHandoff: AIProviderHandoff?
    var environmentHandoff: ExecutionEnvironmentHandoff?
    var environmentID: String?
    var workdir: String?

    init(
        id: String,
        kind: Kind,
        content: String,
        detail: String?,
        isFinished: Bool,
        isFailed: Bool,
        timestamp: Int64?,
        imagePaths: [String] = [],
        fileAttachments: [FileAttachment] = [],
        finishedAt: Int64? = nil,
        thinkingContent: String? = nil,
        thinkingStartedAt: Int64? = nil,
        thinkingFinishedAt: Int64? = nil,
        isShellOutput: Bool = false,
        toolCallID: String? = nil,
        toolName: String? = nil,
        toolArguments: String? = nil,
        toolStatus: ToolStatus? = nil,
        placeholderReason: String? = nil,
        replyIdentity: ChatReplyIdentity? = nil,
        isOptimistic: Bool = false,
        sourceSessionID: String? = nil,
        sessionOrder: Int? = nil,
        reply: ChatMessageReply? = nil,
        isRoundHeadPinned: Bool = false,
        roundUsage: RoundUsage? = nil,
        handoffPrompt: HandoffPromptReference? = nil
    ) {
        self.id = id
        self.kind = kind
        self.content = content
        self.detail = detail
        self.isFinished = isFinished
        self.isFailed = isFailed
        self.timestamp = timestamp
        self.imagePaths = imagePaths
        self.fileAttachments = fileAttachments
        self.finishedAt = finishedAt
        self.thinkingContent = thinkingContent
        self.thinkingStartedAt = thinkingStartedAt
        self.thinkingFinishedAt = thinkingFinishedAt
        self.isShellOutput = isShellOutput
        self.toolCallID = toolCallID
        self.toolName = toolName
        self.toolArguments = toolArguments
        self.toolStartedAt = nil
        self.toolStatus = toolStatus
        self.placeholderReason = placeholderReason
        self.replyIdentity = replyIdentity
        self.isOptimistic = isOptimistic
        self.sourceSessionID = sourceSessionID
        self.sessionOrder = sessionOrder
        self.reply = reply
        self.isRoundHeadPinned = isRoundHeadPinned
        self.roundUsage = roundUsage
        self.handoffPrompt = handoffPrompt
    }

    init(history: HistoryMessage, idPrefix: String? = nil) {
        id = idPrefix.map { "\($0):\(history.id)" } ?? history.id
        if history.role == "user" {
            kind = .user
        } else if history.role == "tool" {
            kind = .tool
        } else if history.isThinking == true {
            kind = .thought
        } else if history.role == "system" {
            kind = .system
        } else {
            kind = .assistant
        }
        content = history.isThinking == true ? (history.reasoningContent ?? history.content) : history.content
        if history.role == "tool" {
            detail = history.placeholderReason
        } else if let toolCalls = history.toolCalls, !toolCalls.isEmpty {
            detail = toolCalls.map { "\($0.name)\n\($0.arguments)" }.joined(separator: "\n\n")
        } else {
            detail = nil
        }
        isFinished = true
        isFailed = history.failed == true
        timestamp = history.startedAt
        imagePaths = history.imageUrls ?? []
        fileAttachments = history.fileAttachments ?? []
        finishedAt = history.finishedAt
        thinkingContent = history.isThinking == true ? nil : history.reasoningContent
        thinkingStartedAt = history.thoughtStartedAt
        thinkingFinishedAt = history.thoughtFinishedAt
        isShellOutput = history.isShellOutput == true
        toolCallID = history.toolCallId
        toolName = nil
        toolArguments = nil
        toolStartedAt = history.role == "tool" ? history.startedAt : nil
        if history.role == "tool" {
            toolStatus = history.placeholder == true ? .placeholder : (history.failed == true ? .error : .success)
        } else {
            toolStatus = nil
        }
        placeholderReason = history.placeholderReason
        replyIdentity = nil
        isOptimistic = false
        sourceSessionID = idPrefix
        isRoundHeadPinned = false
        roundUsage = history.roundUsage
        handoffPrompt = history.handoffPrompt
        providerHandoff = history.providerHandoff
        environmentHandoff = history.environmentHandoff
        environmentID = history.environmentId
        workdir = history.workdir
    }
}

struct ServerEvent: Decodable, Sendable {
    let type: String
    let sessionId: String?
    var sessionOrder: Int? = nil
    let runId: String?
    let clientMessageId: String?
    let aiProviderId: String?
    let modelId: String?
    let acpThoughtLevel: String?
    let providerHandoff: AIProviderHandoff?
    let environmentHandoff: ExecutionEnvironmentHandoff?
    let environmentId: String?
    let workdir: String?
    let name: String?
    let value: ServerEventValue?
    let timestamp: Int64?
    let messageId: String?
    let role: String?
    let delta: String?
    let message: String?
    let text: String?
    let code: String?
    let toolCallId: String?
    let toolCallName: String?
    let toolCallStatus: String?
    let replace: Bool?
    let external: EventExternal?
    let runOutcome: String?
    let totalTurnDurationMs: Int64?

    private enum CodingKeys: String, CodingKey {
        case type, sessionId, clientMessageId, name, value, timestamp, messageId, role, delta, message, text
        case runId, aiProviderId, modelId, acpThoughtLevel, providerHandoff, environmentHandoff, environmentId, workdir
        case code, toolCallId, toolCallName, toolCallStatus, replace, external, runOutcome, totalTurnDurationMs
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        type = try values.decode(String.self, forKey: .type)
        sessionId = try values.decodeIfPresent(String.self, forKey: .sessionId)
        runId = try values.decodeIfPresent(String.self, forKey: .runId)
        clientMessageId = try values.decodeIfPresent(String.self, forKey: .clientMessageId)
        aiProviderId = try values.decodeIfPresent(String.self, forKey: .aiProviderId)
        modelId = try values.decodeIfPresent(String.self, forKey: .modelId)
        acpThoughtLevel = try values.decodeIfPresent(String.self, forKey: .acpThoughtLevel)
        providerHandoff = try values.decodeIfPresent(AIProviderHandoff.self, forKey: .providerHandoff)
        environmentHandoff = try values.decodeIfPresent(ExecutionEnvironmentHandoff.self, forKey: .environmentHandoff)
        environmentId = try values.decodeIfPresent(String.self, forKey: .environmentId)
        workdir = try values.decodeIfPresent(String.self, forKey: .workdir)
        name = try values.decodeIfPresent(String.self, forKey: .name)
        value = try values.decodeIfPresent(ServerEventValue.self, forKey: .value)
        timestamp = try values.decodeIfPresent(Int64.self, forKey: .timestamp)
        messageId = try values.decodeIfPresent(String.self, forKey: .messageId)
        role = try values.decodeIfPresent(String.self, forKey: .role)
        delta = try values.decodeIfPresent(String.self, forKey: .delta)
        message = try values.decodeIfPresent(String.self, forKey: .message)
        text = try values.decodeIfPresent(String.self, forKey: .text)
        code = try values.decodeIfPresent(String.self, forKey: .code)
        toolCallId = try values.decodeIfPresent(String.self, forKey: .toolCallId)
        toolCallName = try values.decodeIfPresent(String.self, forKey: .toolCallName)
        toolCallStatus = try values.decodeIfPresent(String.self, forKey: .toolCallStatus)
        replace = try values.decodeIfPresent(Bool.self, forKey: .replace)
        external = try values.decodeIfPresent(EventExternal.self, forKey: .external)
        runOutcome = try values.decodeIfPresent(String.self, forKey: .runOutcome)
        totalTurnDurationMs = try values.decodeIfPresent(Int64.self, forKey: .totalTurnDurationMs)
    }
}

struct EventExternal: Decodable, Sendable {
    let isThinking: Bool?
    let isShellOutput: Bool?
    let placeholderReason: String?
}

struct ServerEventValue: Decodable, Sendable {
    let phase: String?
    let detail: String?
    let title: String?
    let error: String?
    let totalTokens: Int?
    let estimated: Bool?
    let version: Int64?
    let roundUsage: RoundUsage?
    let handoffPrompt: HandoffPromptReference?
    let manusEnvironment: String?
    let acpMode: String?
}

struct CreateJobResponse: Decodable, Sendable {
    let jobId: String
    let createdAt: Int64
    let status: String?
}

struct CreateJobRequest: Encodable, Sendable {
    let acpMode: String?
    let modelId: String
    let aiProviderType: String
    let acpThoughtLevel: String?
    let mode = "interactive"
    let workdir: String?
    let agentId: String
    let clientMessageId: String?
    let groupChat: Bool?
    let bindingVersion: UInt64?
    let environmentId: String?

    init(
        modelId: String,
        aiProviderType: String,
        acpThoughtLevel: String?,
        workdir: String?,
        agentId: String,
        clientMessageId: String? = nil,
        groupChat: Bool? = nil,
        bindingVersion: UInt64? = nil,
        environmentId: String? = nil,
        acpMode: String? = nil
    ) {
        self.acpMode = acpMode
        self.bindingVersion = bindingVersion
        self.environmentId = environmentId
        self.modelId = modelId
        self.aiProviderType = aiProviderType
        self.acpThoughtLevel = acpThoughtLevel
        self.workdir = workdir
        self.agentId = agentId
        self.clientMessageId = clientMessageId
        self.groupChat = groupChat
    }
}

struct ChatExecutionTarget: Hashable, Sendable {
    let environmentID: String
    let workdir: String?
}

struct SendMessageRequest: Encodable, Sendable {
    struct Message: Encodable, Sendable {
        let id: String
        let type = "text"
        let content: String
        let timestamp: Int64
        let role = "user"
        let imageUrls: [String]?
        let fileAttachments: [FileAttachment]?
        let replyTo: String?
        let replyToSessionId: String?
        let quote: String?

        init(
            id: String, content: String, timestamp: Int64, imageUrls: [String]? = nil,
            fileAttachments: [FileAttachment]? = nil, replyTo: String? = nil,
            replyToSessionId: String? = nil, quote: String? = nil
        ) {
            self.id = id
            self.content = content
            self.timestamp = timestamp
            self.imageUrls = imageUrls
            self.fileAttachments = fileAttachments
            self.replyTo = replyTo
            self.replyToSessionId = replyToSessionId
            self.quote = quote
        }
    }

    let messages: [Message]
    let modelId: String?
    let aiProviderType: String?
    let sessionId: String?
    let clientMessageId: String
    let acpThoughtLevel: String?
    let acpMode: String?
    let bypassCommand: Bool
    let resumeSession: Bool?
    let environmentId: String?
    let workdir: String?
    let waitForIdle: Bool?

    init(
        messages: [Message],
        modelId: String?,
        aiProviderType: String?,
        sessionId: String?,
        clientMessageId: String,
        acpThoughtLevel: String?,
        acpMode: String? = nil,
        bypassCommand: Bool = false,
        resumeSession: Bool? = nil,
        executionTarget: ChatExecutionTarget? = nil,
        waitForIdle: Bool? = nil
    ) {
        self.messages = messages
        self.modelId = modelId
        self.aiProviderType = aiProviderType
        self.sessionId = sessionId
        self.clientMessageId = clientMessageId
        self.acpThoughtLevel = acpThoughtLevel
        self.acpMode = acpMode
        self.bypassCommand = bypassCommand
        self.resumeSession = resumeSession
        self.environmentId = executionTarget?.environmentID
        self.workdir = executionTarget?.workdir
        self.waitForIdle = waitForIdle
    }
}

struct SendMessageResponse: Decodable, Sendable {
    let code: Int?
    let status: String
    let clientMessageId: String?
    let messageState: String?
    let event: ServerEvent?
    let queue: MessageQueueSnapshot?

    var isDuplicate: Bool { status == "duplicate" }
}

struct SessionFavorite: Decodable, Equatable, Identifiable, Sendable {
    let jobId: String
    let sessionId: String
    let title: String
    let agentName: String
    let updatedAt: Int64?

    var id: String { "\(jobId)/\(sessionId)" }
}

struct SessionFavoritesResponse: Decodable, Sendable {
    let favorites: [SessionFavorite]
}

struct SessionFavoriteRequest: Encodable, Sendable {
    let favorite: Bool
}

struct HomeChatConfirmationRequest: Encodable, Sendable {
    let version: Int64
}

struct GroupChatPage: Decodable, Sendable {
    struct Change: Decodable, Sendable {
        struct Row: Decodable, Sendable {
            let sessionId: String
            let id: String
        }

        let replace: Bool?
        let removed: [Row]?
    }

    let messages: [GroupChatMessage]
    let nextCursor: String
    let revision: String
    let unchanged: Bool?
    let runningSessions: [RunningChatSession]?
    let serverTime: Int64?
    var endedSessions: [RunningChatSession]? = nil
    var jobVersions: [String: String]? = nil
    var jobChanges: [String: Change]? = nil
    var deletedJobs: [String]? = nil
    var locatedMessage: GroupChatMessage? = nil
    var homeQueue: [HomeQueuedMessage]? = nil
}

struct RunningChatSession: Codable, Equatable, Identifiable, Sendable {
    let jobId: String
    let mode: String?
    let sessionId: String
    let scheduleId: String?
    let status: String?
    let waitReason: String?
    let title: String
    let agent: JobAgentIdentity
    let startedAt: Int64
    var completionVersion: Int64? = nil

    var id: String { jobId }
    var isPending: Bool { status == "pending" }
}

struct ChatSessionCard: Codable, Equatable, Identifiable, Sendable {
    let session: RunningChatSession
    var ended = false

    var id: String {
        if ended, let version = session.completionVersion { return "\(session.jobId):ended:\(version)" }
        return "\(session.jobId):\(session.isPending ? "pending" : String(session.startedAt))"
    }

    static func latestPerJob(_ cards: [Self]) -> [Self] {
        var byJob: [String: Self] = [:]
        for card in cards {
            let jobID = card.session.jobId
            if let previous = byJob[jobID] {
                let keepsPrevious = previous.ended == card.ended
                    ? (previous.session.completionVersion ?? previous.session.startedAt) >=
                        (card.session.completionVersion ?? card.session.startedAt)
                    : !previous.ended
                if keepsPrevious { continue }
            }
            byJob[jobID] = card
        }
        return cards.compactMap { byJob.removeValue(forKey: $0.session.jobId) }
    }
}

struct GroupChatActivity: Codable, Equatable, Sendable {
    let id: String
    let kind: String
    let content: String
    let startedAt: Int64?
    let finishedAt: Int64?
    let inProgress: Bool?
    let toolCallName: String?
    let toolCallArgs: String?
    let toolCallStatus: String?
    let placeholderReason: String?
}

struct GroupChatMessage: Codable, Identifiable, Equatable, Sendable {
    private let messageID: String
    let jobId: String
    let sessionId: String
    let agentId: String
    let workdir: String
    let environmentId: String?
    let title: String
    let agent: JobAgentIdentity
    let timestamp: Int64
    let role: String
    let content: String
    let questionId: String?
    let question: String?
    let replyTo: String?
    let replyToSessionId: String?
    let quote: String?
    var state: String?
    var error: String?
    let imageUrls: [String]?
    let fileAttachments: [FileAttachment]?
    let aiProviderId: String?
    let manusEnvironment: String?
    let modelId: String?
    let thoughtLevel: String?
    let startedAt: Int64?
    var finishedAt: Int64?
    let roundUsage: RoundUsage?
    let tokenUsage: TokenUsage?
    let replying: Bool?
    let activity: [GroupChatActivity]?
    let references: [String]?
    let handoffPrompt: HandoffPromptReference?

    var id: String { "\(jobId):\(sessionId):\(messageID)" }
    var referenceID: String { messageID }

    static func precedes(_ first: Self, _ second: Self) -> Bool {
        if first.timestamp != second.timestamp { return first.timestamp < second.timestamp }
        let firstIsUser = first.role == "user"
        let secondIsUser = second.role == "user"
        if firstIsUser != secondIsUser { return firstIsUser }
        if first.referenceID != second.referenceID { return first.referenceID < second.referenceID }
        return first.id < second.id
    }

    private enum CodingKeys: String, CodingKey {
        case messageID = "id"
        case jobId, sessionId, agentId, workdir, environmentId, title, agent, timestamp, role, content
        case questionId, question, replyTo, replyToSessionId, quote, state, error, imageUrls, fileAttachments
        case aiProviderId, manusEnvironment, modelId, thoughtLevel, startedAt, finishedAt, roundUsage, tokenUsage, replying, activity, references
        case handoffPrompt
    }
}

struct ChatFileMatch: Decodable, Identifiable, Hashable, Sendable {
    let path: String
    let name: String
    let dir: String
    var id: String { path }
}

struct ChatFileSearchResponse: Decodable, Sendable {
    let files: [ChatFileMatch]?
}

struct MessageQueueEnvelope: Decodable, Sendable {
    let code: Int?
    let queue: MessageQueueSnapshot
}

struct MessageQueueSnapshot: Decodable, Hashable, Sendable {
    let jobId: String
    let version: Int64
    let paused: Bool
    let pauseReason: String?
    let willContinue: Bool
    let active: QueuedJobMessage?
    let items: [QueuedJobMessage]
    var activeStartedAt: Int64? = nil
}

struct QueuedMessageWait: Decodable, Hashable, Sendable {
    let reason: String
    let nextCheckAt: Int64
    let resetAt: Int64?
}

struct HomeQueuedMessage: Decodable, Identifiable, Sendable {
    let jobId: String
    let message: QueuedJobMessage
    let paused: Bool?
    let pauseReason: String?

    var id: String { "\(jobId):\(message.id)" }
}

struct QueuedJobMessage: Decodable, Identifiable, Hashable, Sendable {
    struct Message: Decodable, Hashable, Sendable {
        let content: String
        let imageUrls: [String]?
        let fileAttachments: [FileAttachment]?
        var replyTo: String? = nil
        var replyToSessionId: String? = nil
        var quote: String? = nil
    }

    let id: String
    let sessionId: String?
    var aiProviderType: String? = nil
    var aiProviderId: String? = nil
    var modelId: String? = nil
    var acpThoughtLevel: String? = nil
    var targetEnvironmentId: String? = nil
    let messages: [Message]
    let state: String
    let error: String?
    var wait: QueuedMessageWait? = nil
    var waitForIdle: Bool? = nil
    let createdAt: Int64

    var summaryLine: String {
        let text = messages.map(\.content).filter { !$0.isEmpty }.joined(separator: "\n")
        if !text.isEmpty { return text }
        if !imagePaths.isEmpty { return "[图片]".localizedForApp }
        return (fileAttachments.isEmpty ? "空消息" : "[文件]").localizedForApp
    }

    var imagePaths: [String] { messages.flatMap { $0.imageUrls ?? [] } }
    var fileAttachments: [FileAttachment] { messages.flatMap { $0.fileAttachments ?? [] } }

    var reply: ChatMessageReply? {
        guard let message = messages.first, let replyTo = message.replyTo,
              let sessionID = message.replyToSessionId ?? sessionId else { return nil }
        return ChatMessageReply(messageID: replyTo, sessionID: sessionID, quote: message.quote ?? "")
    }
}

struct UploadResponse: Decodable, Sendable {
    let code: Int
    let path: String
    let name: String?
    let mimeType: String?
    let size: Int64?
}

struct FileAttachment: Codable, Hashable, Sendable {
    let path: String
    let name: String
    let mimeType: String?
    let size: Int64?
}

struct PendingUpload: Identifiable, Hashable, Sendable {
    let id = UUID()
    let data: Data
    let filename: String
    let mimeType: String
    let isImage: Bool
}

struct GraphWorkflowSummary: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let description: String?
    let type: String?
    let createdAt: String
    let updatedAt: String
    let nodeCount: Int
    let edgeCount: Int
}

struct GraphWorkflowWarning: Decodable, Hashable, Sendable {
    let file: String
    let error: String
}

struct GraphWorkflowListResponse: Decodable, Sendable {
    let workflows: [GraphWorkflowSummary]
    let warnings: [GraphWorkflowWarning]?
}

struct GraphWorkflow: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let description: String?
    let type: String?
    var config: GraphConfig
    let createdAt: String
    let updatedAt: String
    let deleted: Bool?
}

struct GraphConfig: Codable, Hashable, Sendable {
    var nodes: [GraphNode]
    var edges: [GraphEdge]
    var variables: [String: String]? = nil
    var disabledVars: [String]? = nil
    var canvas: GraphCanvasState? = nil
    var runConfig: GraphRunConfiguration? = nil
    var workdir: String? = nil

    init(
        nodes: [GraphNode],
        edges: [GraphEdge],
        variables: [String: String]? = nil,
        disabledVars: [String]? = nil,
        canvas: GraphCanvasState? = nil,
        runConfig: GraphRunConfiguration? = nil,
        workdir: String? = nil
    ) {
        self.nodes = nodes
        self.edges = edges
        self.variables = variables
        self.disabledVars = disabledVars
        self.canvas = canvas
        self.runConfig = runConfig
        self.workdir = workdir
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        // A GraphRun keeps its effective config in versions[].config. Its
        // intentionally empty baseSnapshot.config is encoded by Go with null
        // slices, so treat those collection fields as empty fallback data.
        nodes = try values.decodeIfPresent([GraphNode].self, forKey: .nodes) ?? []
        edges = try values.decodeIfPresent([GraphEdge].self, forKey: .edges) ?? []
        variables = try values.decodeIfPresent([String: String].self, forKey: .variables)
        disabledVars = try values.decodeIfPresent([String].self, forKey: .disabledVars)
        canvas = try values.decodeIfPresent(GraphCanvasState.self, forKey: .canvas)
        runConfig = try values.decodeIfPresent(GraphRunConfiguration.self, forKey: .runConfig)
        workdir = try values.decodeIfPresent(String.self, forKey: .workdir)
    }
}

struct GraphNode: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let type: String
    var title: String?
    let parentId: String?
    var config: GraphNodeConfiguration?
    let layout: GraphNodeLayout?
    let metadata: [String: String]?

    var displayName: String {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? id : trimmed
    }
}

struct GraphNodeConfiguration: Codable, Hashable, Sendable {
    var script: String? = nil
    var prompt: String? = nil
    var agentId: String? = nil
    var aiProviderType: String? = nil
    var modelId: String? = nil
    var acpMode: String? = nil
    var acpThoughtLevel: String? = nil
    var sessionStrategy: String? = nil
    var outputVariables: [String]? = nil
    var lastAssistantAlias: String? = nil
    var timeoutSeconds: Int? = nil
    var condition: String? = nil
    var loopMode: String? = nil
    var fixedCount: Int? = nil
    var untilCondition: String? = nil
    var maxIterations: Int? = nil
    var hookScript: String? = nil
    var endHookMode: String? = nil
}

struct GraphNodeLayout: Codable, Hashable, Sendable {
    let x: Double
    let y: Double
    let width: Double?
    let height: Double?
}

struct GraphEdge: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let sourceNodeId: String
    let targetNodeId: String
    let sourcePort: String?
    let targetPort: String?
    let metadata: [String: String]?
}

struct GraphCanvasState: Codable, Hashable, Sendable {
    let viewport: GraphCanvasViewport?
}

struct GraphCanvasViewport: Codable, Hashable, Sendable {
    let x: Double
    let y: Double
    let zoom: Double
}

struct GraphRunConfiguration: Codable, Hashable, Sendable {
    var concurrencyLimit: Int? = nil
    var defaultNodeTimeoutSec: Int? = nil
    var jobTimeoutSec: Int? = nil
    var defaultLoopMaxIters: Int? = nil
    var instanceLimit: Int? = nil
    var snapshotByteLimit: Int64? = nil
}

struct GraphWorkflowResponse: Decodable, Sendable {
    let workflow: GraphWorkflow?
    let errors: [GraphValidationError]?
}

struct UpdateGraphWorkflowRequest: Encodable, Sendable {
    let config: GraphConfig
    let updatedAt: String
}

struct GraphValidationRequest: Encodable, Sendable {
    let config: GraphConfig
}

struct GraphValidationResponse: Decodable, Sendable {
    let valid: Bool
    let errors: [GraphValidationError]?
}

struct GraphValidationError: Decodable, Hashable, Sendable {
    let type: String
    let message: String
    let nodeId: String?
    let edgeId: String?
    let variable: String?
    let configKey: String?

    var location: String? {
        if let nodeId, !nodeId.isEmpty { return "节点 \(nodeId)" }
        if let edgeId, !edgeId.isEmpty { return "连线 \(edgeId)" }
        if let variable, !variable.isEmpty { return "变量 \(variable)" }
        if let configKey, !configKey.isEmpty { return "配置 \(configKey)" }
        return nil
    }
}

struct StartGraphRunRequest: Encodable, Sendable {
    let workflowId: String
    let workflowUpdatedAt: String
    let clientMessageId: String
    let agentId: String
    let config: GraphConfig
    var bindingVersion: UInt64? = nil
}

struct StartGraphRunResponse: Decodable, Sendable {
    let run: GraphRunSummary?
    let errors: [GraphValidationError]?
}

struct UpdateGraphRunVersionRequest: Encodable, Sendable {
    let config: GraphConfig
    let reason: String?
}

struct GraphRunStatusResponse: Decodable, Sendable {
    let run: GraphRunSummary?
    let progress: GraphProgressSummary?
    let instances: [GraphInstanceSummary]?
    let edges: [GraphEdgeSummary]?
    let eventCount: Int?
    let aiProviders: [String: AIProviderDisplayInfo]?

    init(
        run: GraphRunSummary?,
        progress: GraphProgressSummary?,
        instances: [GraphInstanceSummary]?,
        edges: [GraphEdgeSummary]? = nil,
        eventCount: Int? = nil,
        aiProviders: [String: AIProviderDisplayInfo]? = nil
    ) {
        self.run = run
        self.progress = progress
        self.instances = instances
        self.edges = edges
        self.eventCount = eventCount
        self.aiProviders = aiProviders
    }
}

struct GraphRunActionResponse: Decodable, Sendable {
    let run: GraphRunSummary?
}

struct GraphStreamEvent: Decodable, Sendable {
    let id: String
    let runId: String
    let type: String
    let nodeId: String?
    let message: String?
    let payload: [String: String]?
    let error: GraphStreamError?
    let createdAt: Int64
}

struct GraphStreamError: Decodable, Sendable {
    let message: String?
    let stdout: String?
    let stderr: String?
    let modelOutput: String?
    let details: [String: String]?

    var fullDetail: String {
        var parts: [String] = []
        if let message, !message.isEmpty { parts.append(message) }
        if let stdout, !stdout.isEmpty { parts.append("stdout:\n\(stdout)") }
        if let stderr, !stderr.isEmpty { parts.append("stderr:\n\(stderr)") }
        if let modelOutput, !modelOutput.isEmpty { parts.append("model output:\n\(modelOutput)") }
        if let details, !details.isEmpty {
            parts.append(details.sorted(by: { $0.key < $1.key }).map { "\($0.key): \($0.value)" }.joined(separator: "\n"))
        }
        return parts.joined(separator: "\n\n")
    }
}

struct GraphRunSummary: Decodable, Sendable {
    let id: String
    let workflowId: String?
    let jobId: String
    let agentId: String?
    var environmentId: String? = nil
    var agentBindingVersion: UInt64? = nil
    let status: String
    let baseSnapshot: GraphRunSnapshot?
    let versions: [GraphRunVersion]?
    let archivedInstances: [String: GraphInstanceSummary]?
    let currentVersion: Int
    let startedAt: Int64?
    let finishedAt: Int64?
    let lastError: GraphRuntimeErrorSummary?
    let progress: GraphProgressSummary?

    var effectiveConfig: GraphConfig? {
        versions?.first(where: { $0.version == currentVersion })?.config ?? baseSnapshot?.config
    }
}

struct GraphRunSnapshot: Decodable, Sendable {
    let workflowId: String?
    let workflowName: String?
    let config: GraphConfig
    let capturedAt: Int64
}

struct GraphRunVersion: Decodable, Sendable {
    let version: Int
    let config: GraphConfig
    let reason: String?
    let createdAt: Int64
    let createdBy: String?
}

struct GraphProgressSummary: Decodable, Sendable {
    let totalCount: Int
    let completedCount: Int
    let failedCount: Int
    let skippedCount: Int
    let interruptedCount: Int
    let runningCount: Int
    let lastError: String?
}

struct GraphEdgeSummary: Decodable, Identifiable, Sendable {
    let edgeId: String
    let sourceInstanceKey: GraphInstanceKeySummary
    let targetInstanceKey: GraphInstanceKeySummary
    let status: String
    let resolvedAt: Int64?
    let reason: String?

    var id: String { edgeId }
}

struct GraphInstanceSummary: Decodable, Identifiable, Sendable {
    let key: GraphInstanceKeySummary
    let nodeId: String
    let nodeTitle: String?
    let nodeType: String
    let status: String
    let version: Int
    let sessionId: String?
    let displaySessionId: String?
    let startedAt: Int64?
    let finishedAt: Int64?
    let durationMs: Int64?
    let error: GraphRuntimeErrorSummary?
    let blockedReason: String?

    var id: String {
        key.id
    }

    var displayName: String {
        guard let nodeTitle, !nodeTitle.isEmpty else { return nodeId }
        return nodeTitle
    }
}

struct GraphInstanceKeySummary: Decodable, Hashable, Sendable {
    let nodeId: String
    let iterations: [GraphLoopIterationSummary]?

    var id: String {
        let suffix = (iterations ?? []).map { "\($0.loopNodeId):\($0.index)" }.joined(separator: "/")
        return suffix.isEmpty ? nodeId : "\(nodeId)/\(suffix)"
    }
}

struct GraphLoopIterationSummary: Decodable, Hashable, Sendable {
    let loopNodeId: String
    let index: Int
}

struct GraphRuntimeErrorSummary: Decodable, Sendable {
    let nodeId: String?
    let nodeTitle: String?
    let nodeType: String?
    let message: String
    let retryCount: Int?
    let canResume: Bool
    let stdout: String?
    let stderr: String?
    let exitCode: Int?
    let modelOutput: String?
    let details: [String: String]?

    var fullDetail: String {
        var parts = [message]
        if let nodeTitle, !nodeTitle.isEmpty { parts.append("Node: \(nodeTitle)") }
        if let nodeId, !nodeId.isEmpty { parts.append("Node ID: \(nodeId)") }
        if let exitCode { parts.append("Exit code: \(exitCode)") }
        if let stdout, !stdout.isEmpty { parts.append("stdout:\n\(stdout)") }
        if let stderr, !stderr.isEmpty { parts.append("stderr:\n\(stderr)") }
        if let modelOutput, !modelOutput.isEmpty { parts.append("model output:\n\(modelOutput)") }
        if let details, !details.isEmpty {
            parts.append(details.sorted(by: { $0.key < $1.key }).map { "\($0.key): \($0.value)" }.joined(separator: "\n"))
        }
        return parts.joined(separator: "\n\n")
    }
}

extension Int64 {
    var sophiaDate: Date { Date(timeIntervalSince1970: TimeInterval(self) / 1_000) }
}

// MARK: - AI 提供商管理

/// ACP 服务端的启动定义。参数按顺序原样传给 argv，不经过 shell。
struct AIProviderRuntimeDefinition: Codable, Hashable, Sendable {
    let bin: String
    let acpProgram: String
    let acpArgs: [String]

    init(bin: String, acpProgram: String, acpArgs: [String]) {
        self.bin = bin
        self.acpProgram = acpProgram
        self.acpArgs = acpArgs
    }

    enum CodingKeys: String, CodingKey {
        case bin
        case acpProgram = "acp_program"
        case acpArgs = "acp_args"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        bin = try values.decodeIfPresent(String.self, forKey: .bin) ?? ""
        acpProgram = try values.decodeIfPresent(String.self, forKey: .acpProgram) ?? ""
        acpArgs = try values.decodeIfPresent([String].self, forKey: .acpArgs) ?? []
    }

    /// 卡片上展示的一行启动命令。
    var commandLine: String {
        ([acpProgram] + acpArgs).filter { !$0.isEmpty }.joined(separator: " ")
    }
}

struct AIProviderRuntimeRevision: Decodable, Identifiable, Hashable, Sendable {
    let revision: String
    let definition: AIProviderRuntimeDefinition

    var id: String { revision }
}

/// AI 提供商目录里的一条记录，内置与自定义共用同一投影。
struct AIProviderCatalogItem: Decodable, Identifiable, Hashable, Sendable {
    let aiProviderId: String
    let source: String
    let displayName: String
    let iconUrl: String
    let displayIconUrl: String?
    let definition: AIProviderRuntimeDefinition
    let cliExecutableEnv: String?
    let supportsHeadlessPrint: Bool
    let lifecycle: String
    let currentRevision: String?
    let installMethod: String?
    let installCommands: [String]
    let uninstallCommands: [String]
    let installInstructions: String?
    let autoInstallable: Bool
    let autoUninstallable: Bool
    let cliInstalled: Bool?
    let runtimeInstalled: Bool?
    let installed: Bool
    let availability: String
    let availabilityError: String?
    let lastValidationStatus: String?
    let lastValidationError: String?
    let lastValidationAt: Int64?
    let deleteError: String?
    let refreshing: Bool

    var id: String { aiProviderId }
    var isBuiltin: Bool { source == "builtin" }
    var isCustom: Bool { source == "custom" }

    var availabilityLabel: String {
        switch availability {
        case "available": "可用".localizedForApp
        case "unavailable": "不可用".localizedForApp
        case "not_installed": "未安装".localizedForApp
        case "pending_validation": "等待验证".localizedForApp
        case "validating": "正在验证".localizedForApp
        case "needs_authentication": "需要登录".localizedForApp
        case "deleting": "正在删除".localizedForApp
        case "deleted": "已删除".localizedForApp
        default: availability
        }
    }

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case source
        case displayName = "display_name"
        case iconUrl = "icon_url"
        case displayIconUrl = "display_icon_url"
        case definition
        case cliExecutableEnv = "cli_executable_env"
        case supportsHeadlessPrint = "supports_headless_print"
        case lifecycle
        case currentRevision = "current_revision"
        case installMethod = "install_method"
        case installCommands = "install_commands"
        case uninstallCommands = "uninstall_commands"
        case installInstructions = "install_instructions"
        case autoInstallable = "auto_installable"
        case autoUninstallable = "auto_uninstallable"
        case cliInstalled = "cli_installed"
        case runtimeInstalled = "runtime_installed"
        case installed
        case availability
        case availabilityError = "availability_error"
        case lastValidationStatus = "last_validation_status"
        case lastValidationError = "last_validation_error"
        case lastValidationAt = "last_validation_at"
        case deleteError = "delete_error"
        case refreshing
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        aiProviderId = try values.decode(String.self, forKey: .aiProviderId)
        source = try values.decodeIfPresent(String.self, forKey: .source) ?? "builtin"
        displayName = try values.decodeIfPresent(String.self, forKey: .displayName) ?? ""
        iconUrl = try values.decodeIfPresent(String.self, forKey: .iconUrl) ?? ""
        displayIconUrl = try values.decodeIfPresent(String.self, forKey: .displayIconUrl)
        definition = try values.decodeIfPresent(AIProviderRuntimeDefinition.self, forKey: .definition)
            ?? AIProviderRuntimeDefinition(bin: "", acpProgram: "", acpArgs: [])
        cliExecutableEnv = try values.decodeIfPresent(String.self, forKey: .cliExecutableEnv)
        supportsHeadlessPrint = try values.decodeIfPresent(Bool.self, forKey: .supportsHeadlessPrint) ?? false
        lifecycle = try values.decodeIfPresent(String.self, forKey: .lifecycle) ?? "active"
        currentRevision = try values.decodeIfPresent(String.self, forKey: .currentRevision)
        installMethod = try values.decodeIfPresent(String.self, forKey: .installMethod)
        installCommands = try values.decodeIfPresent([String].self, forKey: .installCommands) ?? []
        uninstallCommands = try values.decodeIfPresent([String].self, forKey: .uninstallCommands) ?? []
        installInstructions = try values.decodeIfPresent(String.self, forKey: .installInstructions)
        autoInstallable = try values.decodeIfPresent(Bool.self, forKey: .autoInstallable) ?? false
        autoUninstallable = try values.decodeIfPresent(Bool.self, forKey: .autoUninstallable) ?? false
        cliInstalled = try values.decodeIfPresent(Bool.self, forKey: .cliInstalled)
        runtimeInstalled = try values.decodeIfPresent(Bool.self, forKey: .runtimeInstalled)
        installed = try values.decodeIfPresent(Bool.self, forKey: .installed) ?? false
        availability = try values.decodeIfPresent(String.self, forKey: .availability) ?? ""
        availabilityError = try values.decodeIfPresent(String.self, forKey: .availabilityError)
        lastValidationStatus = try values.decodeIfPresent(String.self, forKey: .lastValidationStatus)
        lastValidationError = try values.decodeIfPresent(String.self, forKey: .lastValidationError)
        lastValidationAt = try values.decodeIfPresent(Int64.self, forKey: .lastValidationAt)
        deleteError = try values.decodeIfPresent(String.self, forKey: .deleteError)
        refreshing = try values.decodeIfPresent(Bool.self, forKey: .refreshing) ?? false
    }
}

#if DEBUG
extension AIProviderCatalogItem {
    static func uiTest(
        aiProviderId: String,
        displayName: String,
        installed: Bool = true,
        source: String = "builtin"
    ) throws -> Self {
        var object: [String: Any] = [
            "ai_provider_id": aiProviderId,
            "source": source,
            "display_name": displayName,
            "icon_url": "",
            "definition": ["bin": aiProviderId, "acp_program": aiProviderId, "acp_args": []],
            "supports_headless_print": true,
            "lifecycle": "active",
            "current_revision": "ui-test",
            "install_method": "npm",
            "install_commands": ["npm install -g \(aiProviderId)"],
            "uninstall_commands": ["npm uninstall -g \(aiProviderId)"],
            "auto_installable": true,
            "auto_uninstallable": true,
            "installed": installed,
            "availability": installed ? "available" : "not_installed",
            "refreshing": false,
        ]
        if aiProviderId == "codex" {
            object["cli_executable_env"] = "CODEX_PATH"
        } else if aiProviderId == "claude" {
            object["cli_executable_env"] = "CLAUDE_CODE_EXECUTABLE"
        }
        return try JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: object))
    }
}
#endif

struct AIProviderCatalogListResponse: Decodable, Sendable {
    let code: Int
    let aiProviders: [AIProviderCatalogItem]?
    let accountProviders: [AIProviderAccountEntry]?

    enum CodingKeys: String, CodingKey {
        case code, aiProviders
        case accountProviders = "account_providers"
    }
}

struct AIProviderAccountEntry: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let hasRuntime: Bool
    let profiles: String?
    let loginSync: Bool?
    let loginImportFile: String?
    let usage: Bool?
    let credentialKind: String?
    let regions: [String]?
    let website: URL?

    enum CodingKeys: String, CodingKey {
        case id, name, profiles, usage, regions, website
        case hasRuntime = "has_runtime"
        case loginSync = "login_sync"
        case loginImportFile = "login_import_file"
        case credentialKind = "credential_kind"
    }
}

struct AIProviderManagedDirectory: Sendable {
    let items: [AIProviderCatalogItem]
    let accounts: [AIProviderAccountEntry]
}

struct AIProviderSavedAccount: Decodable, Hashable, Sendable, Identifiable {
    let id: String
    let name: String
}

struct AIProviderAccountIdentity: Decodable, Sendable {
    let username: String?
    let email: String?
    let plan: String?
    let method: String?
    let status: String?
}

struct AIProviderAccountNamesResponse: Decodable, Sendable {
    let code: Int
    let names: [String: [String]]
}

struct AIProviderAccountSnapshot: Decodable, Sendable {
    let code: Int
    let revision: Int64
    let accounts: [AIProviderSavedAccount]
    let activeId: String?
    let current: AIProviderAccountIdentity
    let currentError: String?
    let configured: Bool
    let region: String?
    let signInCommand: String?
    let profileSignInCommand: String?
    let sharedStorage: Bool?
    let systemAccountSaved: Bool?
    let workspaceId: String?
    let sessionJwtConfigured: Bool?
    let sessionJwtExpiresAt: Int64?
    let manusModels: [AIProviderAccountModelsSnapshot.ModelCandidate]?
    let manusModelsCheckedAt: Int64?

    enum CodingKeys: String, CodingKey {
        case code, revision, accounts, current, configured, region
        case activeId = "active_id"
        case currentError = "current_error"
        case signInCommand = "sign_in_command"
        case profileSignInCommand = "profile_sign_in_command"
        case sharedStorage = "shared_storage"
        case systemAccountSaved = "system_account_saved"
        case workspaceId = "workspace_id"
        case sessionJwtConfigured = "session_jwt_configured"
        case sessionJwtExpiresAt = "session_jwt_expires_at"
        case manusModels = "manus_models"
        case manusModelsCheckedAt = "manus_models_checked_at"
    }
}

struct AIProviderAccountMutation: Encodable, Sendable {
    let action: String
    let revision: Int64
    var accountId: String?
    var name: String?
    var region: String?
    var secret: String?
    var workspaceId: String?

    enum CodingKeys: String, CodingKey {
        case action, revision, name, region, secret
        case accountId = "account_id"
        case workspaceId = "workspace_id"
    }
}

struct AIProviderAccountUsageSnapshot: Decodable, Sendable {
    struct Manus: Decodable, Sendable {
        struct InternalCost: Decodable, Sendable {
            let month: String
            let dayCostUSD: Double?
            let weekCostUSD: Double?
            let monthCostUSD: Double?
            enum CodingKeys: String, CodingKey {
                case month
                case dayCostUSD = "day_cost_usd"
                case weekCostUSD = "week_cost_usd"
                case monthCostUSD = "month_cost_usd"
            }
        }
        struct Change: Decodable, Sendable {
            let title: String?
            let type: String
            let credits: Int64
            let createdAt: Int64
            enum CodingKeys: String, CodingKey {
                case title, type, credits
                case createdAt = "created_at"
            }
        }
        let userID: String?
        let changes: [Change]?
        let internalCost: InternalCost?
        let warning: String?
        enum CodingKeys: String, CodingKey {
            case userID = "user_id"
            case internalCost = "internal_cost"
            case changes, warning
        }
    }
    var manus: Manus? = nil

    struct Window: Decodable, Sendable {
        let label: String?
        let usedPercent: Double
        let limitWindowSeconds: Int64
        let resetAt: Int64
        enum CodingKeys: String, CodingKey {
            case label
            case usedPercent = "used_percent"
            case limitWindowSeconds = "limit_window_seconds"
            case resetAt = "reset_at"
        }
    }

    struct Balance: Decodable, Sendable, Identifiable {
        let currency: String
        let total: String
        var id: String { currency }
        enum CodingKeys: String, CodingKey {
            case currency
            case total = "total_balance"
        }
    }

    struct Spend: Decodable, Sendable {
        let unit: String?
        let limit: Double?
        let used: Double?
    }

    struct ClaudeExtra: Decodable, Sendable {
        let enabled: Bool
        let monthlyLimit: Double?
        let usedCredits: Double?
        let currency: String?
        enum CodingKeys: String, CodingKey {
            case currency
            case enabled = "is_enabled"
            case monthlyLimit = "monthly_limit"
            case usedCredits = "used_credits"
        }
    }

    let code: Int
    let identity: AIProviderAccountIdentity
    let windows: [Window]
    let balances: [Balance]?
    let spendLimit: Spend?
    let claudeExtra: ClaudeExtra?
    enum CodingKeys: String, CodingKey {
        case code, identity, windows, balances, manus
        case spendLimit = "spend_limit"
        case claudeExtra = "claude_extra"
    }
}

struct AIProviderAccountModelsSnapshot: Decodable, Sendable {
    struct ModelCandidate: Decodable, Sendable, Identifiable {
        let id: String
        let displayName: String
        let speedModes: [String]?
        let subModelSelectable: Bool
        let codingScore: Double?
        let codingTier: String?
        let inputPrice: Double?
        let outputPrice: Double?
        let fastMultiplier: Double?
        let ultrafastMultiplier: Double?
        let contextTokens: Int64?
        let source: String?

        enum CodingKeys: String, CodingKey {
            case id, source
            case displayName = "display_name"
            case speedModes = "speed_modes"
            case subModelSelectable = "sub_model_selectable"
            case codingScore = "coding_score"
            case codingTier = "coding_tier"
            case inputPrice = "input_price"
            case outputPrice = "output_price"
            case fastMultiplier = "fast_multiplier"
            case ultrafastMultiplier = "ultrafast_multiplier"
            case contextTokens = "context_tokens"
        }
    }

    let code: Int
    let models: [ModelCandidate]
    let checkedAt: Int64

    enum CodingKeys: String, CodingKey {
        case code, models
        case checkedAt = "checked_at"
    }
}

struct AIProviderAuthenticationRequest: Encodable, Sendable {
    let revision: String
    let methodID: String

    enum CodingKeys: String, CodingKey {
        case revision
        case methodID = "method_id"
    }
}

struct AIProviderAuthenticationInfo: Decodable, Sendable {
    struct Method: Decodable, Sendable, Identifiable {
        let id: String
        let name: String
        let description: String?
        let type: String
        let command: String?
        let environment: [String]?
    }

    struct Attempt: Decodable, Sendable, Identifiable {
        struct Link: Decodable, Sendable {
            let url: String
            let message: String?
        }

        let id: String
        let status: String
        let output: String?
        let error: String?
        let links: [Link]?

        var running: Bool { ["checking", "authenticating", "validating"].contains(status) }
    }

    let code: Int
    let revision: String?
    let methods: [Method]?
    let attempt: Attempt?
}

struct AIProviderUninstallRequest: Encodable, Sendable {
    let component: String?
    let force: Bool
}

struct AIProviderUninstallPreview: Decodable, Sendable {
    let code: Int
    let commands: [String]
    let manualReason: String?
    let blockingJobIDs: [String]

    enum CodingKeys: String, CodingKey {
        case code, commands
        case manualReason = "manual_reason"
        case blockingJobIDs = "blocking_job_ids"
    }
}

struct AIProviderCatalogDetailResponse: Decodable, Sendable {
    let code: Int
    let aiProvider: AIProviderCatalogItem?
    let revisions: [AIProviderRuntimeRevision]?
}

struct AIProviderVersionComponent: Decodable, Hashable, Sendable, Identifiable {
    let name: String
    let kind: String
    let currentVersion: String?
    let latestVersion: String?
    let updateAvailable: Bool
    let error: String?

    var id: String { "\(kind)-\(name)" }

    enum CodingKeys: String, CodingKey {
        case name
        case kind
        case currentVersion = "current_version"
        case latestVersion = "latest_version"
        case updateAvailable = "update_available"
        case error
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? ""
        kind = try values.decodeIfPresent(String.self, forKey: .kind) ?? ""
        currentVersion = try values.decodeIfPresent(String.self, forKey: .currentVersion)
        latestVersion = try values.decodeIfPresent(String.self, forKey: .latestVersion)
        updateAvailable = try values.decodeIfPresent(Bool.self, forKey: .updateAvailable) ?? false
        error = try values.decodeIfPresent(String.self, forKey: .error)
    }
}

struct AIProviderVersionInfo: Decodable, Hashable, Sendable, Identifiable {
    let aiProviderId: String
    let components: [AIProviderVersionComponent]
    let updateAvailable: Bool
    let upgradeSupported: Bool
    let executablePath: String?
    let upgradeCommands: [String]
    let upgradeInstructions: String?

    var id: String { aiProviderId }
    var allComponentsCompared: Bool {
        !components.isEmpty && components.allSatisfy {
            !($0.currentVersion ?? "").isEmpty && !($0.latestVersion ?? "").isEmpty && ($0.error ?? "").isEmpty
        }
    }

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case components
        case updateAvailable = "update_available"
        case upgradeSupported = "upgrade_supported"
        case executablePath = "executable_path"
        case upgradeCommands = "upgrade_commands"
        case upgradeInstructions = "upgrade_instructions"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        aiProviderId = try values.decode(String.self, forKey: .aiProviderId)
        components = try values.decodeIfPresent([AIProviderVersionComponent].self, forKey: .components) ?? []
        updateAvailable = try values.decodeIfPresent(Bool.self, forKey: .updateAvailable) ?? false
        upgradeSupported = try values.decodeIfPresent(Bool.self, forKey: .upgradeSupported) ?? false
        executablePath = try values.decodeIfPresent(String.self, forKey: .executablePath)
        upgradeCommands = try values.decodeIfPresent([String].self, forKey: .upgradeCommands) ?? []
        upgradeInstructions = try values.decodeIfPresent(String.self, forKey: .upgradeInstructions)
    }
}

#if DEBUG
extension AIProviderVersionInfo {
    static func uiTest(aiProviderId: String, updateAvailable: Bool, upgradeSupported: Bool) throws -> Self {
        let object: [String: Any] = [
            "ai_provider_id": aiProviderId,
            "components": [[
                "name": aiProviderId,
                "kind": "npm",
                "current_version": "1.0.0",
                "latest_version": updateAvailable ? "2.0.0" : "1.0.0",
                "update_available": updateAvailable,
            ]],
            "update_available": updateAvailable,
            "upgrade_supported": upgradeSupported,
        ]
        return try JSONDecoder().decode(Self.self, from: JSONSerialization.data(withJSONObject: object))
    }
}
#endif

struct AIProviderVersionCheckResponse: Decodable, Sendable {
    let code: Int
    let checkedAt: Int64?
    let aiProviders: [AIProviderVersionInfo]?

    init(code: Int, checkedAt: Int64?, aiProviders: [AIProviderVersionInfo]?) {
        self.code = code
        self.checkedAt = checkedAt
        self.aiProviders = aiProviders
    }

    enum CodingKeys: String, CodingKey {
        case code
        case checkedAt = "checked_at"
        case aiProviders
    }
}

struct AIProviderInstallStepResult: Decodable, Hashable, Sendable {
    let display: String
    let stdout: String
    let stderr: String
    let exitCode: Int
    let timedOut: Bool
    let error: String?
    let durationMs: Int64

    enum CodingKeys: String, CodingKey {
        case display
        case stdout
        case stderr
        case exitCode = "exit_code"
        case timedOut = "timed_out"
        case error
        case durationMs = "duration_ms"
    }

    var succeeded: Bool { exitCode == 0 && !timedOut && (error ?? "").isEmpty }
}

struct AIProviderValidationResult: Decodable, Hashable, Sendable {
    let ok: Bool
    let error: String?
    let authenticationRequired: Bool?

    enum CodingKeys: String, CodingKey {
        case ok, error
        case authenticationRequired = "authentication_required"
    }
}

struct AIProviderInstallResult: Decodable, Hashable, Sendable {
    let aiProviderId: String
    let component: String?
    let steps: [AIProviderInstallStepResult]
    let installed: Bool
    let installError: String?
    let validation: AIProviderValidationResult?

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case steps, component
        case installed
        case installError = "install_error"
        case validation
    }

    var stepsSucceeded: Bool { steps.allSatisfy(\.succeeded) }
}

struct AIProviderInstallResponse: Decodable, Sendable {
    let code: Int
    let result: AIProviderInstallResult?
}

struct AIProviderInstallRequest: Encodable, Sendable {
    let aiProviderId: String
    let component: String?

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case component
    }
}

struct AIProviderUpgradeRequest: Encodable, Sendable {
    let component: String?
}

struct AIProviderEnvironmentItem: Codable, Hashable, Sendable {
    let key: String
    let value: String
    let enabled: Bool
}

struct CustomAIProviderUpsertRequest: Encodable, Sendable {
    let displayName: String
    let iconUrl: String
    let supportsHeadlessPrint: Bool
    let definition: AIProviderRuntimeDefinition
    /// 只有新建和恢复时才允许一并写入环境变量；编辑走环境变量标签页。
    let environment: [AIProviderEnvironmentItem]?

    enum CodingKeys: String, CodingKey {
        case displayName = "display_name"
        case iconUrl = "icon_url"
        case supportsHeadlessPrint = "supports_headless_print"
        case definition
        case environment
    }
}

struct CustomAIProviderResponse: Decodable, Sendable {
    let code: Int
    let aiProvider: AIProviderCatalogItem?
    let warning: String?
}

struct AIProviderRevalidateResponse: Decodable, Sendable {
    struct Validation: Decodable, Sendable {
        let success: Bool
        let error: String?
        let authenticationRequired: Bool?

        enum CodingKeys: String, CodingKey {
            case success, error
            case authenticationRequired = "authentication_required"
        }
    }

    let code: Int
    let validation: Validation?
    let warning: String?
}

struct AIProviderRevalidateRequest: Encodable, Sendable {
    let revision: String?
}

struct AIProviderDeleteImpact: Decodable, Hashable, Sendable {
    let aiProviderId: String
    let clearedSettings: [String]
    let retainedWorkflows: [String]
    let retainedSchedules: [String]
    let retainedJobs: [String]
    let retainedSessions: [String]
    let blockingJobIds: [String]

    enum CodingKeys: String, CodingKey {
        case aiProviderId = "ai_provider_id"
        case clearedSettings = "cleared_settings"
        case retainedWorkflows = "retained_workflows"
        case retainedSchedules = "retained_schedules"
        case retainedJobs = "retained_jobs"
        case retainedSessions = "retained_sessions"
        case blockingJobIds = "blocking_job_ids"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        aiProviderId = try values.decodeIfPresent(String.self, forKey: .aiProviderId) ?? ""
        clearedSettings = try values.decodeIfPresent([String].self, forKey: .clearedSettings) ?? []
        retainedWorkflows = try values.decodeIfPresent([String].self, forKey: .retainedWorkflows) ?? []
        retainedSchedules = try values.decodeIfPresent([String].self, forKey: .retainedSchedules) ?? []
        retainedJobs = try values.decodeIfPresent([String].self, forKey: .retainedJobs) ?? []
        retainedSessions = try values.decodeIfPresent([String].self, forKey: .retainedSessions) ?? []
        blockingJobIds = try values.decodeIfPresent([String].self, forKey: .blockingJobIds) ?? []
    }
}

struct AIProviderDeleteImpactResponse: Decodable, Sendable {
    let code: Int
    let impact: AIProviderDeleteImpact?
}

struct AIProviderDeleteStopResult: Decodable, Hashable, Sendable, Identifiable {
    let jobId: String
    let graphRunId: String?
    let stopped: Bool
    let error: String?

    var id: String { jobId }

    enum CodingKeys: String, CodingKey {
        case jobId = "job_id"
        case graphRunId = "graph_run_id"
        case stopped
        case error
    }
}

struct AIProviderDeleteResult: Decodable, Hashable, Sendable {
    let status: String
    let stopResults: [AIProviderDeleteStopResult]?
    let impact: AIProviderDeleteImpact?

    enum CodingKeys: String, CodingKey {
        case status
        case stopResults = "stop_results"
        case impact
    }
}

struct AIProviderDeleteResponse: Decodable, Sendable {
    let code: Int
    let result: AIProviderDeleteResult?
}

struct AIProviderDeleteRequest: Encodable, Sendable {
    let force: Bool
}

struct AIProviderEnvSaveRequest: Encodable, Sendable {
    let entries: [AIProviderEnvironmentItem]
}

struct AIProviderEnvSaveResponse: Decodable, Sendable {
    let code: Int
    let version: Int64?
    let changed: Bool?
    let warning: String?
}

enum AIProviderProxyState: String, Decodable, Sendable {
    case uninstalled, disabled, starting, ready, maintenance, error
}

enum ProxyRouteMode: String, Codable, Sendable {
    case sophia, direct
}

struct ProxyRoute: Decodable, Identifiable, Sendable {
    let purpose: String
    let mode: ProxyRouteMode
    let error: String?

    var id: String { purpose }

    var title: String {
        switch purpose {
        case "model": "模型执行"
        case "login": "登录与凭据刷新"
        case "usage": "用量与额度"
        case "release": "安装、升级与版本检查"
        case "apns": "APNs"
        case "lark": "飞书 / Lark"
        case "wechat": "微信"
        case "icons": "远程图标下载"
        case "pricing": "模型价格更新"
        case "skills": "Skill 管理"
        case "shell": "工作流 Shell"
        case "hook": "通知 Hook"
        default: purpose
        }
    }
}

struct ProxyRoutingRequest: Encodable, Sendable {
    let purpose: String
    let mode: ProxyRouteMode
}

struct ProxyRoutingResponse: Decodable, Sendable {
    let code: Int
    let routes: [ProxyRoute]
}

struct AIProviderProxyStatus: Decodable, Equatable, Sendable {
    let status: AIProviderProxyState
    let enabled: Bool
    let address: String?
    let nodeName: String?
    let error: String?
    let externalProxy: AIProviderExternalProxyStatus?
    let version: String?
    let availableVersion: String?
    let selectionOutdated: Bool
    let subscriptions: [AIProviderProxySubscription]
    let operation: AIProviderProxyOperation?

    enum CodingKeys: String, CodingKey {
        case status, enabled, address, error, version, subscriptions, operation
        case nodeName = "node_name"
        case externalProxy = "external_proxy"
        case availableVersion = "available_version"
        case selectionOutdated = "selection_outdated"
    }
}

struct AIProviderExternalProxyStatus: Decodable, Equatable, Sendable {
    let address: String?
    let enabled: Bool
    let error: String?
}

struct AIProviderProxyOperation: Decodable, Equatable, Sendable {
    let id: String
    let kind: String
    let phase: String
    let completed: Int
    let total: Int
    let error: String?

    var active: Bool { phase != "done" && phase != "failed" }
}

struct AIProviderProxySubscription: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let updatedAt: String
    let quota: Quota?
    let nodes: [AIProviderProxyNode]
    let changes: Changes
    let issues: [String]?
    let error: String?

    enum CodingKeys: String, CodingKey {
        case id, name, quota, nodes, changes, issues, error
        case updatedAt = "updated_at"
    }

    struct Quota: Decodable, Equatable, Sendable {
        let remainingBytes: Int64
        let totalBytes: Int64
        let expiresAt: Int64?
        let updatedAt: String

        enum CodingKeys: String, CodingKey {
            case remainingBytes = "remaining_bytes"
            case totalBytes = "total_bytes"
            case expiresAt = "expires_at"
            case updatedAt = "updated_at"
        }
    }

    struct Changes: Decodable, Equatable, Sendable {
        let added: Int
        let updated: Int
        let removed: Int
    }
}

struct AIProviderProxyNode: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let `protocol`: String
    let selected: Bool
    let test: Probe?

    struct Probe: Decodable, Equatable, Sendable {
        let delayMs: Int
        let error: String?

        enum CodingKeys: String, CodingKey {
            case delayMs = "delay_ms"
            case error
        }
    }
}

struct AIProviderProxyAction: Encodable, Sendable {
    let kind: String
    var name: String? = nil
    var url: String? = nil
    var subscriptionID: String? = nil
    var nodeID: String? = nil

    enum CodingKeys: String, CodingKey {
        case kind, name, url
        case subscriptionID = "subscription_id"
        case nodeID = "node_id"
    }
}

struct AIProviderCodeResponse: Decodable, Sendable {
    let code: Int
    let warning: String?
}

struct AgentRoleSettingsResponse: Decodable, Sendable {
    let code: Int
    let agentIds: [String: String]
    let legacyRoles: [String]?
}

struct AgentRoleSettingsUpdate: Encodable, Sendable {
    let agentIds: [String: String]
}
