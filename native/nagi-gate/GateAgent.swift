import AppKit
import EventKit
import OSLog

@MainActor
final class GateAgent: NSObject {
    private let files: GateFiles
    private let events = EKEventStore()
    private let logger = Logger(subsystem: "com.fukuda.nagi-mode", category: "schedule")
    private var lastRead = Date.distantPast
    private var meetings: [Meeting] = []
    private var published: GateState?
    private var hidden: [pid_t: NSRunningApplication] = [:]
    private var readError = false
    private var requestedCalendarAccess = false
    private var calendarEnabled = false
    private var nextDelivery = Date.distantPast
    private var delivering = false

    init(files: GateFiles) {
        self.files = files
    }

    func start() {
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(appActivated(_:)), name: NSWorkspace.didActivateApplicationNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(calendarChanged), name: .EKEventStoreChanged, object: events
        )
        let timer = Timer(timeInterval: 1, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        refresh()
    }

    @objc private func calendarChanged() {
        DispatchQueue.main.async { [weak self] in
            self?.lastRead = .distantPast
            self?.refresh()
        }
    }

    @objc private func refresh() {
        let now = Date()
        do {
            var inputs = try files.inputs()
            let enabled: Bool = try files.read("nagi-gate-calendar.json") ?? false
            if calendarEnabled != enabled {
                calendarEnabled = enabled
                lastRead = .distantPast
            }
            inputs.calendarAccess = readCalendar(at: now)
            inputs.meetings = meetings
            if inputs.state(at: now).mode == .briefing {
                do { inputs.changes = try files.changes() }
                catch { logger.error("Change summaries unavailable; retry scheduled") }
            }
            let next = inputs.state(at: now)
            if next != published {
                let wasResting = published?.mode == .writeOnly
                try files.write(next, as: "nagi-gate-state.json")
                published = next
                if wasResting && next.mode != .writeOnly { restore() }
            }
            if next.mode == .writeOnly {
                NSWorkspace.shared.runningApplications.forEach(hide)
            }
            if !delivering && now >= nextDelivery {
                delivering = true
                let inbox = VoiceInbox(directory: files.directory)
                Task {
                    let delivered = await Task.detached(priority: .utility) { inbox.deliverPending() }.value
                    self.nextDelivery = Date().addingTimeInterval(delivered ? 1 : 30)
                    self.delivering = false
                }
            }
            readError = false
        } catch {
            if !readError {
                logger.error("Gate refresh failed; retry scheduled")
                readError = true
            }
            if let state = published, let until = state.until, now >= until {
                restore()
            }
        }
    }

    private func readCalendar(at now: Date) -> String {
        guard calendarEnabled else {
            meetings = []
            return "disabled"
        }
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess:
            if now < lastRead || now.timeIntervalSince(lastRead) >= 30 {
                let window = events.predicateForEvents(withStart: now.addingTimeInterval(-1),
                    end: now.addingTimeInterval(3_600), calendars: nil)
                meetings = events.events(matching: window).compactMap { event in
                    guard !event.isAllDay, event.status != .canceled, event.availability != .free,
                          event.attendees?.first(where: { $0.isCurrentUser })?.participantStatus != .declined,
                          let start = event.startDate, let end = event.endDate, start < end else { return nil }
                    return Meeting(title: String((event.title ?? "予定").prefix(160)), startsAt: start, endsAt: end)
                }
                lastRead = now
            }
            return "granted"
        case .notDetermined:
            meetings = []
            if !requestedCalendarAccess {
                requestedCalendarAccess = true
                events.requestFullAccessToEvents { [logger] _, error in
                    if error != nil { logger.error("Calendar authorization request failed") }
                }
            }
            return "pending"
        default:
            meetings = []
            return "denied"
        }
    }

    @objc private func appActivated(_ note: Notification) {
        guard published?.mode == .writeOnly,
              let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
        hide(app)
    }

    nonisolated private static let hideExemptBundleIdentifiers: Set<String> = [
        "com.fukuda.voicebar",
        "com.fukuda.nagi-t3", // Also used by Nagi T3 (Stable) on macOS.
        "com.fukuda.nagi-t3.stable",
        "com.apple.finder",
        "com.apple.systempreferences",
        "com.apple.Preferences",
        "com.apple.SecurityAgent",
        "com.apple.CoreServicesUIAgent",
        "com.apple.coreservices.uiagent",
        "com.apple.tcc.AuthorizationPromptService",
        "com.apple.UserNotificationCenter",
        "com.apple.systemevents",
    ]

    nonisolated static func isExemptFromHiding(_ bundleIdentifier: String?, ownBundleIdentifier: String?) -> Bool {
        if bundleIdentifier == ownBundleIdentifier { return true }
        guard let bundleIdentifier else { return false }
        return hideExemptBundleIdentifiers.contains(bundleIdentifier)
    }

    private func hide(_ app: NSRunningApplication) {
        guard app.activationPolicy == .regular, !app.isHidden, !app.isTerminated,
              !Self.isExemptFromHiding(app.bundleIdentifier, ownBundleIdentifier: Bundle.main.bundleIdentifier)
        else { return }
        if app.hide() { hidden[app.processIdentifier] = app }
    }

    func restore() {
        for app in hidden.values where !app.isTerminated { app.unhide() }
        hidden.removeAll()
    }
}
