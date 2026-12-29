#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::io::{Cursor, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Icon as WindowIcon, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon as TrayIconImg, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use url::Url;
use wry::http::Response;
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

const DEFAULT_PORT: u16 = 48788;
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const WINDOW_TITLE: &str = "TunLink — Multi-PC & AI Swarm Portal";
const LAUNCHER_HTML: &str = include_str!("../../ui/index.html");

const DESKTOP_BRIDGE_TEMPLATE: &str = r#"
(function() {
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
    platform: "__APP_PLATFORM__",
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
    launchRdp(host, port, username, password, targetName) { return post({ cmd: 'launch_rdp', host: String(host || ''), port: Number(port) || 3389, username: String(username || ''), password: String(password || ''), targetName: String(targetName || '') }); },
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
      const isPublicDownload = /^(\/\d+)?\/download\/.+/i.test(p) || /^(\/\d+)?\/api\/mobile\/apk$/i.test(p) || /^(\/\d+)?\/tunlink-agent\.apk$/i.test(p);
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
      bar.style.cssText = 'position:fixed;top:0;left:0;right:0;height:38px;z-index:2147483000;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 12px;background:rgba(9,13,24,0.96);color:#f8fafc;border-bottom:1px solid rgba(56,189,248,0.28);font-family:"Segoe UI",system-ui,sans-serif;font-size:12px;';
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
"#;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(target_os = "windows")]
const ERROR_ALREADY_EXISTS: u32 = 183;
#[cfg(target_os = "windows")]
const ERROR_ACCESS_DENIED: u32 = 5;
#[cfg(target_os = "windows")]
const SW_SHOW: i32 = 5;
#[cfg(target_os = "windows")]
const SW_RESTORE: i32 = 9;

#[cfg(target_os = "windows")]
extern "system" {
    fn AttachConsole(dwProcessId: u32) -> i32;
    fn CreateMutexW(
        lpMutexAttributes: *const std::ffi::c_void,
        bInitialOwner: i32,
        lpName: *const u16,
    ) -> isize;
    fn GetLastError() -> u32;
    fn CloseHandle(hObject: isize) -> i32;
    fn FindWindowW(lpClassName: *const u16, lpWindowName: *const u16) -> isize;
    fn ShowWindow(hWnd: isize, nCmdShow: i32) -> i32;
    fn SetForegroundWindow(hWnd: isize) -> i32;
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

struct SingleInstanceGuard {
    #[cfg(windows)]
    handle: isize,
    #[cfg(unix)]
    socket_path: Option<PathBuf>,
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.handle != 0 {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
        #[cfg(unix)]
        if let Some(ref sock) = self.socket_path {
            let _ = std::fs::remove_file(sock);
        }
    }
}

#[cfg(unix)]
fn resolve_ipc_socket_path() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            let dir = PathBuf::from(home)
                .join("Library")
                .join("Caches")
                .join("TunLink");
            let _ = std::fs::create_dir_all(&dir);
            return dir.join("tunlink-desktop.sock");
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
            let dir = PathBuf::from(xdg);
            if dir.is_dir() {
                return dir.join("tunlink-desktop.sock");
            }
        }
    }
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .unwrap_or_else(|_| "user".to_string());
    let safe_user: String = user
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    std::env::temp_dir().join(format!("tunlink-desktop-{}.sock", safe_user))
}

#[cfg(unix)]
fn ensure_single_instance_unix(
    wait_relaunch: bool,
) -> Option<(SingleInstanceGuard, Option<std::os::unix::net::UnixListener>)> {
    use std::os::unix::net::{UnixListener, UnixStream};
    let sock_path = resolve_ipc_socket_path();
    let max_attempts = if wait_relaunch { 25 } else { 1 };
    for attempt in 0..max_attempts {
        if let Ok(mut stream) = UnixStream::connect(&sock_path) {
            let _ = stream.write_all(b"SHOW\n");
            let _ = stream.flush();
            if attempt + 1 < max_attempts {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            return None;
        }
        let _ = std::fs::remove_file(&sock_path);
        match UnixListener::bind(&sock_path) {
            Ok(listener) => {
                return Some((
                    SingleInstanceGuard {
                        socket_path: Some(sock_path),
                    },
                    Some(listener),
                ));
            }
            Err(_) if attempt + 1 < max_attempts => {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(_) => {
                // Fallback: allow launch without socket guard if filesystem refuses socket creation
                return Some((SingleInstanceGuard { socket_path: None }, None));
            }
        }
    }
    None
}

#[cfg(windows)]
fn ensure_single_instance(wait_relaunch: bool) -> Option<SingleInstanceGuard> {
    let mutex_name = to_wide_null("Global\\TunLinkDesktopWindowMutex");
    let max_attempts = if wait_relaunch { 25 } else { 1 };
    for attempt in 0..max_attempts {
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 1, mutex_name.as_ptr());
            let err = GetLastError();
            if err == ERROR_ALREADY_EXISTS || (handle == 0 && err == ERROR_ACCESS_DENIED) {
                if handle != 0 {
                    let _ = CloseHandle(handle);
                }
                if attempt + 1 < max_attempts {
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
                let title_w = to_wide_null(WINDOW_TITLE);
                let hwnd = FindWindowW(std::ptr::null(), title_w.as_ptr());
                if hwnd != 0 {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                    let _ = SetForegroundWindow(hwnd);
                }
                return None;
            }
            return Some(SingleInstanceGuard { handle });
        }
    }
    None
}

fn resolve_webview_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join("TunLink").join("WebView2"));
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|p| {
            p.join("Library")
                .join("Application Support")
                .join("TunLink")
                .join("WebView")
        });
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|p| p.join(".local").join("share"))
        })
        .map(|p| p.join("tunlink").join("webview"));

    if let Some(ref dir) = base {
        let _ = std::fs::create_dir_all(dir);
    }
    base
}

fn file_fingerprint(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        return Some(format!("{}-{}-{}", meta.ino(), meta.len(), mtime));
    }
    #[cfg(not(unix))]
    Some(format!("{}-{}", meta.len(), mtime))
}

#[cfg(target_os = "windows")]
fn try_stage_and_relaunch_runtime(cli: &CliOptions, resolved_app_dir: Option<&PathBuf>) -> bool {
    if cli.self_test || cli.runtime_copy {
        return false;
    }
    let Ok(cur_exe) = std::env::current_exe() else {
        return false;
    };
    let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) else {
        return false;
    };
    let runtime_root = local_app.join("TunLink").join("app-runtime");
    let cur_norm = cur_exe.to_string_lossy().to_lowercase();
    let root_norm = runtime_root.to_string_lossy().to_lowercase();
    if cur_norm.starts_with(&root_norm) {
        return false;
    }

    let Some(fp) = file_fingerprint(&cur_exe) else {
        return false;
    };
    let stage_dir = runtime_root.join(&fp);
    if std::fs::create_dir_all(&stage_dir).is_err() {
        return false;
    }

    let exe_name = cur_exe
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("TunLink-Desktop.exe");
    let staged_exe = stage_dir.join(exe_name);
    let src_len = std::fs::metadata(&cur_exe).map(|m| m.len()).unwrap_or(0);
    let dst_len = std::fs::metadata(&staged_exe).map(|m| m.len()).unwrap_or(0);
    if !staged_exe.is_file() || src_len != dst_len {
        if std::fs::copy(&cur_exe, &staged_exe).is_err() {
            return false;
        }
    }

    if let Some(src_dir) = cur_exe.parent() {
        let src_dll = src_dir.join("WebView2Loader.dll");
        let dst_dll = stage_dir.join("WebView2Loader.dll");
        if src_dll.is_file() {
            let s_len = std::fs::metadata(&src_dll).map(|m| m.len()).unwrap_or(0);
            let d_len = std::fs::metadata(&dst_dll).map(|m| m.len()).unwrap_or(0);
            if !dst_dll.is_file() || s_len != d_len {
                let _ = std::fs::copy(&src_dll, &dst_dll);
            }
        }
    }

    // Best-effort cleanup of stale older staged directories
    if let Ok(entries) = std::fs::read_dir(&runtime_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() && p != stage_dir {
                let _ = std::fs::remove_dir_all(&p);
            }
        }
    }

    let mut cmd = Command::new(&staged_exe);
    cmd.current_dir(&stage_dir)
        .arg("--runtime-copy")
        .arg("--source-exe")
        .arg(&cur_exe);
    if let Some(dir) = resolved_app_dir {
        cmd.arg("--app-dir").arg(dir);
    }
    if cli.minimized {
        cmd.arg("--minimized");
    }
    if cli.wait_relaunch {
        cmd.arg("--wait-relaunch");
    }
    if let Some(ref j) = cli.join_hub {
        cmd.arg("--join").arg(j);
    }
    if let Some(ref u) = cli.direct_url {
        cmd.arg("--url").arg(u);
    }

    cmd.spawn().is_ok()
}

#[cfg(not(target_os = "windows"))]
fn try_stage_and_relaunch_runtime(_cli: &CliOptions, _resolved_app_dir: Option<&PathBuf>) -> bool {
    false
}

enum UserEvent {
    Tray(TrayIconEvent),
    Menu(MenuEvent),
    Ipc(String),
    ShowWindow,
    SelfUpdateAvailable(PathBuf),
    UpdateResult(String),
    DownloadStatus(String),
    DownloadDone(PathBuf),
    LocalFetchResult(String, String),
    PushLocalAgent(String),
}

struct AppState {
    server_mode: String,
    local_port: u16,
    app_dir: Option<PathBuf>,
    data_dir_override: Option<PathBuf>,
    initial_path: String,
    direct_url: Option<String>,
    active_base_url: Mutex<String>,
    picker_requested: AtomicBool,
    on_launcher: AtomicBool,
    always_on_top: AtomicBool,
    exiting: AtomicBool,
    supervisor_running: AtomicBool,
    child_proc: Mutex<Option<Child>>,
    last_error: Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AutoHubInfo {
    swarm_id: String,
    name: String,
    hub_node_id: String,
    lan_url: String,
    remote_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BootStateResponse {
    server_mode: String,
    local_healthy: bool,
    local_url: String,
    initial_path: String,
    direct_url: Option<String>,
    app_dir: Option<String>,
    active_base_url: String,
    picker_requested: bool,
    recommended_hub_url: Option<String>,
    recommended_hub_name: Option<String>,
    recommended_hub_route: Option<String>,
    auto_hubs: Vec<AutoHubInfo>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IpcMessage {
    cmd: String,
    url: Option<String>,
    clear_picker: Option<bool>,
    host: Option<String>,
    port: Option<u16>,
    username: Option<String>,
    password: Option<String>,
    target_name: Option<String>,
    path: Option<String>,
    cwd: Option<String>,
    req_id: Option<String>,
    method: Option<String>,
    headers: Option<serde_json::Value>,
    body: Option<String>,
}

fn decode_png_rgba(bytes: &[u8]) -> (Vec<u8>, u32, u32) {
    let decoder = png::Decoder::new(Cursor::new(bytes));
    let mut reader = decoder.read_info().expect("invalid embedded PNG icon");
    let mut buf = vec![0; reader.output_buffer_size().expect("valid PNG buffer size")];
    let info = reader.next_frame(&mut buf).expect("failed to decode PNG frame");
    buf.truncate(info.buffer_size());
    (buf, info.width, info.height)
}

fn is_valid_app_dir(dir: &Path) -> bool {
    dir.join("src").join("launcher.mjs").is_file()
}

#[cfg(target_os = "macos")]
fn macos_app_support_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| {
        PathBuf::from(h)
            .join("Library")
            .join("Application Support")
            .join("TunLink")
    })
}

#[cfg(target_os = "macos")]
fn write_macos_instance_json(app_dir: &Path) {
    if let Some(support) = macos_app_support_dir() {
        let _ = std::fs::create_dir_all(&support);
        let payload = serde_json::json!({ "appDir": app_dir.to_string_lossy().to_string() });
        if let Ok(raw) = serde_json::to_string_pretty(&payload) {
            let _ = std::fs::write(support.join("instance.json"), raw);
        }
    }
}

#[cfg(target_os = "macos")]
fn copy_tree_preserving_data(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(name_str.as_ref(), "data" | ".env" | "node_modules" | ".git") {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name);
        let ft = entry.file_type()?;
        if ft.is_dir() {
            copy_tree_preserving_data(&src_path, &dst_path)?;
        } else {
            let _ = std::fs::copy(&src_path, &dst_path);
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn bootstrap_bundled_agent_if_needed(bundled_dir: &Path) -> (PathBuf, Option<PathBuf>) {
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let home_target = home.join("TunLink");
        if is_valid_app_dir(&home_target) {
            write_macos_instance_json(&home_target);
            return (home_target, None);
        }
        if copy_tree_preserving_data(bundled_dir, &home_target).is_ok() && is_valid_app_dir(&home_target) {
            write_macos_instance_json(&home_target);
            return (home_target, None);
        }
    }
    if let Some(support) = macos_app_support_dir() {
        let fallback_data = support.join("data");
        let _ = std::fs::create_dir_all(&fallback_data);
        return (bundled_dir.to_path_buf(), Some(fallback_data));
    }
    (bundled_dir.to_path_buf(), None)
}

fn resolve_tunlink_dir_and_data_override(cli_app_dir: Option<&PathBuf>) -> (Option<PathBuf>, Option<PathBuf>) {
    if let Some(dir) = resolve_tunlink_dir(cli_app_dir) {
        #[cfg(target_os = "macos")]
        if dir.to_string_lossy().contains(".app/Contents/Resources/") {
            let (target, ov) = bootstrap_bundled_agent_if_needed(&dir);
            return (Some(target), ov);
        }
        return (Some(dir), None);
    }
    (None, None)
}

fn resolve_tunlink_dir(cli_app_dir: Option<&PathBuf>) -> Option<PathBuf> {
    if let Some(dir) = cli_app_dir {
        if is_valid_app_dir(dir) {
            return Some(dir.clone());
        }
    }
    if let Some(env_dir) = std::env::var_os("TUNLINK_DIR") {
        let p = PathBuf::from(env_dir);
        if is_valid_app_dir(&p) {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..5 {
            if let Some(dir) = cur {
                if is_valid_app_dir(&dir) {
                    return Some(dir);
                }
                cur = dir.parent().map(|p| p.to_path_buf());
            } else {
                break;
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd);
        for _ in 0..4 {
            if let Some(dir) = cur {
                if is_valid_app_dir(&dir) {
                    return Some(dir);
                }
                cur = dir.parent().map(|p| p.to_path_buf());
            } else {
                break;
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let inst_file = Path::new(&local).join("TunLink").join("instance.json");
            if let Ok(raw) = std::fs::read_to_string(&inst_file) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(data_dir) = val.get("canonicalDataDir").and_then(|v| v.as_str()) {
                        if let Some(parent) = Path::new(data_dir).parent() {
                            if is_valid_app_dir(parent) {
                                return Some(parent.to_path_buf());
                            }
                        }
                    }
                }
            }
        }
        let d_default = PathBuf::from(r"D:\TunLink");
        if is_valid_app_dir(&d_default) {
            return Some(d_default);
        }
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let pf_dir = Path::new(&pf).join("TunLink");
            if is_valid_app_dir(&pf_dir) {
                return Some(pf_dir);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            #[cfg(target_os = "macos")]
            let inst_file = home
                .join("Library")
                .join("Application Support")
                .join("TunLink")
                .join("instance.json");
            #[cfg(not(target_os = "macos"))]
            let inst_file = std::env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"))
                .join("tunlink")
                .join("instance.json");

            if let Ok(raw) = std::fs::read_to_string(&inst_file) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(app_dir_str) = val.get("appDir").and_then(|v| v.as_str()) {
                        let candidate = PathBuf::from(app_dir_str);
                        if is_valid_app_dir(&candidate) {
                            return Some(candidate);
                        }
                    }
                    if let Some(data_dir) = val.get("canonicalDataDir").and_then(|v| v.as_str()) {
                        if let Some(parent) = Path::new(data_dir).parent() {
                            if is_valid_app_dir(parent) {
                                return Some(parent.to_path_buf());
                            }
                        }
                    }
                }
            }

            for candidate in [home.join("TunLink"), home.join("tunlink")] {
                if is_valid_app_dir(&candidate) {
                    return Some(candidate);
                }
            }
        }

        for candidate in ["/opt/tunlink", "/usr/local/share/tunlink"] {
            let p = Path::new(candidate);
            if is_valid_app_dir(p) {
                return Some(p.to_path_buf());
            }
        }

        #[cfg(target_os = "macos")]
        if let Ok(exe) = std::env::current_exe() {
            if let Some(macos_dir) = exe.parent() {
                let bundled = macos_dir
                    .parent()
                    .map(|p| p.join("Resources").join("tunlink"));
                if let Some(ref b) = bundled {
                    if is_valid_app_dir(b) {
                        return Some(b.clone());
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn build_unix_path(node_exe: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !node_exe.is_empty() && node_exe.contains('/') {
        if let Some(parent) = Path::new(node_exe).parent() {
            let p = parent.to_string_lossy().to_string();
            if !p.is_empty() {
                parts.push(p);
            }
        }
    }
    parts.extend([
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/opt/node@20/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
        "/usr/local/opt/node@20/bin".to_string(),
    ]);
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for rel in [
            ".tunlink/node/bin",
            ".volta/bin",
            ".asdf/shims",
            ".fnm/current/bin",
        ] {
            parts.push(home.join(rel).to_string_lossy().to_string());
        }
        let nvm_dir = home.join(".nvm").join("versions").join("node");
        if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
            let mut bins: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            bins.sort();
            if let Some(latest) = bins.pop() {
                parts.push(latest.to_string_lossy().to_string());
            }
        }
    }
    parts.extend([
        "/usr/bin".to_string(),
        "/bin".to_string(),
        "/usr/sbin".to_string(),
        "/sbin".to_string(),
    ]);
    if let Some(existing) = std::env::var_os("PATH") {
        for seg in existing.to_string_lossy().split(':') {
            if !seg.is_empty() {
                parts.push(seg.to_string());
            }
        }
    }
    let mut dedup: Vec<String> = Vec::new();
    for p in parts {
        if !p.is_empty() && !dedup.contains(&p) {
            dedup.push(p);
        }
    }
    dedup.join(":")
}

fn resolve_node_exe() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        return Some(find_node_exe());
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(env_bin) = std::env::var_os("TUNLINK_NODE_BIN") {
            let p = PathBuf::from(env_bin);
            if p.is_file() {
                return Some(p.to_string_lossy().to_string());
            }
        }
        for fixed in [
            "/opt/homebrew/bin/node",
            "/opt/homebrew/opt/node@20/bin/node",
            "/usr/local/bin/node",
            "/usr/local/opt/node@20/bin/node",
            "/usr/bin/node",
            "/snap/bin/node",
        ] {
            if Path::new(fixed).is_file() {
                return Some(fixed.to_string());
            }
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for rel in [
                ".tunlink/node/bin/node",
                ".volta/bin/node",
                ".asdf/shims/node",
                ".fnm/current/bin/node",
            ] {
                let p = home.join(rel);
                if p.is_file() {
                    return Some(p.to_string_lossy().to_string());
                }
            }
            let nvm_dir = home.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
                let mut candidates: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("bin").join("node"))
                    .filter(|p| p.is_file())
                    .collect();
                candidates.sort();
                if let Some(latest) = candidates.pop() {
                    return Some(latest.to_string_lossy().to_string());
                }
            }
        }
        for seg in build_unix_path("").split(':') {
            let cand = Path::new(seg).join("node");
            if cand.is_file() {
                return Some(cand.to_string_lossy().to_string());
            }
        }
        None
    }
}

fn find_node_exe() -> String {
    #[cfg(target_os = "windows")]
    {
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let p = Path::new(&pf).join("nodejs").join("node.exe");
            if p.is_file() {
                return p.to_string_lossy().to_string();
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let p = Path::new(&local)
                .join("Programs")
                .join("nodejs")
                .join("node.exe");
            if p.is_file() {
                return p.to_string_lossy().to_string();
            }
        }
        return "node.exe".to_string();
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(env_bin) = std::env::var_os("TUNLINK_NODE_BIN") {
            let p = PathBuf::from(env_bin);
            if p.is_file() {
                return p.to_string_lossy().to_string();
            }
        }
        for fixed in [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            "/snap/bin/node",
        ] {
            if Path::new(fixed).is_file() {
                return fixed.to_string();
            }
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for rel in [
                ".volta/bin/node",
                ".asdf/shims/node",
                ".fnm/current/bin/node",
            ] {
                let p = home.join(rel);
                if p.is_file() {
                    return p.to_string_lossy().to_string();
                }
            }
            let nvm_dir = home.join(".nvm").join("versions").join("node");
            if let Ok(entries) = std::fs::read_dir(&nvm_dir) {
                let mut candidates: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("bin").join("node"))
                    .filter(|p| p.is_file())
                    .collect();
                candidates.sort();
                if let Some(latest) = candidates.pop() {
                    return latest.to_string_lossy().to_string();
                }
            }
        }
        "node".to_string()
    }
}

fn probe_local_health(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));
    let req = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        port
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 256];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    head.starts_with("HTTP/1.") && head.contains(" 200 ")
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn read_local_auth_token(app_dir: Option<&PathBuf>, data_dir_override: Option<&PathBuf>) -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(d) = data_dir_override {
        candidates.push(d.join(".host-local-token"));
    }
    if let Some(a) = app_dir {
        candidates.push(a.join("data").join(".host-local-token"));
    }
    if let Some(home) = user_home_dir() {
        candidates.push(home.join("TunLink").join("data").join(".host-local-token"));
        candidates.push(home.join("Library").join("Application Support").join("TunLink").join("data").join(".host-local-token"));
        candidates.push(home.join(".local").join("share").join("TunLink").join("data").join(".host-local-token"));
    }
    for p in candidates {
        if let Ok(raw) = std::fs::read_to_string(&p) {
            let trimmed = raw.trim().to_string();
            if trimmed.len() >= 32 {
                return Some(trimmed);
            }
        }
    }
    None
}

fn read_persistent_node_id_fallback(app_dir: Option<&PathBuf>, data_dir_override: Option<&PathBuf>) -> Option<String> {
    if let Some(home) = user_home_dir() {
        let id_file = home.join(".tunlink").join("node-id");
        if let Ok(raw) = std::fs::read_to_string(&id_file) {
            let trimmed = raw.trim().to_string();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    let mut cfg_paths: Vec<PathBuf> = Vec::new();
    if let Some(d) = data_dir_override {
        cfg_paths.push(d.join("tunlink.config.json"));
    }
    if let Some(a) = app_dir {
        cfg_paths.push(a.join("data").join("tunlink.config.json"));
    }
    if let Some(home) = user_home_dir() {
        cfg_paths.push(home.join("TunLink").join("data").join("tunlink.config.json"));
    }
    for p in cfg_paths {
        if let Ok(raw) = std::fs::read_to_string(&p) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(nid) = val.get("nodeId").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()) {
                    return Some(nid.to_string());
                }
            }
        }
    }
    None
}

fn decode_chunked_body(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let rest = &raw[pos..];
        let Some(crlf_rel) = rest.windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size_line = String::from_utf8_lossy(&rest[..crlf_rel]);
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(chunk_len) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        if chunk_len == 0 {
            break;
        }
        let start = pos + crlf_rel + 2;
        let end = start.saturating_add(chunk_len).min(raw.len());
        out.extend_from_slice(&raw[start..end]);
        pos = end.saturating_add(2);
    }
    out
}

fn local_http_request(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: &str,
    timeout_ms: u64,
) -> Result<(u16, String, String), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms.min(3000)))
        .map_err(|e| e.to_string())?;
    let rw_to = Some(Duration::from_millis(timeout_ms.max(800)));
    let _ = stream.set_read_timeout(rw_to);
    let _ = stream.set_write_timeout(rw_to);

    let mut req = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n", method, path, port);
    let mut has_ct = false;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("content-type") {
            has_ct = true;
        }
        req.push_str(&format!("{}: {}\r\n", k, v));
    }
    let body_bytes = body.as_bytes();
    if matches!(method, "POST" | "PATCH" | "PUT") && !body_bytes.is_empty() {
        if !has_ct {
            req.push_str("Content-Type: application/json\r\n");
        }
        req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    if matches!(method, "POST" | "PATCH" | "PUT") && !body_bytes.is_empty() {
        stream.write_all(body_bytes).map_err(|e| e.to_string())?;
    }

    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                if raw.len() > 2 * 1024 * 1024 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")
        .map(|i| (i, 4))
        .or_else(|| raw.windows(2).position(|w| w == b"\n\n").map(|i| (i, 2)));
    let Some((head_end, sep_len)) = split else {
        return Err("Invalid HTTP response".to_string());
    };
    let head_str = String::from_utf8_lossy(&raw[..head_end]);
    let mut lines = head_str.lines();
    let status_line = lines.next().unwrap_or("");
    let status_code = status_line.split_whitespace().nth(1).and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
    let mut content_type = "application/json".to_string();
    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-type") {
                content_type = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("transfer-encoding") && v.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            }
        }
    }
    let raw_body = &raw[head_end + sep_len..];
    let body_vec = if is_chunked { decode_chunked_body(raw_body) } else { raw_body.to_vec() };
    let body_text = String::from_utf8_lossy(&body_vec).to_string();
    Ok((status_code, content_type, body_text))
}

fn probe_local_agent_json(port: u16, app_dir: Option<&PathBuf>, data_dir_override: Option<&PathBuf>) -> String {
    let base_url = format!("http://127.0.0.1:{}", port);
    let local_token = read_local_auth_token(app_dir, data_dir_override);
    let mut auth_headers: Vec<(String, String)> = Vec::new();
    if let Some(ref tok) = local_token {
        auth_headers.push(("X-TunLink-Local-Token".to_string(), tok.clone()));
    }
    if let Ok((status, _, body)) = local_http_request(port, "GET", "/api/health", &auth_headers, "", 1200) {
        if (200..300).contains(&status) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(body.trim()) {
                if val.get("app").and_then(|v| v.as_str()) == Some("TunLink") {
                    if let Some(node_id) = val.get("nodeId").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        let mut info = serde_json::json!({
                            "app": "TunLink",
                            "nodeId": node_id,
                            "localNodeId": node_id,
                            "nodeName": val.get("nodeName").and_then(|v| v.as_str()).unwrap_or(node_id),
                            "machineId": val.get("machineId").and_then(|v| v.as_str()).unwrap_or(""),
                            "physicalHostId": val.get("physicalHostId").and_then(|v| v.as_str()).unwrap_or(""),
                            "platform": val.get("platform").and_then(|v| v.as_str()).unwrap_or(std::env::consts::OS),
                            "version": val.get("version").and_then(|v| v.as_str()).unwrap_or(APP_VERSION),
                            "localBaseUrl": base_url,
                            "localApiBase": base_url,
                            "localPort": port,
                            "hasLocalAuthToken": local_token.is_some()
                        });
                        if let Ok((a_status, _, a_body)) = local_http_request(port, "GET", "/api/control-acl", &auth_headers, "", 1200) {
                            if (200..300).contains(&a_status) {
                                if let Ok(a_val) = serde_json::from_str::<serde_json::Value>(a_body.trim()) {
                                    let pin_visible = a_val.get("pinVisible").and_then(|v| v.as_bool()).unwrap_or(false);
                                    let pin_val = a_val.get("controlPin").and_then(|v| v.as_str())
                                        .or_else(|| a_val.get("pairPassword").and_then(|v| v.as_str()))
                                        .unwrap_or("")
                                        .trim();
                                    if pin_visible && !pin_val.is_empty() {
                                        info["ownPin"] = serde_json::json!({
                                            "nodeId": a_val.get("nodeId").and_then(|v| v.as_str()).unwrap_or(node_id),
                                            "controlPin": pin_val,
                                            "pairPassword": a_val.get("pairPassword").and_then(|v| v.as_str()).unwrap_or(pin_val),
                                            "permissions": a_val.get("permissions").cloned().unwrap_or_else(|| serde_json::json!([])),
                                            "localBaseUrl": base_url
                                        });
                                    }
                                }
                            }
                        }
                        return serde_json::to_string(&info).unwrap_or_else(|_| "null".to_string());
                    }
                }
            }
        }
    }
    if let Some(fallback_id) = read_persistent_node_id_fallback(app_dir, data_dir_override) {
        let fallback = serde_json::json!({
            "app": "TunLink",
            "nodeId": fallback_id,
            "localNodeId": fallback_id,
            "platform": std::env::consts::OS,
            "localBaseUrl": base_url,
            "localApiBase": base_url,
            "localPort": port,
            "hasLocalAuthToken": local_token.is_some()
        });
        return serde_json::to_string(&fallback).unwrap_or_else(|_| "null".to_string());
    }
    "null".to_string()
}

fn agent_log_path() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let dir = home.join("Library").join("Logs").join("TunLink");
        let _ = std::fs::create_dir_all(&dir);
        return dir.join("agent-desktop.log");
    }
    std::env::temp_dir().join("tunlink-agent-desktop.log")
}

fn read_log_tail(path: &Path, max_chars: usize) -> String {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= max_chars {
        return trimmed.to_string();
    }
    chars[chars.len() - max_chars..].iter().collect()
}

fn health_response_matches(body: &str, expected_node_id: Option<&str>) -> bool {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return false;
    };
    if val.get("status").and_then(|v| v.as_str()) != Some("ok") {
        return false;
    }
    if let Some(exp) = expected_node_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(actual) = val.get("nodeId").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            if actual != exp {
                return false;
            }
        }
    }
    true
}

fn probe_url_health(base_url: &str, timeout_ms: u64, expected_node_id: Option<&str>) -> bool {
    let clean = base_url.trim().trim_end_matches('/');
    let Ok(parsed) = Url::parse(clean) else {
        return false;
    };
    if parsed.scheme() == "http" {
        if let (Some(host), Some(port)) = (parsed.host_str(), parsed.port_or_known_default()) {
            let addr_str = format!("{}:{}", host, port);
            if let Ok(mut addrs) = std::net::ToSocketAddrs::to_socket_addrs(&addr_str) {
                if let Some(addr) = addrs.next() {
                    if let Ok(mut stream) =
                        TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms.min(800)))
                    {
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
                        let _ = stream.set_write_timeout(Some(Duration::from_millis(timeout_ms)));
                        let req = format!(
                            "GET /api/health HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
                            host
                        );
                        if stream.write_all(req.as_bytes()).is_ok() {
                            let mut buf = [0u8; 2048];
                            let mut total = 0usize;
                            while total < buf.len() {
                                match stream.read(&mut buf[total..]) {
                                    Ok(0) | Err(_) => break,
                                    Ok(n) => total += n,
                                }
                            }
                            if total == 0 {
                                return false;
                            }
                            let raw = String::from_utf8_lossy(&buf[..total]);
                            if !raw.starts_with("HTTP/1.") || !raw.contains(" 200 ") {
                                return false;
                            }
                            if let Some((_, body)) = raw.split_once("\r\n\r\n").or_else(|| raw.split_once("\n\n")) {
                                return health_response_matches(body, expected_node_id);
                            }
                            return expected_node_id.is_none();
                        }
                    }
                }
            }
        }
        return false;
    }
    if parsed.scheme() == "https" {
        let curl_bin = if cfg!(target_os = "windows") { "curl.exe" } else { "curl" };
        let health_url = format!("{}/api/health", clean);
        let mut cmd = Command::new(curl_bin);
        #[cfg(target_os = "windows")]
        cmd.arg("--ssl-no-revoke");
        cmd.args(["-fsS", "--connect-timeout", "1", "--max-time", "2"])
            .arg(&health_url)
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if let Ok(out) = cmd.output() {
            if !out.status.success() {
                return false;
            }
            let body = String::from_utf8_lossy(&out.stdout);
            return health_response_matches(&body, expected_node_id);
        }
        return false;
    }
    false
}

fn discover_auto_hubs(
    app_dir: Option<&PathBuf>,
) -> (Option<String>, Option<String>, Option<String>, Vec<AutoHubInfo>) {
    let Some(dir) = app_dir else {
        return (None, None, None, Vec::new());
    };
    let cfg_path = dir.join("data").join("tunlink.config.json");
    let Ok(raw) = std::fs::read_to_string(&cfg_path) else {
        return (None, None, None, Vec::new());
    };
    let Ok(cfg) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return (None, None, None, Vec::new());
    };
    let Some(swarms) = cfg.get("swarms").and_then(|v| v.as_object()) else {
        return (None, None, None, Vec::new());
    };
    let Some(trusted) = cfg.get("trustedPeers").and_then(|v| v.as_object()) else {
        return (None, None, None, Vec::new());
    };
    let self_id = cfg
        .get("nodeId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let own_sid = if self_id.is_empty() {
        String::new()
    } else {
        format!("swarm-{}", self_id)
    };
    let active_sid = cfg
        .get("activeSwarmId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let mut own_peer_count = 0usize;
    for peer in trusted.values() {
        let Some(pobj) = peer.as_object() else { continue };
        match pobj.get("swarmIds").and_then(|v| v.as_array()) {
            None => own_peer_count += 1,
            Some(arr) if arr.is_empty() => own_peer_count += 1,
            Some(arr) => {
                if !own_sid.is_empty() && arr.iter().any(|x| x.as_str() == Some(own_sid.as_str())) {
                    own_peer_count += 1;
                }
            }
        }
    }
    let has_slot_authority = cfg.get("slotAuthority").and_then(|v| v.as_bool()).unwrap_or(false);
    let has_public_url = !cfg
        .get("publicUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .is_empty();
    let has_user_pinned = cfg
        .get("activeSwarmUserPinned")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let is_local_host_active = (active_sid.is_empty() || (!own_sid.is_empty() && active_sid == own_sid))
        && (own_peer_count > 0 || has_slot_authority || has_public_url || has_user_pinned);

    let mut auto_hubs = Vec::new();
    for (sid, sw) in swarms {
        if sw.get("role").and_then(|v| v.as_str()) != Some("member") {
            continue;
        }
        let hub_id = sw
            .get("hubNodeId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let Some(peer) = trusted.get(&hub_id) else {
            continue;
        };
        let mut lan_url = peer
            .get("lanUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
        if lan_url.is_empty() {
            if let Some(ip) = peer.get("lanIp").and_then(|v| v.as_str()) {
                let port = peer.get("httpPort").and_then(|v| v.as_u64()).unwrap_or(DEFAULT_PORT as u64);
                lan_url = format!("http://{}:{}", ip.trim(), port);
            }
        }
        let remote_url = peer
            .get("remoteUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
        if lan_url.is_empty() && remote_url.is_empty() {
            continue;
        }
        let name = sw
            .get("hubNodeName")
            .or_else(|| sw.get("name"))
            .or_else(|| peer.get("nodeName"))
            .and_then(|v| v.as_str())
            .unwrap_or(&hub_id)
            .trim()
            .to_string();
        auto_hubs.push(AutoHubInfo {
            swarm_id: sid.clone(),
            name,
            hub_node_id: hub_id,
            lan_url,
            remote_url,
        });
    }

    auto_hubs.sort_by_key(|h| if h.swarm_id == active_sid { 0 } else { 1 });

    if is_local_host_active {
        return (None, None, None, auto_hubs);
    }

    for h in &auto_hubs {
        if !h.lan_url.is_empty() && probe_url_health(&h.lan_url, 600, Some(&h.hub_node_id)) {
            return (
                Some(h.lan_url.clone()),
                Some(h.name.clone()),
                Some("lan".to_string()),
                auto_hubs,
            );
        }
    }
    for h in &auto_hubs {
        if !h.remote_url.is_empty() && probe_url_health(&h.remote_url, 1500, Some(&h.hub_node_id)) {
            return (
                Some(h.remote_url.clone()),
                Some(h.name.clone()),
                Some("remote".to_string()),
                auto_hubs,
            );
        }
    }
    (None, None, None, auto_hubs)
}

fn trigger_local_update_check(port: u16) -> String {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(2000)) else {
        return "Không kết nối được TunLink Server cục bộ (127.0.0.1:48788).".to_string();
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(25)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let body = "{\"apply\":true}";
    let req = format!(
        "POST /api/update/check HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        port,
        body.len(),
        body
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return "Không gửi được yêu cầu kiểm tra cập nhật.".to_string();
    }
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    if let Some((_, json_part)) = resp.split_once("\r\n\r\n") {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(json_part.trim()) {
            if let Some(msg) = val.get("message").and_then(|v| v.as_str()) {
                return msg.to_string();
            }
            if val.get("updated").and_then(|v| v.as_bool()) == Some(false) {
                return "TunLink đang ở phiên bản mới nhất trên GitHub.".to_string();
            }
            if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
                return format!("Lỗi cập nhật: {}", err);
            }
        }
    }
    "Đã kiểm tra cập nhật GitHub.".to_string()
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn extract_origin(url: &Url) -> String {
    let scheme = url.scheme();
    let host = url.host_str().unwrap_or("127.0.0.1");
    match url.port() {
        Some(p) => format!("{}://{}:{}", scheme, host, p),
        None => format!("{}://{}", scheme, host),
    }
}

fn open_in_os_browser(url: &str) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL phải bắt đầu bằng http:// hoặc https://".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(url).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn is_safe_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'))
}

fn launch_native_rdp(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
    target_name: &str,
) -> Result<(), String> {
    let clean_host = host.trim();
    if !is_safe_host(clean_host) || port == 0 {
        return Err("Địa chỉ hoặc cổng RDP không hợp lệ.".to_string());
    }
    let clean_user = username.trim();
    let clean_pass = password;
    let clean_title = target_name
        .replace(['\r', '\n', '"'], "")
        .trim()
        .to_string();
    let title = if clean_title.is_empty() { clean_host.to_string() } else { clean_title };
    #[cfg(target_os = "windows")]
    {
        if !clean_user.is_empty() && !clean_pass.is_empty() {
            let _ = Command::new("cmdkey.exe")
                .args([
                    &format!("/generic:TERMSRV/{}", clean_host),
                    &format!("/user:{}", clean_user),
                    &format!("/pass:{}", clean_pass),
                ])
                .spawn();
        }
        let target = format!("/v:{}:{}", clean_host, port);
        Command::new("mstsc.exe")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let rdp_url = format!("rdp://full%20address=s:{}:{}", clean_host, port);
        Command::new("open")
            .arg(&rdp_url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        use std::io::Write;
        use std::process::Stdio;
        let mut last_err = String::new();
        for bin in ["xfreerdp3", "xfreerdp"] {
            let mut cmd = Command::new(bin);
            cmd.arg(format!("/v:{}:{}", clean_host, port));
            if !clean_user.is_empty() {
                cmd.arg(format!("/u:{}", clean_user));
            }
            cmd.arg("/d:");
            if !clean_pass.is_empty() {
                cmd.arg("/from-stdin");
                cmd.stdin(Stdio::piped());
            } else {
                cmd.stdin(Stdio::null());
            }
            cmd.args([
                "/cert:ignore",
                "/dynamic-resolution",
                "+clipboard",
                "/gfx",
                &format!("/t:TunLink — {}", title),
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
            match cmd.spawn() {
                Ok(mut child) => {
                    if !clean_pass.is_empty() {
                        if let Some(mut stdin) = child.stdin.take() {
                            let _ = stdin.write_all(format!("{}\n", clean_pass).as_bytes());
                            let _ = stdin.flush();
                        }
                    }
                    return Ok(());
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }
        return Err(format!("Không mở được xfreerdp3/xfreerdp: {}", last_err));
    }
    Ok(())
}

fn open_local_folder(path_str: &str) -> Result<(), String> {
    let p = Path::new(path_str.trim());
    if !p.exists() {
        return Err("Đường dẫn không tồn tại trên máy.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(p)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(p).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(p).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn open_local_terminal(cwd_str: &str) -> Result<(), String> {
    let cwd = if cwd_str.trim().is_empty() {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    } else {
        PathBuf::from(cwd_str.trim())
    };
    if !cwd.is_dir() {
        return Err("Thư mục mở terminal không hợp lệ.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        if Command::new("wt.exe").arg("-d").arg(&cwd).spawn().is_ok() {
            return Ok(());
        }
        let escaped = cwd.to_string_lossy().replace('\'', "''");
        Command::new("powershell.exe")
            .args([
                "-NoExit",
                "-Command",
                &format!("Set-Location -LiteralPath '{}'", escaped),
            ])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-a", "Terminal"])
            .arg(&cwd)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let cwd_str = cwd.to_string_lossy().to_string();
        let launched = Command::new("gnome-terminal")
            .arg(format!("--working-directory={}", cwd_str))
            .spawn()
            .is_ok()
            || Command::new("konsole")
                .args(["--workdir", &cwd_str])
                .spawn()
                .is_ok()
            || Command::new("xfce4-terminal")
                .arg(format!("--working-directory={}", cwd_str))
                .spawn()
                .is_ok()
            || Command::new("kitty")
                .args(["--directory", &cwd_str])
                .spawn()
                .is_ok()
            || Command::new("alacritty")
                .args(["--working-directory", &cwd_str])
                .spawn()
                .is_ok()
            || Command::new("x-terminal-emulator")
                .current_dir(&cwd)
                .spawn()
                .is_ok()
            || Command::new("xterm")
                .current_dir(&cwd)
                .spawn()
                .is_ok();
        if !launched {
            return Err("Không tìm thấy trình giả lập Terminal phù hợp trên Linux.".to_string());
        }
    }
    Ok(())
}

fn resolve_downloads_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Downloads");
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Downloads");
    let _ = std::fs::create_dir_all(&base);
    base
}

fn sanitize_download_name(raw: &str, url_str: &str) -> String {
    let tail = Url::parse(url_str)
        .ok()
        .and_then(|u| {
            u.path_segments()
                .and_then(|segs| segs.filter(|s| !s.is_empty()).last().map(|s| s.to_string()))
        })
        .unwrap_or_default();

    let mut chosen = raw.trim().to_string();
    if chosen.is_empty() {
        chosen = match tail.to_ascii_lowercase().as_str() {
            "windows" => "TunLink-Setup.exe".to_string(),
            "desktop" => "TunLink-Desktop.exe".to_string(),
            "windows-uninstall" => "TunLink-Uninstall.exe".to_string(),
            "linux" => "install-ubuntu.sh".to_string(),
            "linux-deb" => "TunLink-Desktop-amd64.deb".to_string(),
            "linux-tar" => "TunLink-Desktop-linux-x86_64.tar.gz".to_string(),
            "macos" => "install-macos.sh".to_string(),
            "macos-dmg" => "TunLink-Desktop-macos-universal.dmg".to_string(),
            "apk" => "TunLink-Agent.apk".to_string(),
            _ if !tail.is_empty() => tail,
            _ => "TunLink-Download.bin".to_string(),
        };
    }

    let safe: String = chosen
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = safe.trim_matches('.').to_string();
    if trimmed.is_empty() {
        "TunLink-Download.bin".to_string()
    } else {
        trimmed
    }
}

fn unique_download_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(filename);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("TunLink");
    let ext = p.extension().and_then(|e| e.to_str());
    for i in 1..200 {
        let next_name = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, i, e),
            _ => format!("{} ({})", stem, i),
        };
        let next = dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    candidate
}

fn reveal_in_explorer(path: &Path) {
    #[cfg(target_os = "windows")]
    {
        let arg = format!("/select,{}", path.to_string_lossy());
        let _ = Command::new("explorer.exe").arg(arg).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg("-R").arg(path).spawn();
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        if let Some(parent) = path.parent() {
            let _ = Command::new("xdg-open").arg(parent).spawn();
        }
    }
}

fn native_download_file(url_str: &str, filename_hint: &str) -> Result<PathBuf, String> {
    let clean_url = url_str.trim();
    if !clean_url.starts_with("http://") && !clean_url.starts_with("https://") {
        return Err("URL tải xuống không hợp lệ.".to_string());
    }
    let dl_dir = resolve_downloads_dir();
    let safe_name = sanitize_download_name(filename_hint, clean_url);
    let dest = unique_download_path(&dl_dir, &safe_name);

    let curl_bin = if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    };
    let mut cmd = Command::new(curl_bin);
    #[cfg(target_os = "windows")]
    cmd.arg("--ssl-no-revoke");
    cmd.args([
        "-fsSL",
        "--retry",
        "2",
        "--connect-timeout",
        "10",
        "--max-time",
        "120",
        "-o",
    ])
    .arg(&dest)
    .arg(clean_url)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let out = cmd
        .output()
        .map_err(|e| format!("Không chạy được curl để tải file: {}", e))?;
    if !out.status.success() {
        let _ = std::fs::remove_file(&dest);
        let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err_msg.is_empty() {
            format!("Tải xuống thất bại (mã {:?})", out.status.code())
        } else {
            err_msg
        });
    }
    let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    if size == 0 {
        let _ = std::fs::remove_file(&dest);
        return Err("File tải về bị rỗng (0 bytes).".to_string());
    }
    Ok(dest)
}

fn start_node_supervisor(state: Arc<AppState>, app_dir: PathBuf) {
    if state.supervisor_running.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let launcher = app_dir.join("src").join("launcher.mjs");
        let log_file = agent_log_path();

        while !state.exiting.load(Ordering::SeqCst) {
            if probe_local_health(state.local_port) {
                *state.last_error.lock().unwrap() = None;
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            }

            let Some(node_exe) = resolve_node_exe() else {
                *state.last_error.lock().unwrap() = Some(
                    "Không tìm thấy Node.js trên máy này (đã kiểm tra /opt/homebrew/bin, /usr/local/bin, ~/.tunlink/node, ~/.nvm). Hãy cài Node.js 20 LTS (brew install node hoặc https://nodejs.org) rồi bấm Thử khởi động lại Agent.".to_string()
                );
                std::thread::sleep(Duration::from_millis(5000));
                continue;
            };

            let mut cmd = Command::new(&node_exe);
            cmd.arg(&launcher)
                .current_dir(&app_dir)
                .stdin(Stdio::null());

            #[cfg(not(target_os = "windows"))]
            {
                cmd.env("PATH", build_unix_path(&node_exe));
            }
            if let Some(ref ov) = state.data_dir_override {
                cmd.env("TUNLINK_DATA_DIR", ov);
            }

            if let Ok(fh) = std::fs::OpenOptions::new().create(true).append(true).open(&log_file) {
                let err_fh = fh.try_clone().ok();
                cmd.stdout(Stdio::from(fh));
                if let Some(ef) = err_fh {
                    cmd.stderr(Stdio::from(ef));
                } else {
                    cmd.stderr(Stdio::null());
                }
            } else {
                cmd.stdout(Stdio::null()).stderr(Stdio::null());
            }

            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            match cmd.spawn() {
                Ok(child) => {
                    *state.last_error.lock().unwrap() = None;
                    {
                        let mut guard = state.child_proc.lock().unwrap();
                        *guard = Some(child);
                    }
                    let mut exit_code: Option<i32> = None;
                    loop {
                        if state.exiting.load(Ordering::SeqCst) {
                            break;
                        }
                        let exited = {
                            let mut guard = state.child_proc.lock().unwrap();
                            match guard.as_mut() {
                                Some(c) => match c.try_wait() {
                                    Ok(Some(st)) => {
                                        exit_code = st.code();
                                        *guard = None;
                                        true
                                    }
                                    Err(_) => {
                                        *guard = None;
                                        true
                                    }
                                    Ok(None) => false,
                                },
                                None => true,
                            }
                        };
                        if exited {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(450));
                    }
                    if !state.exiting.load(Ordering::SeqCst) && !probe_local_health(state.local_port) {
                        let tail = read_log_tail(&log_file, 400);
                        let code_txt = exit_code.map(|c| c.to_string()).unwrap_or_else(|| "signal".to_string());
                        if !tail.is_empty() {
                            *state.last_error.lock().unwrap() = Some(format!(
                                "TunLink Agent dừng sớm (exit {}): {}",
                                code_txt, tail
                            ));
                        } else {
                            *state.last_error.lock().unwrap() = Some(format!(
                                "TunLink Agent dừng sớm (exit {}). Xem log: {}",
                                code_txt,
                                log_file.to_string_lossy()
                            ));
                        }
                    }
                }
                Err(e) => {
                    *state.last_error.lock().unwrap() = Some(format!(
                        "Không khởi chạy được Node.js ({}): {}",
                        node_exe, e
                    ));
                }
            }

            if state.exiting.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(2500));
        }
        state.supervisor_running.store(false, Ordering::SeqCst);
    });
}

fn start_self_update_watcher(
    state: Arc<AppState>,
    source_exe: PathBuf,
    proxy: tao::event_loop::EventLoopProxy<UserEvent>,
) {
    std::thread::spawn(move || {
        let Some(initial_fp) = file_fingerprint(&source_exe) else {
            return;
        };
        while !state.exiting.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_secs(15));
            if state.exiting.load(Ordering::SeqCst) {
                break;
            }
            if let Some(new_fp) = file_fingerprint(&source_exe) {
                if new_fp != initial_fp {
                    let size = std::fs::metadata(&source_exe).map(|m| m.len()).unwrap_or(0);
                    if size > 100_000 {
                        std::thread::sleep(Duration::from_millis(1500));
                        if file_fingerprint(&source_exe).as_deref() == Some(new_fp.as_str()) {
                            let _ = proxy.send_event(UserEvent::SelfUpdateAvailable(source_exe.clone()));
                            break;
                        }
                    }
                }
            }
        }
    });
}

fn stop_managed_child(state: &AppState) {
    if let Ok(mut guard) = state.child_proc.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

struct CliOptions {
    self_test: bool,
    minimized: bool,
    runtime_copy: bool,
    wait_relaunch: bool,
    source_exe: Option<PathBuf>,
    app_dir: Option<PathBuf>,
    join_hub: Option<String>,
    direct_url: Option<String>,
}

fn parse_cli_args() -> CliOptions {
    let args: Vec<String> = std::env::args().collect();
    let mut opts = CliOptions {
        self_test: false,
        minimized: false,
        runtime_copy: false,
        wait_relaunch: false,
        source_exe: None,
        app_dir: None,
        join_hub: None,
        direct_url: None,
    };
    let mut i = 1;
    while i < args.len() {
        let a = args[i].trim();
        if a == "--self-test" || a == "--version" || a == "-v" {
            opts.self_test = true;
        } else if a == "--minimized" || a == "--tray" {
            opts.minimized = true;
        } else if a == "--runtime-copy" {
            opts.runtime_copy = true;
        } else if a == "--wait-relaunch" {
            opts.wait_relaunch = true;
        } else if a == "--source-exe" && i + 1 < args.len() {
            opts.source_exe = Some(PathBuf::from(args[i + 1].trim()));
            i += 1;
        } else if a == "--app-dir" && i + 1 < args.len() {
            opts.app_dir = Some(PathBuf::from(args[i + 1].trim()));
            i += 1;
        } else if a == "--join" && i + 1 < args.len() {
            opts.join_hub = Some(args[i + 1].trim().to_string());
            i += 1;
        } else if a == "--url" && i + 1 < args.len() {
            opts.direct_url = Some(args[i + 1].trim().to_string());
            i += 1;
        }
        i += 1;
    }
    opts
}

fn build_boot_state(state: &AppState) -> BootStateResponse {
    let (rec_url, rec_name, rec_route, auto_hubs) = discover_auto_hubs(state.app_dir.as_ref());
    BootStateResponse {
        server_mode: state.server_mode.clone(),
        local_healthy: probe_local_health(state.local_port),
        local_url: format!("http://127.0.0.1:{}", state.local_port),
        initial_path: state.initial_path.clone(),
        direct_url: state.direct_url.clone(),
        app_dir: state
            .app_dir
            .as_ref()
            .map(|p| p.to_string_lossy().to_string()),
        active_base_url: state.active_base_url.lock().unwrap().clone(),
        picker_requested: state.picker_requested.load(Ordering::SeqCst),
        recommended_hub_url: rec_url,
        recommended_hub_name: rec_name,
        recommended_hub_route: rec_route,
        auto_hubs,
        error: state.last_error.lock().unwrap().clone(),
    }
}

fn main() {
    let cli = parse_cli_args();
    let (app_dir, data_dir_override) = resolve_tunlink_dir_and_data_override(cli.app_dir.as_ref());
    let already_running = probe_local_health(DEFAULT_PORT);

    if cli.self_test {
        #[cfg(target_os = "windows")]
        unsafe {
            let _ = AttachConsole(0xFFFFFFFF);
        }
        let (rec_url, rec_name, rec_route, _) = discover_auto_hubs(app_dir.as_ref());
        println!("TunLink Desktop v{} (Tao/Wry)", APP_VERSION);
        println!(
            "AppDir: {}",
            app_dir
                .as_ref()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "none (remote-client mode)".to_string())
        );
        println!(
            "NodeExe: {}",
            resolve_node_exe().unwrap_or_else(|| "MISSING".to_string())
        );
        println!("LocalHealth({}): {}", DEFAULT_PORT, already_running);
        if let Some(u) = rec_url {
            println!(
                "RecommendedHub: {} ({}, {})",
                u,
                rec_name.unwrap_or_default(),
                rec_route.unwrap_or_default()
            );
        }
        return;
    }

    if try_stage_and_relaunch_runtime(&cli, app_dir.as_ref()) {
        return;
    }

    #[cfg(windows)]
    let mut instance_guard = ensure_single_instance(cli.wait_relaunch);
    #[cfg(windows)]
    if instance_guard.is_none() {
        return;
    }

    #[cfg(unix)]
    let (mut instance_guard, unix_wake_listener) = match ensure_single_instance_unix(cli.wait_relaunch) {
        Some((g, l)) => (Some(g), l),
        None => return,
    };

    let server_mode = if already_running {
        "attached".to_string()
    } else if app_dir.is_some() {
        "managed".to_string()
    } else {
        "remote-client".to_string()
    };

    let initial_path = match cli.join_hub {
        Some(ref hub) if !hub.is_empty() => format!("/join-swarm?hubUrl={}", percent_encode(hub)),
        _ => "/".to_string(),
    };

    let default_base = cli
        .direct_url
        .as_deref()
        .and_then(|u| Url::parse(u).ok())
        .map(|u| extract_origin(&u))
        .unwrap_or_else(|| format!("http://127.0.0.1:{}", DEFAULT_PORT));

    let state = Arc::new(AppState {
        server_mode: server_mode.clone(),
        local_port: DEFAULT_PORT,
        app_dir: app_dir.clone(),
        data_dir_override,
        initial_path,
        direct_url: cli.direct_url,
        active_base_url: Mutex::new(default_base),
        picker_requested: AtomicBool::new(false),
        on_launcher: AtomicBool::new(true),
        always_on_top: AtomicBool::new(false),
        exiting: AtomicBool::new(false),
        supervisor_running: AtomicBool::new(false),
        child_proc: Mutex::new(None),
        last_error: Mutex::new(None),
    });

    if server_mode == "managed" {
        if let Some(dir) = app_dir.clone() {
            start_node_supervisor(state.clone(), dir);
        }
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(unix)]
    if let Some(listener) = unix_wake_listener {
        let wake_proxy = event_loop.create_proxy();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                drop(stream);
                if wake_proxy.send_event(UserEvent::ShowWindow).is_err() {
                    break;
                }
            }
        });
    }
    let proxy_tray = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |ev| {
        let _ = proxy_tray.send_event(UserEvent::Tray(ev));
    }));
    let proxy_menu = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some(Arc::new(move |ev| {
        let _ = proxy_menu.send_event(UserEvent::Menu(ev));
    })));

    if let Some(ref src_exe) = cli.source_exe {
        start_self_update_watcher(state.clone(), src_exe.clone(), event_loop.create_proxy());
    } else {
        #[cfg(unix)]
        if let Ok(cur_exe) = std::env::current_exe() {
            start_self_update_watcher(state.clone(), cur_exe, event_loop.create_proxy());
        }
    }

    let (win_rgba, win_w, win_h) = decode_png_rgba(include_bytes!("../icons/128x128.png"));
    let win_icon = WindowIcon::from_rgba(win_rgba, win_w, win_h).ok();

    let window = WindowBuilder::new()
        .with_title(WINDOW_TITLE)
        .with_inner_size(LogicalSize::new(1320.0, 860.0))
        .with_min_inner_size(LogicalSize::new(900.0, 620.0))
        .with_visible(!cli.minimized)
        .with_window_icon(win_icon)
        .build(&event_loop)
        .expect("failed to build main window");

    let launcher_url = if cfg!(target_os = "windows") {
        "http://tunlink.localhost/"
    } else {
        "tunlink://localhost/"
    };

    let platform_name = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    let init_bridge_js = DESKTOP_BRIDGE_TEMPLATE
        .replace("__APP_VERSION__", APP_VERSION)
        .replace("__APP_PLATFORM__", platform_name)
        .replace("__LOCAL_AGENT_JSON__", &probe_local_agent_json(state.local_port, state.app_dir.as_ref(), state.data_dir_override.as_ref()));
    let mut web_context = WebContext::new(resolve_webview_data_dir());
    let ipc_proxy = event_loop.create_proxy();
    let dl_start_proxy = event_loop.create_proxy();
    let dl_done_proxy = event_loop.create_proxy();
    let state_for_newwin = state.clone();
    let webview_builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_background_color((11, 15, 25, 255))
        .with_devtools(true)
        .with_initialization_script(init_bridge_js)
        .with_custom_protocol("tunlink".into(), |_id, _req| {
            Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .body(Cow::Borrowed(LAUNCHER_HTML.as_bytes()))
                .unwrap()
        })
        .with_new_window_req_handler(move |url_str, _features| {
            if let Ok(parsed) = Url::parse(&url_str) {
                let req_origin = extract_origin(&parsed);
                let active_origin = state_for_newwin.active_base_url.lock().unwrap().clone();
                if req_origin == active_origin {
                    return NewWindowResponse::Allow;
                }
            }
            let _ = open_in_os_browser(&url_str);
            NewWindowResponse::Deny
        })
        .with_download_started_handler(move |uri, path| {
            let suggested = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let safe_name = sanitize_download_name(suggested, &uri);
            let dest = unique_download_path(&resolve_downloads_dir(), &safe_name);
            *path = dest;
            let _ = dl_start_proxy.send_event(UserEvent::DownloadStatus(format!(
                "⬇️ Đang tải {} vào Downloads...",
                safe_name
            )));
            true
        })
        .with_download_completed_handler(move |uri, path, success| {
            if success {
                if let Some(dest) = path {
                    let _ = dl_done_proxy.send_event(UserEvent::DownloadDone(dest));
                    return;
                }
            }
            let _ = dl_done_proxy.send_event(UserEvent::DownloadStatus(format!(
                "❌ Tải xuống không thành công ({}).",
                uri
            )));
        })
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(req.into_body()));
        })
        .with_url(launcher_url);

    #[cfg(target_os = "linux")]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().expect("tao default_vbox missing");
        webview_builder
            .build_gtk(vbox)
            .expect("failed to build GTK WebView")
    };
    #[cfg(not(target_os = "linux"))]
    let webview = webview_builder
        .build(&window)
        .expect("failed to build WebView");

    #[cfg(target_os = "macos")]
    let macos_app_menu = {
        use tray_icon::menu::Submenu;
        let app_menu = Menu::new();
        let tunlink_sub = Submenu::new("TunLink", true);
        let _ = tunlink_sub.append_items(&[
            &PredefinedMenuItem::about(Some("TunLink Desktop"), None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::hide(None),
            &PredefinedMenuItem::hide_others(None),
            &PredefinedMenuItem::show_all(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::quit(None),
        ]);
        let edit_sub = Submenu::new("Edit", true);
        let _ = edit_sub.append_items(&[
            &PredefinedMenuItem::undo(None),
            &PredefinedMenuItem::redo(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
        ]);
        let win_sub = Submenu::new("Window", true);
        let _ = win_sub.append_items(&[
            &PredefinedMenuItem::minimize(None),
            &PredefinedMenuItem::close_window(None),
        ]);
        let _ = app_menu.append_items(&[&tunlink_sub, &edit_sub, &win_sub]);
        app_menu.init_for_nsapp();
        app_menu
    };

    let build_tray_icon = || -> Option<tray_icon::TrayIcon> {
        let open_dash = MenuItem::with_id("open_dashboard", "🖥️ Mở TunLink Desktop", true, None);
        let open_tunnels = MenuItem::with_id("open_tunnels", "🌐 Quản lý Tunnel & Bảo mật", true, None);
        let open_nas = MenuItem::with_id("open_nas", "☁️ Ổ đĩa NAS & Cloud", true, None);
        let open_chat = MenuItem::with_id("open_chat", "💬 Chat AI Swarm", true, None);
        let sep1 = PredefinedMenuItem::separator();
        let check_upd = MenuItem::with_id("check_update", "🔄 Kiểm tra & Cập nhật tự động", true, None);
        let toggle_pin = MenuItem::with_id("toggle_pin", "📌 Ghim cửa sổ luôn nổi", true, None);
        let open_picker = MenuItem::with_id("open_picker", "⚙️ Đổi Hub / Máy điều khiển", true, None);
        let restart_srv = MenuItem::with_id("restart_server", "♻️ Khởi động lại TunLink Core", true, None);
        let sep2 = PredefinedMenuItem::separator();
        let quit_item = MenuItem::with_id("quit", "🚪 Thoát TunLink", true, None);

        let tray_menu = Menu::with_items(&[
            &open_dash,
            &open_tunnels,
            &open_nas,
            &open_chat,
            &sep1,
            &check_upd,
            &toggle_pin,
            &open_picker,
            &restart_srv,
            &sep2,
            &quit_item,
        ])
        .ok()?;

        let (tray_rgba, tray_w, tray_h) = decode_png_rgba(include_bytes!("../icons/32x32.png"));
        let tray_icon_img = TrayIconImg::from_rgba(tray_rgba, tray_w, tray_h).ok()?;

        TrayIconBuilder::new()
            .with_menu(Box::new(tray_menu))
            .with_tooltip("TunLink — Multi-PC & AI Swarm Portal")
            .with_icon(tray_icon_img)
            .with_menu_on_left_click(cfg!(target_os = "macos"))
            .build()
            .ok()
    };

    let mut tray_initialized = false;
    let mut tray_icon_holder: Option<tray_icon::TrayIcon> = None;

    let restore_window = |win: &tao::window::Window| {
        win.set_minimized(false);
        win.set_visible(true);
        win.set_focus();
    };

    let update_proxy = event_loop.create_proxy();

    event_loop.run(move |event, _, control_flow| {
        #[cfg(target_os = "macos")]
        let _keep_macos_menu = &macos_app_menu;
        *control_flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(tao::event::StartCause::Init) => {
                if !tray_initialized {
                    tray_initialized = true;
                    tray_icon_holder = build_tray_icon();
                }
            }
            #[cfg(target_os = "macos")]
            Event::Reopen { .. } => {
                restore_window(&window);
            }
            Event::UserEvent(UserEvent::ShowWindow) => {
                restore_window(&window);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if tray_icon_holder.is_some() || cfg!(target_os = "macos") {
                    window.set_visible(false);
                } else {
                    state.exiting.store(true, Ordering::SeqCst);
                    stop_managed_child(&state);
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(UserEvent::Tray(TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            })) => {
                restore_window(&window);
            }
            Event::UserEvent(UserEvent::SelfUpdateAvailable(new_exe_path)) => {
                let was_visible = window.is_visible();
                let active_base = state.active_base_url.lock().unwrap().clone();
                state.exiting.store(true, Ordering::SeqCst);
                drop(instance_guard.take());
                drop(tray_icon_holder.take());

                let mut cmd = Command::new(&new_exe_path);
                if let Some(dir) = new_exe_path.parent() {
                    cmd.current_dir(dir);
                }
                cmd.arg("--wait-relaunch");
                if !was_visible {
                    cmd.arg("--minimized");
                }
                if !active_base.starts_with("http://127.0.0.1:") {
                    cmd.arg("--url").arg(&active_base);
                }
                let _ = cmd.spawn();
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::UpdateResult(msg))
            | Event::UserEvent(UserEvent::DownloadStatus(msg)) => {
                if let Ok(json) = serde_json::to_string(&msg) {
                    let _ = webview.evaluate_script(&format!(
                        "window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({});",
                        json
                    ));
                }
            }
            Event::UserEvent(UserEvent::LocalFetchResult(req_id, payload_json)) => {
                if let Ok(req_json) = serde_json::to_string(&req_id) {
                    let _ = webview.evaluate_script(&format!(
                        "window.__onDesktopLocalFetchResult && window.__onDesktopLocalFetchResult({}, {});",
                        req_json, payload_json
                    ));
                }
            }
            Event::UserEvent(UserEvent::PushLocalAgent(agent_json)) => {
                if agent_json != "null" {
                    let _ = webview.evaluate_script(&format!(
                        "(function(){{var info={};try{{if(window.__TUNLINK_DESKTOP__)window.__TUNLINK_DESKTOP__.localAgent=info;}}catch(e){{}}try{{window.dispatchEvent(new CustomEvent('tunlink-desktop-local-agent',{{detail:info}}));}}catch(e){{}}}})();",
                        agent_json
                    ));
                }
            }
            Event::UserEvent(UserEvent::DownloadDone(dest)) => {
                let fname = dest
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("file");
                let msg = format!("✅ Đã tải xong: {} → thư mục Downloads", fname);
                if let Ok(json) = serde_json::to_string(&msg) {
                    let _ = webview.evaluate_script(&format!(
                        "window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({});",
                        json
                    ));
                }
                reveal_in_explorer(&dest);
            }
            Event::UserEvent(UserEvent::Ipc(body)) => {
                if let Ok(msg) = serde_json::from_str::<IpcMessage>(&body) {
                    match msg.cmd.as_str() {
                        "get_boot_state" => {
                            if msg.clear_picker.unwrap_or(false) {
                                state.picker_requested.store(false, Ordering::SeqCst);
                            }
                            let boot = build_boot_state(&state);
                            if let Ok(json) = serde_json::to_string(&boot) {
                                let _ = webview.evaluate_script(&format!(
                                    "window.__onBootState && window.__onBootState({});",
                                    json
                                ));
                            }
                        }
                        "navigate_to_url" => {
                            let raw = msg.url.unwrap_or_default();
                            match Url::parse(raw.trim()) {
                                Ok(parsed) if parsed.scheme() == "http" || parsed.scheme() == "https" => {
                                    *state.active_base_url.lock().unwrap() = extract_origin(&parsed);
                                    state.picker_requested.store(false, Ordering::SeqCst);
                                    state.on_launcher.store(false, Ordering::SeqCst);
                                    let _ = webview.load_url(parsed.as_str());
                                    let p_port = state.local_port;
                                    let a_dir = state.app_dir.clone();
                                    let d_dir = state.data_dir_override.clone();
                                    let tx = update_proxy.clone();
                                    std::thread::spawn(move || {
                                        std::thread::sleep(Duration::from_millis(600));
                                        let j = probe_local_agent_json(p_port, a_dir.as_ref(), d_dir.as_ref());
                                        let _ = tx.send_event(UserEvent::PushLocalAgent(j));
                                    });
                                }
                                Ok(_) => {
                                    if let Ok(err_json) = serde_json::to_string("Chỉ hỗ trợ http:// hoặc https://") {
                                        let _ = webview.evaluate_script(&format!(
                                            "window.__onNavError && window.__onNavError({});",
                                            err_json
                                        ));
                                    }
                                }
                                Err(e) => {
                                    if let Ok(err_json) = serde_json::to_string(&format!("URL không hợp lệ: {}", e)) {
                                        let _ = webview.evaluate_script(&format!(
                                            "window.__onNavError && window.__onNavError({});",
                                            err_json
                                        ));
                                    }
                                }
                            }
                        }
                        "navigate_path" => {
                            let suffix = msg.path.unwrap_or_else(|| "/".to_string());
                            let clean_suffix = if suffix.starts_with('/') {
                                suffix
                            } else {
                                format!("/{}", suffix)
                            };
                            let base = state.active_base_url.lock().unwrap().clone();
                            let target = format!("{}{}", base.trim_end_matches('/'), clean_suffix);
                            state.picker_requested.store(false, Ordering::SeqCst);
                            state.on_launcher.store(false, Ordering::SeqCst);
                            let _ = webview.load_url(&target);
                        }
                        "open_hub_picker" => {
                            state.picker_requested.store(true, Ordering::SeqCst);
                            state.on_launcher.store(true, Ordering::SeqCst);
                            let _ = webview.load_url(launcher_url);
                        }
                        "toggle_always_on_top" => {
                            let next = !state.always_on_top.load(Ordering::SeqCst);
                            state.always_on_top.store(next, Ordering::SeqCst);
                            window.set_always_on_top(next);
                            let _ = webview.evaluate_script(&format!(
                                "window.__onDesktopAlwaysOnTop && window.__onDesktopAlwaysOnTop({});",
                                next
                            ));
                        }
                        "launch_rdp" => {
                            if let Some(h) = msg.host {
                                let _ = launch_native_rdp(
                                    &h,
                                    msg.port.unwrap_or(3389),
                                    msg.username.as_deref().unwrap_or(""),
                                    msg.password.as_deref().unwrap_or(""),
                                    msg.target_name.as_deref().unwrap_or(""),
                                );
                            }
                        }
                        "open_local_folder" => {
                            if let Some(p) = msg.path {
                                let _ = open_local_folder(&p);
                            }
                        }
                        "open_terminal" => {
                            let _ = open_local_terminal(msg.cwd.as_deref().unwrap_or(""));
                        }
                        "download_file" => {
                            if let Some(url_str) = msg.url {
                                let hint = msg.path.unwrap_or_default();
                                let display_name = sanitize_download_name(&hint, &url_str);
                                let tx = update_proxy.clone();
                                std::thread::spawn(move || {
                                    let _ = tx.send_event(UserEvent::DownloadStatus(format!(
                                        "⬇️ Đang tải {} vào Downloads...",
                                        display_name
                                    )));
                                    match native_download_file(&url_str, &hint) {
                                        Ok(dest) => {
                                            let _ = tx.send_event(UserEvent::DownloadDone(dest));
                                        }
                                        Err(e) => {
                                            let _ = tx.send_event(UserEvent::DownloadStatus(
                                                format!("❌ Lỗi tải {}: {}", display_name, e),
                                            ));
                                        }
                                    }
                                });
                            }
                        }
                        "check_update_now" => {
                            let p_port = state.local_port;
                            let tx = update_proxy.clone();
                            std::thread::spawn(move || {
                                let res = trigger_local_update_check(p_port);
                                let _ = tx.send_event(UserEvent::UpdateResult(res));
                            });
                        }
                        "open_external_url" => {
                            if let Some(u) = msg.url {
                                let _ = open_in_os_browser(u.trim());
                            }
                        }
                        "local_api_fetch" => {
                            let req_id = msg.req_id.unwrap_or_default().trim().to_string();
                            let api_path = msg.path.unwrap_or_else(|| "/".to_string()).trim().to_string();
                            let method = msg.method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
                            let headers_val = msg.headers;
                            let body_str = msg.body.unwrap_or_default();
                            let p_port = state.local_port;
                            let a_dir = state.app_dir.clone();
                            let d_dir = state.data_dir_override.clone();
                            let tx = update_proxy.clone();
                            std::thread::spawn(move || {
                                let payload = if !api_path.starts_with('/') || api_path.starts_with("//") {
                                    serde_json::json!({ "ok": false, "status": 400, "transportError": "Invalid local API path" })
                                } else if !matches!(method.as_str(), "GET" | "POST" | "PATCH" | "PUT" | "DELETE") {
                                    serde_json::json!({ "ok": false, "status": 400, "transportError": "Unsupported method" })
                                } else {
                                    let mut req_headers: Vec<(String, String)> = Vec::new();
                                    if let Some(tok) = read_local_auth_token(a_dir.as_ref(), d_dir.as_ref()) {
                                        req_headers.push(("X-TunLink-Local-Token".to_string(), tok));
                                    }
                                    if let Some(obj) = headers_val.and_then(|v| v.as_object().cloned()) {
                                        for (k, v) in obj {
                                            let lk = k.to_ascii_lowercase();
                                            if lk == "content-type" || lk == "accept" {
                                                if let Some(s) = v.as_str() {
                                                    req_headers.push((k, s.to_string()));
                                                }
                                            }
                                        }
                                    }
                                    match local_http_request(p_port, &method, &api_path, &req_headers, &body_str, 15000) {
                                        Ok((status, ct, text)) => serde_json::json!({
                                            "ok": (200..300).contains(&status),
                                            "status": status,
                                            "contentType": ct,
                                            "bodyText": text
                                        }),
                                        Err(e) => serde_json::json!({
                                            "ok": false,
                                            "status": 0,
                                            "transportError": e
                                        }),
                                    }
                                };
                                if !req_id.is_empty() {
                                    if let Ok(pj) = serde_json::to_string(&payload) {
                                        let _ = tx.send_event(UserEvent::LocalFetchResult(req_id, pj));
                                    }
                                }
                            });
                        }
                        "restart_agent" => {
                            *state.last_error.lock().unwrap() = None;
                            stop_managed_child(&state);
                            if let Some(dir) = state.app_dir.clone() {
                                start_node_supervisor(state.clone(), dir);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Event::UserEvent(UserEvent::Menu(menu_ev)) => {
                match menu_ev.id.0.as_str() {
                    "open_dashboard" => {
                        restore_window(&window);
                        if state.picker_requested.load(Ordering::SeqCst)
                            || state.on_launcher.load(Ordering::SeqCst)
                        {
                            let base = state.active_base_url.lock().unwrap().clone();
                            let target = format!("{}/", base.trim_end_matches('/'));
                            state.picker_requested.store(false, Ordering::SeqCst);
                            state.on_launcher.store(false, Ordering::SeqCst);
                            let _ = webview.load_url(&target);
                        }
                    }
                    "open_tunnels" | "open_nas" | "open_chat" => {
                        restore_window(&window);
                        let route = match menu_ev.id.0.as_str() {
                            "open_tunnels" => "/security",
                            "open_nas" => "/cloud",
                            _ => "/chat",
                        };
                        let base = state.active_base_url.lock().unwrap().clone();
                        let target = format!("{}{}", base.trim_end_matches('/'), route);
                        state.picker_requested.store(false, Ordering::SeqCst);
                        state.on_launcher.store(false, Ordering::SeqCst);
                        let _ = webview.load_url(&target);
                    }
                    "check_update" => {
                        restore_window(&window);
                        let p_port = state.local_port;
                        let tx = update_proxy.clone();
                        std::thread::spawn(move || {
                            let res = trigger_local_update_check(p_port);
                            let _ = tx.send_event(UserEvent::UpdateResult(res));
                        });
                    }
                    "toggle_pin" => {
                        restore_window(&window);
                        let next = !state.always_on_top.load(Ordering::SeqCst);
                        state.always_on_top.store(next, Ordering::SeqCst);
                        window.set_always_on_top(next);
                        let _ = webview.evaluate_script(&format!(
                            "window.__onDesktopAlwaysOnTop && window.__onDesktopAlwaysOnTop({});",
                            next
                        ));
                    }
                    "open_picker" => {
                        state.picker_requested.store(true, Ordering::SeqCst);
                        state.on_launcher.store(true, Ordering::SeqCst);
                        restore_window(&window);
                        let _ = webview.load_url(launcher_url);
                    }
                    "restart_server" => {
                        if state.server_mode == "managed" {
                            stop_managed_child(&state);
                        }
                        let _ = webview.evaluate_script("if (window.TunLinkSafeReload) { window.TunLinkSafeReload.beginUpdateReload({ reason: 'desktop-restart', minDelayMs: 6000 }); } else { setTimeout(() => window.location.reload(), 6000); }");
                    }
                    "quit" => {
                        state.exiting.store(true, Ordering::SeqCst);
                        stop_managed_child(&state);
                        drop(tray_icon_holder.take());
                        *control_flow = ControlFlow::Exit;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    });
}
