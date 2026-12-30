#!/usr/bin/env python3
"""TunLink Desktop — Native Ubuntu/Linux Portal (GTK 3 + WebKit2GTK 4.1)."""

import base64
import glob
import json
import mimetypes
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_PORT = 48788
DEFAULT_APP_VERSION = "5.25.190"


def resolve_app_version(app_dir=None) -> str:
    """Read current TunLink version dynamically from package.json so the native topbar never drifts."""
    candidates = []
    if app_dir:
        candidates.append(Path(app_dir) / "package.json")
    try:
        candidates.append(Path(__file__).resolve().parents[2] / "package.json")
    except Exception:
        pass
    for pkg_path in candidates:
        try:
            if pkg_path.is_file():
                data = json.loads(pkg_path.read_text(encoding="utf-8"))
                ver = str(data.get("version") or "").strip()
                if ver:
                    return ver
        except Exception:
            pass
    return DEFAULT_APP_VERSION


APP_VERSION = resolve_app_version()
WINDOW_TITLE = "TunLink — Multi-PC & AI Swarm Portal"

DESKTOP_BRIDGE_TEMPLATE = r"""
(function() {
  window.__TUNLINK_DESKTOP_NATIVE_TOPBAR__ = true;
  try {
    document.documentElement.classList.add('tl-desktop-app', 'tl-native-topbar');
    document.documentElement.style.setProperty('--tl-topbar-h', '0px');
    if (!document.getElementById('tl-native-hide-dup')) {
      const st = document.createElement('style');
      st.id = 'tl-native-hide-dup';
      st.textContent = 'html.tl-native-topbar #tunlink-failsafe-topbar, html.tl-desktop-app #btn-check-update, html.tl-native-topbar #btn-check-update { display: none !important; }';
      (document.head || document.documentElement)?.appendChild(st);
    }
  } catch {}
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
  if (window.location.hostname === 'tunlink.localhost' || window.location.protocol === 'tunlink:') {
    window.__TUNLINK_DESKTOP__ = {
      isDesktop: true,
      hasNativeTopBar: true,
      platform: "linux",
      version: "__APP_VERSION__"
    };
    return;
  }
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
    hasNativeTopBar: true,
    platform: "linux",
    version: "__APP_VERSION__",
    localAgent: __LOCAL_AGENT_JSON__,
    launchRdp(host, port, username, password, targetName, opts) {
      return new Promise((resolve) => {
        const o = opts && typeof opts === 'object' ? opts : {};
        const reqId = 'rdp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const pending = (window.__tunlinkRdpPending = window.__tunlinkRdpPending || {});
        const timer = setTimeout(() => {
          delete pending[reqId];
          resolve({ ok: false, verified: false, code: 'RDP_BRIDGE_TIMEOUT', error: 'Hết thời gian chờ Desktop Bridge mở FreeRDP.' });
        }, 8000);
        pending[reqId] = (payload) => {
          clearTimeout(timer);
          resolve(payload || { ok: false, verified: false, error: 'Không có phản hồi từ Desktop Bridge.' });
        };
        if (!post({
          cmd: 'launch_rdp',
          reqId,
          host: String(host || ''),
          port: Number(port) || 3389,
          username: String(username || ''),
          password: String(password || ''),
          targetName: String(targetName || ''),
          displayMode: String(o.displayMode || ''),
          multiMonitor: Boolean(o.multiMonitor),
          spanMonitors: Boolean(o.spanMonitors),
          fullscreen: Boolean(o.fullscreen),
          monitors: String(o.monitors || ''),
          smartSizing: Boolean(o.smartSizing),
          fitWidth: Number(o.fitWidth) || 0,
          fitHeight: Number(o.fitHeight) || 0,
          monitorsList: Array.isArray(o.monitorsList) ? o.monitorsList : [],
          targetNodeId: String(o.targetNodeId || ''),
          selectedMonitor: String(o.selectedMonitor || o.selectedMonitorConnector || o.selectedMonitorId || '')
        })) {
          clearTimeout(timer);
          delete pending[reqId];
          resolve({ ok: false, verified: false, error: 'Không gửi được lệnh tới Desktop Bridge.' });
        }
      });
    },
    openDetachedWindow(opts) {
      const o = opts && typeof opts === 'object' ? opts : {};
      return post({
        cmd: 'open_detached_window',
        url: String(o.url || ''),
        title: String(o.title || 'TunLink'),
        x: Number.isFinite(Number(o.x)) ? Math.round(Number(o.x)) : null,
        y: Number.isFinite(Number(o.y)) ? Math.round(Number(o.y)) : null,
        width: Number.isFinite(Number(o.width)) ? Math.round(Number(o.width)) : 1280,
        height: Number.isFinite(Number(o.height)) ? Math.round(Number(o.height)) : 820
      });
    },
    localFetch(apiPath, opts) {
      return new Promise((resolve, reject) => {
        const reqId = 'lf-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const pending = (window.__tunlinkLocalFetchPending = window.__tunlinkLocalFetchPending || {});
        const o = opts && typeof opts === 'object' ? opts : {};
        const timer = setTimeout(() => {
          delete pending[reqId];
          reject(new Error('localFetch timeout'));
        }, Number(o.timeoutMs) || 12000);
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
          body: typeof o.body === 'string' ? o.body : (o.body ? JSON.stringify(o.body) : ''),
        })) {
          clearTimeout(timer);
          delete pending[reqId];
          reject(new Error('localFetch IPC unavailable'));
        }
      });
    },
    launchRustDesk(targetId, password) {
      return new Promise((resolve) => {
        const reqId = 'rd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const pending = (window.__tunlinkRustDeskPending = window.__tunlinkRustDeskPending || {});
        const timer = setTimeout(() => {
          delete pending[reqId];
          resolve({ ok: false, verified: false, code: 'RUSTDESK_BRIDGE_TIMEOUT', error: 'Hết thời gian chờ Desktop Bridge mở RustDesk.' });
        }, 6000);
        pending[reqId] = (payload) => {
          clearTimeout(timer);
          resolve(payload || { ok: false, verified: false, error: 'Không có phản hồi từ Desktop Bridge.' });
        };
        if (!post({ cmd: 'launch_rustdesk', reqId, targetId: String(targetId || ''), password: String(password || '') })) {
          clearTimeout(timer);
          delete pending[reqId];
          resolve({ ok: false, verified: false, error: 'Không gửi được lệnh tới Desktop Bridge.' });
        }
      });
    },
    launchCrossDesk(targetId, password, directAddress) { return post({ cmd: 'launch_crossdesk', targetId: String(targetId || ''), password: String(password || ''), directAddress: String(directAddress || '') }); },
    openLocalFolder(path) { return post({ cmd: 'open_local_folder', path: String(path || '') }); },
    openTerminal(cwd) { return post({ cmd: 'open_terminal', cwd: String(cwd || '') }); },
    downloadFile(url, fileName) { return post({ cmd: 'download_file', url: String(url || ''), path: String(fileName || '') }); },
    checkUpdateNow() { return post({ cmd: 'check_update_now' }); },
    toggleAlwaysOnTop() { return post({ cmd: 'toggle_always_on_top' }); },
    openHubPicker() { return post({ cmd: 'open_hub_picker' }); },
    navigatePath(path) { return post({ cmd: 'navigate_path', path: String(path || '/') }); },
    openExternal(url) { return post({ cmd: 'open_external_url', url: String(url || '') }); },
    setNativeTopBarVisible(visible) { return post({ cmd: 'set_native_topbar_visible', visible: Boolean(visible) }); },
    readClipboardMedia() {
      return new Promise((resolve) => {
        const reqId = 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const pending = (window.__tunlinkClipPending = window.__tunlinkClipPending || {});
        const timer = setTimeout(() => {
          delete pending[reqId];
          resolve({ found: false });
        }, 3000);
        pending[reqId] = (payload) => {
          clearTimeout(timer);
          resolve(payload || { found: false });
        };
        if (!post({ cmd: 'read_clipboard_media', reqId })) {
          clearTimeout(timer);
          delete pending[reqId];
          resolve({ found: false });
        }
      });
    }
  };
  window.__onDesktopClipboardMedia = (reqId, payload) => {
    const pending = window.__tunlinkClipPending || {};
    const cb = pending[reqId];
    if (typeof cb === 'function') {
      delete pending[reqId];
      cb(payload);
    }
  };
  window.__onDesktopLaunchRdpResult = (reqId, payload) => {
    const pending = window.__tunlinkRdpPending || {};
    const cb = pending[reqId];
    if (typeof cb === 'function') {
      delete pending[reqId];
      cb(payload);
    }
  };
  window.__onDesktopLaunchRustDeskResult = (reqId, payload) => {
    const pending = window.__tunlinkRustDeskPending || {};
    const cb = pending[reqId];
    if (typeof cb === 'function') {
      delete pending[reqId];
      cb(payload);
    }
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
})();
"""


def parse_cli_args(argv):
    opts = {
        "self_test": False,
        "minimized": False,
        "wait_relaunch": False,
        "app_dir": None,
        "join_hub": None,
        "direct_url": None,
    }
    i = 0
    while i < len(argv):
        a = argv[i].strip()
        if a in ("--self-test", "--version", "-v"):
            opts["self_test"] = True
        elif a in ("--minimized", "--tray"):
            opts["minimized"] = True
        elif a == "--wait-relaunch":
            opts["wait_relaunch"] = True
        elif a == "--app-dir" and i + 1 < len(argv):
            opts["app_dir"] = Path(argv[i + 1].strip())
            i += 1
        elif a == "--join" and i + 1 < len(argv):
            opts["join_hub"] = argv[i + 1].strip()
            i += 1
        elif a == "--url" and i + 1 < len(argv):
            opts["direct_url"] = argv[i + 1].strip()
            i += 1
        i += 1
    return opts


def is_valid_app_dir(path: Path) -> bool:
    return (path / "src" / "launcher.mjs").is_file()


def resolve_tunlink_dir(cli_app_dir):
    if cli_app_dir and is_valid_app_dir(cli_app_dir):
        return cli_app_dir.resolve()
    env_dir = os.environ.get("TUNLINK_DIR")
    if env_dir:
        p = Path(env_dir)
        if is_valid_app_dir(p):
            return p.resolve()

    script_path = Path(__file__).resolve()
    cur = script_path.parent
    for _ in range(5):
        if is_valid_app_dir(cur):
            return cur
        if cur.parent == cur:
            break
        cur = cur.parent

    cwd = Path.cwd()
    cur = cwd
    for _ in range(4):
        if is_valid_app_dir(cur):
            return cur
        if cur.parent == cur:
            break
        cur = cur.parent

    xdg_cfg = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    inst_file = xdg_cfg / "tunlink" / "instance.json"
    if inst_file.is_file():
        try:
            data = json.loads(inst_file.read_text(encoding="utf-8"))
            for key in ("appDir",):
                val = data.get(key)
                if isinstance(val, str) and is_valid_app_dir(Path(val)):
                    return Path(val).resolve()
            data_dir = data.get("canonicalDataDir")
            if isinstance(data_dir, str):
                parent = Path(data_dir).parent
                if is_valid_app_dir(parent):
                    return parent.resolve()
        except Exception:
            pass

    for candidate in (
        Path.home() / "TunLink",
        Path.home() / "tunlink",
        Path("/opt/tunlink"),
        Path("/usr/local/share/tunlink"),
    ):
        if is_valid_app_dir(candidate):
            return candidate.resolve()
    return None


def resolve_launcher_html(app_dir):
    candidates = [
        Path(__file__).resolve().parent.parent / "ui" / "index.html",
        Path("/usr/share/tunlink-desktop/ui/index.html"),
    ]
    if app_dir:
        candidates.insert(0, app_dir / "desktop" / "ui" / "index.html")
    for c in candidates:
        if c.is_file():
            return c.read_text(encoding="utf-8")
    return "<!DOCTYPE html><html><body style='background:#0b0f19;color:#f8fafc;font-family:sans-serif;padding:40px;'><h2>TunLink Desktop</h2><p>Không tìm thấy giao diện launcher.</p></body></html>"


def find_node_exe():
    env_bin = os.environ.get("TUNLINK_NODE_BIN")
    if env_bin and os.path.isfile(env_bin):
        return env_bin
    for fixed in ("/usr/bin/node", "/usr/local/bin/node", "/snap/bin/node"):
        if os.path.isfile(fixed):
            return fixed
    nvm_bins = sorted(glob.glob(str(Path.home() / ".nvm" / "versions" / "node" / "*" / "bin" / "node")))
    if nvm_bins:
        return nvm_bins[-1]
    return shutil.which("node") or "node"


def probe_local_health(port=DEFAULT_PORT):
    url = f"http://127.0.0.1:{port}/api/health"
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=0.6) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def _read_local_auth_token(app_dir=None):
    home = os.path.expanduser("~")
    candidates = []
    if app_dir:
        candidates.append(os.path.join(str(app_dir), "data", ".host-local-token"))
    candidates.append(os.path.join(home, "TunLink", "data", ".host-local-token"))
    candidates.append(os.path.join(home, ".local", "share", "TunLink", "data", ".host-local-token"))
    for p in candidates:
        try:
            if os.path.isfile(p):
                with open(p, "r", encoding="utf-8") as f:
                    val = f.read().strip()
                if len(val) >= 32:
                    return val
        except Exception:
            pass
    return ""


def _read_persistent_node_id_fallback(app_dir=None):
    home = os.path.expanduser("~")
    id_file = os.path.join(home, ".tunlink", "node-id")
    try:
        if os.path.isfile(id_file):
            with open(id_file, "r", encoding="utf-8") as f:
                val = f.read().strip()
            if val:
                return val
    except Exception:
        pass
    cfg_candidates = []
    if app_dir:
        cfg_candidates.append(os.path.join(str(app_dir), "data", "tunlink.config.json"))
    cfg_candidates.append(os.path.join(home, "TunLink", "data", "tunlink.config.json"))
    for p in cfg_candidates:
        try:
            if os.path.isfile(p):
                with open(p, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
                nid = str(cfg.get("nodeId") or "").strip() if isinstance(cfg, dict) else ""
                if nid:
                    return nid
        except Exception:
            pass
    return ""


def probe_local_agent_info(port=DEFAULT_PORT, app_dir=None):
    base_url = f"http://127.0.0.1:{int(port)}"
    url = f"{base_url}/api/health"
    local_token = _read_local_auth_token(app_dir)
    base_headers = {"X-TunLink-Local-Token": local_token} if local_token else {}
    try:
        req = urllib.request.Request(url, headers=base_headers, method="GET")
        with urllib.request.urlopen(req, timeout=0.8) as resp:
            if not (200 <= resp.status < 300):
                return None
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if isinstance(data, dict) and data.get("app") == "TunLink" and data.get("nodeId"):
                nid = str(data.get("nodeId") or "")
                info = {
                    "app": "TunLink",
                    "nodeId": nid,
                    "localNodeId": nid,
                    "nodeName": str(data.get("nodeName") or ""),
                    "machineId": str(data.get("machineId") or ""),
                    "physicalHostId": str(data.get("physicalHostId") or ""),
                    "platform": str(data.get("platform") or "linux"),
                    "version": str(data.get("version") or ""),
                    "localPort": int(port),
                    "localBaseUrl": base_url,
                    "localApiBase": base_url,
                    "hasLocalAuthToken": bool(local_token),
                }
                try:
                    acl_req = urllib.request.Request(f"{base_url}/api/control-acl", headers=base_headers, method="GET")
                    with urllib.request.urlopen(acl_req, timeout=0.8) as acl_resp:
                        if 200 <= acl_resp.status < 300:
                            acl_data = json.loads(acl_resp.read().decode("utf-8", errors="replace"))
                            pin_val = str(acl_data.get("controlPin") or acl_data.get("pairPassword") or "").strip()
                            if acl_data.get("pinVisible") and pin_val:
                                info["ownPin"] = {
                                    "nodeId": str(acl_data.get("nodeId") or info["nodeId"]),
                                    "controlPin": pin_val,
                                    "pairPassword": str(acl_data.get("pairPassword") or pin_val),
                                    "permissions": acl_data.get("permissions") if isinstance(acl_data.get("permissions"), list) else [],
                                    "localBaseUrl": info["localBaseUrl"],
                                }
                except Exception:
                    pass
                return info
    except Exception:
        pass
    fallback_id = _read_persistent_node_id_fallback(app_dir)
    if fallback_id:
        return {
            "app": "TunLink",
            "nodeId": fallback_id,
            "localNodeId": fallback_id,
            "platform": "linux",
            "localPort": int(port),
            "localBaseUrl": base_url,
            "localApiBase": base_url,
            "hasLocalAuthToken": bool(local_token),
        }
    return None


def trigger_local_update_check(port=DEFAULT_PORT):
    url = f"http://127.0.0.1:{port}/api/update/check"
    try:
        req = urllib.request.Request(
            url,
            data=b'{"apply":true}',
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=25) as resp:
            body = resp.read().decode("utf-8", errors="replace").strip()
            data = json.loads(body) if body else {}
            if isinstance(data, dict):
                if data.get("message"):
                    return str(data["message"])
                if data.get("updated") is False:
                    return "TunLink đang ở phiên bản mới nhất trên GitHub."
                if data.get("error"):
                    return f"Lỗi cập nhật: {data['error']}"
    except urllib.error.URLError:
        return "Không kết nối được TunLink Server cục bộ (127.0.0.1:48788)."
    except Exception as exc:
        return f"Lỗi kiểm tra cập nhật: {exc}"
    return "Đã kiểm tra cập nhật GitHub."


def extract_origin(url_str):
    parsed = urllib.parse.urlparse(url_str)
    if not parsed.scheme or not parsed.netloc:
        return f"http://127.0.0.1:{DEFAULT_PORT}"
    return f"{parsed.scheme}://{parsed.netloc}"


def resolve_downloads_dir():
    dl_dir = Path.home() / "Downloads"
    dl_dir.mkdir(parents=True, exist_ok=True)
    return dl_dir


def sanitize_download_name(raw, url_str):
    parsed = urllib.parse.urlparse(url_str)
    segments = [s for s in parsed.path.split("/") if s]
    tail = segments[-1] if segments else ""
    chosen = (raw or "").strip()
    if not chosen:
        mapping = {
            "windows": "TunLink-Setup.exe",
            "desktop": "TunLink-Desktop.exe",
            "windows-uninstall": "TunLink-Uninstall.exe",
            "linux": "install-ubuntu.sh",
            "linux-deb": "TunLink-Desktop-amd64.deb",
            "linux-tar": "TunLink-Desktop-linux-x86_64.tar.gz",
            "macos": "install-macos.sh",
            "macos-dmg": "TunLink-Desktop-macos-universal.dmg",
            "apk": "TunLink-Agent.apk",
        }
        chosen = mapping.get(tail.lower(), tail or "TunLink-Download.bin")
    safe = re.sub(r"[^A-Za-z0-9._-]", "-", chosen).strip(".")
    return safe or "TunLink-Download.bin"


def unique_download_path(directory: Path, filename: str) -> Path:
    candidate = directory / filename
    if not candidate.exists():
        return candidate
    p = Path(filename)
    stem = p.stem or "TunLink"
    ext = p.suffix
    for i in range(1, 200):
        next_name = f"{stem} ({i}){ext}" if ext else f"{stem} ({i})"
        nxt = directory / next_name
        if not nxt.exists():
            return nxt
    return candidate


def open_in_os_browser(url_str):
    clean = (url_str or "").strip()
    if not (clean.startswith("http://") or clean.startswith("https://")):
        return
    cmd = ["gio", "open", clean] if shutil.which("gio") else ["xdg-open", clean]

    def _launch():
        try:
            proc = subprocess.Popen(
                cmd,
                start_new_session=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                pass
        except Exception:
            pass

    threading.Thread(target=_launch, daemon=True).start()


def open_local_folder(path_str):
    p = Path((path_str or "").strip())
    if not p.exists():
        return
    try:
        subprocess.Popen(["xdg-open", str(p)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def open_local_terminal(cwd_str):
    cwd = Path(cwd_str.strip()) if cwd_str and cwd_str.strip() else Path.home()
    if not cwd.is_dir():
        cwd = Path.home()
    cwd_s = str(cwd)
    cmds = [
        (["gnome-terminal", f"--working-directory={cwd_s}"], None),
        (["konsole", "--workdir", cwd_s], None),
        (["xfce4-terminal", f"--working-directory={cwd_s}"], None),
        (["kitty", "--directory", cwd_s], None),
        (["alacritty", "--working-directory", cwd_s], None),
        (["x-terminal-emulator"], cwd_s),
        (["xterm"], cwd_s),
    ]
    for argv, run_cwd in cmds:
        if shutil.which(argv[0]):
            try:
                subprocess.Popen(argv, cwd=run_cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return
            except Exception:
                continue


def launch_native_rdp(host, port, username="", password="", target_name="", multi_monitor=False, span_monitors=False, fullscreen=False, monitors="", smart_sizing=False, fit_width=0, fit_height=0, monitors_list=None, display_mode="", target_node_id="", selected_monitor=""):
    clean_host = (host or "").strip()
    if not clean_host or len(clean_host) > 253 or not re.fullmatch(r"[A-Za-z0-9.:\[\]-]+", clean_host):
        return {"ok": False, "verified": False, "code": "RDP_INVALID_HOST", "error": "Địa chỉ host RDP không hợp lệ."}
    port = int(port or 3389)
    if port <= 0 or port > 65535:
        return {"ok": False, "verified": False, "code": "RDP_INVALID_PORT", "error": "Cổng RDP không hợp lệ."}
    try:
        with socket.create_connection((clean_host, port), timeout=1.8):
            pass
    except Exception as exc:
        return {
            "ok": False,
            "verified": False,
            "code": "RDP_PORT_UNREACHABLE",
            "error": f"Không kết nối được cổng RDP {clean_host}:{port} từ máy này ({exc}).",
        }
    clean_user = str(username or "").strip()
    clean_pass = str(password or "")
    clean_title = re.sub(r'[\r\n"]', "", str(target_name or clean_host)).strip() or clean_host
    rdp_bin = shutil.which("xfreerdp3") or shutil.which("xfreerdp")
    if not rdp_bin:
        return {"ok": False, "verified": False, "code": "FREERDP_NOT_INSTALLED", "error": "Máy này chưa cài xfreerdp3 / xfreerdp."}
    try:
        fw = int(fit_width or 0)
        fh = int(fit_height or 0)
    except Exception:
        fw = 0
        fh = 0
    viewer_script = Path(__file__).resolve().parent / "tunlink-rdp-viewer.py"
    resolved_mode = str(display_mode or ("span" if span_monitors else ("multimon" if multi_monitor else ("fullscreen" if fullscreen else "fit")))).lower()
    if viewer_script.is_file():
        v_args = [
            sys.executable,
            str(viewer_script),
            "--rdp-bin", rdp_bin,
            "--host", clean_host,
            "--port", str(port),
            "--title", clean_title,
            "--mode", resolved_mode,
            "--fit-width", str(fw),
            "--fit-height", str(fh),
            "--monitors-json", json.dumps(monitors_list if isinstance(monitors_list, list) else []),
        ]
        if target_node_id:
            v_args.extend(["--target-node-id", str(target_node_id).strip()])
        if selected_monitor:
            v_args.extend(["--selected-monitor", str(selected_monitor).strip()])
        if clean_user:
            v_args.extend(["--user", clean_user])
        if clean_pass:
            v_args.append("--password-stdin")
        v_env = os.environ.copy()
        v_env["GDK_BACKEND"] = "x11"
        try:
            proc = subprocess.Popen(
                v_args,
                stdin=subprocess.PIPE if clean_pass else subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                env=v_env,
            )
        except Exception as exc:
            return {"ok": False, "verified": False, "code": "RDP_LAUNCH_FAILED", "error": f"Không khởi chạy được RDP Viewer: {exc}"}
        if clean_pass and proc.stdin is not None:
            try:
                proc.stdin.write((clean_pass + "\n").encode("utf-8"))
                proc.stdin.flush()
            except Exception:
                pass
            finally:
                try:
                    proc.stdin.close()
                except Exception:
                    pass
        deadline = time.time() + 1.5
        while time.time() < deadline:
            rc = proc.poll()
            if rc is not None:
                raw_err = ""
                try:
                    raw_err = (proc.stderr.read() or b"").decode("utf-8", errors="replace").strip()
                except Exception:
                    pass
                if clean_pass:
                    raw_err = raw_err.replace(clean_pass, "<redacted>")
                return {
                    "ok": False,
                    "verified": False,
                    "code": "RDP_LAUNCH_FAILED",
                    "error": f"RDP Viewer thoát sớm (code={rc}) khi kết nối {clean_host}:{port}.",
                    "stderr": raw_err[-360:],
                }
            time.sleep(0.15)
        return {
            "ok": True,
            "verified": True,
            "pid": proc.pid,
            "client": f"tunlink-rdp-viewer ({os.path.basename(rdp_bin)})",
            "target": f"{clean_host}:{port}",
            "autoLogin": bool(clean_user and clean_pass),
            "floatingBar": True,
        }

    args = [rdp_bin, f"/v:{clean_host}:{port}"]
    if clean_user:
        args.append(f"/u:{clean_user}")
    args.append("/d:")
    if clean_pass:
        args.append("/from-stdin")
    args.append("/cert:ignore")
    clean_monitors = str(monitors or "").strip()
    valid_monitors = clean_monitors if re.fullmatch(r"\d+(,\d+)*", clean_monitors) else ""
    smart_arg = f"/smart-sizing:{fw}x{fh}" if (640 <= fw <= 7680 and 480 <= fh <= 4320) else "+smart-sizing"
    if span_monitors or multi_monitor:
        args.extend(["+decorations", "+workarea", smart_arg])
    elif fullscreen:
        args.extend([smart_arg if smart_sizing else "/dynamic-resolution", "+f", "/floatbar:sticky:off,default:visible,show:fullscreen"])
        if valid_monitors:
            args.append(f"/monitors:{valid_monitors}")
    elif smart_sizing:
        args.extend(["+decorations", "+workarea", smart_arg])
    else:
        args.append("/dynamic-resolution")
    args.extend(["+clipboard", "/gfx", f"/t:TunLink — {clean_title}"])
    try:
        proc = subprocess.Popen(
            args,
            stdin=subprocess.PIPE if clean_pass else subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
    except Exception as exc:
        return {"ok": False, "verified": False, "code": "RDP_LAUNCH_FAILED", "error": f"Không khởi chạy được FreeRDP: {exc}"}
    if clean_pass and proc.stdin is not None:
        try:
            proc.stdin.write((clean_pass + "\n").encode("utf-8"))
            proc.stdin.flush()
        except Exception:
            pass
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass
    deadline = time.time() + 1.5
    while time.time() < deadline:
        rc = proc.poll()
        if rc is not None:
            raw_err = ""
            try:
                raw_err = (proc.stderr.read() or b"").decode("utf-8", errors="replace").strip()
            except Exception:
                pass
            if clean_pass:
                raw_err = raw_err.replace(clean_pass, "<redacted>")
            raw_err = raw_err[-360:]
            return {
                "ok": False,
                "verified": False,
                "code": "RDP_LAUNCH_FAILED",
                "error": f"FreeRDP thoát sớm (code={rc}) khi kết nối {clean_host}:{port}.",
                "stderr": raw_err,
            }
        time.sleep(0.15)
    return {
        "ok": True,
        "verified": True,
        "pid": proc.pid,
        "client": os.path.basename(rdp_bin),
        "target": f"{clean_host}:{port}",
        "autoLogin": bool(clean_user and clean_pass),
    }


def _handle_local_api_fetch(port, api_path, method="GET", headers=None, body="", app_dir=None):
    clean_path = str(api_path or "").strip()
    if not clean_path.startswith("/") or clean_path.startswith("//"):
        return {"ok": False, "status": 400, "transportError": "Invalid local API path"}
    url = f"http://127.0.0.1:{int(port)}{clean_path}"
    req_method = str(method or "GET").upper()
    if req_method not in ("GET", "POST", "PATCH", "PUT", "DELETE"):
        return {"ok": False, "status": 400, "transportError": "Unsupported method"}
    req_headers = {}
    local_token = _read_local_auth_token(app_dir)
    if local_token:
        req_headers["X-TunLink-Local-Token"] = local_token
    if isinstance(headers, dict):
        for k, v in headers.items():
            lk = str(k).lower()
            if lk in ("content-type", "accept"):
                req_headers[str(k)] = str(v)
    data = None
    if req_method in ("POST", "PATCH", "PUT") and body:
        data = str(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    try:
        req = urllib.request.Request(url, data=data, headers=req_headers, method=req_method)
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return {"ok": 200 <= resp.status < 300, "status": resp.status, "contentType": resp.headers.get("Content-Type", "application/json"), "bodyText": raw}
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read().decode("utf-8", errors="replace")
        except Exception:
            raw = ""
        return {"ok": False, "status": exc.code, "contentType": exc.headers.get("Content-Type", "application/json") if exc.headers else "application/json", "bodyText": raw}
    except Exception as exc:
        return {"ok": False, "status": 0, "transportError": str(exc)}


def _copy_text_clipboard_linux(value):
    val = str(value or "")
    if not val:
        return
    for cmd in (["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
        if shutil.which(cmd[0]):
            try:
                p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                p.communicate(input=val.encode("utf-8"), timeout=2)
                return
            except Exception:
                pass


def launch_native_rustdesk(target_id, password=""):
    clean_id = re.sub(r"\s+", "", str(target_id or "")).strip()
    if not clean_id or len(clean_id) > 128 or not re.fullmatch(r"[A-Za-z0-9._:@-]+", clean_id):
        return {"ok": False, "verified": False, "code": "RUSTDESK_INVALID_TARGET", "error": "RustDesk ID không hợp lệ."}
    bin_path = None
    for cand in (shutil.which("rustdesk"), "/usr/bin/rustdesk", "/usr/local/bin/rustdesk"):
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            bin_path = cand
            break
    args = None
    if bin_path:
        args = [bin_path, "--connect", clean_id]
    else:
        try:
            chk = subprocess.run(["flatpak", "info", "com.rustdesk.RustDesk"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2)
            if chk.returncode == 0:
                args = ["flatpak", "run", "com.rustdesk.RustDesk", "--connect", clean_id]
        except Exception:
            pass
    if not args:
        host_name = socket.gethostname()
        return {
            "ok": False,
            "verified": False,
            "code": "RUSTDESK_NOT_INSTALLED",
            "clientNodeName": host_name,
            "error": f"Máy hiện tại ({host_name}) chưa cài RustDesk.",
        }
    clean_pass = str(password or "").strip()
    if clean_pass:
        args.extend(["--password", clean_pass])
        _copy_text_clipboard_linux(clean_pass)
    try:
        proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=os.environ.copy())
    except Exception as exc:
        return {"ok": False, "verified": False, "code": "RUSTDESK_LAUNCH_FAILED", "error": f"Không mở được RustDesk: {exc}"}
    deadline = time.time() + 1.2
    while time.time() < deadline:
        rc = proc.poll()
        if rc is not None:
            raw_err = ""
            try:
                raw_err = (proc.stderr.read() or b"").decode("utf-8", errors="replace").strip()
            except Exception:
                pass
            if clean_pass:
                raw_err = raw_err.replace(clean_pass, "<redacted>")
            if rc != 0:
                return {"ok": False, "verified": False, "code": "RUSTDESK_LAUNCH_FAILED", "error": f"RustDesk thoát lỗi (code={rc}).", "stderr": raw_err[-300:]}
            break
        time.sleep(0.15)
    return {"ok": True, "verified": True, "pid": proc.pid, "client": "rustdesk", "targetId": clean_id}


def launch_native_crossdesk(target_id="", password="", direct_address=""):
    bin_path = shutil.which("crossdesk")
    if not bin_path:
        return
    subprocess.Popen([bin_path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    clean_pass = str(password or "").strip()
    clip = clean_pass or str(target_id or direct_address or "").strip()
    if clip:
        _copy_text_clipboard_linux(clip)


def native_download_file(url_str, filename_hint):
    clean_url = (url_str or "").strip()
    if not (clean_url.startswith("http://") or clean_url.startswith("https://")):
        raise RuntimeError("URL tải xuống không hợp lệ.")
    dl_dir = resolve_downloads_dir()
    safe_name = sanitize_download_name(filename_hint, clean_url)
    dest = unique_download_path(dl_dir, safe_name)
    try:
        res = subprocess.run(
            ["curl", "-fsSL", "--retry", "2", "--connect-timeout", "10", "--max-time", "120", "-o", str(dest), clean_url],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        if res.returncode != 0:
            if dest.exists():
                dest.unlink(missing_ok=True)
            raise RuntimeError(res.stderr.strip() or f"Tải xuống thất bại (mã {res.returncode})")
    except FileNotFoundError:
        with urllib.request.urlopen(clean_url, timeout=60) as r:
            data = r.read()
        dest.write_bytes(data)
    if not dest.exists() or dest.stat().st_size == 0:
        dest.unlink(missing_ok=True)
        raise RuntimeError("File tải về bị rỗng (0 bytes).")
    return dest


def probe_url_health(base_url: str, timeout_s: float = 0.8, expected_node_id: str | None = None) -> bool:
    clean = (base_url or "").strip().rstrip("/")
    if not (clean.startswith("http://") or clean.startswith("https://")):
        return False
    try:
        req = urllib.request.Request(f"{clean}/api/health", method="GET")
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            if not (200 <= resp.status < 300):
                return False
            raw_body = resp.read(4096)
            data = json.loads(raw_body.decode("utf-8", errors="ignore"))
            if not isinstance(data, dict) or data.get("status") != "ok":
                return False
            exp = str(expected_node_id or "").strip()
            actual = str(data.get("nodeId") or "").strip()
            if exp and actual and actual != exp:
                return False
            return True
    except Exception:
        return False


def discover_auto_hubs(app_dir):
    if not app_dir:
        return (None, None, None, [])
    cfg_path = Path(app_dir) / "data" / "tunlink.config.json"
    if not cfg_path.is_file():
        return (None, None, None, [])
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception:
        return (None, None, None, [])

    swarms = cfg.get("swarms") or {}
    trusted = cfg.get("trustedPeers") or {}
    if not isinstance(swarms, dict) or not isinstance(trusted, dict):
        return (None, None, None, [])

    self_id = str(cfg.get("nodeId") or "").strip()
    own_sid = f"swarm-{self_id}" if self_id else ""
    active_sid = str(cfg.get("activeSwarmId") or "").strip()
    own_peer_count = 0
    for peer in trusted.values():
        if not isinstance(peer, dict):
            continue
        sids = peer.get("swarmIds")
        if not isinstance(sids, list) or len(sids) == 0 or (own_sid and own_sid in sids):
            own_peer_count += 1
    is_local_host_active = (not active_sid or (own_sid and active_sid == own_sid)) and (
        own_peer_count > 0
        or bool(cfg.get("slotAuthority"))
        or bool(str(cfg.get("publicUrl") or "").strip())
        or bool(cfg.get("activeSwarmUserPinned"))
    )

    auto_hubs = []
    for sid, sw in swarms.items():
        if not isinstance(sw, dict) or sw.get("role") != "member":
            continue
        hub_id = str(sw.get("hubNodeId") or "").strip()
        peer = trusted.get(hub_id)
        if not hub_id or not isinstance(peer, dict):
            continue
        lan_url = str(peer.get("lanUrl") or "").strip().rstrip("/")
        if not lan_url and peer.get("lanIp"):
            lan_url = f"http://{peer['lanIp']}:{peer.get('httpPort') or DEFAULT_PORT}"
        remote_url = str(peer.get("remoteUrl") or "").strip().rstrip("/")
        if not lan_url and not remote_url:
            continue
        hub_name = str(sw.get("hubNodeName") or sw.get("name") or peer.get("nodeName") or hub_id).strip()
        auto_hubs.append({
            "swarmId": str(sid),
            "name": hub_name,
            "hubNodeId": hub_id,
            "lanUrl": lan_url,
            "remoteUrl": remote_url,
        })

    if not auto_hubs:
        return (None, None, None, [])

    auto_hubs.sort(key=lambda h: (0 if h["swarmId"] == active_sid else 1))

    if is_local_host_active:
        return (None, None, None, auto_hubs)

    for h in auto_hubs:
        if h["lanUrl"] and probe_url_health(h["lanUrl"], 0.6, expected_node_id=h["hubNodeId"]):
            return (h["lanUrl"], h["name"], "lan", auto_hubs)
    for h in auto_hubs:
        if h["remoteUrl"] and probe_url_health(h["remoteUrl"], 1.5, expected_node_id=h["hubNodeId"]):
            return (h["remoteUrl"], h["name"], "remote", auto_hubs)
    return (None, None, None, auto_hubs)


def desktop_files_fingerprint(app_dir):
    targets = [Path(__file__).resolve()]
    if app_dir:
        targets.append(Path(app_dir) / "desktop" / "ui" / "index.html")
        rust_bin = Path(app_dir) / "desktop" / "dist" / "tunlink-desktop-linux"
        if rust_bin.is_file():
            targets.append(rust_bin)
    parts = []
    for p in targets:
        try:
            st = p.stat()
            parts.append(f"{p.name}:{st.st_ino}:{st.st_size}:{int(st.st_mtime)}")
        except Exception:
            parts.append(f"{p.name}:missing")
    return "|".join(parts)


def resolve_socket_path() -> Path:
    xdg_rt = os.environ.get("XDG_RUNTIME_DIR")
    if xdg_rt and os.path.isdir(xdg_rt):
        return Path(xdg_rt) / "tunlink-desktop.sock"
    return Path(f"/tmp/tunlink-desktop-{os.getuid()}.sock")


def try_wake_existing_instance(sock_path: Path, wait_relaunch: bool = False) -> bool:
    if wait_relaunch:
        for _ in range(25):
            if not sock_path.exists():
                return False
            time.sleep(0.2)
    if not sock_path.exists():
        return False
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(0.8)
            s.connect(str(sock_path))
            s.sendall(b"SHOW\n")
        return True
    except Exception:
        try:
            sock_path.unlink(missing_ok=True)
        except Exception:
            pass
        return False


def main():
    global APP_VERSION
    cli = parse_cli_args(sys.argv[1:])
    app_dir = resolve_tunlink_dir(cli["app_dir"])
    APP_VERSION = resolve_app_version(app_dir)
    already_running = probe_local_health(DEFAULT_PORT)

    if cli["self_test"]:
        rec_url, rec_name, rec_route, _ = discover_auto_hubs(app_dir)
        print(f"TunLink Desktop v{APP_VERSION} (GTK/WebKit2)")
        print(f"AppDir: {app_dir if app_dir else 'none (remote-client mode)'}")
        print(f"LocalHealth({DEFAULT_PORT}): {str(already_running).lower()}")
        if rec_url:
            print(f"RecommendedHub: {rec_url} ({rec_name}, {rec_route})")
        else:
            print("RecommendedHub: none")
        return 0

    sock_path = resolve_socket_path()
    if try_wake_existing_instance(sock_path, wait_relaunch=cli["wait_relaunch"]):
        return 0

    import gi

    gi.require_version("Gdk", "3.0")
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2

    GLib.set_prgname("tunlink")
    GLib.set_application_name("TunLink")
    Gdk.set_program_class("tunlink-desktop")
    Gtk.Window.set_default_icon_name("tunlink")

    AppIndicator = None
    for ns in ("AyatanaAppIndicator3", "AppIndicator3"):
        try:
            gi.require_version(ns, "0.1")
            mod = __import__(f"gi.repository.{ns}", fromlist=[ns])
            AppIndicator = mod
            break
        except Exception:
            continue

    server_mode = "attached" if already_running else ("managed" if app_dir else "remote-client")
    initial_path = (
        f"/join-swarm?hubUrl={urllib.parse.quote(cli['join_hub'], safe='')}"
        if cli["join_hub"]
        else "/"
    )
    default_base = (
        extract_origin(cli["direct_url"])
        if cli["direct_url"]
        else f"http://127.0.0.1:{DEFAULT_PORT}"
    )

    state = {
        "server_mode": server_mode,
        "local_port": DEFAULT_PORT,
        "app_dir": app_dir,
        "initial_path": initial_path,
        "direct_url": cli["direct_url"],
        "active_base_url": default_base,
        "picker_requested": False,
        "on_launcher": True,
        "always_on_top": False,
        "child_windows": [],
        "exiting": False,
        "child_proc": None,
        "last_error": None,
    }
    state_lock = threading.Lock()
    launcher_html = resolve_launcher_html(app_dir)
    launcher_url = "tunlink://localhost/"

    def stop_managed_child():
        with state_lock:
            proc = state["child_proc"]
            state["child_proc"] = None
        if proc and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def supervisor_loop():
        node_exe = find_node_exe()
        launcher = str(app_dir / "src" / "launcher.mjs")
        while not state["exiting"]:
            if probe_local_health(state["local_port"]):
                time.sleep(1.5)
                continue
            try:
                proc = subprocess.Popen(
                    [node_exe, launcher],
                    cwd=str(app_dir),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                with state_lock:
                    state["last_error"] = None
                    state["child_proc"] = proc
                while not state["exiting"]:
                    if proc.poll() is not None:
                        with state_lock:
                            state["child_proc"] = None
                        break
                    time.sleep(0.45)
            except Exception as exc:
                with state_lock:
                    state["last_error"] = f"Không khởi chạy được Node.js ({node_exe}): {exc}"
            if state["exiting"]:
                break
            time.sleep(2.5)

    if server_mode == "managed" and app_dir:
        threading.Thread(target=supervisor_loop, daemon=True).start()

    # Data & cache persistence
    xdg_data = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "tunlink" / "webview"
    xdg_cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "tunlink" / "webview"
    xdg_data.mkdir(parents=True, exist_ok=True)
    xdg_cache.mkdir(parents=True, exist_ok=True)

    data_mgr = WebKit2.WebsiteDataManager(
        base_data_directory=str(xdg_data),
        base_cache_directory=str(xdg_cache),
    )
    web_ctx = WebKit2.WebContext.new_with_website_data_manager(data_mgr)

    # Giu cookie phien dang nhap qua cac lan khoi dong lai app.
    # WebKitGTK mac dinh chi giu cookie trong RAM, nen sau moi lan cap nhat
    # (app tu khoi dong lai) nguoi dung bi bat nhap lai mat khau.
    try:
        cookie_mgr = web_ctx.get_cookie_manager()
        storage_path = str(xdg_data / "cookies.sqlite")
        storage_kind = getattr(getattr(WebKit2, "CookiePersistentStorage", object), "SQLITE", 1)
        cookie_mgr.set_persistent_storage(storage_path, storage_kind)
        try:
            cookie_mgr.set_accept_policy(WebKit2.CookieAcceptPolicy.ALWAYS)
        except Exception:
            pass
    except Exception:
        pass

    def handle_tunlink_scheme(request):
        data = launcher_html.encode("utf-8")
        stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data))
        request.finish(stream, len(data), "text/html; charset=utf-8")

    web_ctx.register_uri_scheme("tunlink", handle_tunlink_scheme)
    sec_mgr = web_ctx.get_security_manager()
    if sec_mgr:
        sec_mgr.register_uri_scheme_as_secure("tunlink")
        sec_mgr.register_uri_scheme_as_cors_enabled("tunlink")

    ucm = WebKit2.UserContentManager()
    ucm.register_script_message_handler("ipc")
    init_js = (
        DESKTOP_BRIDGE_TEMPLATE
        .replace("__APP_VERSION__", APP_VERSION)
        .replace("__LOCAL_AGENT_JSON__", json.dumps(probe_local_agent_info(state["local_port"], state.get("app_dir"))))
    )
    ucm.add_script(
        WebKit2.UserScript(
            init_js,
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserScriptInjectionTime.START,
            None,
            None,
        )
    )

    webview = WebKit2.WebView(web_context=web_ctx, user_content_manager=ucm)
    settings = webview.get_settings()
    settings.set_enable_developer_extras(True)
    settings.set_javascript_can_open_windows_automatically(True)
    try:
        settings.set_javascript_can_access_clipboard(True)
    except Exception:
        pass
    rgba = Gdk.RGBA()
    rgba.parse("#0b0f19")
    webview.set_background_color(rgba)

    window = Gtk.Window(title=WINDOW_TITLE)
    window.set_wmclass("tunlink", "tunlink-desktop")
    window.set_icon_name("tunlink")
    window.set_default_size(1320, 860)
    window.set_size_request(900, 620)
    window.set_position(Gtk.WindowPosition.CENTER)

    icon_candidates = [
        Path(__file__).resolve().parent.parent / "src-tauri" / "icons" / "icon.png",
        Path(__file__).resolve().parent.parent / "src-tauri" / "icons" / "128x128.png",
        Path.home() / ".local" / "share" / "icons" / "hicolor" / "256x256" / "apps" / "tunlink.png",
        Path("/usr/share/icons/hicolor/256x256/apps/tunlink.png"),
    ]
    for ic in icon_candidates:
        if ic.is_file():
            try:
                window.set_icon_from_file(str(ic))
                break
            except Exception:
                pass

    css_provider = Gtk.CssProvider()
    css_provider.load_from_data(b"""
      .tl-native-topbar {
        background-color: #0b1120;
        border-bottom: 1px solid #1e293b;
        padding: 4px 10px;
      }
      .tl-native-btn-back {
        background: #1e293b;
        color: #f8fafc;
        border: 1px solid #475569;
        border-radius: 6px;
        padding: 3px 10px;
        font-weight: 700;
        font-size: 12px;
      }
      .tl-native-btn-back:hover {
        background: #334155;
      }
      .tl-native-btn-home {
        background: #172554;
        color: #bfdbfe;
        border: 1px solid #3b82f6;
        border-radius: 6px;
        padding: 3px 10px;
        font-weight: 700;
        font-size: 12px;
      }
      .tl-native-btn-home:hover {
        background: #1e3a8a;
      }
      .tl-native-btn-update {
        background: #064e3b;
        color: #a7f3d0;
        border: 1px solid #10b981;
        border-radius: 6px;
        padding: 3px 10px;
        font-weight: 700;
        font-size: 12px;
      }
      .tl-native-btn-update:hover {
        background: #065f46;
      }
      .tl-native-btn-reload {
        background: #1e293b;
        color: #e2e8f0;
        border: 1px solid #334155;
        border-radius: 6px;
        padding: 3px 8px;
        font-weight: 700;
        font-size: 12px;
      }
      .tl-native-status {
        color: #94a3b8;
        font-size: 11px;
      }
      .tl-native-btn-profile {
        background: rgba(16, 185, 129, 0.2);
        color: #a7f3d0;
        border: 1px solid rgba(16, 185, 129, 0.5);
        border-radius: 6px;
        padding: 3px 10px;
        font-weight: 700;
        font-size: 12px;
      }
      .tl-native-btn-profile:hover {
        background: rgba(16, 185, 129, 0.34);
      }
    """)
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(),
        css_provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    )

    topbar = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
    topbar.get_style_context().add_class("tl-native-topbar")

    btn_back = Gtk.Button(label="← Quay lại")
    btn_back.get_style_context().add_class("tl-native-btn-back")
    btn_back.set_tooltip_text("Quay lại trang trước (Alt+Left)")
    btn_back.set_sensitive(False)

    btn_home = Gtk.Button(label="🏠 Quay về trang chủ")
    btn_home.get_style_context().add_class("tl-native-btn-home")
    btn_home.set_tooltip_text("Quay về trang chủ TunLink")

    btn_update = Gtk.Button(label="🔄 Cập nhật")
    btn_update.get_style_context().add_class("tl-native-btn-update")
    btn_update.set_tooltip_text("Kiểm tra & cập nhật TunLink từ GitHub ngay")

    btn_reload = Gtk.Button(label="↻")
    btn_reload.get_style_context().add_class("tl-native-btn-reload")
    btn_reload.set_tooltip_text("Tải lại giao diện")

    btn_profile = Gtk.MenuButton(label="🧠 Mặc định (Swarm) ▾")
    btn_profile.get_style_context().add_class("tl-native-btn-profile")
    btn_profile.set_tooltip_text("Chuyển nhanh Profile MCP Memory theo Host Swarm hiện tại")
    profile_menu = Gtk.Menu()
    btn_profile.set_popup(profile_menu)

    lbl_status = Gtk.Label(label="")
    lbl_status.get_style_context().add_class("tl-native-status")
    lbl_status.set_ellipsize(3)

    topbar.pack_start(btn_back, False, False, 0)
    topbar.pack_start(btn_home, False, False, 0)
    topbar.pack_start(btn_update, False, False, 0)
    topbar.pack_start(btn_reload, False, False, 0)
    topbar.pack_end(lbl_status, False, False, 4)
    topbar.pack_end(btn_profile, False, False, 4)

    root_vbox = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
    root_vbox.pack_start(topbar, False, False, 0)
    root_vbox.pack_start(webview, True, True, 0)
    window.add(root_vbox)

    def eval_js(script: str):
        GLib.idle_add(lambda: (webview.evaluate_javascript(script, -1, None, None, None, None), False)[1])

    def restore_window():
        window.deiconify()
        window.show_all()
        window.present()

    def build_boot_state():
        rec_url, rec_name, rec_route, auto_hubs = discover_auto_hubs(state["app_dir"])
        with state_lock:
            return {
                "serverMode": state["server_mode"],
                "localHealthy": probe_local_health(state["local_port"]),
                "localUrl": f"http://127.0.0.1:{state['local_port']}",
                "initialPath": state["initial_path"],
                "directUrl": state["direct_url"],
                "appDir": str(state["app_dir"]) if state["app_dir"] else None,
                "activeBaseUrl": state["active_base_url"],
                "pickerRequested": state["picker_requested"],
                "recommendedHubUrl": rec_url,
                "recommendedHubName": rec_name,
                "recommendedHubRoute": rec_route,
                "autoHubs": auto_hubs,
                "error": state["last_error"],
            }

    def navigate_to(url_str: str):
        parsed = urllib.parse.urlparse(url_str.strip())
        if parsed.scheme not in ("http", "https"):
            eval_js(f"window.__onNavError && window.__onNavError({json.dumps('Chỉ hỗ trợ http:// hoặc https://')});")
            return
        with state_lock:
            state["active_base_url"] = f"{parsed.scheme}://{parsed.netloc}"
            state["picker_requested"] = False
            state["on_launcher"] = False
        GLib.idle_add(lambda: (webview.load_uri(url_str.strip()), False)[1])

    def navigate_path(path_suffix: str):
        clean = path_suffix if path_suffix.startswith("/") else f"/{path_suffix}"
        with state_lock:
            base = state["active_base_url"].rstrip("/")
            state["picker_requested"] = False
            state["on_launcher"] = False
        GLib.idle_add(lambda: (webview.load_uri(f"{base}{clean}"), False)[1])

    def open_hub_picker():
        with state_lock:
            state["picker_requested"] = True
            state["on_launcher"] = True
        restore_window()
        GLib.idle_add(lambda: (webview.load_uri(launcher_url), False)[1])

    def toggle_pin():
        with state_lock:
            nxt = not state["always_on_top"]
            state["always_on_top"] = nxt
        window.set_keep_above(nxt)
        eval_js(f"window.__onDesktopAlwaysOnTop && window.__onDesktopAlwaysOnTop({json.dumps(nxt)});")

    def set_native_status(msg: str):
        GLib.idle_add(lambda: (lbl_status.set_text(str(msg)), False)[1])

    def run_update_check():
        port = state["local_port"]
        GLib.idle_add(lambda: (btn_update.set_sensitive(False), lbl_status.set_text("⏳ Đang kiểm tra cập nhật..."), False)[2])
        def worker():
            res = trigger_local_update_check(port)
            set_native_status(res)
            GLib.idle_add(lambda: (btn_update.set_sensitive(True), False)[1])
            eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(res)});")
            lowered = str(res).lower()
            if "khởi động lại" in lowered or "cập nhật" in lowered and ("đang" in lowered or "v5." in lowered):
                time.sleep(5)
                for _ in range(20):
                    if probe_local_health(port):
                        GLib.idle_add(lambda: (webview.reload_bypass_cache(), False)[1])
                        break
                    time.sleep(1.2)
        threading.Thread(target=worker, daemon=True).start()

    def navigate_home():
        with state_lock:
            base = state["active_base_url"].rstrip("/")
            state["picker_requested"] = False
            state["on_launcher"] = False
        cur_uri = webview.get_uri() or ""
        try:
            reset_js = (
                "(function(){"
                "try{var raw=sessionStorage.getItem('tunlink_workspace_tabs_v1');if(raw){var s=JSON.parse(raw);s.activeId='main';s.splitId='';sessionStorage.setItem('tunlink_workspace_tabs_v1',JSON.stringify(s));}}catch(e){}"
                "try{if(window.TunLinkWorkspaceTabs&&window.TunLinkWorkspaceTabs.goHome)window.TunLinkWorkspaceTabs.goHome();}catch(e){}"
                "try{if(window.TunLinkFailsafeBar&&window.TunLinkFailsafeBar.goHome&&document.getElementById('web-shell')&&!document.getElementById('web-shell').classList.contains('hidden')){window.TunLinkFailsafeBar.goHome();return 'handled';}}catch(e){}"
                "return 'nav';"
                "})();"
            )
            if cur_uri.startswith(base) and urllib.parse.urlparse(cur_uri).path in ("", "/"):
                eval_js(reset_js)
                return
            eval_js(reset_js)
        except Exception:
            pass
        GLib.idle_add(lambda: (webview.load_uri(f"{base}/?go_home=1"), False)[1])

    def go_back_or_home():
        if webview.can_go_back():
            GLib.idle_add(lambda: (webview.go_back(), False)[1])
        else:
            navigate_home()

    def push_local_agent_to_webview():
        port = state["local_port"]
        app_dir = state.get("app_dir")
        def _probe_and_push():
            info = probe_local_agent_info(port, app_dir)
            if not info:
                return
            payload_json = json.dumps(info)
            script = (
                "(function(){"
                f"var info={payload_json};"
                "try{if(window.__TUNLINK_DESKTOP__)window.__TUNLINK_DESKTOP__.localAgent=info;}catch(e){}"
                "try{window.dispatchEvent(new CustomEvent('tunlink-desktop-local-agent',{detail:info}));}catch(e){}"
                "})();"
            )
            eval_js(script)
        threading.Thread(target=_probe_and_push, daemon=True).start()

    def on_load_changed(_wv, load_event):
        btn_back.set_sensitive(webview.can_go_back())
        uri = webview.get_uri() or ""
        if uri:
            try:
                parsed_u = urllib.parse.urlparse(uri)
                p = parsed_u.path or "/"
                with state_lock:
                    active_origin = state["active_base_url"]
                is_launcher = parsed_u.hostname == "tunlink.localhost" or parsed_u.scheme == "tunlink"
                is_external = parsed_u.scheme in ("http", "https") and extract_origin(uri) != active_origin
                is_preview = any(k in p for k in ("/deliverables/", "/files/preview", "/fs/download"))
                if not is_launcher and parsed_u.scheme in ("http", "https") and load_event in (WebKit2.LoadEvent.COMMITTED, WebKit2.LoadEvent.FINISHED):
                    push_local_agent_to_webview()
                if is_launcher or is_external or is_preview:
                    topbar.set_visible(True)
                if is_preview:
                    fname = urllib.parse.unquote(p.rstrip("/").split("/")[-1])
                    lbl_status.set_text(f"📄 {fname} (bấm ← Quay lại để trở về)")
                elif load_event == WebKit2.LoadEvent.FINISHED:
                    lbl_status.set_text("")
            except Exception:
                pass

    def on_load_failed(_wv, _load_event, _failing_uri, _error):
        topbar.set_visible(True)
        return False

    webview.connect("load-changed", on_load_changed)
    webview.connect("load-failed", on_load_failed)
    btn_back.connect("clicked", lambda *_: go_back_or_home())
    btn_home.connect("clicked", lambda *_: navigate_home())
    btn_update.connect("clicked", lambda *_: run_update_check())
    btn_reload.connect("clicked", lambda *_: webview.reload_bypass_cache())

    def quit_app():
        state["exiting"] = True
        stop_managed_child()
        try:
            sock_path.unlink(missing_ok=True)
        except Exception:
            pass
        Gtk.main_quit()

    def on_ipc_message(_ucm, js_result):
        try:
            raw = js_result.get_js_value().to_string()
            msg = json.loads(raw)
        except Exception:
            return
        cmd = msg.get("cmd", "")
        if cmd == "get_boot_state":
            if msg.get("clearPicker"):
                with state_lock:
                    state["picker_requested"] = False
            boot_json = json.dumps(build_boot_state())
            eval_js(f"window.__onBootState && window.__onBootState({boot_json});")
        elif cmd == "navigate_to_url":
            navigate_to(msg.get("url") or "")
        elif cmd == "navigate_path":
            navigate_path(msg.get("path") or "/")
        elif cmd == "open_hub_picker":
            open_hub_picker()
        elif cmd == "toggle_always_on_top":
            toggle_pin()
        elif cmd == "launch_rdp":
            req_id = str(msg.get("reqId") or "").strip()
            disp_mode = str(msg.get("displayMode") or "").strip().lower()
            is_multi = bool(msg.get("multiMonitor")) or disp_mode == "multimon"
            is_span = bool(msg.get("spanMonitors")) or disp_mode == "span"
            is_full = bool(msg.get("fullscreen")) or disp_mode == "fullscreen"
            is_smart = bool(msg.get("smartSizing")) or is_span or disp_mode == "fit"
            rdp_args = (
                msg.get("host") or "",
                msg.get("port") or 3389,
                msg.get("username") or "",
                msg.get("password") or "",
                msg.get("targetName") or "",
                is_multi,
                is_span,
                is_full,
                str(msg.get("monitors") or ""),
                is_smart,
                msg.get("fitWidth") or 0,
                msg.get("fitHeight") or 0,
                msg.get("monitorsList") if isinstance(msg.get("monitorsList"), list) else [],
                disp_mode,
                str(msg.get("targetNodeId") or ""),
                str(msg.get("selectedMonitor") or ""),
            )
            def _rdp_worker():
                res = launch_native_rdp(*rdp_args)
                if req_id:
                    eval_js(f"window.__onDesktopLaunchRdpResult && window.__onDesktopLaunchRdpResult({json.dumps(req_id)}, {json.dumps(res)});")
            threading.Thread(target=_rdp_worker, daemon=True).start()
        elif cmd == "local_api_fetch":
            req_id = str(msg.get("reqId") or "").strip()
            api_path = msg.get("path") or "/"
            method = msg.get("method") or "GET"
            headers = msg.get("headers") if isinstance(msg.get("headers"), dict) else {}
            body = msg.get("body") or ""
            local_port = state["local_port"]
            app_dir = state.get("app_dir")
            def _lf_worker():
                res = _handle_local_api_fetch(local_port, api_path, method, headers, body, app_dir)
                if req_id:
                    eval_js(f"window.__onDesktopLocalFetchResult && window.__onDesktopLocalFetchResult({json.dumps(req_id)}, {json.dumps(res)});")
            threading.Thread(target=_lf_worker, daemon=True).start()
        elif cmd == "launch_rustdesk":
            req_id = str(msg.get("reqId") or "").strip()
            rd_target = msg.get("targetId") or ""
            rd_pass = msg.get("password") or ""
            def _rd_worker():
                res = launch_native_rustdesk(rd_target, rd_pass)
                if req_id:
                    eval_js(f"window.__onDesktopLaunchRustDeskResult && window.__onDesktopLaunchRustDeskResult({json.dumps(req_id)}, {json.dumps(res)});")
            threading.Thread(target=_rd_worker, daemon=True).start()
        elif cmd == "launch_crossdesk":
            launch_native_crossdesk(msg.get("targetId") or "", msg.get("password") or "", msg.get("directAddress") or "")
        elif cmd == "open_local_folder":
            open_local_folder(msg.get("path") or "")
        elif cmd == "open_terminal":
            open_local_terminal(msg.get("cwd") or "")
        elif cmd == "download_file":
            url_str = msg.get("url") or ""
            hint = msg.get("path") or ""
            display_name = sanitize_download_name(hint, url_str)
            def dl_worker():
                eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(f'⬇️ Đang tải {display_name} vào Downloads...')});")
                try:
                    dest = native_download_file(url_str, hint)
                    ok_msg = f"✅ Đã tải xong: {dest.name} → thư mục Downloads"
                    eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(ok_msg)});")
                    open_local_folder(str(dest.parent))
                except Exception as exc:
                    err_msg = f"❌ Lỗi tải {display_name}: {exc}"
                    eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(err_msg)});")
            threading.Thread(target=dl_worker, daemon=True).start()
        elif cmd == "check_update_now":
            run_update_check()
        elif cmd == "open_external_url":
            open_in_os_browser((msg.get("url") or "").strip())
        elif cmd == "open_detached_window":
            target_url = str(msg.get("url") or "").strip()
            win_title = str(msg.get("title") or WINDOW_TITLE).strip()
            wx = msg.get("x")
            wy = msg.get("y")
            ww = int(msg.get("width") or 1280)
            wh = int(msg.get("height") or 820)
            GLib.idle_add(lambda u=target_url, t=win_title, x=wx, y=wy, w=ww, h=wh: (spawn_detached_window(u, t, x, y, w, h), False)[1])
        elif cmd == "set_native_topbar_visible":
            vis = bool(msg.get("visible", True))
            GLib.idle_add(lambda v=vis: (topbar.set_visible(v), False)[1])
        elif cmd == "sync_memory_profiles":
            profiles = msg.get("profiles") if isinstance(msg.get("profiles"), list) else []
            active_slug = str(msg.get("activeSlug") or "default").strip()
            host_name = str(msg.get("hostName") or "").strip()

            def rebuild_profile_menu():
                for child in profile_menu.get_children():
                    profile_menu.remove(child)
                active_label = active_slug or "Mặc định (Swarm)"
                for p in profiles:
                    slug = str(p.get("slug") or "default")
                    name = str(p.get("name") or slug)
                    is_iso = p.get("storageMode") == "isolated-db"
                    is_act = slug == active_slug
                    if is_act:
                        active_label = name
                    prefix = "✅ " if is_act else ("🔒 " if is_iso else "🔗 ")
                    mi = Gtk.MenuItem(label=f"{prefix}{name}")
                    mi.connect("activate", lambda _w, s=slug: eval_js(f"window.selectMcpMemoryProfile && window.selectMcpMemoryProfile({json.dumps(s)});"))
                    profile_menu.append(mi)
                if profiles:
                    profile_menu.append(Gtk.SeparatorMenuItem())
                mi_new = Gtk.MenuItem(label="➕ Tạo Profile mới")
                mi_new.connect("activate", lambda *_: eval_js("window.openMcpMemoryProfileCreator ? window.openMcpMemoryProfileCreator() : window.location.assign('/memory?create=1');"))
                profile_menu.append(mi_new)
                mi_mgr = Gtk.MenuItem(label="⚙️ Quản lý hồ sơ")
                mi_mgr.connect("activate", lambda *_: eval_js("window.openMcpMemoryProfileManager ? window.openMcpMemoryProfileManager() : (window.switchWorkspaceTab ? window.switchWorkspaceTab('tab-memory') : window.location.assign('/memory'));"))
                profile_menu.append(mi_mgr)
                profile_menu.show_all()
                btn_profile.set_label(f"🧠 {active_label} ▾")
                if host_name:
                    btn_profile.set_tooltip_text(f"Profile MCP Memory (Host: {host_name})")
                return False

            GLib.idle_add(rebuild_profile_menu)
        elif cmd == "read_clipboard_media":
            req_id = str(msg.get("reqId") or "")
            def read_clip_gtk():
                payload = {"found": False}
                try:
                    cb = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
                    pix = cb.wait_for_image()
                    if pix is not None:
                        ok, buf = pix.save_to_bufferv("png", [], [])
                        if ok and buf:
                            b64 = base64.b64encode(buf).decode("ascii")
                            payload = {
                                "found": True,
                                "mimeType": "image/png",
                                "fileName": "clipboard-image.png",
                                "dataBase64": f"data:image/png;base64,{b64}",
                            }
                    if not payload.get("found"):
                        uris = cb.wait_for_uris() or []
                        for raw_u in uris:
                            if not isinstance(raw_u, str) or not raw_u.startswith("file://"):
                                continue
                            local_p = urllib.parse.unquote(urllib.parse.urlparse(raw_u).path or "")
                            if local_p and os.path.isfile(local_p):
                                sz = os.path.getsize(local_p)
                                if 0 < sz <= 16 * 1024 * 1024:
                                    mt, _ = mimetypes.guess_type(local_p)
                                    if mt and mt.startswith("image/"):
                                        with open(local_p, "rb") as fh:
                                            b64 = base64.b64encode(fh.read()).decode("ascii")
                                        payload = {
                                            "found": True,
                                            "mimeType": mt,
                                            "fileName": os.path.basename(local_p),
                                            "dataBase64": f"data:{mt};base64,{b64}",
                                        }
                                        break
                except Exception:
                    payload = {"found": False}
                eval_js(f"window.__onDesktopClipboardMedia && window.__onDesktopClipboardMedia({json.dumps(req_id)}, {json.dumps(payload)});")
            GLib.idle_add(lambda: (read_clip_gtk(), False)[1])

    ucm.connect("script-message-received::ipc", on_ipc_message)

    def spawn_detached_window(target_url, title=WINDOW_TITLE, x=None, y=None, width=1280, height=820):
        try:
            u = str(target_url or "").strip()
            if not (u.startswith("http://") or u.startswith("https://")):
                return False
            child_win = Gtk.Window(title=title or WINDOW_TITLE)
            child_win.set_wmclass("tunlink", "tunlink-desktop")
            child_win.set_icon_name("tunlink")
            for ic in icon_candidates:
                if ic.is_file():
                    try:
                        child_win.set_icon_from_file(str(ic))
                        break
                    except Exception:
                        pass
            child_win.set_default_size(max(720, min(int(width or 1280), 2560)), max(500, min(int(height or 820), 1600)))
            if x is not None and y is not None:
                try:
                    child_win.move(max(0, int(x)), max(0, int(y)))
                except Exception:
                    pass
            child_ucm = WebKit2.UserContentManager()
            child_ucm.register_script_message_handler("ipc")
            child_ucm.add_script(
                WebKit2.UserScript(
                    init_js,
                    WebKit2.UserContentInjectedFrames.TOP_FRAME,
                    WebKit2.UserScriptInjectionTime.START,
                    None,
                    None,
                )
            )
            child_ucm.connect("script-message-received::ipc", on_ipc_message)
            child_wv = WebKit2.WebView(web_context=web_ctx, user_content_manager=child_ucm)
            c_settings = child_wv.get_settings()
            c_settings.set_enable_developer_extras(True)
            c_settings.set_javascript_can_open_windows_automatically(True)
            try:
                c_settings.set_javascript_can_access_clipboard(True)
            except Exception:
                pass
            c_rgba = Gdk.RGBA()
            c_rgba.parse("#0b0f19")
            child_wv.set_background_color(c_rgba)
            child_wv.connect("create", on_create_window)
            child_wv.connect("close", lambda _wv: child_win.destroy())

            def _on_child_key_press(_w, ev):
                ctrl = bool(ev.state & Gdk.ModifierType.CONTROL_MASK)
                key = (Gdk.keyval_name(ev.keyval) or "").lower()
                if ctrl and key == "w":
                    child_win.destroy()
                    return True
                return False

            child_win.connect("key-press-event", _on_child_key_press)
            child_win.add(child_wv)
            state["child_windows"].append(child_win)

            def _on_child_destroy(_w):
                try:
                    if _w in state["child_windows"]:
                        state["child_windows"].remove(_w)
                except Exception:
                    pass

            child_win.connect("destroy", _on_child_destroy)
            child_wv.load_uri(u)
            child_win.show_all()
            child_win.present()
            return True
        except Exception as exc:
            sys.stderr.write(f"[TunLink Desktop] spawn_detached_window failed: {exc}\n")
            traceback.print_exc(file=sys.stderr)
            return False

    def on_create_window(_wv, nav_action):
        req = nav_action.get_request()
        uri = req.get_uri() if req else ""
        if uri:
            if (uri.startswith("http://") or uri.startswith("https://")) and "detached=1" in uri:
                spawn_detached_window(uri)
                return None
            with state_lock:
                active_origin = state["active_base_url"]
            if extract_origin(uri) == active_origin:
                webview.load_uri(uri)
            else:
                open_in_os_browser(uri)
        return None

    webview.connect("create", on_create_window)

    def on_download_started(_ctx, download):
        req = download.get_request()
        uri = req.get_uri() if req else ""
        suggested = download.get_suggested_filename() or ""
        safe_name = sanitize_download_name(suggested, uri)
        dest = unique_download_path(resolve_downloads_dir(), safe_name)
        download.set_destination(dest.as_uri())
        eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(f'⬇️ Đang tải {safe_name} vào Downloads...')});")

        def on_finished(_dl):
            ok_msg = f"✅ Đã tải xong: {dest.name} → thư mục Downloads"
            eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(ok_msg)});")
            open_local_folder(str(dest.parent))

        def on_failed(_dl, _err):
            eval_js(f"window.__onDesktopUpdateResult && window.__onDesktopUpdateResult({json.dumps(f'❌ Tải xuống không thành công ({uri}).')});")

        download.connect("finished", on_finished)
        download.connect("failed", on_failed)

    web_ctx.connect("download-started", on_download_started)

    # Keyboard shortcuts
    def on_key_press(_win, ev):
        ctrl = bool(ev.state & Gdk.ModifierType.CONTROL_MASK)
        shift = bool(ev.state & Gdk.ModifierType.SHIFT_MASK)
        key = Gdk.keyval_name(ev.keyval) or ""
        if (ev.state & Gdk.ModifierType.MOD1_MASK) and key == "Left":
            go_back_or_home()
            return True
        if ctrl and shift and key.lower() == "h":
            open_hub_picker()
            return True
        if ctrl and shift and key.lower() == "p":
            toggle_pin()
            return True
        if (ctrl and key.lower() == "r") or key == "F5":
            webview.reload()
            return True
        if key == "F12":
            webview.get_inspector().show()
            return True
        if ctrl and key.lower() == "q":
            quit_app()
            return True
        return False

    window.connect("key-press-event", on_key_press)

    # System tray via AyatanaAppIndicator3 / AppIndicator3 (if available)
    indicator_holder = None
    if AppIndicator is not None:
        try:
            ind_cls = getattr(AppIndicator, "Indicator")
            cat = getattr(AppIndicator, "IndicatorCategory").APPLICATION_STATUS
            status_active = getattr(AppIndicator, "IndicatorStatus").ACTIVE
            icon_name = "tunlink"
            theme = Gtk.IconTheme.get_default()
            if not (theme and theme.has_icon("tunlink")):
                for ic in icon_candidates:
                    if ic.is_file():
                        icon_name = str(ic)
                        break
            ind = ind_cls.new("tunlink-desktop", icon_name, cat)
            ind.set_status(status_active)
            ind.set_title("TunLink")

            menu = Gtk.Menu()
            entries = [
                ("🖥️ Mở TunLink Desktop", lambda *_: (restore_window(), navigate_path("/")) if state["on_launcher"] else restore_window()),
                ("🌐 Quản lý Tunnel & Bảo mật", lambda *_: (restore_window(), navigate_path("/security"))),
                ("☁️ Ổ đĩa NAS & Cloud", lambda *_: (restore_window(), navigate_path("/cloud"))),
                ("💬 Chat AI Swarm", lambda *_: (restore_window(), navigate_path("/chat"))),
                None,
                ("🔄 Kiểm tra & Cập nhật tự động", lambda *_: (restore_window(), run_update_check())),
                ("📌 Ghim cửa sổ luôn nổi", lambda *_: (restore_window(), toggle_pin())),
                ("⚙️ Đổi Hub / Máy điều khiển", lambda *_: open_hub_picker()),
                ("♻️ Khởi động lại TunLink Core", lambda *_: (stop_managed_child(), webview.reload())),
                None,
                ("🚪 Thoát TunLink", lambda *_: quit_app()),
            ]
            for item_def in entries:
                if item_def is None:
                    menu.append(Gtk.SeparatorMenuItem())
                else:
                    label, cb = item_def
                    mi = Gtk.MenuItem(label=label)
                    mi.connect("activate", cb)
                    menu.append(mi)
            menu.show_all()
            ind.set_menu(menu)
            indicator_holder = ind
        except Exception:
            indicator_holder = None

    def on_delete_event(_win, _ev):
        if indicator_holder is not None:
            window.hide()
            return True
        quit_app()
        return False

    window.connect("delete-event", on_delete_event)

    # Single-instance wake listener
    try:
        sock_path.unlink(missing_ok=True)
        srv_sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv_sock.bind(str(sock_path))
        srv_sock.listen(5)

        def wake_listener():
            while not state["exiting"]:
                try:
                    conn, _ = srv_sock.accept()
                    conn.close()
                    GLib.idle_add(lambda: (restore_window(), False)[1])
                except Exception:
                    break
        threading.Thread(target=wake_listener, daemon=True).start()
    except Exception:
        pass

    signal.signal(signal.SIGINT, lambda *_: GLib.idle_add(quit_app))
    signal.signal(signal.SIGTERM, lambda *_: GLib.idle_add(quit_app))

    def self_update_watcher_loop():
        initial_fp = desktop_files_fingerprint(app_dir)
        last_ver = resolve_app_version(app_dir)
        while not state["exiting"]:
            time.sleep(15)
            if state["exiting"]:
                break
            cur_ver = resolve_app_version(app_dir)
            if cur_ver and cur_ver != last_ver:
                last_ver = cur_ver
                set_native_status(f"TunLink Desktop v{cur_ver}")
                eval_js(
                    f"try {{ if (window.__TUNLINK_DESKTOP__) window.__TUNLINK_DESKTOP__.version = {json.dumps(cur_ver)}; }} catch {{}}"
                )
            cur_fp = desktop_files_fingerprint(app_dir)
            if cur_fp != initial_fp:
                time.sleep(1.5)
                if state["exiting"]:
                    break
                if desktop_files_fingerprint(app_dir) == cur_fp:
                    eval_js(
                        "window.__onDesktopUpdateResult && window.__onDesktopUpdateResult('🔄 Phát hiện bản TunLink Desktop mới — đang tự khởi động lại...');"
                    )
                    time.sleep(0.6)
                    with state_lock:
                        active_base = state["active_base_url"]
                        was_visible = window.get_visible()
                        state["exiting"] = True
                    stop_managed_child()
                    try:
                        sock_path.unlink(missing_ok=True)
                    except Exception:
                        pass
                    wrapper = Path(__file__).resolve().parent / "tunlink-desktop"
                    cmd = [str(wrapper if wrapper.is_file() else Path(__file__).resolve()), "--wait-relaunch"]
                    if not was_visible:
                        cmd.append("--minimized")
                    if active_base and not active_base.startswith("http://127.0.0.1:"):
                        cmd.extend(["--url", active_base])
                    try:
                        subprocess.Popen(cmd, start_new_session=True)
                    except Exception:
                        pass
                    GLib.idle_add(Gtk.main_quit)
                    break

    threading.Thread(target=self_update_watcher_loop, daemon=True).start()

    webview.load_uri(launcher_url)
    if not cli["minimized"]:
        window.show_all()
    else:
        webview.show()

    Gtk.main()
    return 0


def _write_crash_log(err_text: str):
    try:
        log_dir = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "tunlink"
        log_dir.mkdir(parents=True, exist_ok=True)
        (log_dir / "desktop.log").write_text(err_text, encoding="utf-8")
    except Exception:
        pass


if __name__ == "__main__":
    try:
        sys.exit(main() or 0)
    except Exception:
        tb = traceback.format_exc()
        sys.stderr.write(tb)
        _write_crash_log(tb)
        sys.exit(1)
