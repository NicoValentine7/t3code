import Foundation

let formatter = ISO8601DateFormatter()
let start = formatter.date(from: "2026-12-06T12:00:00Z")!
let meeting = Meeting(title: "会議のテスト", startsAt: start, endsAt: start.addingTimeInterval(1800))
let change = ChangeSummary(what: "保存方法", why: "原文を保護", impact: "音声投函", recordedAt: start.addingTimeInterval(-86400))
let before = start.addingTimeInterval(-20 * 60)
var inputs = GateInputs(meetings: [meeting], changes: [change])
precondition(inputs.state(at: before.addingTimeInterval(-1)).mode == .active)
let briefing = inputs.state(at: before)
precondition(briefing.mode == .briefing && briefing.meeting == meeting && briefing.changes == [change])
precondition(inputs.state(at: start).mode == .active)
inputs.legacyRestUntil = before.addingTimeInterval(60)
precondition(inputs.state(at: before).mode == .writeOnly)
precondition(inputs.state(at: before.addingTimeInterval(60)).mode == .briefing)
inputs.manual = GateOverride(mode: .active, until: nil)
precondition(inputs.state(at: before).mode == .active)
inputs.manual = nil
inputs.legacyRestUntil = nil
inputs.night = Night(start: "23:00", end: "06:30")!
var calendar = Calendar(identifier: .gregorian)
calendar.timeZone = TimeZone(secondsFromGMT: 9 * 3600)!
let midnight = formatter.date(from: "2026-12-06T15:00:00Z")!
let overnight = inputs.state(at: midnight, calendar: calendar)
precondition(overnight.mode == .writeOnly && overnight.source == "night")
precondition(overnight.until == formatter.date(from: "2026-12-06T21:30:00Z"))
precondition(inputs.state(at: overnight.until!, calendar: calendar).mode == .active)
print("PASS: 20-minute briefing, meeting start, legacy rest, active override, and midnight rollover")

let root = FileManager.default.temporaryDirectory.appendingPathComponent("nagi-gate-tests-" + UUID().uuidString)
try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
defer { try? FileManager.default.removeItem(at: root) }
let directory = root.appendingPathComponent("userdata")
let inbox = directory.appendingPathComponent("nagi-gate-inbox")
try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
let id = "643E7157-FC14-4AE8-B549-0B9A6A695AF2"
let pending = inbox.appendingPathComponent(id + ".txt")
try Data("fixture only".utf8).write(to: pending)
let cli = root.appendingPathComponent("t3-mock")
func mockCLI(_ code: String) throws {
    try ("#!/bin/sh\n" + code).write(to: cli, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: cli.path)
}
let worker = VoiceInbox(directory: directory, cli: cli)
try mockCLI("exit 1")
precondition(!worker.deliverPending())
precondition(FileManager.default.fileExists(atPath: pending.path))
try mockCLI("""
    [ "$7" = "\(id)" ] && [ "$8 $9 ${10} ${12} ${13}" = '--provider antigravity --model --option thought_level=low' ] || exit 2
    text=$(cat)
    [ "$(printf '%s' "$text" | tail -n1)" = 'fixture only' ] || exit 2
    printf '%s' "$text" | grep -Fq '以下が本人の発話です。' || exit 2
    case "${11}" in
      gemini-4-carbon) touch "\(root.path)/carbon-attempted"; exit 1 ;;
      claude-opus-5-5) [ -f "\(root.path)/carbon-attempted" ] || exit 2 ;;
      *) exit 2 ;;
    esac
    printf '%s' '{"threadId":"fake-thread","runId":"fake-run"}'
    """)
precondition(worker.deliverPending())
precondition(!FileManager.default.fileExists(atPath: pending.path))
print("PASS: failed send keeps the original and Carbon falls back to Opus with the same ID")

let ownBundleIdentifier = "com.fukuda.nagi-mode"
for identifier in [
    "com.apple.systempreferences", "com.apple.Preferences", "com.apple.SecurityAgent",
    "com.apple.CoreServicesUIAgent", "com.apple.coreservices.uiagent", "com.apple.tcc.AuthorizationPromptService",
    "com.apple.UserNotificationCenter", "com.apple.systemevents",
    "com.fukuda.nagi-t3", "com.fukuda.nagi-t3.stable", "com.fukuda.voicebar",
    "com.apple.finder", ownBundleIdentifier,
] {
    precondition(GateAgent.isExemptFromHiding(identifier, ownBundleIdentifier: ownBundleIdentifier), identifier)
}
precondition(!GateAgent.isExemptFromHiding("com.apple.Safari", ownBundleIdentifier: ownBundleIdentifier))
precondition(!GateAgent.isExemptFromHiding(nil, ownBundleIdentifier: ownBundleIdentifier))
precondition(GateAgent.isExemptFromHiding(nil, ownBundleIdentifier: nil))
print("PASS: system permission UI and Nagi recovery apps are exempt from hiding")
