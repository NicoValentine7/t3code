import AppKit
import Darwin

struct Usage: Error {}

func runCommand(_ args: [String], files: GateFiles, now: Date = Date()) throws {
    let command = args.first ?? "status"
    let overrideName = "nagi-gate-override.json"
    switch command {
    case "rest", "briefing":
        guard args.count <= 2 else { throw Usage() }
        let minutes = args.count == 2 ? Int(args[1]) : (command == "rest" ? 30 : 20)
        guard let minutes, (1...1440).contains(minutes) else { throw Usage() }
        let manual = GateOverride(mode: command == "rest" ? .writeOnly : .briefing,
                                  until: now.addingTimeInterval(Double(minutes) * 60))
        try files.write(manual, as: overrideName)
    case "active", "auto":
        guard args.count == 1 else { throw Usage() }
        let published: GateState? = try files.read("nagi-gate-state.json")
        let previous = try files.inputs().state(at: now)
        let deadline = previous.mode == .writeOnly ? previous.until :
            (published?.mode == .writeOnly ? published?.until : nil)
        let relief = deadline.flatMap { now < $0 ? $0 : nil }
        let manual = GateOverride(mode: .active, until: command == "active" ? relief : now)
        if command == "auto" { try files.write(true, as: "nagi-gate-calendar.json") }
        try files.write(manual, as: overrideName)
    case "night":
        guard args.count == 3, let night = Night(start: args[1], end: args[2]) else { throw Usage() }
        try files.write(night, as: "nagi-gate-night.json")
        let previous = try files.inputs().manual
        if previous?.mode == .active, previous?.until == nil {
            try files.write(GateOverride(mode: .active, until: now), as: overrideName)
        }
    case "record":
        guard args.count == 1, let entry = try? JSONDecoder().decode(
            DraftChange.self, from: FileHandle.standardInput.readDataToEndOfFile()
        ), entry.valid else { throw Usage() }
        let key = ISO8601DateFormatter().string(from: now) + "-" + UUID().uuidString + ".json"
        let item = ChangeSummary(what: entry.what, why: entry.why, impact: entry.impact, recordedAt: now)
        try files.write(item, as: key, to: files.directory.appendingPathComponent("nagi-gate-changes"))
        return
    case "status":
        guard args.count <= 1 else { throw Usage() }
    default:
        throw Usage()
    }
    var current = try files.inputs()
    let published: GateState? = try files.read("nagi-gate-state.json")
    var result = current.state(at: now)
    if let published {
        result.calendarAccess = published.calendarAccess
        if result.mode == .active, result.source == "default", published.source == "calendar",
           let until = published.until, now < until {
            result = published
        }
        if result.mode == .briefing {
            result.meeting = published.meeting
        }
    }
    if result.mode == .briefing {
        current.changes = try files.changes()
        result.changes = GateInputs(manual: GateOverride(mode: .briefing, until: nil),
                                    changes: current.changes).state(at: now).changes
    }
    print(String(decoding: try files.encode(result), as: UTF8.self))
}

private struct DraftChange: Decodable {
    let what: String
    let why: String
    let impact: String

    var valid: Bool {
        [what, why, impact].allSatisfy { $0.count <= 750 && !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

MainActor.assumeIsolated {
    let files = GateFiles()
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--agent"] {
        let agent = GateAgent(files: files)
        signal(SIGTERM, SIG_IGN)
        let stop = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        stop.setEventHandler {
            MainActor.assumeIsolated { agent.restore() }
            exit(0)
        }
        stop.resume()
        agent.start()
        withExtendedLifetime((agent, stop)) { RunLoop.main.run() }
    } else {
        do {
            try runCommand(args, files: files)
        } catch is Usage {
            fputs("使い方: nagi-mode rest [minutes] | briefing [minutes] | active | status | auto | night HH:MM HH:MM | record < change.json\n", stderr)
            exit(2)
        } catch {
            fputs("nagi-mode: 状態ファイルを読み書きできませんでした\n", stderr)
            exit(1)
        }
    }
}
