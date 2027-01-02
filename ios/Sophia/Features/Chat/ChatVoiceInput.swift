import AVFoundation
import Speech
import SwiftUI
import UIKit

struct ChatVoiceInputButton: View {
    @Environment(\.locale) private var locale
    @State private var presentsRecorder = false

    @Binding var draft: String
    let dismissKeyboard: () -> Void

    var body: some View {
        Button {
            dismissKeyboard()
            sophiaDismissKeyboard()
            presentsRecorder = true
        } label: {
            ChatComposerActionIcon(icon: "mic")
        }
        .buttonStyle(.plain)
        .accessibilityLabel("开始录音")
        .accessibilityIdentifier("chat-voice-input")
        .sophiaSheet(isPresented: $presentsRecorder) {
            let language = locale.language.languageCode?.identifier == "zh" ? "zh-CN" : "en-US"
            ChatVoiceRecordingSheet(locale: Locale(identifier: language)) { transcript in
                let separator = draft.last.map { $0.isWhitespace ? "" : "\n" } ?? ""
                draft += separator + transcript
            }
        }
    }
}

private struct ChatVoiceRecordingSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var recording = ChatVoiceRecording()
    @State private var recordingAttempt = 0
    @State private var transcriptionRequest: UUID?
    @State private var errorDetails: PresentedError?

    let locale: Locale
    let onTranscript: (String) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 10) {
                    recordingControls
                    Button("取消", role: .cancel, action: close)
                        .buttonStyle(ChatVoiceActionStyle())
                        .accessibilityIdentifier("voice-recording-cancel")
                }
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .padding(.bottom, 20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .sophiaSheetRoot(Text("语音输入"), onDismiss: close)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(action: close) {
                        ToolbarActionLabel(icon: "xmark", caption: nil, iconColor: SophiaTheme.secondaryText)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")
                    .accessibilityIdentifier("voice-recording-close")
                }
                .sharedBackgroundVisibility(.hidden)
            }
            .sophiaSheet(item: $errorDetails) { ErrorDetailView(error: $0) }
        }
        .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(468), .large])
        .sophiaSheetStyle(onSwipeBack: close)
        .task(id: recordingAttempt) {
#if DEBUG
            if let transcript = model.voiceInputUITestTranscript {
                recording.startPreview(transcript: transcript)
                return
            }
#endif
            await recording.start(locale: locale)
            if scenePhase == .background { recording.stop() }
        }
        .task(id: transcriptionRequest) {
            guard transcriptionRequest != nil, let text = await recording.transcribe(), !Task.isCancelled else { return }
            onTranscript(text)
            dismiss()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { recording.stop() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { notification in
            if notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                recording.stop()
            }
        }
        .onDisappear { recording.discard() }
    }

    private func close() {
        recording.discard()
        dismiss()
    }

    @ViewBuilder
    private var recordingControls: some View {
        switch recording.state {
        case .preparing:
            statusCard { ProgressView("正在准备录音…") }
        case .recording(let start):
            statusCard { recordingStatus(startedAt: start) }
            actionButton("结束并转写", icon: "stop", identifier: "voice-recording-stop") {
                recording.stop()
                transcriptionRequest = UUID()
            }
        case .recorded:
            statusCard {
                Text("录音已结束")
                    .font(.sophia(.headline, weight: .semibold))
            }
            actionButton("转写录音", icon: "text.alignleft", identifier: "voice-transcription-start") {
                transcriptionRequest = UUID()
            }
        case .downloading:
            statusCard { ProgressView("正在下载语音模型…") }
        case .transcribing:
            statusCard { ProgressView("正在转写录音…") }
        case .failed(let error, let recovery):
            statusCard {
                VStack(spacing: 8) {
                    Label(error.title.localizedForApp, systemImage: "exclamationmark.circle")
                        .font(.sophia(.regular, weight: .semibold))
                        .foregroundStyle(SophiaTheme.failed)
                    Button { errorDetails = error } label: {
                        Text("详情")
                            .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("voice-recording-error")
                }
            }
            switch recovery {
            case .openSettings:
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    actionButton("打开系统设置", icon: "gear", identifier: "voice-recording-settings") { openURL(url) }
                }
            case .recordAgain:
                actionButton("重新录音", icon: "mic", identifier: "voice-recording-retry") {
                    recordingAttempt += 1
                }
            case .transcribeAgain:
                actionButton("重试转写", icon: "arrow.clockwise", identifier: "voice-transcription-retry") {
                    transcriptionRequest = UUID()
                }
            case .none:
                EmptyView()
            }
        }
    }

    private func recordingStatus(startedAt start: Date) -> some View {
        VStack(spacing: 0) {
            Image(systemName: "mic")
                .font(.sophia(.display))
                .foregroundStyle(SophiaTheme.accentDeep)
                .accessibilityHidden(true)
                .padding(.bottom, 12)
            Text("正在录音")
                .font(.sophia(.headline, weight: .bold))
                .padding(.bottom, 4)
            TimelineView(.periodic(from: start, by: 1)) { context in
                let seconds = max(0, Int(context.date.timeIntervalSince(start)))
                Text(Duration.seconds(seconds), format: .time(pattern: .minuteSecond(padMinuteToLength: 2)))
                    .font(.sophia(.display, weight: .bold))
                    .monospacedDigit()
                    .accessibilityIdentifier("voice-recording-timer")
            }
            Divider()
                .overlay(SophiaTheme.divider)
                .padding(.top, 20)
                .padding(.bottom, 13)
            ChatVoiceWaveform(readLevel: recording.meterLevel)
        }
    }

    private func statusCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 17)
        return content()
            .multilineTextAlignment(.center)
            .foregroundStyle(SophiaTheme.primaryText)
            .padding(.horizontal, 16)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity, minHeight: 264)
            .background(SophiaTheme.surface, in: shape)
            .overlay { shape.strokeBorder(SophiaTheme.fieldBorder).allowsHitTesting(false) }
    }

    private func actionButton(
        _ title: LocalizedStringKey,
        icon: String,
        identifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
        }
        .buttonStyle(ChatVoiceActionStyle())
        .accessibilityIdentifier(identifier)
    }
}

private struct ChatVoiceActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        let isCancel = configuration.role == .cancel
        let shape = RoundedRectangle(cornerRadius: 14)
        return configuration.label
            .font(.sophia(.control, weight: .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(isCancel ? SophiaTheme.accentDeep : SophiaTheme.onAccent)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(isCancel ? SophiaTheme.surface : SophiaTheme.accent, in: shape)
            .overlay {
                if isCancel {
                    shape.strokeBorder(SophiaTheme.divider).allowsHitTesting(false)
                }
            }
            .opacity(configuration.isPressed ? 0.8 : 1)
            .contentShape(shape)
    }
}

private struct ChatVoiceWaveform: View {
    @State private var levels = Array(repeating: CGFloat.zero, count: 29)
    let readLevel: () -> CGFloat

    var body: some View {
        Canvas { context, size in
            let step = size.width / CGFloat(levels.count)
            let barWidth = min(3, step)
            var bars = Path()
            for (index, level) in levels.enumerated() {
                let height = 5 + level * (size.height - 5)
                let x = (CGFloat(index) + 0.5) * step - barWidth / 2
                let rect = CGRect(x: x, y: (size.height - height) / 2, width: barWidth, height: height)
                bars.addRoundedRect(in: rect, cornerSize: CGSize(width: barWidth / 2, height: barWidth / 2))
            }
            context.fill(bars, with: .color(SophiaTheme.accent))
        }
        .frame(maxWidth: 200)
        .frame(height: 62)
        .accessibilityHidden(true)
        .task {
            while !Task.isCancelled {
                levels.removeFirst()
                levels.append(readLevel())
                try? await Task.sleep(for: .milliseconds(60))
            }
        }
    }
}

@MainActor
private final class ChatVoiceRecording: NSObject, ObservableObject, AVAudioRecorderDelegate {
    enum Recovery {
        case openSettings, recordAgain, transcribeAgain, none
    }

    enum State {
        case preparing
        case recording(Date)
        case recorded
        case downloading
        case transcribing
        case failed(PresentedError, Recovery)
    }

    @Published private(set) var state: State = .preparing
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var transcriber: OnDeviceVoiceTranscriber?
    private var previousAudioSession: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
    private var recordingGeneration = 0
#if DEBUG
    private var previewTranscript: String?
    private var previewFailedOnce = false

    func startPreview(transcript: String) {
        discard()
        previewTranscript = transcript
        previewFailedOnce = false
        state = .recording(Date())
    }
#endif

    func start(locale: Locale) async {
        discard()
        state = .preparing
        let generation = recordingGeneration
        guard let transcriber = await OnDeviceVoiceTranscriber.available(for: locale) else {
            guard !Task.isCancelled, generation == recordingGeneration else { return }
            state = .failed(PresentedError(
                title: "设备不支持此语言的端侧转写",
                detail: AppLanguage.localizedFormat("Apple 端侧转写在这台设备上不支持 %@。", locale.identifier)
            ), .none)
            return
        }
        guard !Task.isCancelled, generation == recordingGeneration else { return }
        let granted = await AVAudioApplication.requestRecordPermission()
        guard !Task.isCancelled, generation == recordingGeneration else { return }
        guard granted else {
            state = .failed(PresentedError(
                title: "没有麦克风权限",
                detail: "请在系统设置中允许 Sophia 使用麦克风，然后重新开始录音。".localizedForApp
            ), .openSettings)
            return
        }

        do {
            let session = AVAudioSession.sharedInstance()
            previousAudioSession = (session.category, session.mode, session.categoryOptions)
            try session.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
            try session.setActive(true)

            let url = FileManager.default.temporaryDirectory.appendingPathComponent("quartet-voice-\(UUID().uuidString).caf")
            recordingURL = url
            let recorder = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: 16_000,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16
            ])
            self.recorder = recorder
            self.transcriber = transcriber
            recorder.delegate = self
            recorder.isMeteringEnabled = true
            guard recorder.record() else {
                throw APIError(
                    summary: "无法开始录音",
                    detail: "AVAudioRecorder.record() 返回 false。".localizedForApp
                )
            }
            state = .recording(Date())
        } catch {
            discard()
            fail(error, title: "无法开始录音", recovery: .recordAgain)
        }
    }

    func meterLevel() -> CGFloat {
        guard let recorder else { return 0 }
        recorder.updateMeters()
        let decibels = recorder.averagePower(forChannel: 0)
        return CGFloat(min(1, max(0, (decibels + 50) / 45)))
    }

    func stop() {
        guard case .recording = state else { return }
        recorder?.delegate = nil
        recorder?.stop()
        self.recorder = nil
        releaseAudioSession()
        state = .recorded
    }

    func discard() {
        recordingGeneration &+= 1
        stop()
        recorder = nil
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
        recordingURL = nil
        transcriber = nil
#if DEBUG
        previewTranscript = nil
#endif
        releaseAudioSession()
    }

    func transcribe() async -> String? {
        switch state {
        case .recorded, .failed(_, .transcribeAgain): break
        default: return nil
        }
#if DEBUG
        if let previewTranscript {
            if !previewFailedOnce {
                previewFailedOnce = true
                fail(APIError(summary: "语音转写失败", detail: "Synthetic transcription failure."), title: "语音转写失败", recovery: .transcribeAgain)
                return nil
            }
            discard()
            return previewTranscript
        }
#endif
        guard let recordingURL, let transcriber else { return nil }
        state = .transcribing
        do {
            let text = try await transcriber.transcribe(file: recordingURL) { [weak self] needsDownload in
                guard let self, !Task.isCancelled, self.recordingURL == recordingURL else { return }
                self.state = needsDownload ? .downloading : .transcribing
            }
            guard !Task.isCancelled, self.recordingURL == recordingURL else { return nil }
            discard()
            return text
        } catch {
            guard !Task.isCancelled, self.recordingURL == recordingURL else { return nil }
            fail(error, title: "语音转写失败", recovery: .transcribeAgain)
            return nil
        }
    }

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        let url = recorder.url
        Task { @MainActor [weak self] in
            guard let self, self.recorder?.url == url else { return }
            if flag {
                self.stop()
            } else {
                self.recordingFailed(nil)
            }
        }
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        let url = recorder.url
        Task { @MainActor [weak self] in
            guard let self, self.recorder?.url == url else { return }
            self.recordingFailed(error)
        }
    }

    private func recordingFailed(_ error: Error?) {
        discard()
        fail(error ?? APIError(
            summary: "录音失败",
            detail: "录音设备未能保存本次录音。".localizedForApp
        ), title: "录音失败", recovery: .recordAgain)
    }

    private func fail(_ error: Error, title: String, recovery: Recovery) {
        if let apiError = error as? APIError {
            state = .failed(PresentedError(title: apiError.summary, detail: apiError.detail), recovery)
        } else {
            state = .failed(PresentedError(title: title, detail: String(describing: error)), recovery)
        }
    }

    private func releaseAudioSession() {
        guard let previousAudioSession else { return }
        self.previousAudioSession = nil
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(previousAudioSession.category, mode: previousAudioSession.mode, options: previousAudioSession.options)
    }
}

private enum OnDeviceVoiceTranscriber: Sendable {
    case speech(Locale)
    case dictation(Locale)

    static func available(for locale: Locale) async -> Self? {
        if SpeechTranscriber.isAvailable,
           let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) {
            let module = SpeechTranscriber(locale: supported, preset: .transcription)
            if await AssetInventory.status(forModules: [module]) != .unsupported { return .speech(supported) }
        }
        if let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) {
            let module = DictationTranscriber(locale: supported, preset: .longDictation)
            if await AssetInventory.status(forModules: [module]) != .unsupported { return .dictation(supported) }
        }
        return nil
    }

    func transcribe(file: URL, onDownload: @MainActor @Sendable (Bool) -> Void) async throws -> String {
        switch self {
        case .speech(let locale):
            let module = SpeechTranscriber(locale: locale, preset: .transcription)
            return try await Self.transcribe(file, module: module, results: module.results, text: { $0.text }, onDownload: onDownload)
        case .dictation(let locale):
            let module = DictationTranscriber(locale: locale, preset: .longDictation)
            return try await Self.transcribe(file, module: module, results: module.results, text: { $0.text }, onDownload: onDownload)
        }
    }

    private static func transcribe<Results: AsyncSequence & Sendable>(
        _ file: URL,
        module: any SpeechModule,
        results: Results,
        text: @Sendable (Results.Element) -> AttributedString,
        onDownload: @MainActor @Sendable (Bool) -> Void
    ) async throws -> String where Results.Element: SpeechModuleResult {
        let audio = try AVAudioFile(forReading: file)
        guard audio.length > 0 else { throw emptyRecording }

        if await AssetInventory.status(forModules: [module]) != .installed {
            await onDownload(true)
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                try await request.downloadAndInstall()
            }
        }
        try Task.checkCancellation()
        await onDownload(false)

        let analyzer = SpeechAnalyzer(modules: [module])
        let transcript = try await withTaskCancellationHandler {
            do {
                try Task.checkCancellation()
                try await analyzer.start(inputAudioFile: audio, finishAfterFile: true)
                var output = ""
                for try await result in results where result.isFinal {
                    try Task.checkCancellation()
                    output.append(contentsOf: text(result).characters)
                }
                return output.trimmingCharacters(in: .whitespacesAndNewlines)
            } catch {
                await analyzer.cancelAndFinishNow()
                throw error
            }
        } onCancel: {
            Task { await analyzer.cancelAndFinishNow() }
        }

        guard !transcript.isEmpty else { throw emptyRecording }
        return transcript
    }

    private static var emptyRecording: APIError {
        APIError(summary: "没有识别到语音", detail: "这段录音没有转写出文字，可以重试转写或取消后重新录音。".localizedForApp)
    }
}
