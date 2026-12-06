// Adapted from AppleTranscriptionImpl.swift in @react-native-ai/apple (MIT, Callstack).
import AVFoundation
import Foundation
import Speech

@available(iOS 26, macOS 26, *)
enum AppleSpeechEngine {
  enum Failure: LocalizedError {
    case unavailable
    case unsupportedLocale(String)
    case unknownAssetStatus

    var errorDescription: String? {
      switch self {
      case .unavailable: return "Speech transcription is not available."
      case .unsupportedLocale(let locale): return "Locale not supported: \(locale)"
      case .unknownAssetStatus: return "Unknown asset inventory status."
      }
    }
  }

  static var isAvailable: Bool { SpeechTranscriber.isAvailable }

  static func supportedLocales() async throws -> [String] {
    try requireAvailable()
    return await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }
  }

  private static func requireAvailable() throws {
    guard isAvailable else {
      throw Failure.unavailable
    }
  }

  private static func makeTranscriber(for locale: Locale) -> SpeechTranscriber {
    let preset = SpeechTranscriber.Preset.timeIndexedTranscriptionWithAlternatives
    return SpeechTranscriber(
      locale: locale,
      transcriptionOptions: preset.transcriptionOptions,
      reportingOptions: preset.reportingOptions.subtracting([.alternativeTranscriptions]),
      attributeOptions: preset.attributeOptions
    )
  }

  static func prepare(_ identifier: String) async throws -> String {
    try requireAvailable()
    guard
      let locale = await SpeechTranscriber.supportedLocale(
        equivalentTo: Locale(identifier: identifier))
    else {
      throw Failure.unsupportedLocale(identifier)
    }
    let transcriber = makeTranscriber(for: locale)
    switch await AssetInventory.status(forModules: [transcriber]) {
    case .installed:
      break
    case .supported, .downloading:
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
      }
    case .unsupported:
      throw Failure.unsupportedLocale(identifier)
    @unknown default:
      throw Failure.unknownAssetStatus
    }
    return locale.identifier(.bcp47)
  }

  struct Timing: Encodable {
    let from: Int
    let to: Int
    let start: Double
    let end: Double
  }

  struct Transcript: Encodable {
    var value = ""
    var timings: [Timing]? = nil

    mutating func append(_ attributed: AttributedString) {
      let original = String(attributed.characters)
      let text = original.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else { return }
      if !value.isEmpty { value += " " }
      let base = value.utf16.count
      value += text
      guard timings != nil, let content = original.range(of: text) else { return }
      let leading = original[..<content.lowerBound].utf16.count
      let limit = leading + text.utf16.count
      var offset = 0
      for run in attributed.runs {
        let from = max(offset, leading)
        offset += String(attributed[run.range].characters).utf16.count
        let to = min(offset, limit)
        guard from < to, let range = run.audioTimeRange,
              range.start.seconds.isFinite, range.end.seconds.isFinite,
              range.start.seconds >= 0, range.end.seconds > range.start.seconds else { continue }
        timings?.append(Timing(from: base + from - leading, to: base + to - leading,
                               start: range.start.seconds, end: range.end.seconds))
      }
    }
  }

  static func transcribe(_ identifier: String, file: URL) async throws -> Transcript {
    try requireAvailable()
    guard file.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
    let audioFile = try AVAudioFile(forReading: file)
    let transcriber = makeTranscriber(for: Locale(identifier: identifier))
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let collector = Task {
      var transcript = Transcript()
      if Locale(identifier: identifier).language.languageCode?.identifier == "ja" {
        transcript.timings = []
      }
      for try await result in transcriber.results where result.isFinal {
        transcript.append(result.text)
      }
      return transcript
    }
    do {
      if let lastSampleTime = try await analyzer.analyzeSequence(from: audioFile) {
        try await analyzer.finalizeAndFinish(through: lastSampleTime)
      } else {
        await analyzer.cancelAndFinishNow()
      }
      return try await collector.value
    } catch {
      collector.cancel()
      await analyzer.cancelAndFinishNow()
      _ = try? await collector.value
      throw error
    }
  }

}
