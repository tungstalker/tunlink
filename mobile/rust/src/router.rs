use crate::platform::{capture_screen_jpeg, emit_log, platform_call};
use crate::proto::{compute_nonce_proof, verify_secret};
use crate::state::AppState;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

pub struct ApiResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl ApiResponse {
    pub fn json(status: u16, val: Value) -> Self {
        let mut headers = HashMap::new();
        headers.insert(
            "content-type".to_string(),
            "application/json; charset=utf-8".to_string(),
        );
        let body = serde_json::to_vec(&val).unwrap_or_else(|_| b"{}".to_vec());
        Self {
            status,
            headers,
            body,
        }
    }

    pub fn with_header(mut self, k: &str, v: &str) -> Self {
        self.headers.insert(k.to_lowercase(), v.to_string());
        self
    }
}

fn read_proc_mem_gb() -> (f64, f64) {
    let Ok(txt) = fs::read_to_string("/proc/meminfo") else {
        return (4.0, 1.5);
    };
    let mut total_kb: f64 = 0.0;
    let mut avail_kb: f64 = 0.0;
    for line in txt.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.0);
        }
    }
    let total_gb = ((total_kb / 1024.0 / 1024.0) * 10.0).round() / 10.0;
    let free_gb = ((avail_kb / 1024.0 / 1024.0) * 10.0).round() / 10.0;
    (total_gb.max(0.5), free_gb.max(0.1))
}

fn read_proc_uptime_sec() -> u64 {
    fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next().and_then(|v| v.parse::<f64>().ok()))
        .map(|f| f as u64)
        .unwrap_or(0)
}

fn sample_proc_stat_cpu() -> Option<(u64, u64)> {
    let txt = fs::read_to_string("/proc/stat").ok()?;
    let line = txt.lines().find(|l| l.starts_with("cpu "))?;
    let vals: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    if vals.len() < 4 {
        return None;
    }
    let total: u64 = vals.iter().sum();
    let idle = vals[3].saturating_add(*vals.get(4).unwrap_or(&0));
    Some((total, idle))
}

fn read_proc_cpu_percent() -> i64 {
    let Some((t1, i1)) = sample_proc_stat_cpu() else {
        return 0;
    };
    std::thread::sleep(Duration::from_millis(120));
    let Some((t2, i2)) = sample_proc_stat_cpu() else {
        return 0;
    };
    let dt = t2.saturating_sub(t1);
    let di = i2.saturating_sub(i1);
    if dt == 0 {
        return 0;
    }
    let busy = dt.saturating_sub(di) as f64;
    ((busy / dt as f64) * 100.0).round().clamp(0.0, 100.0) as i64
}

pub fn build_profile_json(state: &Arc<AppState>) -> Value {
    let cfg = state.config.read().unwrap().clone();
    let dev = platform_call("device_info", &json!({})).unwrap_or_else(|_| json!({}));
    let (total_gb, free_gb) = read_proc_mem_gb();
    let used_gb = ((total_gb - free_gb).max(0.0) * 10.0).round() / 10.0;
    let lan_ip = dev
        .get("lanIp")
        .and_then(|v| v.as_str())
        .unwrap_or("0.0.0.0")
        .to_string();
    let model = dev
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("Android Device");
    let android_ver = dev
        .get("androidVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("11");
    let cores = dev.get("cpuCores").and_then(|v| v.as_u64()).unwrap_or(8);
    let busy = *state.busy.lock().unwrap();
    let cur_task = state.current_task.lock().unwrap().clone();

    let mut caps = vec![
        "android-ui",
        "screen-stream",
        "files",
        "clipboard",
        "shell",
        "notifications",
        "android-testbed",
        "apk-install",
        "binary-fs",
        "logcat",
        "wait-assert",
    ];
    if dev
        .get("accessibilityEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        caps.push("full-touch-control");
    }

    json!({
        "nodeId": cfg.node_id,
        "nodeName": cfg.node_name,
        "platform": "android",
        "deviceType": dev.get("deviceType").and_then(|v| v.as_str()).unwrap_or("mobile"),
        "arch": std::env::consts::ARCH,
        "osUser": "android",
        "sessionType": format!("Android {}", android_ver),
        "aiRole": "mobile-worker",
        "activeModel": "",
        "capabilities": caps,
        "android": dev,
        "agents": {
            "android-agent": {
                "id": "android-agent",
                "available": true,
                "version": "tunlink-rust-0.4.0"
            }
        },
        "agy": { "available": false, "version": null },
        "rdp": { "available": false, "port": 3389, "username": "", "hasPassword": false },
        "rustdesk": { "installed": false, "id": "", "hasPassword": false },
        "tailscale": { "installed": false, "running": false, "selfIp": "", "dnsName": "" },
        "lanIp": lan_ip,
        "lanUrl": if lan_ip != "0.0.0.0" { format!("http://{}:{}", lan_ip, cfg.http_port) } else { String::new() },
        "macAddress": "",
        "broadcastIp": "255.255.255.255",
        "allIps": [lan_ip],
        "httpPort": cfg.http_port,
        "publicUrl": "",
        "uptimeSec": read_proc_uptime_sec(),
        "cpu": {
            "model": format!("{} (Android {})", model, android_ver),
            "cores": cores
        },
        "ram": {
            "totalGb": total_gb,
            "freeGb": free_gb,
            "usedGb": used_gb
        },
        "gpu": {
            "name": format!("Mobile ({})", model),
            "vramGb": 0,
            "vendor": "Mobile"
        },
        "ollama": { "available": false, "models": [], "loadedModels": [] },
        "projects": [],
        "busy": busy,
        "currentTask": cur_task,
        "aiScore": 10,
        "updatedAt": chrono::Utc::now().to_rfc3339()
    })
}

fn header_get<'a>(headers: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    let low = key.to_lowercase();
    headers
        .iter()
        .find(|(k, _)| k.to_lowercase() == low)
        .map(|(_, v)| v.as_str())
}

/// Verifies X-TunLink-Node + Authorization: Bearer <sharedSecret>
fn authenticate_peer(
    state: &Arc<AppState>,
    headers: &HashMap<String, String>,
    trusted_via_ws: bool,
) -> Result<Option<String>, ApiResponse> {
    if trusted_via_ws {
        let sender = header_get(headers, "x-tunlink-node").map(|s| s.to_string());
        return Ok(sender);
    }
    let sender = header_get(headers, "x-tunlink-node").unwrap_or("").trim();
    let auth = header_get(headers, "authorization").unwrap_or("").trim();
    if sender.is_empty() || !auth.starts_with("Bearer ") {
        return Err(ApiResponse::json(
            401,
            json!({ "error": "Thiếu thông tin xác thực TunLink peer.", "code": "UNPAIRED" }),
        ));
    }
    let token = auth.trim_start_matches("Bearer ").trim();
    let cfg = state.config.read().unwrap();
    let Some(hub) = cfg.hubs.get(sender) else {
        return Err(ApiResponse::json(
            401,
            json!({ "error": "Hub chưa được ghép đôi với thiết bị Android này.", "code": "UNPAIRED" }),
        ));
    };
    if !verify_secret(token, &hub.shared_secret) {
        return Err(ApiResponse::json(
            401,
            json!({ "error": "Token xác thực không hợp lệ.", "code": "UNPAIRED" }),
        ));
    }
    Ok(Some(sender.to_string()))
}

pub async fn handle_api_request(
    state: Arc<AppState>,
    method: &str,
    full_path: &str,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    trusted_via_ws: bool,
) -> ApiResponse {
    let parsed = Url::parse(&format!("http://127.0.0.1{}", full_path))
        .unwrap_or_else(|_| Url::parse("http://127.0.0.1/").unwrap());
    let pathname = parsed.path().to_string();
    let query: HashMap<String, String> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    // Public unauthenticated endpoints
    if method == "GET" && pathname == "/api/health" {
        let cfg = state.config.read().unwrap().clone();
        return ApiResponse::json(
            200,
            json!({
                "app": "TunLink-Mobile-Rust",
                "version": "0.4.0-rust",
                "status": "ok",
                "nodeId": cfg.node_id,
                "nodeName": cfg.node_name,
                "platform": "android",
                "remoteReady": true
            }),
        );
    }

    if method == "GET" && pathname == "/api/pair/info" {
        let cfg = state.config.read().unwrap().clone();
        return ApiResponse::json(
            200,
            json!({
                "nodeId": cfg.node_id,
                "nodeName": cfg.node_name,
                "platform": "android",
                "arch": std::env::consts::ARCH,
                "httpPort": cfg.http_port,
                "publicUrl": ""
            }),
        );
    }

    // Authenticated Peer Endpoints
    let sender_id = match authenticate_peer(&state, &headers, trusted_via_ws) {
        Ok(id) => id,
        Err(resp) => return resp,
    };

    if method == "GET" && pathname == "/api/node/profile" {
        let profile = build_profile_json(&state);
        let mut resp = ApiResponse::json(200, profile);
        if let (Some(nonce), Some(sid)) = (query.get("nonce"), sender_id.as_deref()) {
            let secret = state
                .config
                .read()
                .unwrap()
                .hubs
                .get(sid)
                .map(|h| h.shared_secret.clone());
            if let Some(sec) = secret {
                resp = resp.with_header("x-tunlink-proof", &compute_nonce_proof(&sec, nonce));
            }
        }
        return resp;
    }

    if method == "POST" && pathname == "/api/pair/unpair" {
        if let Some(sid) = sender_id {
            state.remove_hub(&sid);
            state.push_log(format!("Đã gỡ liên kết bởi Hub {}", sid));
            emit_log("info", &format!("Unpaired by hub {}", sid));
        }
        return ApiResponse::json(200, json!({ "ok": true }));
    }

    // Wake-on-LAN Relay (allows this always-on Android phone to wake sleeping LAN PCs!)
    if method == "POST" && pathname == "/api/wol/relay" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let mut macs: Vec<String> = payload
            .get("macAddresses")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        if let Some(single) = payload.get("macAddress").and_then(|v| v.as_str()) {
            if !single.is_empty() && !macs.contains(&single.to_string()) {
                macs.insert(0, single.to_string());
            }
        }
        let bcast = payload
            .get("broadcastIp")
            .and_then(|v| v.as_str())
            .unwrap_or("255.255.255.255");
        state.push_log(format!("⚡ Relay Wake-on-LAN: {}", macs.join(", ")));
        return match crate::wol::send_wake_on_lan_many(&macs, bcast).await {
            Ok(res) => ApiResponse::json(200, res),
            Err(e) => ApiResponse::json(400, json!({ "error": e })),
        };
    }

    // Live Telemetry (CPU / RAM / Battery / Temp)
    if method == "GET" && pathname == "/api/control/telemetry" {
        let (total_gb, free_gb) = read_proc_mem_gb();
        let used_gb = ((total_gb - free_gb).max(0.0) * 10.0).round() / 10.0;
        let ram_pct = ((used_gb / total_gb) * 100.0).round() as i64;
        let proc_cpu = tokio::task::spawn_blocking(read_proc_cpu_percent)
            .await
            .unwrap_or(0);
        let tel = platform_call("telemetry", &json!({})).unwrap_or_else(|_| json!({}));
        let cpu_pct = tel
            .get("cpuPercent")
            .and_then(|v| v.as_i64())
            .filter(|&p| p >= 0)
            .unwrap_or(proc_cpu);
        let cfg = state.config.read().unwrap().clone();
        return ApiResponse::json(
            200,
            json!({
                "platform": "android",
                "hostname": cfg.node_name,
                "uptimeSec": read_proc_uptime_sec(),
                "cpuPercent": cpu_pct,
                "cpuCores": tel.get("cpuCores").and_then(|v| v.as_i64()).unwrap_or(8),
                "ramUsedGb": used_gb,
                "ramTotalGb": total_gb,
                "ramPercent": ram_pct,
                "gpu": null,
                "battery": tel.get("battery").cloned().unwrap_or(Value::Null),
                "android": tel,
                "timestamp": chrono::Utc::now().to_rfc3339()
            }),
        );
    }

    if method == "GET" && pathname == "/api/control/processes" {
        let apps = platform_call("apps", &json!({})).unwrap_or_else(|_| json!({ "apps": [] }));
        let procs: Vec<Value> = apps
            .get("apps")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .take(25)
                    .enumerate()
                    .map(|(i, a)| {
                        json!({
                            "pid": 1000 + i,
                            "name": a.get("label").and_then(|v| v.as_str()).unwrap_or("App"),
                            "memMb": 0,
                            "title": a.get("packageName").and_then(|v| v.as_str()).unwrap_or("")
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        return ApiResponse::json(200, json!({ "processes": procs }));
    }

    if method == "POST" && pathname == "/api/control/exec" {
        let mut payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let action = payload
            .get("action")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        if action == "unlock" || action == "login" || action == "wake_and_unlock" {
            let has_explicit = payload
                .get("pin")
                .or_else(|| payload.get("password"))
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            let (saved_pin, auto_en, saved_type) = state.get_unlock_credentials();
            if let Some(obj) = payload.as_object_mut() {
                if !has_explicit && auto_en && !saved_pin.is_empty() {
                    obj.insert("pin".to_string(), json!(saved_pin));
                }
                if obj.get("lockType").and_then(|v| v.as_str()).map(|s| s.trim().is_empty()).unwrap_or(true) {
                    obj.insert("lockType".to_string(), json!(saved_type));
                }
            }
        }
        state.push_log(format!("Control: {}", action));
        let res = tokio::task::spawn_blocking(move || platform_call("control", &payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => {
                let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(true);
                ApiResponse::json(if ok { 200 } else { 400 }, v)
            }
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
        };
    }

    // Live Remote Screen JPEG (100% compatible with TunLink Dashboard Remote Modal!)
    if method == "GET" && pathname == "/api/remote/screen" {
        let quality = query
            .get("quality")
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(60)
            .clamp(20, 92);
        let max_width = query
            .get("maxWidth")
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(720)
            .clamp(320, 1440);

        let frame_res =
            tokio::task::spawn_blocking(move || capture_screen_jpeg(quality, max_width)).await;
        match frame_res {
            Ok(Ok((w, h, jpeg))) => {
                let mut hdrs = HashMap::new();
                hdrs.insert("content-type".to_string(), "image/jpeg".to_string());
                hdrs.insert("cache-control".to_string(), "no-store".to_string());
                hdrs.insert("x-screen-width".to_string(), w.to_string());
                hdrs.insert("x-screen-height".to_string(), h.to_string());
                return ApiResponse {
                    status: 200,
                    headers: hdrs,
                    body: jpeg,
                };
            }
            Ok(Err(e)) => return ApiResponse::json(503, json!({ "error": e })),
            Err(e) => return ApiResponse::json(500, json!({ "error": e.to_string() })),
        }
    }

    // Live Remote Input (Maps Desktop Mouse/Keyboard events -> Android Touch/Swipe/Unicode/Keys!)
    if method == "POST" && pathname == "/api/remote/input" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let cmd = payload.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);

        // Smooth drag-to-swipe translation in Rust!
        if cmd == "mousedown" {
            let nx = payload.get("nx").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let ny = payload.get("ny").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let mut d = state.drag.lock().unwrap();
            d.active = true;
            d.start_nx = nx;
            d.start_ny = ny;
            d.last_nx = nx;
            d.last_ny = ny;
            d.started_ms = now_ms;
            return ApiResponse::json(200, json!({ "ok": true }));
        }
        if cmd == "move" {
            let nx = payload.get("nx").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let ny = payload.get("ny").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let mut d = state.drag.lock().unwrap();
            if d.active {
                d.last_nx = nx;
                d.last_ny = ny;
            }
            return ApiResponse::json(200, json!({ "ok": true }));
        }
        if cmd == "mouseup" {
            let end_nx = payload.get("nx").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let end_ny = payload.get("ny").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let (was_active, sx, sy, dur) = {
                let mut d = state.drag.lock().unwrap();
                let a = d.active;
                let res = (
                    a,
                    d.start_nx,
                    d.start_ny,
                    now_ms.saturating_sub(d.started_ms).clamp(120, 900) as i64,
                );
                d.active = false;
                res
            };
            if was_active {
                let swipe_payload = json!({
                    "cmd": "swipe",
                    "nx1": sx,
                    "ny1": sy,
                    "nx2": end_nx,
                    "ny2": end_ny,
                    "durationMs": dur
                });
                let res = tokio::task::spawn_blocking(move || platform_call("input", &swipe_payload))
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()));
                return match res {
                    Ok(v) => ApiResponse::json(200, v),
                    Err(e) => ApiResponse::json(500, json!({ "error": e })),
                };
            }
            return ApiResponse::json(200, json!({ "ok": true }));
        }

        let res = tokio::task::spawn_blocking(move || platform_call("input", &payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "error": e })),
        };
    }

    // === MOBILE AI AGENT ENDPOINTS (/api/mobile/*) ===
    if method == "GET" && pathname == "/api/mobile/state" {
        let include_ss = query.get("screenshot").map(|v| v == "1" || v == "true").unwrap_or(false);
        let ui_res = tokio::task::spawn_blocking(|| platform_call("ui_tree", &json!({})))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        let mut out = match ui_res {
            Ok(v) => v,
            Err(e) => return ApiResponse::json(500, json!({ "error": e })),
        };
        if include_ss {
            if let Ok(Ok((w, h, jpeg))) =
                tokio::task::spawn_blocking(|| capture_screen_jpeg(55, 720)).await
            {
                let b64 = base64::engine::general_purpose::STANDARD.encode(jpeg);
                if let Some(obj) = out.as_object_mut() {
                    obj.insert("screenshotBase64".to_string(), json!(b64));
                    obj.insert("screenWidth".to_string(), json!(w));
                    obj.insert("screenHeight".to_string(), json!(h));
                }
            }
        }
        return ApiResponse::json(200, out);
    }

    if method == "POST" && pathname == "/api/mobile/act" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        state.push_log(format!(
            "Mobile Act: {}",
            payload.get("action").and_then(|v| v.as_str()).unwrap_or("batch")
        ));
        let res = tokio::task::spawn_blocking(move || platform_call("mobile_act", &payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "error": e })),
        };
    }

    if method == "GET" && pathname == "/api/mobile/apps" {
        let include_sys = query
            .get("includeSystem")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let res = tokio::task::spawn_blocking(move || {
            platform_call("apps", &json!({ "includeSystem": include_sys }))
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "error": e })),
        };
    }

    if method == "POST" && pathname == "/api/mobile/uninstall-app" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let pkg = payload.get("packageName").and_then(|v| v.as_str()).unwrap_or("");
        state.push_log(format!("🗑️ Gỡ cài đặt app: {}", pkg));
        let res = tokio::task::spawn_blocking(move || platform_call("uninstall_app", &payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => {
                let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
                ApiResponse::json(if ok { 200 } else { 400 }, v)
            }
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
        };
    }

    if method == "POST" && pathname == "/api/mobile/open-app" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let pkg = payload
            .get("packageName")
            .or_else(|| payload.get("app"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let act_payload = json!({ "action": "open_app", "app": pkg });
        let res = tokio::task::spawn_blocking(move || platform_call("mobile_act", &act_payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => {
                let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
                ApiResponse::json(if ok { 200 } else { 400 }, v)
            }
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
        };
    }

    if method == "GET" && pathname == "/api/mobile/notifications" {
        let res = tokio::task::spawn_blocking(|| platform_call("notifications", &json!({})))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "error": e })),
        };
    }

    if method == "GET" && pathname == "/api/mobile/logcat" {
        let lines = query
            .get("lines")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(80)
            .clamp(10, 300);
        let filter = query.get("filter").cloned().unwrap_or_default();
        let res = tokio::task::spawn_blocking(move || {
            platform_call("logcat", &json!({ "lines": lines, "filter": filter }))
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "error": e })),
        };
    }

    if method == "POST" && pathname == "/api/mobile/shell" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let command = payload
            .get("command")
            .or_else(|| payload.get("cmd"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if command.is_empty() {
            return ApiResponse::json(400, json!({ "ok": false, "error": "Thiếu command." }));
        }
        let timeout_sec = payload
            .get("timeoutSec")
            .and_then(|v| v.as_u64())
            .unwrap_or(30)
            .clamp(1, 60);
        state.push_log(format!("Shell: {}", command.chars().take(60).collect::<String>()));
        return run_android_shell_structured(&command, timeout_sec).await;
    }

    if method == "POST" && pathname == "/api/mobile/install-apk" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        return handle_install_apk(&state, payload).await;
    }

    // === BRIDGE CLIPBOARD & NOTES ===
    if method == "POST" && pathname == "/api/bridge/clipboard" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let _ = platform_call("control", &json!({ "action": "clipboard_set", "text": text }));
        return ApiResponse::json(200, json!({ "ok": true, "applied": true }));
    }
    if method == "POST" && pathname == "/api/bridge/note" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        if let Some(txt) = payload.get("text").and_then(|v| v.as_str()) {
            state.push_log(format!("Note: {}", txt.chars().take(60).collect::<String>()));
        }
        return ApiResponse::json(200, json!({ "ok": true }));
    }

    // === NATIVE RUST FILE EXPLORER (/api/fs/*) ===
    if pathname.starts_with("/api/fs/") {
        return handle_fs_request(method, &pathname, &query, &body);
    }

    // === AI TASK DISPATCH (/api/task & /api/swarm/worker-run) ===
    if method == "POST" && (pathname == "/api/task" || pathname == "/api/swarm/worker-run") {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        return handle_task_dispatch(state, sender_id, payload).await;
    }

    // === PC-COMPATIBLE TERMINAL, MACHINE SETTINGS, AUTO-LOGIN, CREDENTIALS & FILES ===
    if method == "POST" && pathname == "/api/terminal/exec" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let command = payload
            .get("command")
            .or_else(|| payload.get("cmd"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if command.is_empty() {
            return ApiResponse::json(400, json!({ "ok": false, "error": "Thiếu command." }));
        }
        let cwd_raw = payload
            .get("cwd")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let effective_cwd = if !cwd_raw.is_empty() && Path::new(&cwd_raw).is_dir() {
            PathBuf::from(&cwd_raw)
        } else {
            default_mobile_root()
        };
        let cwd_str = effective_cwd.to_string_lossy().to_string();
        let timeout_sec = payload
            .get("timeoutSec")
            .and_then(|v| v.as_u64())
            .unwrap_or(30)
            .clamp(1, 60);
        state.push_log(format!("Terminal: {}", command.chars().take(60).collect::<String>()));
        return run_android_shell_in_dir(&command, Some(&effective_cwd), &cwd_str, timeout_sec).await;
    }

    if method == "GET" && pathname == "/api/machine/settings" {
        let res = tokio::task::spawn_blocking(|| platform_call("machine_settings_get", &json!({})))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => ApiResponse::json(200, v),
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
        };
    }

    if method == "POST" && pathname == "/api/machine/settings" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let res = tokio::task::spawn_blocking(move || platform_call("machine_settings_set", &payload))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        return match res {
            Ok(v) => {
                let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(true);
                ApiResponse::json(if ok { 200 } else { 400 }, v)
            }
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
        };
    }

    if method == "GET" && pathname == "/api/machine/autologin" {
        let (pin, auto_en, lock_type) = state.get_unlock_credentials();
        let has_pw = !pin.is_empty();
        let enabled = has_pw && auto_en;
        let detail = if enabled {
            if lock_type == "pattern" {
                "Đã lưu hình vẽ Pattern mở khóa màn hình Android — PC có thể bấm 🔓 Mở khóa để tự động vẽ mở khóa."
            } else {
                "Đã lưu mã PIN/mật khẩu mở khóa màn hình Android — PC có thể bấm 🔓 Mở khóa để đăng nhập tự động."
            }
        } else {
            "Nhập mã PIN/mật khẩu hoặc vẽ hình Pattern màn hình khóa Android để PC có thể mở khóa & đăng nhập tự động 1 chạm."
        };
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "supported": true,
                "platform": "android",
                "osLabel": "Android",
                "enabled": enabled,
                "hasSavedPassword": has_pw,
                "lockType": lock_type,
                "username": "Android Keyguard",
                "currentUser": "Android",
                "tunlinkAutoStart": true,
                "detail": detail
            }),
        );
    }

    if method == "POST" && pathname == "/api/machine/autologin" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let enabled = payload.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        let new_pin = payload
            .get("password")
            .or_else(|| payload.get("pin"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let new_type = payload
            .get("lockType")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        state.set_unlock_credentials(new_pin, Some(enabled), new_type);
        let (pin, auto_en, lock_type) = state.get_unlock_credentials();
        let has_pw = !pin.is_empty();
        let active = has_pw && auto_en;
        let msg = if active {
            if lock_type == "pattern" {
                "✅ Đã lưu hình vẽ Pattern mở khóa màn hình Android!"
            } else {
                "✅ Đã lưu mã PIN/mật khẩu mở khóa màn hình Android!"
            }
        } else if !enabled {
            "🔒 Đã tắt tự mở khóa màn hình Android từ xa."
        } else {
            "⚠️ Hãy nhập mã PIN, mật khẩu hoặc vẽ Pattern màn hình khóa Android để lưu."
        };
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "supported": true,
                "platform": "android",
                "enabled": active,
                "hasSavedPassword": has_pw,
                "lockType": lock_type,
                "username": "Android Keyguard",
                "message": msg
            }),
        );
    }

    if method == "GET" && pathname == "/api/machine/credentials" {
        let (pin, auto_en, lock_type) = state.get_unlock_credentials();
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "platform": "android",
                "hasSavedPassword": !pin.is_empty(),
                "enabled": !pin.is_empty() && auto_en,
                "lockType": lock_type,
                "username": "Android Keyguard"
            }),
        );
    }

    if method == "POST" && pathname == "/api/machine/credentials" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let action = payload.get("action").and_then(|v| v.as_str()).unwrap_or("save");
        if action == "clear" {
            state.set_unlock_credentials(Some(String::new()), Some(false), Some("pin".to_string()));
            return ApiResponse::json(
                200,
                json!({
                    "ok": true,
                    "hasSavedPassword": false,
                    "enabled": false,
                    "lockType": "pin",
                    "message": "🗑️ Đã xóa mã PIN/Pattern mở khóa Android đã lưu."
                }),
            );
        }
        let new_pin = payload
            .get("password")
            .or_else(|| payload.get("pin"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if new_pin.is_empty() {
            return ApiResponse::json(400, json!({ "ok": false, "error": "Thiếu mã PIN/mật khẩu hoặc Pattern mở khóa Android." }));
        }
        let new_type = payload
            .get("lockType")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        state.set_unlock_credentials(Some(new_pin), Some(true), new_type);
        let (_, _, lock_type) = state.get_unlock_credentials();
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "hasSavedPassword": true,
                "enabled": true,
                "lockType": lock_type,
                "message": if lock_type == "pattern" {
                    "✅ Đã lưu hình vẽ Pattern mở khóa màn hình Android!"
                } else {
                    "✅ Đã lưu mã PIN/mật khẩu mở khóa màn hình Android!"
                }
            }),
        );
    }

    if method == "GET" && pathname == "/api/machine/software" {
        let cfg = state.config.read().unwrap().clone();
        let include_sys = query
            .get("includeSystem")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let apps_val = tokio::task::spawn_blocking(move || {
            platform_call("apps", &json!({ "includeSystem": include_sys }))
        })
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_else(|| json!({ "apps": [] }));
        let apps = apps_val.get("apps").cloned().unwrap_or_else(|| json!([]));
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "platform": "android",
                "osLabel": "Android",
                "hostname": cfg.node_name,
                "osUser": "Android",
                "apps": apps.clone(),
                "items": apps
            }),
        );
    }

    if method == "POST" && pathname == "/api/machine/software/install" {
        let payload: Value = serde_json::from_slice(&body).unwrap_or_else(|_| json!({}));
        let url_str = payload.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if url_str.starts_with("http://") || url_str.starts_with("https://") {
            let res = platform_call("control", &json!({ "action": "open_url", "url": url_str }));
            return match res {
                Ok(v) => ApiResponse::json(200, v),
                Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
            };
        }
        return ApiResponse::json(
            200,
            json!({ "ok": true, "message": "Trên Android hãy cài ứng dụng bằng file APK hoặc Google Play." }),
        );
    }

    if method == "GET" && pathname == "/api/machine/readiness" {
        let info = platform_call("device_info", &json!({})).unwrap_or_else(|_| json!({}));
        let acc = info.get("accessibilityEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        let proj = info.get("mediaProjectionActive").and_then(|v| v.as_bool()).unwrap_or(false);
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "platform": "android",
                "ready": acc && proj,
                "accessibilityEnabled": acc,
                "mediaProjectionActive": proj,
                "checks": info
            }),
        );
    }

    if method == "GET" && pathname == "/api/control-acl/status" {
        let cfg = state.config.read().unwrap().clone();
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "allowed": true,
                "targetNodeId": cfg.node_id,
                "targetNodeName": cfg.node_name
            }),
        );
    }

    if method == "POST" && (pathname == "/api/control-acl/unlock" || pathname == "/api/control-acl/relinquish") {
        let cfg = state.config.read().unwrap().clone();
        return ApiResponse::json(
            200,
            json!({
                "ok": true,
                "granted": true,
                "allowed": true,
                "targetNodeId": cfg.node_id,
                "targetNodeName": cfg.node_name
            }),
        );
    }

    if method == "GET" && pathname == "/api/files/list" {
        let inbox = default_mobile_root().join("Download").join("TunLink-Inbox");
        let _ = fs::create_dir_all(&inbox);
        let mut files = Vec::new();
        if let Ok(entries) = fs::read_dir(&inbox) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        files.push(json!({
                            "name": entry.file_name().to_string_lossy().to_string(),
                            "size": meta.len(),
                            "path": entry.path().to_string_lossy().to_string()
                        }));
                    }
                }
            }
        }
        return ApiResponse::json(200, json!({ "ok": true, "files": files, "inboxDir": inbox.to_string_lossy() }));
    }

    if method == "POST" && pathname == "/api/files/receive" {
        let inbox = default_mobile_root().join("Download").join("TunLink-Inbox");
        let _ = fs::create_dir_all(&inbox);
        let raw_name = headers
            .get("x-file-name")
            .map(|s| s.as_str())
            .unwrap_or("tunlink-file.bin");
        let decoded_name = Url::parse(&format!("http://x/?n={}", raw_name))
            .ok()
            .and_then(|u| u.query_pairs().find(|(k, _)| k == "n").map(|(_, v)| v.into_owned()))
            .unwrap_or_else(|| raw_name.to_string());
        let safe_name = Path::new(&decoded_name)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("tunlink-file.bin");
        let dest = inbox.join(safe_name);
        let size_bytes = body.len();
        return match fs::write(&dest, &body) {
            Ok(_) => ApiResponse::json(
                200,
                json!({
                    "ok": true,
                    "savedPath": dest.to_string_lossy().to_string(),
                    "fileName": safe_name,
                    "sizeBytes": size_bytes
                }),
            ),
            Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": format!("Lưu file lỗi: {}", e) })),
        };
    }

    if method == "GET" && pathname == "/api/vms/status" {
        return ApiResponse::json(200, json!({ "ok": true, "supported": false, "vms": [] }));
    }

    ApiResponse::json(404, json!({ "error": format!("Endpoint không hỗ trợ trên Android Agent: {}", pathname) }))
}

fn default_mobile_root() -> PathBuf {
    let sd = Path::new("/storage/emulated/0");
    if sd.exists() {
        sd.to_path_buf()
    } else {
        PathBuf::from("/sdcard")
    }
}

fn handle_fs_request(
    method: &str,
    pathname: &str,
    query: &HashMap<String, String>,
    body: &[u8],
) -> ApiResponse {
    if method == "GET" && pathname == "/api/fs/list" {
        let raw_path = query.get("path").map(|s| s.trim()).unwrap_or("");
        let target = if raw_path.is_empty() {
            default_mobile_root()
        } else {
            PathBuf::from(raw_path)
        };
        let Ok(entries_rd) = fs::read_dir(&target) else {
            return ApiResponse::json(
                403,
                json!({ "error": format!("Không đọc được thư mục {} (hãy cấp quyền All Files Access trên điện thoại).", target.display()) }),
            );
        };
        let mut entries = Vec::new();
        for ent in entries_rd.flatten().take(300) {
            let meta = ent.metadata().ok();
            let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let name = ent.file_name().to_string_lossy().to_string();
            entries.push(json!({
                "name": name,
                "path": ent.path().to_string_lossy().to_string(),
                "isDirectory": is_dir,
                "size": size
            }));
        }
        entries.sort_by(|a, b| {
            let da = a["isDirectory"].as_bool().unwrap_or(false);
            let db = b["isDirectory"].as_bool().unwrap_or(false);
            db.cmp(&da).then_with(|| {
                a["name"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
            })
        });
        let parent = target.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
        return ApiResponse::json(
            200,
            json!({
                "path": target.to_string_lossy().to_string(),
                "parentPath": parent,
                "entries": entries
            }),
        );
    }

    if method == "GET" && pathname == "/api/fs/read" {
        let p = query.get("path").cloned().unwrap_or_default();
        return match fs::read_to_string(&p) {
            Ok(content) => ApiResponse::json(200, json!({ "ok": true, "path": p, "content": content })),
            Err(e) => ApiResponse::json(400, json!({ "error": format!("Không đọc được file: {}", e) })),
        };
    }

    if method == "POST" && pathname == "/api/fs/write" {
        let payload: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let p = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
        let c = payload.get("content").and_then(|v| v.as_str()).unwrap_or("");
        return match fs::write(p, c) {
            Ok(_) => ApiResponse::json(200, json!({ "ok": true, "path": p })),
            Err(e) => ApiResponse::json(400, json!({ "error": format!("Ghi file lỗi: {}", e) })),
        };
    }

    if method == "POST" && pathname == "/api/fs/upload" {
        let query_path = query.get("path").map(|s| s.trim()).unwrap_or("");
        let (target_path, raw_bytes): (String, Vec<u8>) = if !query_path.is_empty() {
            (query_path.to_string(), body.to_vec())
        } else {
            let payload: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
            let p = payload
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let b64 = payload
                .get("contentBase64")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let decoded = match base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
                Ok(bytes) => bytes,
                Err(e) => {
                    return ApiResponse::json(
                        400,
                        json!({ "ok": false, "error": format!("Base64 không hợp lệ: {}", e) }),
                    );
                }
            };
            (p, decoded)
        };
        if target_path.is_empty() {
            return ApiResponse::json(400, json!({ "ok": false, "error": "Thiếu đường dẫn path." }));
        }
        let target_pb = PathBuf::from(&target_path);
        if let Some(parent) = target_pb.parent() {
            if let Err(e) = fs::create_dir_all(parent) {
                return ApiResponse::json(400, json!({ "ok": false, "error": format!("Tạo thư mục lỗi: {}", e) }));
            }
        }
        let size_bytes = raw_bytes.len();
        return match fs::write(&target_pb, &raw_bytes) {
            Ok(_) => ApiResponse::json(200, json!({ "ok": true, "path": target_path, "sizeBytes": size_bytes })),
            Err(e) => ApiResponse::json(400, json!({ "ok": false, "error": format!("Ghi file lỗi: {}", e) })),
        };
    }

    if method == "GET" && pathname == "/api/fs/download" {
        let p = query.get("path").map(|s| s.trim()).unwrap_or("");
        if p.is_empty() {
            return ApiResponse::json(400, json!({ "ok": false, "error": "Thiếu tham số path." }));
        }
        return match fs::read(p) {
            Ok(bytes) => {
                let fname = Path::new(p)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("download.bin");
                let mut hdrs = HashMap::new();
                hdrs.insert("content-type".to_string(), "application/octet-stream".to_string());
                hdrs.insert(
                    "content-disposition".to_string(),
                    format!("attachment; filename=\"{}\"", fname.replace('"', "")),
                );
                ApiResponse {
                    status: 200,
                    headers: hdrs,
                    body: bytes,
                }
            }
            Err(e) => ApiResponse::json(404, json!({ "ok": false, "error": format!("Không đọc được file: {}", e) })),
        };
    }

    if method == "POST" && pathname == "/api/fs/mkdir" {
        let payload: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let parent = payload.get("parentPath").and_then(|v| v.as_str()).unwrap_or("");
        let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let full = Path::new(parent).join(name);
        return match fs::create_dir_all(&full) {
            Ok(_) => ApiResponse::json(200, json!({ "ok": true, "path": full.to_string_lossy() })),
            Err(e) => ApiResponse::json(400, json!({ "error": e.to_string() })),
        };
    }

    if method == "POST" && pathname == "/api/fs/rename" {
        let payload: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let old = PathBuf::from(payload.get("oldPath").and_then(|v| v.as_str()).unwrap_or(""));
        let new_name = payload.get("newName").and_then(|v| v.as_str()).unwrap_or("");
        let new_path = old.parent().unwrap_or(Path::new("/sdcard")).join(new_name);
        return match fs::rename(&old, &new_path) {
            Ok(_) => ApiResponse::json(200, json!({ "ok": true, "path": new_path.to_string_lossy() })),
            Err(e) => ApiResponse::json(400, json!({ "error": e.to_string() })),
        };
    }

    if method == "POST" && pathname == "/api/fs/delete" {
        let payload: Value = serde_json::from_slice(body).unwrap_or_else(|_| json!({}));
        let p = PathBuf::from(payload.get("path").and_then(|v| v.as_str()).unwrap_or(""));
        let res = if p.is_dir() {
            fs::remove_dir_all(&p)
        } else {
            fs::remove_file(&p)
        };
        return match res {
            Ok(_) => ApiResponse::json(200, json!({ "ok": true })),
            Err(e) => ApiResponse::json(400, json!({ "error": e.to_string() })),
        };
    }

    ApiResponse::json(404, json!({ "error": "Unsupported fs endpoint" }))
}

async fn handle_task_dispatch(
    state: Arc<AppState>,
    sender_hub_id: Option<String>,
    payload: Value,
) -> ApiResponse {
    let t0 = std::time::Instant::now();
    let instruction = payload
        .get("instruction")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let engine = payload
        .get("engine")
        .and_then(|v| v.as_str())
        .unwrap_or("android-agent")
        .to_string();

    if instruction.is_empty() {
        return ApiResponse::json(400, json!({ "error": "Thiếu instruction." }));
    }

    {
        let mut busy = state.busy.lock().unwrap();
        if *busy {
            return ApiResponse::json(409, json!({ "error": "Thiết bị Android đang xử lý tác vụ khác." }));
        }
        *busy = true;
        *state.current_task.lock().unwrap() = Some(instruction.chars().take(100).collect());
    }
    state.push_log(format!("🤖 AI giao việc [{}]: {}", engine, instruction.chars().take(60).collect::<String>()));

    let max_steps = payload
        .get("maxSteps")
        .and_then(|v| v.as_u64())
        .unwrap_or(12)
        .clamp(1, 20) as usize;
    let model_override = payload
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let cfg = state.config.read().unwrap().clone();
    let result = if engine == "shell" {
        run_android_shell(&instruction).await
    } else {
        run_android_ai_agent(&state, sender_hub_id.as_deref(), &instruction, max_steps, &model_override).await
    };

    {
        *state.busy.lock().unwrap() = false;
        *state.current_task.lock().unwrap() = None;
    }

    let duration_ms = t0.elapsed().as_millis() as u64;
    match result {
        Ok((output, logs)) => ApiResponse::json(
            200,
            json!({
                "ok": true,
                "taskId": format!("mob-{}", crate::proto::random_hex(4)),
                "nodeId": cfg.node_id,
                "nodeName": cfg.node_name,
                "projectId": "__mobile__",
                "projectName": "Android Agent",
                "engine": engine,
                "instruction": instruction,
                "status": "success",
                "output": output,
                "logs": logs,
                "modifiedFiles": [],
                "patches": [],
                "durationMs": duration_ms,
                "createdAt": chrono::Utc::now().to_rfc3339()
            }),
        ),
        Err(err) => ApiResponse::json(
            200,
            json!({
                "ok": false,
                "nodeId": cfg.node_id,
                "nodeName": cfg.node_name,
                "engine": engine,
                "instruction": instruction,
                "status": "error",
                "output": format!("Lỗi thực thi trên Android: {}", err),
                "logs": vec![err],
                "modifiedFiles": [],
                "patches": [],
                "durationMs": duration_ms,
                "createdAt": chrono::Utc::now().to_rfc3339()
            }),
        ),
    }
}

async fn run_android_shell_structured(cmd: &str, timeout_sec: u64) -> ApiResponse {
    run_android_shell_in_dir(cmd, None, "", timeout_sec).await
}

async fn run_android_shell_in_dir(
    cmd: &str,
    cwd: Option<&Path>,
    cwd_str: &str,
    timeout_sec: u64,
) -> ApiResponse {
    let mut command = tokio::process::Command::new("/system/bin/sh");
    command.arg("-c").arg(cmd);
    if let Some(dir) = cwd {
        if dir.is_dir() {
            command.current_dir(dir);
        }
    }
    let out = tokio::time::timeout(Duration::from_secs(timeout_sec), command.output()).await;

    match out {
        Err(_) => ApiResponse::json(
            408,
            json!({ "ok": false, "exitCode": -1, "error": format!("Lệnh shell bị timeout ({}s)", timeout_sec) }),
        ),
        Ok(Err(e)) => ApiResponse::json(
            500,
            json!({ "ok": false, "exitCode": -1, "error": format!("Không chạy được sh: {}", e) }),
        ),
        Ok(Ok(res)) => {
            let exit_code = res.status.code().unwrap_or(-1);
            let stdout = String::from_utf8_lossy(&res.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&res.stderr).trim().to_string();
            let combined = [stdout.clone(), stderr.clone()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            ApiResponse::json(
                200,
                json!({
                    "ok": exit_code == 0,
                    "exitCode": exit_code,
                    "stdout": stdout,
                    "stderr": stderr,
                    "output": combined,
                    "cwd": cwd_str
                }),
            )
        }
    }
}

async fn handle_install_apk(state: &Arc<AppState>, payload: Value) -> ApiResponse {
    let cache_updates = state
        .data_dir
        .parent()
        .unwrap_or(&state.data_dir)
        .join("cache")
        .join("updates");
    if let Err(e) = fs::create_dir_all(&cache_updates) {
        return ApiResponse::json(500, json!({ "ok": false, "error": format!("Không tạo được thư mục updates: {}", e) }));
    }

    let b64 = payload
        .get("apkBase64")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let dl_url = payload
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let raw_path = payload
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let raw_name = payload
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("test-upload.apk")
        .trim();
    let safe_name = Path::new(raw_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("test-upload.apk");

    let resolved_path = if !b64.is_empty() {
        let bytes = match base64::engine::general_purpose::STANDARD.decode(&b64) {
            Ok(b) => b,
            Err(e) => {
                return ApiResponse::json(400, json!({ "ok": false, "error": format!("apkBase64 không hợp lệ: {}", e) }));
            }
        };
        let dest = cache_updates.join(safe_name);
        if let Err(e) = fs::write(&dest, &bytes) {
            return ApiResponse::json(500, json!({ "ok": false, "error": format!("Ghi APK lỗi: {}", e) }));
        }
        dest.to_string_lossy().to_string()
    } else if dl_url.starts_with("http://") || dl_url.starts_with("https://") {
        let client = match reqwest::Client::builder().timeout(Duration::from_secs(90)).build() {
            Ok(c) => c,
            Err(e) => return ApiResponse::json(500, json!({ "ok": false, "error": e.to_string() })),
        };
        let resp = match client.get(&dl_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                return ApiResponse::json(502, json!({ "ok": false, "error": format!("Tải APK thất bại: HTTP {}", r.status()) }));
            }
            Err(e) => return ApiResponse::json(502, json!({ "ok": false, "error": format!("Lỗi tải APK: {}", e) })),
        };
        let bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(e) => return ApiResponse::json(502, json!({ "ok": false, "error": format!("Lỗi đọc APK stream: {}", e) })),
        };
        let dest = cache_updates.join("downloaded-test.apk");
        if let Err(e) = fs::write(&dest, &bytes) {
            return ApiResponse::json(500, json!({ "ok": false, "error": format!("Lưu APK tải về lỗi: {}", e) }));
        }
        dest.to_string_lossy().to_string()
    } else if !raw_path.is_empty() {
        raw_path
    } else {
        return ApiResponse::json(400, json!({ "ok": false, "error": "Cần cung cấp path, apkBase64 hoặc url." }));
    };

    let auto_confirm = payload
        .get("autoConfirm")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    state.push_log(format!("📦 Cài APK: {}", resolved_path));
    let call_payload = json!({ "path": resolved_path, "autoConfirm": auto_confirm });
    let res = tokio::task::spawn_blocking(move || platform_call("install_apk", &call_payload))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    match res {
        Ok(v) => {
            let status = if v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false) { 200 } else { 400 };
            ApiResponse::json(status, v)
        }
        Err(e) => ApiResponse::json(500, json!({ "ok": false, "error": e })),
    }
}

async fn run_android_shell(cmd: &str) -> Result<(String, Vec<String>), String> {
    let out = tokio::time::timeout(
        Duration::from_secs(30),
        tokio::process::Command::new("/system/bin/sh")
            .arg("-c")
            .arg(cmd)
            .output(),
    )
    .await
    .map_err(|_| "Lệnh shell bị timeout (30s)".to_string())?
    .map_err(|e| format!("Không chạy được sh: {}", e))?;

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let combined = [stdout, stderr]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Ok((
        if combined.is_empty() {
            format!("(exit code: {})", out.status.code().unwrap_or(0))
        } else {
            combined
        },
        vec![format!("exit={}", out.status.code().unwrap_or(0))],
    ))
}

fn extract_json_from_llm(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&text[start..=end]).ok()
}

/// Autonomous Observe -> Think -> Act loop running natively in Rust on the phone,
/// borrowing the PC Hub's GPU Ollama via TunLink's `/api/ai/api/chat` proxy!
async fn run_android_ai_agent(
    state: &Arc<AppState>,
    sender_hub_id: Option<&str>,
    instruction: &str,
    max_steps: usize,
    model_override: &str,
) -> Result<(String, Vec<String>), String> {
    // Allow direct JSON action plan bypass if caller already passed structured JSON actions!
    if instruction.starts_with('{') {
        if let Ok(plan) = serde_json::from_str::<Value>(instruction) {
            if plan.get("action").is_some() || plan.get("actions").is_some() {
                let res = tokio::task::spawn_blocking(move || platform_call("mobile_act", &plan))
                    .await
                    .map_err(|e| e.to_string())??;
                return Ok((
                    serde_json::to_string_pretty(&res).unwrap_or_default(),
                    vec!["Executed direct JSON mobile action".to_string()],
                ));
            }
        }
    }

    // Wake screen before interacting
    let _ = tokio::task::spawn_blocking(|| platform_call("control", &json!({ "action": "wake" }))).await;

    let cfg = state.config.read().unwrap().clone();
    let hub = sender_hub_id
        .and_then(|id| cfg.hubs.get(id).cloned())
        .or_else(|| cfg.hubs.values().next().cloned())
        .ok_or_else(|| "Chưa liên kết với Hub nào để mượn AI Brain.".to_string())?;

    let hub_base = [&hub.lan_url, &hub.ts_url, &hub.pub_url]
        .into_iter()
        .find(|u| !u.is_empty())
        .cloned()
        .ok_or_else(|| "Hub không có địa chỉ HTTP để gọi AI.".to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let mut chosen_model = model_override.to_string();
    if chosen_model.is_empty() {
        if let Ok(prof_resp) = client
            .get(format!("{}/api/node/profile", hub_base.trim_end_matches('/')))
            .header("X-TunLink-Node", &cfg.node_id)
            .header("Authorization", format!("Bearer {}", hub.shared_secret))
            .send()
            .await
        {
            if prof_resp.status().is_success() {
                let pv: Value = prof_resp.json().await.unwrap_or_else(|_| json!({}));
                let am = pv
                    .get("activeModel")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        pv.get("defaultModel")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                    })
                    .unwrap_or("");
                if !am.is_empty() {
                    chosen_model = am.to_string();
                }
            }
        }
    }

    // Fallback: discover active Ollama model on Hub
    let model_name = if !chosen_model.is_empty() {
        chosen_model
    } else {
        let tags_res = client
            .get(format!("{}/api/ai/api/tags", hub_base.trim_end_matches('/')))
            .header("X-TunLink-Node", &cfg.node_id)
            .header("Authorization", format!("Bearer {}", hub.shared_secret))
            .send()
            .await;

        match tags_res {
            Ok(resp) if resp.status().is_success() => {
                let v: Value = resp.json().await.unwrap_or_else(|_| json!({}));
                v.get("models")
                    .and_then(|m| m.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|first| first.get("name"))
                    .and_then(|n| n.as_str())
                    .unwrap_or("qwen3.6")
                    .to_string()
            }
            _ => {
                // Fallback: return live UI state so external caller AI (NOD/Antigravity/Claude) can inspect
                let ui = tokio::task::spawn_blocking(|| platform_call("ui_tree", &json!({})))
                    .await
                    .map_err(|e| e.to_string())??;
                return Ok((
                    format!(
                        "Ollama trên Hub chưa bật nên trả về trạng thái UI hiện tại của điện thoại để AI ngoài điều khiển trực tiếp qua /api/mesh/mobile/act:\n{}",
                        serde_json::to_string_pretty(&ui).unwrap_or_default()
                    ),
                    vec!["Hub Ollama unavailable; returned live UI tree".to_string()],
                ));
            }
        }
    };

    let mut step_logs = Vec::new();
    let mut history_text = String::new();

    for step in 1..=max_steps {
        let ui = tokio::task::spawn_blocking(|| platform_call("ui_tree", &json!({})))
            .await
            .map_err(|e| e.to_string())??;
        let ui_compact = serde_json::to_string(&ui).unwrap_or_else(|_| "{}".to_string());
        let ui_trimmed: String = ui_compact.chars().take(8000).collect();

        let sys_prompt = "Bạn là AI Mobile Agent điều khiển điện thoại Android qua TunLink. Dựa trên yêu cầu người dùng và cây giao diện UI hiện tại (mỗi phần tử có id, text, desc, hint, res, bounds), hãy chọn ĐÚNG 1 hành động tiếp theo bằng JSON duy nhất:\n\
- Mở app: {\"action\":\"open_app\",\"packageName\":\"tên app hoặc package\"}\n\
- Mở Intent/Activity/Deep-link: {\"action\":\"open_intent\",\"intentAction\":\"android.intent.action.VIEW\",\"uri\":\"...\",\"packageName\":\"...\"}\n\
- Mở link web: {\"action\":\"open_url\",\"url\":\"https://...\"}\n\
- Bấm phần tử theo id: {\"action\":\"tap_id\",\"id\":5}\n\
- Bấm theo tọa độ chuẩn hóa 0..1: {\"action\":\"tap_xy\",\"nx\":0.5,\"ny\":0.5}\n\
- Nhập chữ (tự focus ô nhập liệu theo id nếu có): {\"action\":\"input_text\",\"id\":3,\"text\":\"nội dung\"}\n\
- Xóa sạch chữ ở ô nhập liệu: {\"action\":\"clear_text\",\"id\":3}\n\
- Cuộn tìm chữ: {\"action\":\"scroll_to_text\",\"text\":\"nội dung\",\"maxSwipes\":5}\n\
- Chờ/kiểm tra UI xuất hiện: {\"action\":\"wait_for\",\"text\":\"...\",\"timeoutMs\":5000}\n\
- Kiểm tra nhanh UI (assert): {\"action\":\"assert_ui\",\"text\":\"...\"}\n\
- Đọc clipboard: {\"action\":\"get_clipboard\"}\n\
- Vuốt màn hình: {\"action\":\"swipe\",\"nx1\":0.5,\"ny1\":0.8,\"nx2\":0.5,\"ny2\":0.2,\"durationMs\":350}\n\
- Bấm nút hệ thống: {\"action\":\"press_key\",\"key\":\"home|back|recents|notifications|enter\"}\n\
- Hoàn thành nhiệm vụ: {\"action\":\"done\",\"summary\":\"Tóm tắt kết quả bằng tiếng Việt\"}\n\
CHỈ trả về JSON hợp lệ, không giải thích dài dòng.";

        let user_prompt = format!(
            "Yêu cầu: {}\nBước {}/{}.\nCác bước đã làm:\n{}\n\nTrạng thái màn hình Android hiện tại:\n{}",
            instruction,
            step,
            max_steps,
            if history_text.is_empty() { "(Chưa có)" } else { &history_text },
            ui_trimmed
        );

        let chat_resp = client
            .post(format!("{}/api/ai/api/chat", hub_base.trim_end_matches('/')))
            .header("X-TunLink-Node", &cfg.node_id)
            .header("Authorization", format!("Bearer {}", hub.shared_secret))
            .json(&json!({
                "model": model_name,
                "stream": false,
                "messages": [
                    { "role": "system", "content": sys_prompt },
                    { "role": "user", "content": user_prompt }
                ],
                "options": { "temperature": 0.1 }
            }))
            .send()
            .await
            .map_err(|e| format!("Lỗi gọi AI Hub: {}", e))?;

        let chat_json: Value = chat_resp.json().await.map_err(|e| e.to_string())?;
        let reply = chat_json
            .pointer("/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let Some(act) = extract_json_from_llm(&reply) else {
            step_logs.push(format!("Step {}: LLM returned non-JSON: {}", step, reply));
            return Ok((reply, step_logs));
        };

        let act_name = act.get("action").and_then(|v| v.as_str()).unwrap_or("");
        if act_name == "done" {
            let summary = act
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("Đã hoàn thành tác vụ trên điện thoại.")
                .to_string();
            step_logs.push(format!("Step {}: DONE -> {}", step, summary));
            state.push_log(format!("✅ Xong tác vụ: {}", summary.chars().take(60).collect::<String>()));
            return Ok((summary, step_logs));
        }

        let act_clone = act.clone();
        let exec_res = tokio::task::spawn_blocking(move || platform_call("mobile_act", &act_clone))
            .await
            .map_err(|e| e.to_string())?;
        let log_line = format!(
            "Step {}: {} -> {}",
            step,
            act,
            match &exec_res {
                Ok(v) => v.to_string(),
                Err(e) => format!("ERR {}", e),
            }
        );
        state.push_log(format!("▶ {}", act_name));
        step_logs.push(log_line.clone());
        history_text.push_str(&log_line);
        history_text.push('\n');

        tokio::time::sleep(Duration::from_millis(900)).await;
    }

    Ok((
        format!("Đã thực hiện {} bước tự động trên điện thoại:\n{}", max_steps, step_logs.join("\n")),
        step_logs,
    ))
}
