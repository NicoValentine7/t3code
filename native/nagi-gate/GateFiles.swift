import Foundation

struct GateFiles {
    let directory: URL
    let legacy: URL
    let legacyFallback: URL

    init(home: URL = FileManager.default.homeDirectoryForCurrentUser,
         environment: [String: String] = ProcessInfo.processInfo.environment) {
        directory = environment["NAGI_GATE_DIR"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? home.appendingPathComponent(".t3/userdata")
        legacy = home.appendingPathComponent("Library/Application Support/Nagi")
        legacyFallback = home.appendingPathComponent("Library/Application Support/MadoTab")
    }

    func read<T: Decodable>(_ name: String, from root: URL? = nil, iso: Bool = true) throws -> T? {
        let decoder = JSONDecoder()
        if iso { decoder.dateDecodingStrategy = .iso8601 }
        do {
            let data = try Data(contentsOf: (root ?? directory).appendingPathComponent(name))
            return try decoder.decode(T.self, from: data)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
    }

    func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }

    func write<T: Encodable>(_ value: T, as name: String, to root: URL? = nil) throws {
        let root = root ?? directory
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let file = root.appendingPathComponent(name)
        try encode(value).write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    func inputs() throws -> GateInputs {
        struct SavedPhase: Decodable {
            let resting: Bool
            let endsAt: Date
        }
        struct SavedSnooze: Decodable { let endsAt: Date }
        struct LegacySettings: Decodable {
            let enabled: Bool?
            let useCalendar: Bool?
        }
        let root = FileManager.default.fileExists(atPath: legacy.path) ? legacy : legacyFallback
        let settings: LegacySettings? = try read("nagi.json", from: root)
        let phase: SavedPhase? = try read("nagi-phase.json", from: root)
        let snooze: SavedSnooze? = try read("nagi-snooze.json", from: root, iso: false)
        let legacyEnd = settings?.enabled == false ? nil :
            [phase?.resting == true ? phase?.endsAt : nil, snooze?.endsAt].compactMap { $0 }.max()
        return GateInputs(
            manual: try read("nagi-gate-override.json"),
            legacyRestUntil: legacyEnd,
            night: try read("nagi-gate-night.json")
        )
    }

    func changes() throws -> [ChangeSummary] {
        let root = directory.appendingPathComponent("nagi-gate-changes")
        do {
            return try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey])
                .filter { $0.pathExtension == "json" }
                .sorted { $0.lastPathComponent > $1.lastPathComponent }
                .prefix(32)
                .compactMap { try read($0.lastPathComponent, from: root) }
        } catch CocoaError.fileReadNoSuchFile {
            return []
        }
    }
}
