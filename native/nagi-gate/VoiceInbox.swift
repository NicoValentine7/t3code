import Foundation
import OSLog
import os

struct VoiceInbox: Sendable {
    private struct Receipt: Decodable {
        let threadId: String
        let runId: String
    }

    private struct Output {
        let status: Int32
        let data: Data
        let diagnostic: String
    }

    let directory: URL
    let cli: URL?

    init(directory: URL, cli: URL? = nil) {
        self.directory = directory
        self.cli = cli
    }
    private let logger = Logger(subsystem: "com.fukuda.nagi-mode", category: "voice-inbox")

    func deliverPending() -> Bool {
        let inbox = directory.appendingPathComponent("nagi-gate-inbox")
        let entries: [URL]
        do {
            entries = try FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)
        } catch CocoaError.fileReadNoSuchFile {
            return true
        } catch {
            logger.error("Voice inbox listing failed; retry scheduled")
            return false
        }
        var complete = true
        for file in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            guard file.pathExtension == "txt",
                  let id = UUID(uuidString: file.deletingPathExtension().lastPathComponent) else { continue }
            do {
                try deliver(file, id: id)
                try FileManager.default.removeItem(at: file)
            } catch {
                logger.error("Voice inbox delivery failed; retained for retry with the same request ID")
                complete = false
            }
        }
        return complete
    }

    private func deliver(_ input: URL, id: UUID) throws {
        let base = directory.deletingLastPathComponent()
        let project = base.appendingPathComponent("scratch", isDirectory: true)
        let instruction = """
        Nagi の休息中の音声依頼です。本人が休息の解除を依頼している場合は、ローカルで `~/.local/bin/nagi-mode active` を実行してください。
        以下が本人の発話です。

        """
        let input = Data(instruction.utf8) + Data("\n".utf8) + (try Data(contentsOf: input))
        func start(_ model: String) throws -> Output {
            try run(["thread", "start", "--base-dir", base.path, "--json", "--client-request-id",
                     id.uuidString, "--provider", "antigravity", "--model", model,
                     "--option", "thought_level=low", project.path, "-"], input: input)
        }
        var result = try start("gemini-4-carbon")
        if result.status != 0, result.diagnostic.contains("No T3 Code project matches") {
            try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            _ = try run(["project", "add", "--base-dir", base.path, "--title", "No project", project.path])
            result = try start("gemini-4-carbon")
        }
        if result.status != 0 {
            result = try start("claude-opus-5-5")
        }
        guard result.status == 0, let receipt = try? JSONDecoder().decode(Receipt.self, from: result.data),
              !receipt.threadId.isEmpty, !receipt.runId.isEmpty else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private func run(_ arguments: [String], input: Data? = nil) throws -> Output {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let process = Process()
        let pipe = Pipe()
        let errors = Pipe()
        let stdin = Pipe()
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = "\(home.path)/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        if let cli {
            process.executableURL = cli
            process.arguments = arguments
        } else {
            let bundle = ["Nagi T3.app", "Nagi T3 (Stable).app"].lazy
                .compactMap { Bundle(url: home.appendingPathComponent("Applications/" + $0)) }
                .first { $0.executableURL != nil }
            guard let bundle, let executable = bundle.executableURL, let resources = bundle.resourceURL else {
                throw CocoaError(.fileNoSuchFile)
            }
            environment["ELECTRON_RUN_AS_NODE"] = "1"
            process.executableURL = executable
            process.arguments = [resources.appendingPathComponent("app.asar/apps/server/dist/bin.mjs").path] + arguments
        }
        process.environment = environment
        process.standardInput = input == nil ? FileHandle.nullDevice : stdin
        process.standardOutput = pipe
        process.standardError = errors
        try process.run()
        if let input {
            DispatchQueue.global().async {
                defer { try? stdin.fileHandleForWriting.close() }
                try? stdin.fileHandleForWriting.write(contentsOf: input)
            }
        }
        let diagnostics = DispatchGroup()
        let collected = OSAllocatedUnfairLock(initialState: Data())
        diagnostics.enter()
        DispatchQueue.global().async {
            let data = errors.fileHandleForReading.readDataToEndOfFile()
            collected.withLock { $0 = data }
            diagnostics.leave()
        }
        let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 45, execute: timeout)
        defer { timeout.cancel() }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        diagnostics.wait()
        let diagnostic = collected.withLock { String(decoding: $0, as: UTF8.self) }
        return Output(status: process.terminationStatus, data: data,
                      diagnostic: diagnostic + String(decoding: data, as: UTF8.self))
    }
}
