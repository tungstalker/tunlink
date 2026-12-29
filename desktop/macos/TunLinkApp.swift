import Cocoa
import Darwin
import Foundation
import WebKit

private let defaultPort: UInt16 = 48788
private let windowTitle = "TunLink — Multi-PC & AI Swarm Portal"

struct LocalFetchPayload: Codable {
    let ok: Bool
    let status: Int
    let contentType: String
    let bodyText: String
    let transportError: String?
    let error: String?
}

struct BootStatePayload: Codable {
    let serverMode: String
    let localHealthy: Bool
    let localUrl: String
    let initialPath: String
    let directUrl: String?
    let appDir: String?
    let activeBaseUrl: String
    let pickerRequested: Bool
    let recommendedHubUrl: String?
    let recommendedHubName: String?
    let recommendedHubRoute: String?
    let autoHubs: [[String: String]]
    let error: String?
}

func macosDesktopLogUrl() -> URL {
    let fm = FileManager.default
    let logDir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/TunLink")
    try? fm.createDirectory(at: logDir, withIntermediateDirectories: true)
    return logDir.appendingPathComponent("desktop.log")
}

func desktopLog(_ message: String) {
    let url = macosDesktopLogUrl()
    let line = "[\(ISO8601DateFormatter().string(from: Date()))] \(message)\n"
    guard let data = line.data(using: .utf8) else { return }
    if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    if let fh = try? FileHandle(forWritingTo: url) {
        fh.seekToEndOfFile()
        fh.write(data)
        try? fh.close()
    }
}

private var desktopLogConfigured = false
func setupDesktopFileLogging() {
    if desktopLogConfigured { return }
    desktopLogConfigured = true
    let logPath = macosDesktopLogUrl().path
    let fd = open(logPath, O_WRONLY | O_CREAT | O_APPEND, 0o644)
    if fd >= 0 {
        dup2(fd, STDERR_FILENO)
        close(fd)
    }
    NSSetUncaughtExceptionHandler { exc in
        let stack = exc.callStackSymbols.joined(separator: "\n")
        desktopLog("UNCAUGHT NSException: \(exc.name.rawValue) — \(exc.reason ?? "")\n\(stack)")
    }
    desktopLog("TunLink.app started v\(appVersion()) pid=\(getpid())")
}

func encodeJsonStringLiteral(_ value: String) -> String {
    if let data = try? JSONEncoder().encode(value),
       let encoded = String(data: data, encoding: .utf8) {
        return encoded
    }
    let escaped = value
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
        .replacingOccurrences(of: "\n", with: "\\n")
        .replacingOccurrences(of: "\r", with: "\\r")
        .replacingOccurrences(of: "\t", with: "\\t")
    return "\"\(escaped)\""
}

func safeJsonEncodeDict(_ obj: [String: Any]) -> String? {
    guard JSONSerialization.isValidJSONObject(obj) else {
        desktopLog("WARN: safeJsonEncodeDict rejected invalid JSON object")
        return nil
    }
    do {
        let data = try JSONSerialization.data(withJSONObject: obj, options: [])
        return String(data: data, encoding: .utf8)
    } catch {
        desktopLog("WARN: safeJsonEncodeDict error: \(error.localizedDescription)")
        return nil
    }
}

func encodeLocalFetchPayload(_ payload: LocalFetchPayload) -> String {
    if let data = try? JSONEncoder().encode(payload),
       let str = String(data: data, encoding: .utf8) {
        return str
    }
    return "{\"ok\":false,\"status\":0,\"contentType\":\"application/json\",\"bodyText\":\"\",\"transportError\":\"JSON encode failed\",\"error\":\"JSON encode failed\"}"
}

func isLaunchAgentInstalled() -> Bool {
    let fm = FileManager.default
    let plist = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/com.tunlink.server.plist")
    return fm.fileExists(atPath: plist.path)
}

func kickstartLaunchAgentCore() {
    let uid = getuid()
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    proc.arguments = ["kickstart", "gui/\(uid)/com.tunlink.server"]
    try? proc.run()
}

private func appVersion() -> String {
    if let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String, !v.isEmpty {
        return v
    }
    return "5.18.48"
}

private let desktopBridgeTemplate = """
(function() {
  if (!window.ipc) {
    window.ipc = {
      postMessage(msg) {
        try {
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc) {
            window.webkit.messageHandlers.ipc.postMessage(typeof msg === 'string' ? msg : JSON.stringify(msg));
            return true;
          }
        } catch {}
        return false;
      }
    };
  }
  if (window.location.hostname === 'tunlink.localhost' || window.location.protocol === 'tunlink:') return;
  const post = (payload) => {
    try {
      if (window.ipc && typeof window.ipc.postMessage === 'function') {
        window.ipc.postMessage(JSON.stringify(payload));
        return true;
      }
    } catch {}
    return false;
  };
  window.__TUNLINK_DESKTOP__ = {
    isDesktop: true,
    platform: "macos",
    version: "__APP_VERSION__",
    localAgent: __LOCAL_AGENT_JSON__,
    localFetch(apiPath, opts) {
      return new Promise((resolve, reject) => {
        const reqId = 'lf-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const pending = (window.__tunlinkLocalFetchPending = window.__tunlinkLocalFetchPending || {});
        const o = opts && typeof opts === 'object' ? opts : {};
        const timer = setTimeout(() => {
          delete pending[reqId];
          reject(new Error('localFetch timeout'));
        }, Number(o.timeoutMs) || 15000);
        pending[reqId] = (payload) => {
          clearTimeout(timer);
          if (!payload || payload.transportError) {
            reject(new Error(payload?.transportError || 'localFetch failed'));
            return;
          }
          resolve(payload);
        };
        if (!post({
          cmd: 'local_api_fetch',
          reqId,
          path: String(apiPath || '/'),
          method: String(o.method || 'GET').toUpperCase(),
          headers: (o.headers && typeof o.headers === 'object') ? o.headers : {},
          body: typeof o.body === 'string' ? o.body : (o.body ? JSON.stringify(o.body) : '')
        })) {
          clearTimeout(timer);
          delete pending[reqId];
          reject(new Error('localFetch IPC unavailable'));
        }
      });
    },
    launchRdp(host, port) { return post({ cmd: 'launch_rdp', host: String(host || ''), port: Number(port) || 3389 }); },
    openLocalFolder(path) { return post({ cmd: 'open_local_folder', path: String(path || '') }); },
    openTerminal(cwd) { return post({ cmd: 'open_terminal', cwd: String(cwd || '') }); },
    downloadFile(url, fileName) { return post({ cmd: 'download_file', url: String(url || ''), path: String(fileName || '') }); },
    checkUpdateNow() { return post({ cmd: 'check_update_now' }); },
    toggleAlwaysOnTop() { return post({ cmd: 'toggle_always_on_top' }); },
    openHubPicker() { return post({ cmd: 'open_hub_picker' }); },
    navigatePath(path) { return post({ cmd: 'navigate_path', path: String(path || '/') }); },
    openExternal(url) { return post({ cmd: 'open_external_url', url: String(url || '') }); }
  };
  window.__onDesktopLocalFetchResult = (reqId, payload) => {
    const pending = window.__tunlinkLocalFetchPending || {};
    const cb = pending[reqId];
    if (typeof cb === 'function') {
      delete pending[reqId];
      cb(payload);
    }
  };
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const rawHref = a.getAttribute('href') || '';
    if (!rawHref) return;
    try {
      const u = new URL(rawHref, window.location.origin);
      const p = u.pathname;
      const isPublicDownload = /^(\\/\\d+)?\\/download\\/.+/i.test(p) || /^(\\/\\d+)?\\/api\\/mobile\\/apk$/i.test(p) || /^(\\/\\d+)?\\/tunlink-agent\\.apk$/i.test(p);
      if (!isPublicDownload) return;
      e.preventDefault();
      e.stopPropagation();
      const fileName = a.getAttribute('download') || p.split('/').filter(Boolean).pop() || '';
      post({ cmd: 'download_file', url: u.href, path: fileName });
    } catch {}
  }, true);
  let initialVer = null;
  let initialBoot = null;
  const triggerSafeReload = (ver) => {
    if (window.TunLinkSafeReload && typeof window.TunLinkSafeReload.beginUpdateReload === 'function') {
      window.TunLinkSafeReload.beginUpdateReload({
        reason: 'desktop-health-watch',
        minDelayMs: 6000,
        targetVersion: ver || ''
      });
      return;
    }
    setTimeout(async () => {
      for (let i = 0; i < 15; i++) {
        try {
          const r = await fetch('/api/health', { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json().catch(() => null);
            if (j && j.status === 'ok' && j.updaterStatus !== 'restarting') {
              window.location.reload();
              return;
            }
          }
        } catch {}
        await new Promise((res) => setTimeout(res, 1200));
      }
      window.location.reload();
    }, 6000);
  };
  setInterval(async () => {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.version) {
        if (!initialVer) initialVer = data.version;
        if (!initialBoot && data.bootId) initialBoot = data.bootId;
        if (data.updaterStatus === 'restarting' || initialVer !== data.version || (initialBoot && data.bootId && initialBoot !== data.bootId)) {
          initialVer = data.version;
          if (data.bootId) initialBoot = data.bootId;
          triggerSafeReload(data.version);
        }
      }
    } catch {}
  }, 15000);
  const ensureDesktopFailsafeBar = () => {
    try {
      if (document.getElementById('tunlink-failsafe-topbar')) return;
      const host = document.body || document.documentElement;
      if (!host) return;
      const bar = document.createElement('nav');
      bar.id = 'tunlink-failsafe-topbar';
      bar.style.cssText = 'position:fixed;top:0;left:0;right:0;height:38px;z-index:2147483000;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;background:rgba(9,13,24,0.96);color:#f8fafc;border-bottom:1px solid rgba(56,189,248,0.28);font-family:-apple-system,system-ui,sans-serif;font-size:12px;';
      bar.innerHTML = '<div style="display:flex;align-items:center;gap:6px;"><button type="button" id="tl-fs-home-btn" style="height:26px;padding:0 10px;border-radius:7px;border:1px solid rgba(59,130,246,0.55);background:rgba(37,99,235,0.26);color:#bfdbfe;font-weight:700;cursor:pointer;">🏠 Quay về trang chủ</button><button type="button" id="tl-fs-update-btn" style="height:26px;padding:0 10px;border-radius:7px;border:1px solid rgba(16,185,129,0.52);background:rgba(16,185,129,0.24);color:#a7f3d0;font-weight:700;cursor:pointer;">🔄 Cập nhật</button></div><button type="button" id="tl-fs-reload-btn" style="height:26px;padding:0 8px;border-radius:7px;border:1px solid rgba(148,163,184,0.32);background:rgba(148,163,184,0.16);color:#e2e8f0;font-weight:700;cursor:pointer;">↻</button>';
      host.insertBefore(bar, host.firstChild);
      document.documentElement.style.setProperty('--tl-topbar-h', '38px');
      document.getElementById('tl-fs-home-btn')?.addEventListener('click', () => {
        if (!post({ cmd: 'navigate_path', path: '/' })) window.location.assign('/');
      });
      document.getElementById('tl-fs-update-btn')?.addEventListener('click', () => {
        post({ cmd: 'check_update_now' });
      });
      document.getElementById('tl-fs-reload-btn')?.addEventListener('click', () => window.location.reload());
    } catch {}
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(ensureDesktopFailsafeBar, 400));
  } else {
    setTimeout(ensureDesktopFailsafeBar, 400);
  }
})();
"""

struct CliOptions {
    var selfTest = false
    var minimized = false
    var waitRelaunch = false
    var appDir: URL?
    var joinHub: String?
    var directUrl: String?
}

func parseCliArgs() -> CliOptions {
    var opts = CliOptions()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        let a = args[i].trimmingCharacters(in: .whitespacesAndNewlines)
        if a == "--self-test" || a == "--version" || a == "-v" {
            opts.selfTest = true
        } else if a == "--minimized" || a == "--tray" {
            opts.minimized = true
        } else if a == "--wait-relaunch" {
            opts.waitRelaunch = true
        } else if a == "--app-dir", i + 1 < args.count {
            opts.appDir = URL(fileURLWithPath: args[i + 1].trimmingCharacters(in: .whitespacesAndNewlines))
            i += 1
        } else if a == "--join", i + 1 < args.count {
            opts.joinHub = args[i + 1].trimmingCharacters(in: .whitespacesAndNewlines)
            i += 1
        } else if a == "--url", i + 1 < args.count {
            opts.directUrl = args[i + 1].trimmingCharacters(in: .whitespacesAndNewlines)
            i += 1
        }
        i += 1
    }
    return opts
}

func isValidAppDir(_ url: URL) -> Bool {
    let launcher = url.appendingPathComponent("src").appendingPathComponent("launcher.mjs")
    return FileManager.default.isReadableFile(atPath: launcher.path)
}

func buildMacosPath(nodeExe: String?) -> String {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser
    var parts: [String] = []
    if let exe = nodeExe, !exe.isEmpty, exe.contains("/") {
        let dir = URL(fileURLWithPath: exe).deletingLastPathComponent().path
        if !dir.isEmpty { parts.append(dir) }
    }
    parts.append(contentsOf: [
        "/opt/homebrew/bin",
        "/opt/homebrew/opt/node@20/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/local/opt/node@20/bin",
        home.appendingPathComponent(".tunlink/node/bin").path,
        home.appendingPathComponent(".volta/bin").path,
        home.appendingPathComponent(".asdf/shims").path,
        home.appendingPathComponent(".fnm/current/bin").path
    ])
    let nvmDir = home.appendingPathComponent(".nvm/versions/node")
    if let items = try? fm.contentsOfDirectory(at: nvmDir, includingPropertiesForKeys: nil) {
        let sorted = items.map { $0.appendingPathComponent("bin").path }
            .filter { fm.fileExists(atPath: $0) }
            .sorted()
        if let latest = sorted.last { parts.append(latest) }
    }
    parts.append(contentsOf: ["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
    if let existing = ProcessInfo.processInfo.environment["PATH"], !existing.isEmpty {
        parts.append(contentsOf: existing.split(separator: ":").map(String.init))
    }
    var seen = Set<String>()
    return parts.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: ":")
}

func macosAppSupportDir() -> URL {
    FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library")
        .appendingPathComponent("Application Support")
        .appendingPathComponent("TunLink")
}

func writeMacosInstanceJson(appDir: URL) {
    let fm = FileManager.default
    let support = macosAppSupportDir()
    try? fm.createDirectory(at: support, withIntermediateDirectories: true)
    let instFile = support.appendingPathComponent("instance.json")
    if let data = try? JSONSerialization.data(withJSONObject: ["appDir": appDir.path], options: [.prettyPrinted]) {
        try? data.write(to: instFile, options: .atomic)
    }
}

func copyTreePreservingData(from srcDir: URL, to dstDir: URL) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: dstDir, withIntermediateDirectories: true)
    let skipNames: Set<String> = ["data", ".env", "node_modules", ".git"]
    let items = try fm.contentsOfDirectory(at: srcDir, includingPropertiesForKeys: [.isDirectoryKey], options: [])
    for item in items {
        let name = item.lastPathComponent
        if skipNames.contains(name) { continue }
        let target = dstDir.appendingPathComponent(name)
        var isDir: ObjCBool = false
        fm.fileExists(atPath: item.path, isDirectory: &isDir)
        if isDir.boolValue {
            try copyTreePreservingData(from: item, to: target)
        } else {
            if fm.fileExists(atPath: target.path) {
                try? fm.removeItem(at: target)
            }
            try fm.copyItem(at: item, to: target)
        }
    }
}

func bootstrapBundledAgentIfNeeded(bundledDir: URL) -> (URL, URL?) {
    let fm = FileManager.default
    let homeTarget = fm.homeDirectoryForCurrentUser.appendingPathComponent("TunLink")
    if isValidAppDir(homeTarget) {
        writeMacosInstanceJson(appDir: homeTarget)
        return (homeTarget, nil)
    }
    do {
        try copyTreePreservingData(from: bundledDir, to: homeTarget)
        if isValidAppDir(homeTarget) {
            writeMacosInstanceJson(appDir: homeTarget)
            return (homeTarget, nil)
        }
    } catch {}
    let fallbackDataDir = macosAppSupportDir().appendingPathComponent("data")
    try? fm.createDirectory(at: fallbackDataDir, withIntermediateDirectories: true)
    return (bundledDir, fallbackDataDir)
}

func resolveTunLinkDirAndDataOverride(cliAppDir: URL?) -> (URL?, URL?) {
    if let d = cliAppDir, isValidAppDir(d) {
        return (d, nil)
    }
    if let envDir = ProcessInfo.processInfo.environment["TUNLINK_DIR"] {
        let u = URL(fileURLWithPath: envDir)
        if isValidAppDir(u) { return (u, nil) }
    }
    let home = FileManager.default.homeDirectoryForCurrentUser
    let instFile = macosAppSupportDir().appendingPathComponent("instance.json")
    if let data = try? Data(contentsOf: instFile),
       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        if let appDirStr = json["appDir"] as? String {
            let u = URL(fileURLWithPath: appDirStr)
            if isValidAppDir(u) { return (u, nil) }
        }
        if let dataDirStr = json["canonicalDataDir"] as? String {
            let parent = URL(fileURLWithPath: dataDirStr).deletingLastPathComponent()
            if isValidAppDir(parent) { return (parent, nil) }
        }
    }
    var cur = URL(fileURLWithPath: Bundle.main.bundlePath).deletingLastPathComponent()
    for _ in 0..<5 {
        if isValidAppDir(cur) { return (cur, nil) }
        cur = cur.deletingLastPathComponent()
    }
    for candidate in [
        home.appendingPathComponent("TunLink"),
        home.appendingPathComponent("tunlink"),
        URL(fileURLWithPath: "/opt/tunlink"),
        URL(fileURLWithPath: "/usr/local/share/tunlink")
    ] {
        if isValidAppDir(candidate) { return (candidate, nil) }
    }
    if let resPath = Bundle.main.resourcePath {
        let bundled = URL(fileURLWithPath: resPath).appendingPathComponent("tunlink")
        if isValidAppDir(bundled) {
            return bootstrapBundledAgentIfNeeded(bundledDir: bundled)
        }
    }
    return (nil, nil)
}

func resolveNodeExe() -> String? {
    let fm = FileManager.default
    if let envNode = ProcessInfo.processInfo.environment["TUNLINK_NODE_BIN"], fm.isExecutableFile(atPath: envNode) {
        return envNode
    }
    for fixed in [
        "/opt/homebrew/bin/node",
        "/opt/homebrew/opt/node@20/bin/node",
        "/usr/local/bin/node",
        "/usr/local/opt/node@20/bin/node",
        "/usr/bin/node"
    ] {
        if fm.isExecutableFile(atPath: fixed) { return fixed }
    }
    let home = fm.homeDirectoryForCurrentUser
    for rel in [".tunlink/node/bin/node", ".volta/bin/node", ".asdf/shims/node", ".fnm/current/bin/node"] {
        let p = home.appendingPathComponent(rel).path
        if fm.isExecutableFile(atPath: p) { return p }
    }
    let nvmDir = home.appendingPathComponent(".nvm/versions/node")
    if let items = try? fm.contentsOfDirectory(at: nvmDir, includingPropertiesForKeys: nil) {
        let sorted = items.map { $0.appendingPathComponent("bin/node").path }
            .filter { fm.isExecutableFile(atPath: $0) }
            .sorted()
        if let latest = sorted.last { return latest }
    }
    if let pathEnv = ProcessInfo.processInfo.environment["PATH"] {
        for seg in pathEnv.split(separator: ":") {
            let p = "\(seg)/node"
            if fm.isExecutableFile(atPath: p) { return p }
        }
    }
    return nil
}

func readLocalAuthToken(appDir: URL? = nil) -> String {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser
    var candidates: [URL] = []
    if let dir = appDir {
        candidates.append(dir.appendingPathComponent("data/.host-local-token"))
    }
    candidates.append(home.appendingPathComponent("TunLink/data/.host-local-token"))
    candidates.append(home.appendingPathComponent("Library/Application Support/TunLink/data/.host-local-token"))
    for u in candidates {
        if let raw = try? String(contentsOf: u, encoding: .utf8) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.count >= 32 { return trimmed }
        }
    }
    return ""
}

func readPersistentNodeIdFallback(appDir: URL? = nil) -> String {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser
    let idFile = home.appendingPathComponent(".tunlink/node-id")
    if let raw = try? String(contentsOf: idFile, encoding: .utf8) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
    }
    var cfgCandidates: [URL] = []
    if let dir = appDir { cfgCandidates.append(dir.appendingPathComponent("data/tunlink.config.json")) }
    cfgCandidates.append(home.appendingPathComponent("TunLink/data/tunlink.config.json"))
    cfgCandidates.append(home.appendingPathComponent("Library/Application Support/TunLink/data/tunlink.config.json"))
    for u in cfgCandidates {
        if let data = try? Data(contentsOf: u),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let nid = obj["nodeId"] as? String {
            let clean = nid.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty { return clean }
        }
    }
    return ""
}

func probeLocalAgentJson(port: UInt16 = defaultPort, appDir: URL? = nil) -> String {
    let baseUrl = "http://127.0.0.1:\(port)"
    let localToken = readLocalAuthToken(appDir: appDir)
    guard let url = URL(string: "\(baseUrl)/api/health") else { return "null" }
    let sem = DispatchSemaphore(value: 0)
    var out = "null"
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.8)
    req.httpMethod = "GET"
    if !localToken.isEmpty { req.setValue(localToken, forHTTPHeaderField: "X-TunLink-Local-Token") }
    URLSession.shared.dataTask(with: req) { data, resp, _ in
        if let http = resp as? HTTPURLResponse,
           (200..<300).contains(http.statusCode),
           let data = data,
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           (obj["app"] as? String) == "TunLink",
           let nodeId = obj["nodeId"] as? String, !nodeId.isEmpty {
            var info: [String: Any] = [
                "app": "TunLink",
                "nodeId": nodeId,
                "localNodeId": nodeId,
                "nodeName": obj["nodeName"] as? String ?? nodeId,
                "machineId": obj["machineId"] as? String ?? "",
                "physicalHostId": obj["physicalHostId"] as? String ?? "",
                "platform": obj["platform"] as? String ?? "darwin",
                "version": obj["version"] as? String ?? appVersion(),
                "localBaseUrl": baseUrl,
                "localApiBase": baseUrl,
                "localPort": Int(port),
                "hasLocalAuthToken": !localToken.isEmpty
            ]
            if let aclUrl = URL(string: "\(baseUrl)/api/control-acl") {
                let aclSem = DispatchSemaphore(value: 0)
                var aclReq = URLRequest(url: aclUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.8)
                aclReq.httpMethod = "GET"
                if !localToken.isEmpty { aclReq.setValue(localToken, forHTTPHeaderField: "X-TunLink-Local-Token") }
                URLSession.shared.dataTask(with: aclReq) { aData, aResp, _ in
                    if let aHttp = aResp as? HTTPURLResponse, (200..<300).contains(aHttp.statusCode),
                       let aData = aData,
                       let aObj = try? JSONSerialization.jsonObject(with: aData) as? [String: Any] {
                        let pinVal = (aObj["controlPin"] as? String ?? aObj["pairPassword"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                        if (aObj["pinVisible"] as? Bool) == true, !pinVal.isEmpty {
                            info["ownPin"] = [
                                "nodeId": (aObj["nodeId"] as? String ?? nodeId),
                                "controlPin": pinVal,
                                "pairPassword": (aObj["pairPassword"] as? String ?? pinVal),
                                "permissions": aObj["permissions"] as? [[String: Any]] ?? [],
                                "localBaseUrl": baseUrl
                            ]
                        }
                    }
                    aclSem.signal()
                }.resume()
                _ = aclSem.wait(timeout: .now() + 1.0)
            }
            if let str = safeJsonEncodeDict(info) {
                out = str
            }
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 1.8)
    if out == "null" {
        let fallbackId = readPersistentNodeIdFallback(appDir: appDir)
        if !fallbackId.isEmpty {
            let fallback: [String: Any] = [
                "app": "TunLink",
                "nodeId": fallbackId,
                "localNodeId": fallbackId,
                "platform": "darwin",
                "localBaseUrl": baseUrl,
                "localApiBase": baseUrl,
                "localPort": Int(port),
                "hasLocalAuthToken": !localToken.isEmpty
            ]
            if let str = safeJsonEncodeDict(fallback) {
                out = str
            }
        }
    }
    return out
}

func macosAgentLogUrl() -> URL {
    let fm = FileManager.default
    let logDir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/TunLink")
    try? fm.createDirectory(at: logDir, withIntermediateDirectories: true)
    return logDir.appendingPathComponent("agent-desktop.log")
}

func readTailText(url: URL, maxChars: Int = 400) -> String {
    guard let data = try? Data(contentsOf: url),
          let txt = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !txt.isEmpty else { return "" }
    if txt.count <= maxChars { return txt }
    return String(txt.suffix(maxChars))
}

func probeLocalHealth(port: UInt16 = defaultPort) -> Bool {
    guard let url = URL(string: "http://127.0.0.1:\(port)/api/health") else { return false }
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.7)
    req.httpMethod = "GET"
    URLSession.shared.dataTask(with: req) { _, resp, _ in
        if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
            ok = true
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 0.9)
    return ok
}

func probeUrlHealth(_ baseUrl: String, timeoutSec: TimeInterval = 0.8, expectedNodeId: String? = nil) -> Bool {
    let clean = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let url = URL(string: "\(clean)/api/health") else { return false }
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeoutSec)
    req.httpMethod = "GET"
    URLSession.shared.dataTask(with: req) { data, resp, _ in
        if let http = resp as? HTTPURLResponse,
           (200..<300).contains(http.statusCode),
           let data = data,
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           (obj["status"] as? String) == "ok" {
            let exp = (expectedNodeId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let actual = (obj["nodeId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if exp.isEmpty || actual.isEmpty || actual == exp {
                ok = true
            }
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + timeoutSec + 0.2)
    return ok
}

func discoverAutoHubs(appDir: URL?) -> (String?, String?, String?, [[String: String]]) {
    guard let dir = appDir else { return (nil, nil, nil, []) }
    let cfgPath = dir.appendingPathComponent("data/tunlink.config.json")
    guard let data = try? Data(contentsOf: cfgPath),
          let cfg = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let swarms = cfg["swarms"] as? [String: Any],
          let trusted = cfg["trustedPeers"] as? [String: Any] else {
        return (nil, nil, nil, [])
    }

    let selfId = (cfg["nodeId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let ownSid = selfId.isEmpty ? "" : "swarm-\(selfId)"
    let activeSid = (cfg["activeSwarmId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    var ownPeerCount = 0
    for (_, rawPeer) in trusted {
        guard let peer = rawPeer as? [String: Any] else { continue }
        let sids = peer["swarmIds"] as? [String]
        if sids == nil || sids!.isEmpty || (!ownSid.isEmpty && sids!.contains(ownSid)) {
            ownPeerCount += 1
        }
    }
    let hasSlotAuthority = (cfg["slotAuthority"] as? Bool) == true
    let hasPublicUrl = !(cfg["publicUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let hasUserPinned = (cfg["activeSwarmUserPinned"] as? Bool) == true
    let isLocalHostActive = (activeSid.isEmpty || (!ownSid.isEmpty && activeSid == ownSid))
        && (ownPeerCount > 0 || hasSlotAuthority || hasPublicUrl || hasUserPinned)

    var hubs: [[String: String]] = []
    for (sid, rawSw) in swarms {
        guard let sw = rawSw as? [String: Any],
              (sw["role"] as? String) == "member",
              let hubId = (sw["hubNodeId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              let peer = trusted[hubId] as? [String: Any] else { continue }

        var lanUrl = (peer["lanUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if lanUrl.isEmpty, let ip = peer["lanIp"] as? String, !ip.isEmpty {
            let port = peer["httpPort"] as? Int ?? Int(defaultPort)
            lanUrl = "http://\(ip):\(port)"
        }
        let remoteUrl = (peer["remoteUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if lanUrl.isEmpty && remoteUrl.isEmpty { continue }
        let name = (sw["hubNodeName"] as? String ?? sw["name"] as? String ?? peer["nodeName"] as? String ?? hubId).trimmingCharacters(in: .whitespacesAndNewlines)
        hubs.append([
            "swarmId": sid,
            "name": name,
            "hubNodeId": hubId,
            "lanUrl": lanUrl,
            "remoteUrl": remoteUrl
        ])
    }

    hubs.sort { ($0["swarmId"] == activeSid ? 0 : 1) < ($1["swarmId"] == activeSid ? 0 : 1) }

    if isLocalHostActive {
        return (nil, nil, nil, hubs)
    }

    for h in hubs {
        if let lan = h["lanUrl"], !lan.isEmpty, probeUrlHealth(lan, timeoutSec: 0.6, expectedNodeId: h["hubNodeId"]) {
            return (lan, h["name"], "lan", hubs)
        }
    }
    for h in hubs {
        if let rem = h["remoteUrl"], !rem.isEmpty, probeUrlHealth(rem, timeoutSec: 1.5, expectedNodeId: h["hubNodeId"]) {
            return (rem, h["name"], "remote", hubs)
        }
    }
    return (nil, nil, nil, hubs)
}

func bundleFingerprint() -> String {
    let fm = FileManager.default
    let exePath = Bundle.main.executablePath ?? CommandLine.arguments[0]
    let plistPath = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist").path
    return [exePath, plistPath].map { p in
        if let attrs = try? fm.attributesOfItem(atPath: p) {
            let ino = (attrs[.systemFileNumber] as? NSNumber)?.uint64Value ?? 0
            let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
            let mtime = Int((attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)
            return "\(ino)-\(size)-\(mtime)"
        }
        return "missing"
    }.joined(separator: "|")
}

func triggerLocalUpdateCheck(port: UInt16 = defaultPort) -> String {
    guard let url = URL(string: "http://127.0.0.1:\(port)/api/update/check") else {
        return "URL cập nhật không hợp lệ."
    }
    let sem = DispatchSemaphore(value: 0)
    var msg = "Đã kiểm tra cập nhật GitHub."
    var req = URLRequest(url: url, timeoutInterval: 25.0)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = "{\"apply\":true}".data(using: .utf8)
    URLSession.shared.dataTask(with: req) { data, _, err in
        if err != nil {
            msg = "Không kết nối được TunLink Server cục bộ (127.0.0.1:\(port))."
        } else if let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let m = obj["message"] as? String {
                msg = m
            } else if let updated = obj["updated"] as? Bool, !updated {
                msg = "TunLink đang ở phiên bản mới nhất trên GitHub."
            } else if let e = obj["error"] as? String {
                msg = "Lỗi cập nhật: \(e)"
            }
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 26.0)
    return msg
}

func resolveLauncherHtml(appDir: URL?) -> String {
    var candidates: [URL] = []
    if let resPath = Bundle.main.resourcePath {
        candidates.append(URL(fileURLWithPath: resPath).appendingPathComponent("ui/index.html"))
    }
    if let dir = appDir {
        candidates.append(dir.appendingPathComponent("desktop/ui/index.html"))
    }
    for c in candidates {
        if let str = try? String(contentsOf: c, encoding: .utf8) {
            return str
        }
    }
    return "<!DOCTYPE html><html><body style='background:#0b0f19;color:#f8fafc;font-family:-apple-system,sans-serif;padding:40px;'><h2>TunLink Desktop</h2><p>Không tìm thấy giao diện launcher.</p></body></html>"
}

func sanitizeDownloadName(raw: String, urlStr: String) -> String {
    let tail = URL(string: urlStr)?.pathComponents.filter { $0 != "/" && !$0.isEmpty }.last ?? ""
    var chosen = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if chosen.isEmpty {
        switch tail.lowercased() {
        case "windows": chosen = "TunLink-Setup.exe"
        case "desktop": chosen = "TunLink-Desktop.exe"
        case "windows-uninstall": chosen = "TunLink-Uninstall.exe"
        case "linux": chosen = "install-ubuntu.sh"
        case "linux-deb": chosen = "TunLink-Desktop-amd64.deb"
        case "macos": chosen = "install-macos.sh"
        case "macos-dmg": chosen = "TunLink-Desktop-macos-universal.dmg"
        case "apk": chosen = "TunLink-Agent.apk"
        default: chosen = tail.isEmpty ? "TunLink-Download.bin" : tail
        }
    }
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._-"))
    let mapped = String(chosen.unicodeScalars.map { allowed.contains($0) ? Character($0) : "-" })
    let trimmed = mapped.trimmingCharacters(in: CharacterSet(charactersIn: "."))
    return trimmed.isEmpty ? "TunLink-Download.bin" : trimmed
}

func uniqueDownloadPath(filename: String) -> URL {
    let fm = FileManager.default
    let dlDir = fm.homeDirectoryForCurrentUser.appendingPathComponent("Downloads")
    try? fm.createDirectory(at: dlDir, withIntermediateDirectories: true)
    let first = dlDir.appendingPathComponent(filename)
    if !fm.fileExists(atPath: first.path) { return first }
    let stem = first.deletingPathExtension().lastPathComponent
    let ext = first.pathExtension
    for i in 1..<200 {
        let name = ext.isEmpty ? "\(stem) (\(i))" : "\(stem) (\(i)).\(ext)"
        let next = dlDir.appendingPathComponent(name)
        if !fm.fileExists(atPath: next.path) { return next }
    }
    return first
}

class TunLinkSchemeHandler: NSObject, WKURLSchemeHandler {
    let html: String
    init(html: String) { self.html = html }
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let data = html.data(using: .utf8) ?? Data()
        let resp = URLResponse(url: urlSchemeTask.request.url ?? URL(string: "tunlink://localhost/")!,
                               mimeType: "text/html",
                               expectedContentLength: data.count,
                               textEncodingName: "utf-8")
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let cli: CliOptions
    let appDir: URL?
    let dataDirOverride: URL?
    let serverMode: String
    let initialPath: String
    var activeBaseUrl: String
    var pickerRequested = false
    var onLauncher = true
    var alwaysOnTop = false
    var exiting = false
    var childProc: Process?
    var lastError: String?
    var supervisorActive = false

    var window: NSWindow!
    var webview: WKWebView!
    var statusItem: NSStatusItem?

    init(cli: CliOptions, appDir: URL?, dataDirOverride: URL?, alreadyRunning: Bool) {
        self.cli = cli
        self.appDir = appDir
        self.dataDirOverride = dataDirOverride
        if alreadyRunning || isLaunchAgentInstalled() {
            self.serverMode = "attached"
        } else if appDir != nil {
            self.serverMode = "managed"
        } else {
            self.serverMode = "remote-client"
        }
        if let hub = cli.joinHub, !hub.isEmpty {
            let enc = hub.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? hub
            self.initialPath = "/join-swarm?hubUrl=\(enc)"
        } else {
            self.initialPath = "/"
        }
        if let uStr = cli.directUrl, let u = URL(string: uStr), let scheme = u.scheme, let host = u.host {
            self.activeBaseUrl = u.port != nil ? "\(scheme)://\(host):\(u.port!)" : "\(scheme)://\(host)"
        } else {
            self.activeBaseUrl = "http://127.0.0.1:\(defaultPort)"
        }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        setupMainMenuBar()
        if serverMode == "managed", let dir = appDir {
            startNodeSupervisor(appDir: dir)
        } else if isLaunchAgentInstalled() && !probeLocalHealth(port: defaultPort) {
            kickstartLaunchAgentCore()
        }
        startSelfUpdateWatcher()
        setupWindowAndWebView()
        setupStatusBarMenu()
        if !cli.minimized {
            restoreWindow()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { restoreWindow() }
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        exiting = true
        stopManagedChild()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        window.orderOut(nil)
        return false
    }

    func setupMainMenuBar() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About TunLink", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide TunLink", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quit TunLink", action: #selector(quitFromMenu), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        let winMenuItem = NSMenuItem()
        mainMenu.addItem(winMenuItem)
        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winMenuItem.submenu = winMenu

        NSApp.mainMenu = mainMenu
    }

    func setupWindowAndWebView() {
        let rect = NSRect(x: 0, y: 0, width: 1320, height: 860)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = windowTitle
        window.minSize = NSSize(width: 900, height: 620)
        window.center()
        window.delegate = self
        window.backgroundColor = NSColor(red: 11/255, green: 15/255, blue: 25/255, alpha: 1)

        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.setURLSchemeHandler(TunLinkSchemeHandler(html: resolveLauncherHtml(appDir: appDir)), forURLScheme: "tunlink")

        let bridgeJs = desktopBridgeTemplate
            .replacingOccurrences(of: "__APP_VERSION__", with: appVersion())
            .replacingOccurrences(of: "__LOCAL_AGENT_JSON__", with: probeLocalAgentJson(port: defaultPort, appDir: appDir))
        let userScript = WKUserScript(source: bridgeJs, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        cfg.userContentController.addUserScript(userScript)
        cfg.userContentController.add(self, name: "ipc")
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")

        webview = WKWebView(frame: rect, configuration: cfg)
        webview.navigationDelegate = self
        webview.uiDelegate = self
        webview.setValue(false, forKey: "drawsBackground")
        window.contentView = webview
        if let url = URL(string: "tunlink://localhost/") {
            webview.load(URLRequest(url: url))
        }
    }

    func setupStatusBarMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = item.button {
            if let img = NSApp.applicationIconImage {
                let trayImg = img.copy() as! NSImage
                trayImg.size = NSSize(width: 18, height: 18)
                btn.image = trayImg
            } else {
                btn.title = "TL"
            }
            btn.toolTip = windowTitle
        }
        let menu = NSMenu()
        menu.addItem(withTitle: "🖥️ Mở TunLink Desktop", action: #selector(menuOpenDashboard), keyEquivalent: "")
        menu.addItem(withTitle: "🌐 Quản lý Tunnel & Bảo mật", action: #selector(menuOpenSecurity), keyEquivalent: "")
        menu.addItem(withTitle: "☁️ Ổ đĩa NAS & Cloud", action: #selector(menuOpenCloud), keyEquivalent: "")
        menu.addItem(withTitle: "💬 Chat AI Swarm", action: #selector(menuOpenChat), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "🔄 Kiểm tra & Cập nhật tự động", action: #selector(menuCheckUpdate), keyEquivalent: "")
        menu.addItem(withTitle: "📌 Ghim cửa sổ luôn nổi", action: #selector(menuTogglePin), keyEquivalent: "")
        menu.addItem(withTitle: "⚙️ Đổi Hub / Máy điều khiển", action: #selector(menuOpenPicker), keyEquivalent: "")
        menu.addItem(withTitle: "♻️ Khởi động lại TunLink Core", action: #selector(menuRestartCore), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "🚪 Thoát TunLink", action: #selector(quitFromMenu), keyEquivalent: "")
        item.menu = menu
        statusItem = item
    }

    func restoreWindow() {
        window.deminiaturize(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func evalJs(_ js: String) {
        DispatchQueue.main.async {
            self.webview?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    @objc func menuOpenDashboard() {
        restoreWindow()
        if pickerRequested || onLauncher { navigatePath("/") }
    }
    @objc func menuOpenSecurity() { restoreWindow(); navigatePath("/security") }
    @objc func menuOpenCloud() { restoreWindow(); navigatePath("/cloud") }
    @objc func menuOpenChat() { restoreWindow(); navigatePath("/chat") }
    @objc func menuOpenPicker() {
        pickerRequested = true
        onLauncher = true
        restoreWindow()
        if let u = URL(string: "tunlink://localhost/") { webview.load(URLRequest(url: u)) }
    }
    @objc func menuTogglePin() {
        restoreWindow()
        alwaysOnTop.toggle()
        window.level = alwaysOnTop ? .floating : .normal
        evalJs("window.__onDesktopAlwaysOnTop && window.__onDesktopAlwaysOnTop(\(alwaysOnTop ? "true" : "false"));")
    }
    @objc func menuCheckUpdate() {
        restoreWindow()
        DispatchQueue.global(qos: .userInitiated).async {
            let msg = triggerLocalUpdateCheck(port: defaultPort)
            let msgJson = encodeJsonStringLiteral(msg)
            self.evalJs("window.__onDesktopUpdateResult && window.__onDesktopUpdateResult(\(msgJson));")
        }
    }
    @objc func menuRestartCore() {
        if serverMode == "managed" { stopManagedChild() }
        webview.reload()
    }
    @objc func quitFromMenu() {
        exiting = true
        stopManagedChild()
        NSApp.terminate(nil)
    }

    func navigatePath(_ suffix: String) {
        let clean = suffix.hasPrefix("/") ? suffix : "/\(suffix)"
        let target = "\(activeBaseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")))\(clean)"
        pickerRequested = false
        onLauncher = false
        if let u = URL(string: target) { webview.load(URLRequest(url: u)) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cmd = msg["cmd"] as? String else { return }

        switch cmd {
        case "get_boot_state":
            if (msg["clearPicker"] as? Bool) == true { pickerRequested = false }
            let (recUrl, recName, recRoute, autoHubs) = discoverAutoHubs(appDir: appDir)
            let boot = BootStatePayload(
                serverMode: serverMode,
                localHealthy: probeLocalHealth(port: defaultPort),
                localUrl: "http://127.0.0.1:\(defaultPort)",
                initialPath: initialPath,
                directUrl: cli.directUrl,
                appDir: appDir?.path,
                activeBaseUrl: activeBaseUrl,
                pickerRequested: pickerRequested,
                recommendedHubUrl: recUrl,
                recommendedHubName: recName,
                recommendedHubRoute: recRoute,
                autoHubs: autoHubs,
                error: lastError
            )
            if let jsonData = try? JSONEncoder().encode(boot),
               let jsonStr = String(data: jsonData, encoding: .utf8) {
                evalJs("window.__onBootState && window.__onBootState(\(jsonStr));")
            } else {
                desktopLog("WARN: Failed to encode BootStatePayload")
            }
        case "navigate_to_url":
            let uStr = (msg["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if let u = URL(string: uStr), let sch = u.scheme?.lowercased(), (sch == "http" || sch == "https"), let host = u.host {
                activeBaseUrl = u.port != nil ? "\(sch)://\(host):\(u.port!)" : "\(sch)://\(host)"
                pickerRequested = false
                onLauncher = false
                webview.load(URLRequest(url: u))
            } else {
                evalJs("window.__onNavError && window.__onNavError('URL không hợp lệ (chỉ hỗ trợ http:// hoặc https://)');")
            }
        case "navigate_path":
            navigatePath(msg["path"] as? String ?? "/")
        case "open_hub_picker":
            menuOpenPicker()
        case "toggle_always_on_top":
            menuTogglePin()
        case "launch_rdp":
            let host = (msg["host"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let port = msg["port"] as? Int ?? 3389
            if !host.isEmpty, let u = URL(string: "rdp://full%20address=s:\(host):\(port)") {
                NSWorkspace.shared.open(u)
            }
        case "open_local_folder":
            let p = (msg["path"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !p.isEmpty { NSWorkspace.shared.open(URL(fileURLWithPath: p)) }
        case "open_terminal":
            let cwd = (msg["cwd"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let target = cwd.isEmpty ? FileManager.default.homeDirectoryForCurrentUser.path : cwd
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            proc.arguments = ["-a", "Terminal", target]
            try? proc.run()
        case "download_file":
            if let urlStr = msg["url"] as? String, let u = URL(string: urlStr) {
                let hint = msg["path"] as? String ?? ""
                let name = sanitizeDownloadName(raw: hint, urlStr: urlStr)
                let dest = uniqueDownloadPath(filename: name)
                URLSession.shared.downloadTask(with: u) { tmp, _, err in
                    if let tmp = tmp, err == nil {
                        try? FileManager.default.moveItem(at: tmp, to: dest)
                        DispatchQueue.main.async {
                            NSWorkspace.shared.activateFileViewerSelecting([dest])
                        }
                        let msgJson = encodeJsonStringLiteral("✅ Đã tải xong: \(dest.lastPathComponent) → Downloads")
                        self.evalJs("window.__onDesktopUpdateResult && window.__onDesktopUpdateResult(\(msgJson));")
                    } else {
                        let errJson = encodeJsonStringLiteral("❌ Lỗi tải xuống \(name)")
                        self.evalJs("window.__onDesktopUpdateResult && window.__onDesktopUpdateResult(\(errJson));")
                    }
                }.resume()
            }
        case "check_update_now":
            menuCheckUpdate()
        case "open_external_url":
            if let uStr = msg["url"] as? String, let u = URL(string: uStr.trimmingCharacters(in: .whitespacesAndNewlines)) {
                NSWorkspace.shared.open(u)
            }
        case "local_api_fetch":
            let reqId = (msg["reqId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let apiPath = (msg["path"] as? String ?? "/").trimmingCharacters(in: .whitespacesAndNewlines)
            let method = (msg["method"] as? String ?? "GET").uppercased()
            let headers = msg["headers"] as? [String: Any] ?? [:]
            let bodyStr = msg["body"] as? String ?? ""
            let allowedMethods = Set(["GET", "POST", "PATCH", "PUT", "DELETE"])
            func replyLocalFetch(_ payload: LocalFetchPayload) {
                guard !reqId.isEmpty else { return }
                let rJson = encodeJsonStringLiteral(reqId)
                let pJson = encodeLocalFetchPayload(payload)
                let js = "window.__onDesktopLocalFetchResult && window.__onDesktopLocalFetchResult(\(rJson), \(pJson));"
                DispatchQueue.main.async {
                    self.webview?.evaluateJavaScript(js, completionHandler: nil)
                }
            }
            if !apiPath.hasPrefix("/") || apiPath.hasPrefix("//") {
                replyLocalFetch(LocalFetchPayload(ok: false, status: 400, contentType: "application/json", bodyText: "", transportError: "Invalid local API path", error: "Invalid local API path"))
                break
            }
            if !allowedMethods.contains(method) {
                replyLocalFetch(LocalFetchPayload(ok: false, status: 400, contentType: "application/json", bodyText: "", transportError: "Unsupported method", error: "Unsupported method"))
                break
            }
            guard let targetUrl = URL(string: "http://127.0.0.1:\(defaultPort)\(apiPath)") else {
                replyLocalFetch(LocalFetchPayload(ok: false, status: 400, contentType: "application/json", bodyText: "", transportError: "Invalid URL", error: "Invalid URL"))
                break
            }
            var req = URLRequest(url: targetUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15.0)
            req.httpMethod = method
            let localToken = readLocalAuthToken(appDir: appDir)
            if !localToken.isEmpty {
                req.setValue(localToken, forHTTPHeaderField: "X-TunLink-Local-Token")
            }
            for (k, v) in headers {
                let lk = k.lowercased()
                if lk == "content-type" || lk == "accept" {
                    req.setValue("\(v)", forHTTPHeaderField: k)
                }
            }
            if ["POST", "PATCH", "PUT"].contains(method) && !bodyStr.isEmpty {
                req.httpBody = bodyStr.data(using: .utf8)
                if req.value(forHTTPHeaderField: "Content-Type") == nil {
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                }
            }
            URLSession.shared.dataTask(with: req) { data, resp, err in
                if let err = err {
                    desktopLog("local_api_fetch error (\(method) \(apiPath)): \(err.localizedDescription)")
                    replyLocalFetch(LocalFetchPayload(
                        ok: false,
                        status: 0,
                        contentType: "application/json",
                        bodyText: "",
                        transportError: err.localizedDescription,
                        error: err.localizedDescription
                    ))
                    return
                }
                let http = resp as? HTTPURLResponse
                let status = http?.statusCode ?? 0
                let ct = http?.value(forHTTPHeaderField: "Content-Type") ?? "application/json"
                // Pass raw UTF-8 response directly (never re-parse/re-serialize through [String: Any])
                let text: String
                if let data = data, !data.isEmpty {
                    text = String(data: data, encoding: .utf8) ?? ""
                } else {
                    text = ""
                }
                let isOk = (200..<300).contains(status)
                replyLocalFetch(LocalFetchPayload(
                    ok: isOk,
                    status: status,
                    contentType: ct,
                    bodyText: text,
                    transportError: nil,
                    error: isOk ? nil : "HTTP \(status)"
                ))
            }.resume()
        case "restart_agent":
            lastError = nil
            stopManagedChild()
            if let dir = appDir, !supervisorActive {
                startNodeSupervisor(appDir: dir)
            }
        default:
            break
        }
    }

    func pushLocalAgentToWebView() {
        let dir = appDir
        DispatchQueue.global(qos: .userInitiated).async {
            let json = probeLocalAgentJson(port: defaultPort, appDir: dir)
            guard json != "null" else { return }
            let js = "(function(){var info=\(json);try{if(window.__TUNLINK_DESKTOP__)window.__TUNLINK_DESKTOP__.localAgent=info;}catch(e){}try{window.dispatchEvent(new CustomEvent('tunlink-desktop-local-agent',{detail:info}));}catch(e){}})();"
            self.evalJs(js)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushLocalAgentToWebView()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let u = navigationAction.request.url {
            let origin = u.port != nil ? "\(u.scheme ?? "")://\(u.host ?? ""):\(u.port!)" : "\(u.scheme ?? "")://\(u.host ?? "")"
            if origin == activeBaseUrl {
                webView.load(navigationAction.request)
            } else {
                NSWorkspace.shared.open(u)
            }
        }
        return nil
    }

    func startNodeSupervisor(appDir: URL) {
        if supervisorActive { return }
        supervisorActive = true
        DispatchQueue.global(qos: .background).async {
            defer { self.supervisorActive = false }
            let launcher = appDir.appendingPathComponent("src/launcher.mjs").path
            let logUrl = macosAgentLogUrl()
            while !self.exiting {
                if probeLocalHealth(port: defaultPort) {
                    self.lastError = nil
                    Thread.sleep(forTimeInterval: 1.5)
                    continue
                }
                guard let nodeExe = resolveNodeExe() else {
                    self.lastError = "Không tìm thấy Node.js trên máy này (đã kiểm tra /opt/homebrew/bin, /usr/local/bin, ~/.tunlink/node, ~/.nvm). Hãy cài Node.js 20 LTS (brew install node hoặc https://nodejs.org) rồi bấm Thử khởi động lại Agent."
                    Thread.sleep(forTimeInterval: 5.0)
                    continue
                }
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: nodeExe)
                proc.arguments = [launcher]
                proc.currentDirectoryURL = appDir
                var env = ProcessInfo.processInfo.environment
                env["PATH"] = buildMacosPath(nodeExe: nodeExe)
                if let ov = self.dataDirOverride {
                    env["TUNLINK_DATA_DIR"] = ov.path
                } else if appDir.path.contains(".app/Contents/Resources/") {
                    let fallback = macosAppSupportDir().appendingPathComponent("data")
                    try? FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
                    env["TUNLINK_DATA_DIR"] = fallback.path
                }
                proc.environment = env
                proc.standardInput = FileHandle.nullDevice
                if !FileManager.default.fileExists(atPath: logUrl.path) {
                    FileManager.default.createFile(atPath: logUrl.path, contents: nil)
                }
                if let fh = try? FileHandle(forWritingTo: logUrl) {
                    fh.seekToEndOfFile()
                    proc.standardOutput = fh
                    proc.standardError = fh
                } else {
                    proc.standardOutput = FileHandle.nullDevice
                    proc.standardError = FileHandle.nullDevice
                }
                do {
                    try proc.run()
                    self.lastError = nil
                    self.childProc = proc
                    proc.waitUntilExit()
                    self.childProc = nil
                    if !self.exiting && !probeLocalHealth(port: defaultPort) {
                        let tail = readTailText(url: logUrl)
                        let status = proc.terminationStatus
                        if !tail.isEmpty {
                            self.lastError = "TunLink Agent dừng sớm (exit \(status)): \(tail)"
                        } else {
                            self.lastError = "TunLink Agent dừng sớm (exit \(status)). Xem log: \(logUrl.path)"
                        }
                    }
                } catch {
                    self.lastError = "Không khởi chạy được Node.js (\(nodeExe)): \(error.localizedDescription)"
                }
                if self.exiting { break }
                Thread.sleep(forTimeInterval: 2.5)
            }
        }
    }

    func startSelfUpdateWatcher() {
        DispatchQueue.global(qos: .background).async {
            let initialFp = bundleFingerprint()
            while !self.exiting {
                Thread.sleep(forTimeInterval: 15.0)
                if self.exiting { break }
                let curFp = bundleFingerprint()
                if curFp != initialFp {
                    Thread.sleep(forTimeInterval: 1.5)
                    if !self.exiting && bundleFingerprint() == curFp {
                        self.evalJs("window.__onDesktopUpdateResult && window.__onDesktopUpdateResult('🔄 Phát hiện bản TunLink Desktop mới — đang tự khởi động lại...');")
                        Thread.sleep(forTimeInterval: 0.6)
                        self.exiting = true
                        self.stopManagedChild()
                        let bundlePath = Bundle.main.bundlePath
                        let proc = Process()
                        if bundlePath.hasSuffix(".app") {
                            proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
                            var args = ["-n", bundlePath, "--args", "--wait-relaunch"]
                            if self.cli.minimized { args.append("--minimized") }
                            if !self.activeBaseUrl.hasPrefix("http://127.0.0.1:") {
                                args.append(contentsOf: ["--url", self.activeBaseUrl])
                            }
                            proc.arguments = args
                        } else {
                            proc.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
                            proc.arguments = ["--wait-relaunch"]
                        }
                        try? proc.run()
                        DispatchQueue.main.async { NSApp.terminate(nil) }
                        break
                    }
                }
            }
        }
    }

    func stopManagedChild() {
        if let proc = childProc, proc.isRunning {
            proc.terminate()
        }
        childProc = nil
    }
}

let cli = parseCliArgs()
let (appDir, dataDirOverride) = resolveTunLinkDirAndDataOverride(cliAppDir: cli.appDir)
let healthy = probeLocalHealth(port: defaultPort)

if cli.selfTest {
    let (recUrl, recName, recRoute, _) = discoverAutoHubs(appDir: appDir)
    print("TunLink Desktop v\(appVersion()) (Swift/WKWebView)")
    print("AppDir: \(appDir?.path ?? "none (remote-client mode)")")
    print("NodeExe: \(resolveNodeExe() ?? "MISSING")")
    print("LocalHealth(\(defaultPort)): \(healthy)")
    if let u = recUrl {
        print("RecommendedHub: \(u) (\(recName ?? ""), \(recRoute ?? ""))")
    }
    exit(0)
}

if cli.waitRelaunch {
    Thread.sleep(forTimeInterval: 0.6)
}

if !cli.selfTest {
    setupDesktopFileLogging()
}

let app = NSApplication.shared
let delegate = AppDelegate(cli: cli, appDir: appDir, dataDirOverride: dataDirOverride, alreadyRunning: healthy)
app.delegate = delegate
app.run()
