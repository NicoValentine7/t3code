import Foundation

enum GateMode: String, Codable {
    case active, writeOnly = "write_only", briefing
}

struct Meeting: Codable, Equatable {
    let title: String
    let startsAt: Date
    let endsAt: Date
}

struct ChangeSummary: Codable, Equatable {
    let what: String
    let why: String
    let impact: String
    let recordedAt: Date
}

struct GateState: Codable, Equatable {
    var version = 1
    var mode: GateMode = .active
    var source = "default"
    var until: Date?
    var meeting: Meeting?
    var changes: [ChangeSummary] = []
    var calendarAccess = "unavailable"
}

struct GateOverride: Codable {
    let mode: GateMode
    let until: Date?
}

struct Night: Codable {
    let startMinute: Int
    let endMinute: Int

    init?(start: String, end: String) {
        func minute(_ time: String) -> Int? {
            let parts = time.split(separator: ":", omittingEmptySubsequences: false)
            guard parts.count == 2, let hours = Int(parts[0]), let minutes = Int(parts[1]),
                  (0..<24).contains(hours), (0..<60).contains(minutes) else { return nil }
            return hours * 60 + minutes
        }
        guard let startMinute = minute(start), let endMinute = minute(end), startMinute != endMinute else { return nil }
        self.startMinute = startMinute
        self.endMinute = endMinute
    }

    func deadline(at now: Date, calendar: Calendar) -> Date? {
        let time = calendar.dateComponents([.hour, .minute], from: now)
        let minute = (time.hour ?? 0) * 60 + (time.minute ?? 0)
        let inside = startMinute < endMinute
            ? startMinute <= minute && minute < endMinute
            : startMinute <= minute || minute < endMinute
        guard inside else { return nil }
        return calendar.nextDate(after: now, matching: DateComponents(hour: endMinute / 60, minute: endMinute % 60),
                                 matchingPolicy: .nextTime)
    }
}

struct GateInputs {
    var manual: GateOverride?
    var legacyRestUntil: Date?
    var night: Night?
    var meetings: [Meeting] = []
    var changes: [ChangeSummary] = []
    var calendarAccess = "unavailable"

    func state(at now: Date, calendar: Calendar = .current) -> GateState {
        let busy = meetings.contains { $0.startsAt <= now && now < $0.endsAt }
        let next = busy ? nil : meetings
            .filter { now < $0.startsAt && $0.startsAt.timeIntervalSince(now) <= 20 * 60 }
            .min { $0.startsAt < $1.startsAt }
        let recent = changes.filter { $0.recordedAt <= now && now.timeIntervalSince($0.recordedAt) <= 7 * 86_400 }
            .sorted { $0.recordedAt > $1.recordedAt }
        var result = GateState(calendarAccess: calendarAccess)
        if let manual, manual.until.map({ now < $0 }) ?? true {
            result.mode = manual.mode
            result.until = manual.until
            result.source = "manual"
        } else if let until = legacyRestUntil, now < until {
            result.mode = .writeOnly
            result.until = until
            result.source = "legacy_rest"
        } else if let until = night?.deadline(at: now, calendar: calendar) {
            result.mode = .writeOnly
            result.until = until
            result.source = "night"
        } else if let next {
            result.mode = .briefing
            result.until = next.startsAt
            result.source = "calendar"
        }
        if result.mode == .briefing {
            result.meeting = next
            result.changes = Array(recent.prefix(8))
        }
        return result
    }
}
