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

    func deliverPending() {
        let inbox = directory.appendingPathComponent("nagi-gate-inbox")
        let entries: [URL]
        do {
            entries = try FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)
        } catch CocoaError.fileReadNoSuchFile {
            return
        } catch {
            logger.error("Voice inbox listing failed; retry scheduled")
            return
        }
        for file in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            guard file.pathExtension == "txt",
                  let id = UUID(uuidString: file.deletingPathExtension().lastPathComponent) else { continue }
            do {
                try deliver(file, id: id)
                try FileManager.default.removeItem(at: file)
            } catch {
                logger.error("Voice inbox delivery failed; retained for retry with the same request ID")
                break
            }
        }
    }

    private func deliver(_ input: URL, id: UUID) throws {
        let base = directory.deletingLastPathComponent()
        let project = base.appendingPathComponent("scratch", isDirectory: true)
        let start = ["thread", "start", "--base-dir", base.path, "--json", "--client-request-id",
                     id.uuidString, project.path, "-"]
        var result = try run(start, input: input)
        if result.status != 0, result.diagnostic.contains("No T3 Code project matches") {
            try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            _ = try run(["project", "add", "--base-dir", base.path, "--title", "No project", project.path])
            result = try run(start, input: input)
        }
        guard result.status == 0, let receipt = try? JSONDecoder().decode(Receipt.self, from: result.data),
              !receipt.threadId.isEmpty, !receipt.runId.isEmpty else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private func run(_ arguments: [String], input: URL? = nil) throws -> Output {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let process = Process()
        let pipe = Pipe()
        let errors = Pipe()
        let inputFile = try input.map { try FileHandle(forReadingFrom: $0) }
        defer { try? inputFile?.close() }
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
        process.standardInput = inputFile ?? FileHandle.nullDevice
        process.standardOutput = pipe
        process.standardError = errors
        try process.run()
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
