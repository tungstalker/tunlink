#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::io::{Cursor, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Icon as WindowIcon, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon as TrayIconImg, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use url::Url;
use wry::http::Response;
use wry::WebViewBuilder;

const DEFAULT_PORT: u16 = 48788;
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const WINDOW_TITLE: &str = "TunLink — Multi-PC & AI Swarm Portal";
const LAUNCHER_HTML: &str = include_str!("../../ui/index.html");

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
    #[cfg(target_os = "windows")]
    handle: isize,
}

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        if self.handle != 0 {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }
}

fn ensure_single_instance() -> Option<SingleInstanceGuard> {
    #[cfg(target_os = "windows")]
    {
        let mutex_name = to_wide_null("Global\\TunLinkDesktopWindowMutex");
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 1, mutex_name.as_ptr());
            let err = GetLastError();
            if err == ERROR_ALREADY_EXISTS || (handle == 0 && err == ERROR_ACCESS_DENIED) {
                if handle != 0 {
                    let _ = CloseHandle(handle);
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
            Some(SingleInstanceGuard { handle })
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Some(SingleInstanceGuard {})
    }
}

fn resolve_webview_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|p| p.join("TunLink").join("WebView2"));
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|p| p.join(".local").join("share").join("tunlink").join("webview"));

    if let Some(ref dir) = base {
        let _ = std::fs::create_dir_all(dir);
    }
    base
}

enum UserEvent {
    Tray(TrayIconEvent),
    Menu(MenuEvent),
    Ipc(String),
}

struct AppState {
    server_mode: String,
    local_port: u16,
    app_dir: Option<PathBuf>,
    initial_path: String,
    direct_url: Option<String>,
    active_base_url: Mutex<String>,
    picker_requested: AtomicBool,
    on_launcher: AtomicBool,
    exiting: AtomicBool,
    child_proc: Mutex<Option<Child>>,
    last_error: Mutex<Option<String>>,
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
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IpcMessage {
    cmd: String,
    url: Option<String>,
    clear_picker: Option<bool>,
}

fn decode_png_rgba(bytes: &[u8]) -> (Vec<u8>, u32, u32) {
    let decoder = png::Decoder::new(Cursor::new(bytes));
    let mut reader = decoder.read_info().expect("invalid embedded PNG icon");
    let mut buf = vec![0; reader.output_buffer_size().expect("valid PNG buffer size")];
    let info = reader.next_frame(&mut buf).expect("failed to decode PNG frame");
    buf.truncate(info.buffer_size());
    (buf, info.width, info.height)
}

fn resolve_tunlink_dir() -> Option<PathBuf> {
    if let Some(env_dir) = std::env::var_os("TUNLINK_DIR") {
        let p = PathBuf::from(env_dir);
        if p.join("src").join("launcher.mjs").is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..5 {
            if let Some(dir) = cur {
                if dir.join("src").join("launcher.mjs").is_file() {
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
                if dir.join("src").join("launcher.mjs").is_file() {
                    return Some(dir);
                }
                cur = dir.parent().map(|p| p.to_path_buf());
            } else {
                break;
            }
        }
    }
    None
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

fn start_node_supervisor(state: Arc<AppState>, app_dir: PathBuf) {
    std::thread::spawn(move || {
        let node_exe = find_node_exe();
        let launcher = app_dir.join("src").join("launcher.mjs");

        while !state.exiting.load(Ordering::SeqCst) {
            if probe_local_health(state.local_port) {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            }

            let mut cmd = Command::new(&node_exe);
            cmd.arg(&launcher)
                .current_dir(&app_dir)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());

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
                    loop {
                        if state.exiting.load(Ordering::SeqCst) {
                            break;
                        }
                        let exited = {
                            let mut guard = state.child_proc.lock().unwrap();
                            match guard.as_mut() {
                                Some(c) => match c.try_wait() {
                                    Ok(Some(_)) | Err(_) => {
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
    join_hub: Option<String>,
    direct_url: Option<String>,
}

fn parse_cli_args() -> CliOptions {
    let args: Vec<String> = std::env::args().collect();
    let mut opts = CliOptions {
        self_test: false,
        minimized: false,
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
        error: state.last_error.lock().unwrap().clone(),
    }
}

fn main() {
    let cli = parse_cli_args();
    let app_dir = resolve_tunlink_dir();
    let already_running = probe_local_health(DEFAULT_PORT);

    if cli.self_test {
        #[cfg(target_os = "windows")]
        unsafe {
            let _ = AttachConsole(0xFFFFFFFF);
        }
        println!("TunLink Desktop v{} (Tao/Wry)", APP_VERSION);
        println!(
            "AppDir: {}",
            app_dir
                .as_ref()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "none (remote-client mode)".to_string())
        );
        println!("LocalHealth({}): {}", DEFAULT_PORT, already_running);
        return;
    }

    let Some(_instance_guard) = ensure_single_instance() else {
        return;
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
        initial_path,
        direct_url: cli.direct_url,
        active_base_url: Mutex::new(default_base),
        picker_requested: AtomicBool::new(false),
        on_launcher: AtomicBool::new(true),
        exiting: AtomicBool::new(false),
        child_proc: Mutex::new(None),
        last_error: Mutex::new(None),
    });

    if server_mode == "managed" {
        if let Some(dir) = app_dir.clone() {
            start_node_supervisor(state.clone(), dir);
        }
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy_tray = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |ev| {
        let _ = proxy_tray.send_event(UserEvent::Tray(ev));
    }));
    let proxy_menu = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some(Arc::new(move |ev| {
        let _ = proxy_menu.send_event(UserEvent::Menu(ev));
    })));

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

    let mut web_context = wry::WebContext::new(resolve_webview_data_dir());
    let ipc_proxy = event_loop.create_proxy();
    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_background_color((11, 15, 25, 255))
        .with_devtools(true)
        .with_custom_protocol("tunlink".into(), |_id, _req| {
            Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .body(Cow::Borrowed(LAUNCHER_HTML.as_bytes()))
                .unwrap()
        })
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(req.into_body()));
        })
        .with_url(launcher_url)
        .build(&window)
        .expect("failed to build WebView");

    let open_dash = MenuItem::with_id("open_dashboard", "🌐 Mở TunLink Dashboard", true, None);
    let open_chat = MenuItem::with_id("open_chat", "💬 Mở Chat AI Swarm (/chat)", true, None);
    let open_picker = MenuItem::with_id("open_picker", "⚙️ Đổi Hub / Cài đặt kết nối", true, None);
    let open_browser = MenuItem::with_id("open_browser", "🌍 Mở trên Trình duyệt ngoài", true, None);
    let restart_srv = MenuItem::with_id("restart_server", "🔄 Khởi động lại TunLink Server", true, None);
    let sep = PredefinedMenuItem::separator();
    let quit_item = MenuItem::with_id("quit", "🚪 Thoát TunLink", true, None);

    let tray_menu = Menu::with_items(&[
        &open_dash,
        &open_chat,
        &open_picker,
        &open_browser,
        &restart_srv,
        &sep,
        &quit_item,
    ])
    .expect("failed to build tray menu");

    let (tray_rgba, tray_w, tray_h) = decode_png_rgba(include_bytes!("../icons/32x32.png"));
    let tray_icon_img = TrayIconImg::from_rgba(tray_rgba, tray_w, tray_h).expect("invalid tray icon");

    let mut tray_icon_holder = Some(
        TrayIconBuilder::new()
            .with_menu(Box::new(tray_menu))
            .with_tooltip("TunLink — Multi-PC & AI Swarm Portal")
            .with_icon(tray_icon_img)
            .with_menu_on_left_click(false)
            .build()
            .expect("failed to create system tray icon"),
    );

    let restore_window = |win: &tao::window::Window| {
        win.set_minimized(false);
        win.set_visible(true);
        win.set_focus();
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                window.set_visible(false);
            }
            Event::UserEvent(UserEvent::Tray(TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            })) => {
                restore_window(&window);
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
                        "open_external_url" => {
                            if let Some(u) = msg.url {
                                let _ = open_in_os_browser(u.trim());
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
                    "open_chat" => {
                        restore_window(&window);
                        let base = state.active_base_url.lock().unwrap().clone();
                        let target = format!("{}/chat", base.trim_end_matches('/'));
                        state.picker_requested.store(false, Ordering::SeqCst);
                        state.on_launcher.store(false, Ordering::SeqCst);
                        let _ = webview.load_url(&target);
                    }
                    "open_picker" => {
                        state.picker_requested.store(true, Ordering::SeqCst);
                        state.on_launcher.store(true, Ordering::SeqCst);
                        restore_window(&window);
                        let _ = webview.load_url(launcher_url);
                    }
                    "open_browser" => {
                        let base = state.active_base_url.lock().unwrap().clone();
                        let _ = open_in_os_browser(&base);
                    }
                    "restart_server" => {
                        if state.server_mode == "managed" {
                            stop_managed_child(&state);
                        }
                        let _ = webview.evaluate_script("window.location.reload();");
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
