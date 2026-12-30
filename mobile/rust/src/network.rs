use crate::platform::{emit_log, platform_call};
use crate::proto::{
    derive_shared_secret, http_to_ws_url, parse_join_uri, random_hex, verify_secret, KnownPeerMac,
    TrustedHub,
};
use crate::router::{build_profile_json, handle_api_request};
use crate::state::AppState;
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::Response;
use axum::routing::any;
use axum::Router;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

async fn axum_fallback_handler(
    State(state): State<Arc<AppState>>,
    method: Method,
    uri: Uri,
    req_headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut headers = HashMap::new();
    for (k, v) in req_headers.iter() {
        if let Ok(s) = v.to_str() {
            headers.insert(k.as_str().to_lowercase(), s.to_string());
        }
    }
    let full_path = uri
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    let api_resp = handle_api_request(
        state,
        method.as_str(),
        &full_path,
        headers,
        body.to_vec(),
        false,
    )
    .await;

    let mut builder = Response::builder()
        .status(StatusCode::from_u16(api_resp.status).unwrap_or(StatusCode::OK))
        .header("Access-Control-Allow-Origin", "*");

    for (k, v) in api_resp.headers {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(&v),
        ) {
            builder = builder.header(hn, hv);
        }
    }

    builder
        .body(Body::from(api_resp.body))
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

pub async fn run_local_http_server(state: Arc<AppState>) {
    let port = state.config.read().unwrap().http_port;
    let app = Router::new()
        .fallback(any(axum_fallback_handler))
        .with_state(state.clone());

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => {
            let msg = format!("LAN HTTP server đang lắng nghe cổng {}", port);
            state.push_log(msg.clone());
            emit_log("info", &msg);
            if let Err(e) = axum::serve(listener, app).await {
                emit_log("error", &format!("HTTP server stopped: {}", e));
            }
        }
        Err(e) => {
            let msg = format!("Không mở được cổng LAN {}: {}", port, e);
            state.push_log(msg.clone());
            emit_log("warn", &msg);
        }
    }
}

pub async fn run_udp_discovery_beacon(state: Arc<AppState>) {
    let discovery_port = state.config.read().unwrap().discovery_port;
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else {
        emit_log("warn", "UDP beacon socket bind failed");
        return;
    };
    let _ = sock.set_broadcast(true);

    loop {
        let cfg = state.config.read().unwrap().clone();
        let dev = tokio::task::spawn_blocking(|| platform_call("device_info", &json!({})))
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_else(|| json!({}));
        let lan_ip = dev
            .get("lanIp")
            .and_then(|v| v.as_str())
            .unwrap_or("0.0.0.0");

        let pkt = json!({
            "type": "TUNLINK_HELLO_V2",
            "nodeId": cfg.node_id,
            "nodeName": cfg.node_name,
            "platform": "android",
            "arch": std::env::consts::ARCH,
            "lanIp": lan_ip,
            "httpPort": cfg.http_port,
            "publicUrl": ""
        });

        if let Ok(bytes) = serde_json::to_vec(&pkt) {
            let target = format!("255.255.255.255:{}", discovery_port);
            let _ = sock.send_to(&bytes, &target).await;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

pub async fn run_tunnel_supervisor(state: Arc<AppState>) {
    let mut active_workers: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();

    loop {
        let hubs: Vec<TrustedHub> = {
            let cfg = state.config.read().unwrap();
            cfg.hubs.values().cloned().collect()
        };

        let wanted: HashMap<String, TrustedHub> = hubs
            .into_iter()
            .map(|h| (h.hub_node_id.clone(), h))
            .collect();

        // Stop workers for removed hubs
        let to_remove: Vec<String> = active_workers
            .keys()
            .filter(|id| !wanted.contains_key(*id))
            .cloned()
            .collect();
        for id in to_remove {
            if let Some(h) = active_workers.remove(&id) {
                h.abort();
            }
        }

        // Start worker for any new hub
        for (hub_id, _hub) in wanted {
            let needs_spawn = match active_workers.get(&hub_id) {
                None => true,
                Some(h) => h.is_finished(),
            };
            if needs_spawn {
                let st = state.clone();
                let hid = hub_id.clone();
                let handle = tokio::spawn(async move {
                    run_single_hub_tunnel(st, hid).await;
                });
                active_workers.insert(hub_id, handle);
            }
        }

        tokio::select! {
            _ = state.tunnel_wakeup.notified() => {},
            _ = tokio::time::sleep(Duration::from_secs(5)) => {},
        }
    }
}

async fn run_single_hub_tunnel(state: Arc<AppState>, hub_node_id: String) {
    let mut backoff_sec = 2u64;

    loop {
        let hub_opt = {
            let cfg = state.config.read().unwrap();
            cfg.hubs.get(&hub_node_id).cloned()
        };
        let Some(hub) = hub_opt else {
            return;
        };

        let self_node_id = state.config.read().unwrap().node_id.clone();
        let ws_path = if hub.ws_path.is_empty() {
            "/api/agent/ws".to_string()
        } else {
            hub.ws_path.clone()
        };

        let mut ws_candidates = Vec::new();
        for base in [&hub.lan_url, &hub.ts_url, &hub.pub_url] {
            if let Some(ws_url) = http_to_ws_url(base, &ws_path) {
                if !ws_candidates.contains(&ws_url) {
                    ws_candidates.push(ws_url);
                }
            }
        }

        let mut connected_once = false;
        let mut last_err = String::from("Không có địa chỉ Hub hợp lệ");

        for ws_url in ws_candidates {
            let mut req = match ws_url.as_str().into_client_request() {
                Ok(r) => r,
                Err(e) => {
                    last_err = e.to_string();
                    emit_log("warn", &format!("WS req build err ({}): {}", ws_url, last_err));
                    continue;
                }
            };
            if let Ok(v) = HeaderValue::from_str(&self_node_id) {
                req.headers_mut().insert("X-TunLink-Node", v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("Bearer {}", hub.shared_secret)) {
                req.headers_mut().insert("Authorization", v);
            }

            let is_private_ws = ws_url.starts_with("ws://192.168.")
                || ws_url.starts_with("ws://10.")
                || ws_url.starts_with("ws://172.")
                || ws_url.starts_with("ws://100.");
            let ws_timeout = if is_private_ws {
                Duration::from_secs(3)
            } else {
                Duration::from_secs(9)
            };

            let conn_res = tokio::time::timeout(ws_timeout, connect_async(req)).await;
            let ws_stream = match conn_res {
                Ok(Ok((stream, _))) => stream,
                Ok(Err(e)) => {
                    last_err = format!("{} ({})", e, ws_url);
                    emit_log("warn", &format!("WS connect err: {}", last_err));
                    continue;
                }
                Err(_) => {
                    last_err = format!("Timeout kết nối {}", ws_url);
                    emit_log("warn", &format!("WS timeout: {}", last_err));
                    continue;
                }
            };

            connected_once = true;
            backoff_sec = 2;
            state.set_hub_status(&hub.hub_node_id, &hub.hub_node_name, true, &ws_url, "");
            let ok_msg = format!("🟢 Đã kết nối Hub {} qua {}", hub.hub_node_name, ws_url);
            state.push_log(ok_msg.clone());
            emit_log("info", &ok_msg);

            let (mut ws_write, mut ws_read) = ws_stream.split();
            let (tx, mut rx) = mpsc::channel::<Message>(64);

            // Writer task
            let writer_handle = tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    if ws_write.send(msg).await.is_err() {
                        break;
                    }
                }
            });

            // Profile pusher task (immediate + every 15s)
            let tx_prof = tx.clone();
            let st_prof = state.clone();
            let prof_handle = tokio::spawn(async move {
                loop {
                    let st_c = st_prof.clone();
                    let prof = tokio::task::spawn_blocking(move || build_profile_json(&st_c))
                        .await
                        .unwrap_or_else(|_| json!({}));
                    let payload = json!({ "type": "profile", "profile": prof }).to_string();
                    if tx_prof.send(Message::Text(payload.into())).await.is_err() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(15)).await;
                }
            });

            // Read incoming requests from Hub
            while let Some(msg_res) = ws_read.next().await {
                match msg_res {
                    Ok(Message::Text(txt)) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                            let mtype = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
                            if mtype == "hello" {
                                let hub_mac = v.get("hubMacAddress").and_then(|s| s.as_str()).unwrap_or("");
                                let hub_bcast = v.get("hubBroadcastIp").and_then(|s| s.as_str()).unwrap_or("");
                                let hub_macs: Vec<String> = v
                                    .get("hubMacAddresses")
                                    .and_then(|a| a.as_array())
                                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                                    .unwrap_or_default();
                                let peers: Vec<KnownPeerMac> = v
                                    .get("knownPeers")
                                    .and_then(|p| serde_json::from_value(p.clone()).ok())
                                    .unwrap_or_default();
                                if let Some(allowed) = v.get("controlAllowed").and_then(|b| b.as_bool()) {
                                    state.set_hub_control_allowed(&hub.hub_node_id, allowed);
                                }
                                if !hub_mac.is_empty() || !peers.is_empty() {
                                    state.update_hub_mac_and_peers(&hub.hub_node_id, hub_mac, &hub_macs, hub_bcast, peers);
                                    if !hub_mac.is_empty() {
                                        state.push_log(format!("💾 Đã tự lưu MAC máy {} ({})", hub.hub_node_name, hub_mac));
                                    }
                                }
                            } else if mtype == "acl_update" {
                                let allowed = v.get("controlAllowed").and_then(|b| b.as_bool()).unwrap_or(false);
                                state.set_hub_control_allowed(&hub.hub_node_id, allowed);
                                if allowed {
                                    state.push_log(format!("✅ PC {} đã cấp quyền điều khiển!", hub.hub_node_name));
                                } else {
                                    state.push_log(format!("🔒 PC {} đã thu hồi quyền điều khiển!", hub.hub_node_name));
                                }
                            } else if mtype == "ai_report_notify" {
                                let report_val = v.get("report").cloned().unwrap_or_else(|| json!({}));
                                let title = report_val
                                    .get("title")
                                    .and_then(|s| s.as_str())
                                    .unwrap_or("Báo cáo AI TunLink");
                                state.push_log(format!("📨 Nhận báo cáo AI từ {}: {}", hub.hub_node_name, title));
                                let payload = json!({
                                    "hubNodeId": hub.hub_node_id,
                                    "hubName": hub.hub_node_name,
                                    "report": report_val,
                                    "serverTime": v.get("serverTime").cloned().unwrap_or(Value::Null),
                                });
                                tokio::task::spawn_blocking(move || {
                                    let _ = crate::platform::platform_call("ai_report_notify", &payload);
                                });
                            } else if mtype == "req" {
                                let req_id = v.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
                                let method = v.get("method").and_then(|s| s.as_str()).unwrap_or("GET").to_string();
                                let path = v.get("path").and_then(|s| s.as_str()).unwrap_or("/").to_string();
                                let mut hdrs = HashMap::new();
                                if let Some(obj) = v.get("headers").and_then(|h| h.as_object()) {
                                    for (k, val) in obj {
                                        if let Some(s) = val.as_str() {
                                            hdrs.insert(k.to_lowercase(), s.to_string());
                                        }
                                    }
                                }
                                // Stamp Hub's nodeId so handlers know who called
                                hdrs.entry("x-tunlink-node".to_string())
                                    .or_insert_with(|| hub.hub_node_id.clone());

                                let body_bytes = v
                                    .get("bodyBase64")
                                    .and_then(|s| s.as_str())
                                    .filter(|s| !s.is_empty())
                                    .and_then(|b64| base64::engine::general_purpose::STANDARD.decode(b64).ok())
                                    .unwrap_or_default();

                                let st_req = state.clone();
                                let tx_req = tx.clone();
                                tokio::spawn(async move {
                                    let resp = handle_api_request(
                                        st_req,
                                        &method,
                                        &path,
                                        hdrs,
                                        body_bytes,
                                        true,
                                    )
                                    .await;
                                    let resp_b64 = base64::engine::general_purpose::STANDARD.encode(&resp.body);
                                    let out = json!({
                                        "type": "res",
                                        "id": req_id,
                                        "status": resp.status,
                                        "headers": resp.headers,
                                        "bodyBase64": resp_b64
                                    })
                                    .to_string();
                                    let _ = tx_req.send(Message::Text(out.into())).await;
                                });
                            }
                        }
                    }
                    Ok(Message::Ping(p)) => {
                        let _ = tx.send(Message::Pong(p)).await;
                    }
                    Ok(Message::Close(_)) => break,
                    Err(e) => {
                        last_err = e.to_string();
                        break;
                    }
                    _ => {}
                }
            }

            prof_handle.abort();
            writer_handle.abort();
            state.set_hub_status(&hub.hub_node_id, &hub.hub_node_name, false, "", &last_err);
            state.push_log(format!("🟡 Mất kết nối Hub {} — đang tự nối lại...", hub.hub_node_name));
            break;
        }

        if !connected_once {
            state.set_hub_status(&hub.hub_node_id, &hub.hub_node_name, false, "", &last_err);
        }

        tokio::select! {
            _ = state.tunnel_wakeup.notified() => { backoff_sec = 2; }
            _ = tokio::time::sleep(Duration::from_secs(backoff_sec)) => {
                backoff_sec = (backoff_sec * 2).min(12);
            }
        }
    }
}

/// 1-Touch QR / Deep-Link Invite Redemption in native Rust!
pub async fn join_by_uri(state: Arc<AppState>, raw_uri: &str) -> Result<Value, String> {
    let parsed = parse_join_uri(raw_uri)?;
    let candidates = parsed.candidate_urls();
    if candidates.is_empty() {
        return Err("Không tìm thấy địa chỉ máy chủ TunLink nào trong mã QR.".to_string());
    }

    let cfg = state.config.read().unwrap().clone();
    let dev = tokio::task::spawn_blocking(|| platform_call("device_info", &json!({})))
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_else(|| json!({}));
    let lan_ip = dev.get("lanIp").and_then(|v| v.as_str()).unwrap_or("");
    let half_secret_a = random_hex(32);

    let mut errors = Vec::new();
    for base in candidates {
        let url = format!("{}/api/pair/invite-redeem", base);
        let is_private = base.starts_with("http://192.168.")
            || base.starts_with("http://10.")
            || base.starts_with("http://172.")
            || base.starts_with("http://100.");
        let req_timeout = if is_private {
            Duration::from_secs(3)
        } else {
            Duration::from_secs(10)
        };
        let client = reqwest::Client::builder()
            .connect_timeout(if is_private { Duration::from_secs(2) } else { Duration::from_secs(6) })
            .timeout(req_timeout)
            .build()
            .map_err(|e| format!("HTTP client error: {}", e))?;

        emit_log("info", &format!("Redeeming invite at {}", url));
        let body = json!({
            "token": parsed.token,
            "nodeId": cfg.node_id,
            "nodeName": cfg.node_name,
            "platform": "android",
            "deviceType": dev.get("deviceType").and_then(|v| v.as_str()).unwrap_or("mobile"),
            "arch": std::env::consts::ARCH,
            "lanIp": lan_ip,
            "httpPort": cfg.http_port,
            "halfSecretA": half_secret_a,
            "capabilities": ["android-ui", "screen-stream", "files", "clipboard", "shell", "notifications"]
        });

        match client.post(&url).json(&body).send().await {
            Ok(resp) => {
                let status = resp.status();
                let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
                if !status.is_success() {
                    let err_msg = data
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Mã mời không hợp lệ")
                        .to_string();
                    emit_log("warn", &format!("Invite HTTP {} at {}: {}", status.as_u16(), base, err_msg));
                    if status.as_u16() == 401 || status.as_u16() == 400 {
                        state.push_log(format!("❌ Ghép đôi bị từ chối ({}): {}", base, err_msg));
                        return Err(err_msg);
                    }
                    errors.push(format!("{}: {}", base, err_msg));
                    continue;
                }

                let hub_id = data
                    .get("hubNodeId")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&parsed.hub_node_id)
                    .to_string();
                let hub_name = data
                    .get("hubNodeName")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&parsed.hub_name)
                    .to_string();
                let half_b = data
                    .get("halfSecretB")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Hub thiếu halfSecretB.".to_string())?;
                let ws_path = data
                    .get("wsPath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("/api/agent/ws")
                    .to_string();

                let shared_secret =
                    derive_shared_secret(&half_secret_a, half_b, &cfg.node_id, &hub_id);

                let lan_url = data
                    .get("hubLanUrl")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&parsed.lan_url)
                    .to_string();
                let pub_url = data
                    .get("hubPublicUrl")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&parsed.pub_url)
                    .to_string();

                let hub_mac = data.get("hubMacAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let hub_bcast = data.get("hubBroadcastIp").and_then(|v| v.as_str()).unwrap_or("255.255.255.255").to_string();
                let mut hub_macs: Vec<String> = data
                    .get("hubMacAddresses")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                    .unwrap_or_default();
                if !hub_mac.is_empty() && !hub_macs.contains(&hub_mac) {
                    hub_macs.insert(0, hub_mac.clone());
                }
                let known_peers: Vec<KnownPeerMac> = data
                    .get("knownPeers")
                    .and_then(|p| serde_json::from_value(p.clone()).ok())
                    .unwrap_or_default();

                let control_allowed = data
                    .get("controlAllowed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let hub_record = TrustedHub {
                    hub_node_id: hub_id.clone(),
                    hub_node_name: hub_name.clone(),
                    lan_url,
                    ts_url: parsed.ts_url.clone(),
                    pub_url,
                    shared_secret,
                    ws_path,
                    mac_address: hub_mac.clone(),
                    mac_addresses: hub_macs.clone(),
                    broadcast_ip: hub_bcast.clone(),
                    control_allowed,
                    paired_at: chrono::Utc::now().to_rfc3339(),
                };
                state.add_hub(hub_record);
                if !known_peers.is_empty() {
                    state.update_hub_mac_and_peers(&hub_id, &hub_mac, &hub_macs, &hub_bcast, known_peers);
                }
                let ok_msg = format!("🎉 Đã ghép đôi thành công với Hub {}!", hub_name);
                state.push_log(ok_msg.clone());
                emit_log("info", &ok_msg);

                return Ok(json!({
                    "ok": true,
                    "hubNodeId": hub_id,
                    "hubNodeName": hub_name,
                    "connectedVia": base,
                    "message": ok_msg
                }));
            }
            Err(e) => {
                let detail = format!("{}: {:?}", base, e);
                emit_log("warn", &format!("Invite POST failed: {}", detail));
                errors.push(format!("{}: {}", base, e));
            }
        }
    }

    let final_err = format!(
        "Không kết nối được tới máy chủ TunLink ({}). Kiểm tra Wi-Fi/mạng.",
        errors.join(" | ")
    );
    state.push_log(format!("❌ {}", final_err));
    emit_log("error", &final_err);
    Err(final_err)
}

/// Normalize user-entered Hub address into http(s) base URL (without trailing slash)
fn normalize_hub_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Vui lòng nhập địa chỉ Hub (ví dụ: https://hub.example.com hoặc 192.168.x.x:48788).".to_string());
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        let host_part = trimmed.split('/').next().unwrap_or(trimmed);
        let is_ip_or_local = host_part.starts_with("192.168.")
            || host_part.starts_with("10.")
            || host_part.starts_with("172.")
            || host_part.starts_with("100.")
            || host_part.starts_with("127.")
            || host_part.eq_ignore_ascii_case("localhost")
            || host_part.contains(':');
        if is_ip_or_local {
            if host_part.contains(':') {
                format!("http://{}", trimmed)
            } else {
                format!("http://{}:48788", trimmed)
            }
        } else {
            format!("https://{}", trimmed)
        }
    };
    let parsed = url::Url::parse(&with_scheme)
        .map_err(|_| format!("Địa chỉ Hub không hợp lệ: {}", raw.trim()))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Địa chỉ Hub phải dùng http:// hoặc https://.".to_string());
    }
    let mut base = format!("{}://{}", scheme, parsed.host_str().unwrap_or(""));
    if let Some(port) = parsed.port() {
        base.push_str(&format!(":{}", port));
    }
    Ok(base)
}

/// Direct Hub URL + PIN / Password pairing (no PC screen / QR needed!)
pub async fn join_by_pin(state: Arc<AppState>, raw_hub_url: &str, pin: &str) -> Result<Value, String> {
    let base = normalize_hub_base_url(raw_hub_url)?;
    let clean_pin = pin.trim();
    if clean_pin.is_empty() {
        return Err("Vui lòng nhập mã PIN điện thoại hoặc mật khẩu Hub.".to_string());
    }

    let cfg = state.config.read().unwrap().clone();
    let dev = tokio::task::spawn_blocking(|| platform_call("device_info", &json!({})))
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_else(|| json!({}));
    let lan_ip = dev.get("lanIp").and_then(|v| v.as_str()).unwrap_or("");
    let half_secret_a = random_hex(32);

    let is_private = base.starts_with("http://192.168.")
        || base.starts_with("http://10.")
        || base.starts_with("http://172.")
        || base.starts_with("http://100.");
    let client = reqwest::Client::builder()
        .connect_timeout(if is_private { Duration::from_secs(4) } else { Duration::from_secs(8) })
        .timeout(if is_private { Duration::from_secs(8) } else { Duration::from_secs(15) })
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let url = format!("{}/api/pair/mobile-pin-join", base);
    let body = json!({
        "pin": clean_pin,
        "nodeId": cfg.node_id,
        "nodeName": cfg.node_name,
        "platform": "android",
        "deviceType": dev.get("deviceType").and_then(|v| v.as_str()).unwrap_or("mobile"),
        "arch": std::env::consts::ARCH,
        "lanIp": lan_ip,
        "httpPort": cfg.http_port,
        "halfSecretA": half_secret_a,
        "capabilities": ["android-ui", "screen-stream", "files", "clipboard", "shell", "notifications"]
    });

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Không kết nối được tới {} ({}).", base, e))?;

    let status = resp.status();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let err_msg = data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Đăng nhập ghép đôi thất bại.")
            .to_string();
        state.push_log(format!("❌ Ghép đôi PIN bị từ chối ({}): {}", base, err_msg));
        return Err(err_msg);
    }

    let hub_id = data
        .get("hubNodeId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Hub thiếu hubNodeId.".to_string())?
        .to_string();
    let hub_name = data
        .get("hubNodeName")
        .and_then(|v| v.as_str())
        .unwrap_or(&hub_id)
        .to_string();
    let half_b = data
        .get("halfSecretB")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Hub thiếu halfSecretB.".to_string())?;
    let ws_path = data
        .get("wsPath")
        .and_then(|v| v.as_str())
        .unwrap_or("/api/agent/ws")
        .to_string();

    let shared_secret = derive_shared_secret(&half_secret_a, half_b, &cfg.node_id, &hub_id);
    let mut lan_url = data
        .get("hubLanUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut pub_url = data
        .get("hubPublicUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if is_private && lan_url.is_empty() {
        lan_url = base.clone();
    } else if !is_private && pub_url.is_empty() {
        pub_url = base.clone();
    }

    let hub_mac = data.get("hubMacAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let hub_bcast = data.get("hubBroadcastIp").and_then(|v| v.as_str()).unwrap_or("255.255.255.255").to_string();
    let mut hub_macs: Vec<String> = data
        .get("hubMacAddresses")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    if !hub_mac.is_empty() && !hub_macs.contains(&hub_mac) {
        hub_macs.insert(0, hub_mac.clone());
    }
    let known_peers: Vec<KnownPeerMac> = data
        .get("knownPeers")
        .and_then(|p| serde_json::from_value(p.clone()).ok())
        .unwrap_or_default();
    let control_allowed = data
        .get("controlAllowed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let hub_record = TrustedHub {
        hub_node_id: hub_id.clone(),
        hub_node_name: hub_name.clone(),
        lan_url,
        ts_url: String::new(),
        pub_url,
        shared_secret,
        ws_path,
        mac_address: hub_mac.clone(),
        mac_addresses: hub_macs.clone(),
        broadcast_ip: hub_bcast.clone(),
        control_allowed,
        paired_at: chrono::Utc::now().to_rfc3339(),
    };
    state.add_hub(hub_record);
    if !known_peers.is_empty() {
        state.update_hub_mac_and_peers(&hub_id, &hub_mac, &hub_macs, &hub_bcast, known_peers);
    }
    let ok_msg = format!("🎉 Đã ghép đôi thành công với Hub {}!", hub_name);
    state.push_log(ok_msg.clone());
    emit_log("info", &ok_msg);

    Ok(json!({
        "ok": true,
        "hubNodeId": hub_id,
        "hubNodeName": hub_name,
        "connectedVia": base,
        "message": ok_msg
    }))
}

fn hub_http_candidates(hub: &TrustedHub) -> Vec<String> {
    let mut out = Vec::new();
    for raw in [&hub.lan_url, &hub.ts_url, &hub.pub_url] {
        let clean = raw.trim().trim_end_matches('/').to_string();
        if (clean.starts_with("http://") || clean.starts_with("https://")) && !out.contains(&clean) {
            out.push(clean);
        }
    }
    out
}

async fn call_hub_peer_api(
    state: &Arc<AppState>,
    hub_node_id: &str,
    method: reqwest::Method,
    api_path: &str,
    body: Option<Value>,
) -> Result<(u16, Value, TrustedHub), String> {
    let (self_node_id, hub) = {
        let cfg = state.config.read().unwrap();
        let Some(h) = cfg.hubs.get(hub_node_id).cloned() else {
            return Err("Không tìm thấy Hub TunLink này.".to_string());
        };
        (cfg.node_id.clone(), h)
    };
    let candidates = hub_http_candidates(&hub);
    if candidates.is_empty() {
        return Err("Hub chưa có địa chỉ HTTP hợp lệ.".to_string());
    }

    let mut last_err = String::from("Không kết nối được tới PC Hub.");
    for base in candidates {
        let is_private = base.starts_with("http://192.168.")
            || base.starts_with("http://10.")
            || base.starts_with("http://172.")
            || base.starts_with("http://100.");
        let client = reqwest::Client::builder()
            .connect_timeout(if is_private { Duration::from_secs(2) } else { Duration::from_secs(5) })
            .timeout(if is_private { Duration::from_secs(4) } else { Duration::from_secs(10) })
            .build()
            .map_err(|e| format!("HTTP client error: {}", e))?;

        let url = format!("{}{}", base, api_path);
        let mut req = client
            .request(method.clone(), &url)
            .header("X-TunLink-Node", &self_node_id)
            .header("Authorization", format!("Bearer {}", hub.shared_secret));
        if let Some(ref b) = body {
            req = req.json(b);
        }

        match req.send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
                return Ok((status, data, hub));
            }
            Err(e) => {
                last_err = format!("{}: {}", base, e);
            }
        }
    }
    Err(last_err)
}

pub async fn refresh_hub_control_acl(state: Arc<AppState>, hub_node_id: &str) -> Result<Value, String> {
    let (status, data, hub) = call_hub_peer_api(
        &state,
        hub_node_id,
        reqwest::Method::GET,
        "/api/control-acl/status",
        None,
    )
    .await?;
    if status < 200 || status >= 300 {
        let msg = data.get("error").and_then(|v| v.as_str()).unwrap_or("Không kiểm tra được quyền từ PC.");
        return Err(msg.to_string());
    }
    let allowed = data.get("allowed").and_then(|v| v.as_bool()).unwrap_or(false);
    state.set_hub_control_allowed(hub_node_id, allowed);
    state.push_log(if allowed {
        format!("✅ PC {} đang cấp quyền điều khiển", hub.hub_node_name)
    } else {
        format!("🔒 PC {} chưa cấp quyền điều khiển", hub.hub_node_name)
    });
    Ok(json!({
        "ok": true,
        "allowed": allowed,
        "targetNodeId": hub_node_id,
        "targetNodeName": hub.hub_node_name
    }))
}

pub async fn unlock_hub_control_acl(
    state: Arc<AppState>,
    hub_node_id: &str,
    pin: &str,
) -> Result<Value, String> {
    let (status, data, hub) = call_hub_peer_api(
        &state,
        hub_node_id,
        reqwest::Method::POST,
        "/api/control-acl/unlock",
        Some(json!({ "pin": pin })),
    )
    .await?;
    if status >= 200 && status < 300 {
        state.set_hub_control_allowed(hub_node_id, true);
        state.push_log(format!("🔓 Đã mở khóa quyền điều khiển PC {} qua PIN!", hub.hub_node_name));
        return Ok(data);
    }
    let msg = data.get("error").and_then(|v| v.as_str()).unwrap_or("Mã PIN điều khiển không đúng.");
    Err(msg.to_string())
}

pub async fn relinquish_hub_control_acl(state: Arc<AppState>, hub_node_id: &str) -> Result<Value, String> {
    let (status, data, hub) = call_hub_peer_api(
        &state,
        hub_node_id,
        reqwest::Method::POST,
        "/api/control-acl/relinquish",
        Some(json!({})),
    )
    .await?;
    if status >= 200 && status < 300 {
        state.set_hub_control_allowed(hub_node_id, false);
        state.push_log(format!("🔒 Đã tự bỏ quyền điều khiển PC {}", hub.hub_node_name));
        return Ok(data);
    }
    let msg = data.get("error").and_then(|v| v.as_str()).unwrap_or("Không bỏ được quyền điều khiển.");
    Err(msg.to_string())
}

pub async fn control_hub_pc(
    state: Arc<AppState>,
    hub_node_id: &str,
    action: &str,
) -> Result<Value, String> {
    let (allowed, hub_name) = {
        let cfg = state.config.read().unwrap();
        let Some(h) = cfg.hubs.get(hub_node_id) else {
            return Err("Không tìm thấy Hub TunLink này.".to_string());
        };
        (h.control_allowed, h.hub_node_name.clone())
    };
    if !allowed {
        return Err(format!(
            "PC {} chưa cấp quyền điều khiển cho thiết bị Android này. Hãy bấm 'Cấp quyền' trên PC đó hoặc nhập Mã PIN điều khiển!",
            hub_name
        ));
    }

    let (status, data, hub) = call_hub_peer_api(
        &state,
        hub_node_id,
        reqwest::Method::POST,
        "/api/control/exec",
        Some(json!({ "action": action })),
    )
    .await?;
    if status == 403 {
        let code = data.get("code").and_then(|v| v.as_str()).unwrap_or("");
        if code == "CONTROL_PERMISSION_REQUIRED" {
            state.set_hub_control_allowed(hub_node_id, false);
        }
        let msg = data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("PC chưa cấp quyền điều khiển cho thiết bị Android này.");
        return Err(msg.to_string());
    }
    if status < 200 || status >= 300 {
        let msg = data.get("error").and_then(|v| v.as_str()).unwrap_or("Thực thi lệnh trên PC thất bại.");
        return Err(msg.to_string());
    }
    state.push_log(format!("🎮 Đã gửi lệnh '{}' tới PC {}", action, hub.hub_node_name));
    Ok(data)
}

async fn relay_wol_via_hubs(
    state: &Arc<AppState>,
    hub_candidates: Vec<(String, String)>,
    primary_mac: &str,
    macs: &[String],
    bcast: &str,
    target_node_id: &str,
) -> Vec<String> {
    let mut relayed_by = Vec::new();
    for (hid, hname) in hub_candidates.into_iter().take(3) {
        let mut body = json!({
            "macAddress": primary_mac,
            "macAddresses": macs,
            "broadcastIp": bcast,
        });
        if !target_node_id.is_empty() {
            if let Some(obj) = body.as_object_mut() {
                obj.insert("targetNodeId".to_string(), json!(target_node_id));
            }
        }
        if let Ok((status, _, _)) = call_hub_peer_api(
            state,
            &hid,
            reqwest::Method::POST,
            "/api/wol/relay",
            Some(body),
        )
        .await
        {
            if status >= 200 && status < 300 {
                relayed_by.push(hname);
            }
        }
    }
    relayed_by
}

pub async fn wake_target_smart(state: Arc<AppState>, target_node_id: &str) -> Result<Value, String> {
    let (target_name, macs, bcast, control_allowed, hub_candidates) = {
        let cfg = state.config.read().unwrap();
        let statuses = state.hub_status.read().unwrap();

        let (name, macs, bcast, allowed) = if let Some(hub) = cfg.hubs.get(target_node_id) {
            let mut list = hub.mac_addresses.clone();
            if !hub.mac_address.is_empty() && !list.contains(&hub.mac_address) {
                list.insert(0, hub.mac_address.clone());
            }
            let hub_allowed = statuses
                .get(&hub.hub_node_id)
                .map(|s| s.control_allowed)
                .unwrap_or(hub.control_allowed);
            (hub.hub_node_name.clone(), list, hub.broadcast_ip.clone(), hub_allowed)
        } else if let Some(peer) = cfg.known_peers.get(target_node_id) {
            let mut list = peer.mac_addresses.clone();
            if !peer.mac_address.is_empty() && !list.contains(&peer.mac_address) {
                list.insert(0, peer.mac_address.clone());
            }
            let via_allowed = cfg
                .hubs
                .get(&peer.via_hub_id)
                .map(|h| statuses.get(&h.hub_node_id).map(|s| s.control_allowed).unwrap_or(h.control_allowed))
                .unwrap_or(false);
            (peer.node_name.clone(), list, peer.broadcast_ip.clone(), peer.control_allowed || via_allowed)
        } else {
            return Err("Không tìm thấy máy đã lưu MAC này.".to_string());
        };

        let mut online_hubs: Vec<(String, String)> = Vec::new();
        let mut offline_hubs: Vec<(String, String)> = Vec::new();
        for h in cfg.hubs.values() {
            if h.hub_node_id == target_node_id {
                continue;
            }
            let is_conn = statuses.get(&h.hub_node_id).map(|s| s.connected).unwrap_or(false);
            if is_conn {
                online_hubs.push((h.hub_node_id.clone(), h.hub_node_name.clone()));
            } else {
                offline_hubs.push((h.hub_node_id.clone(), h.hub_node_name.clone()));
            }
        }
        online_hubs.extend(offline_hubs);

        (name, macs, bcast, allowed, online_hubs)
    };

    if !control_allowed {
        return Err(format!(
            "Máy {} chưa cấp quyền điều khiển cho thiết bị Android này. Hãy bấm 'Cấp quyền' trên PC đó hoặc nhập Mã PIN điều khiển!",
            target_name
        ));
    }
    if macs.is_empty() {
        return Err(format!("Máy {} chưa có địa chỉ MAC đã lưu.", target_name));
    }

    let local_res = crate::wol::send_wake_on_lan_many(&macs, &bcast).await;
    let (local_ok, primary_mac, norm_macs) = match &local_res {
        Ok(v) => {
            let mac_str = v.get("mac").and_then(|s| s.as_str()).unwrap_or(&macs[0]).to_string();
            let list: Vec<String> = v
                .get("macs")
                .and_then(|a| a.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_else(|| macs.clone());
            (true, mac_str, list)
        }
        Err(_) => {
            let norm = crate::wol::normalize_mac(&macs[0]).unwrap_or_else(|| macs[0].clone());
            (false, norm, macs.clone())
        }
    };

    let relayed_by = relay_wol_via_hubs(
        &state,
        hub_candidates,
        &primary_mac,
        &norm_macs,
        &bcast,
        target_node_id,
    )
    .await;

    if !local_ok && relayed_by.is_empty() {
        return Err(local_res.err().unwrap_or_else(|| {
            format!("Không gửi được Wake-on-LAN tới {} qua LAN hay Hub trung gian.", target_name)
        }));
    }

    let via_txt = if relayed_by.is_empty() {
        String::new()
    } else {
        format!(" (qua {})", relayed_by.join(", "))
    };
    state.push_log(format!("⚡ Đã gửi Wake-on-LAN bật {} [{}]{}", target_name, primary_mac, via_txt));

    Ok(json!({
        "ok": true,
        "mac": primary_mac,
        "macs": norm_macs,
        "targetName": target_name,
        "localSent": local_ok,
        "relayedBy": relayed_by
    }))
}

pub async fn wake_mac_smart(state: Arc<AppState>, mac: &str, broadcast_ip: &str) -> Result<Value, String> {
    let Some(norm) = crate::wol::normalize_mac(mac) else {
        return Err("Địa chỉ MAC không hợp lệ (vd: AA:BB:CC:DD:EE:FF).".to_string());
    };
    let bcast = if broadcast_ip.trim().is_empty() {
        "255.255.255.255"
    } else {
        broadcast_ip.trim()
    };
    let macs = vec![norm.clone()];
    let local_res = crate::wol::send_wake_on_lan_many(&macs, bcast).await;
    let local_ok = local_res.is_ok();

    let hub_candidates: Vec<(String, String)> = {
        let cfg = state.config.read().unwrap();
        let statuses = state.hub_status.read().unwrap();
        let mut online_hubs = Vec::new();
        let mut offline_hubs = Vec::new();
        for h in cfg.hubs.values() {
            let allowed = statuses
                .get(&h.hub_node_id)
                .map(|s| s.control_allowed)
                .unwrap_or(h.control_allowed);
            if !allowed {
                continue;
            }
            let conn = statuses.get(&h.hub_node_id).map(|s| s.connected).unwrap_or(false);
            if conn {
                online_hubs.push((h.hub_node_id.clone(), h.hub_node_name.clone()));
            } else {
                offline_hubs.push((h.hub_node_id.clone(), h.hub_node_name.clone()));
            }
        }
        online_hubs.extend(offline_hubs);
        online_hubs
    };

    let relayed_by = relay_wol_via_hubs(&state, hub_candidates, &norm, &macs, bcast, "").await;
    if !local_ok && relayed_by.is_empty() {
        return Err(local_res.err().unwrap_or_else(|| "Không gửi được Wake-on-LAN.".to_string()));
    }

    let via_txt = if relayed_by.is_empty() {
        String::new()
    } else {
        format!(" (qua {})", relayed_by.join(", "))
    };
    state.push_log(format!("⚡ Đã gửi Wake-on-LAN tới MAC [{}]{}", norm, via_txt));

    Ok(json!({
        "ok": true,
        "mac": norm,
        "localSent": local_ok,
        "relayedBy": relayed_by
    }))
}

/// Bind an ephemeral loopback-only TCP listener (strictly 127.0.0.1:0)
/// for the authenticated WebView -> Hub proxy.
pub fn bind_local_hub_proxy_listener() -> Option<(std::net::TcpListener, u16)> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
    listener.set_nonblocking(true).ok()?;
    let port = listener.local_addr().ok()?.port();
    Some((listener, port))
}

fn extract_cookie_value(cookie_header: &str, name: &str) -> Option<String> {
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn json_error_response(status: StatusCode, val: Value) -> Response {
    let body = serde_json::to_vec(&val).unwrap_or_else(|_| b"{}".to_vec());
    Response::builder()
        .status(status)
        .header("content-type", "application/json; charset=utf-8")
        .header("cache-control", "no-store")
        .body(Body::from(body))
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

async fn hub_proxy_handler(
    State(state): State<Arc<AppState>>,
    method: Method,
    uri: Uri,
    req_headers: HeaderMap,
    body: Bytes,
) -> Response {
    let path = uri.path();

    // 1. One-time auth handshake route that sets HttpOnly SameSite=Strict cookie
    if method == Method::GET && path == "/__tunlink_auth" {
        let query = uri.query().unwrap_or("");
        let mut token = String::new();
        let mut next = String::from("/mobile?native=1");
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if k == "token" {
                token = v.into_owned();
            } else if k == "next" {
                next = v.into_owned();
            }
        }
        if !verify_secret(&token, &state.proxy_token) {
            return json_error_response(
                StatusCode::FORBIDDEN,
                json!({ "ok": false, "error": "Invalid proxy token" }),
            );
        }
        if !next.starts_with('/') || next.starts_with("//") {
            next = String::from("/mobile?native=1");
        }
        let cookie = format!(
            "tl_local_proxy={}; Path=/; HttpOnly; SameSite=Strict",
            state.proxy_token
        );
        return Response::builder()
            .status(StatusCode::FOUND)
            .header("location", next)
            .header("set-cookie", cookie)
            .header("cache-control", "no-store")
            .body(Body::empty())
            .unwrap_or_else(|_| Response::new(Body::empty()));
    }

    // 2. Verify loopback proxy auth cookie or header on every request
    let header_token = req_headers
        .get("x-tunlink-proxy-token")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let cookie_token = req_headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|c| extract_cookie_value(c, "tl_local_proxy"));
    let provided = header_token.or(cookie_token).unwrap_or_default();
    if !verify_secret(&provided, &state.proxy_token) {
        return json_error_response(
            StatusCode::FORBIDDEN,
            json!({ "ok": false, "error": "Proxy authentication required" }),
        );
    }

    // 3. Resolve active paired Hub
    let Some(hub) = state.get_active_hub() else {
        return json_error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "ok": false,
                "code": "NO_HUB",
                "error": "Chưa kết nối Hub TunLink nào."
            }),
        );
    };

    let self_node_id = state.config.read().unwrap().node_id.clone();
    let full_path = uri
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    // Build deduplicated candidates: cached working URL first, then lan -> ts -> pub
    let mut candidates = Vec::new();
    if let Some(pref) = state
        .preferred_hub_urls
        .read()
        .unwrap()
        .get(&hub.hub_node_id)
        .cloned()
    {
        if !pref.is_empty() {
            candidates.push(pref);
        }
    }
    for base in hub_http_candidates(&hub) {
        if !candidates.contains(&base) {
            candidates.push(base);
        }
    }
    if candidates.is_empty() {
        return json_error_response(
            StatusCode::BAD_GATEWAY,
            json!({
                "ok": false,
                "code": "HUB_UNREACHABLE",
                "hubNodeId": hub.hub_node_id,
                "hubNodeName": hub.hub_node_name,
                "error": "Hub chưa có địa chỉ HTTP hợp lệ."
            }),
        );
    }

    let is_long_req = path == "/api/chat/send"
        || path.starts_with("/api/chat/attachments/")
        || path.starts_with("/api/chat/voice/");
    let read_timeout = if is_long_req {
        Duration::from_secs(120)
    } else {
        Duration::from_secs(35)
    };

    let safe_req_headers = [
        "content-type",
        "accept",
        "range",
        "x-file-name",
        "x-attachment-name",
        "x-attachment-mime",
        "x-tunlink-client-id",
        "x-tunlink-memory-profile",
        "x-tunlink-profile-token",
        "x-tunlink-profile-tokens",
        "x-target-dir",
        "x-target-node",
        "x-project-id",
        "x-sub-dir",
    ];

    let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);

    let mut last_err = String::from("Không kết nối được tới PC Hub.");
    for base in candidates {
        let is_private = base.starts_with("http://192.168.")
            || base.starts_with("http://10.")
            || base.starts_with("http://172.")
            || base.starts_with("http://100.");
        let connect_timeout = if is_private {
            Duration::from_secs(2)
        } else {
            Duration::from_secs(6)
        };
        let client = match reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(read_timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };

        let target_url = format!("{}{}", base, full_path);
        let mut req = client
            .request(req_method.clone(), &target_url)
            .header("X-TunLink-Node", &self_node_id)
            .header("Authorization", format!("Bearer {}", hub.shared_secret));

        for hname in &safe_req_headers {
            if let Some(val) = req_headers.get(*hname) {
                if let Ok(s) = val.to_str() {
                    req = req.header(*hname, s);
                }
            }
        }
        if !body.is_empty() && req_method != reqwest::Method::GET && req_method != reqwest::Method::HEAD
        {
            req = req.body(body.to_vec());
        }

        match req.send().await {
            Ok(resp) => {
                state
                    .preferred_hub_urls
                    .write()
                    .unwrap()
                    .insert(hub.hub_node_id.clone(), base.clone());

                let status =
                    StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
                let mut builder = Response::builder().status(status);
                let safe_resp_headers = [
                    "content-type",
                    "content-disposition",
                    "cache-control",
                    "content-range",
                    "accept-ranges",
                    "etag",
                    "location",
                ];
                for hname in &safe_resp_headers {
                    if let Some(val) = resp.headers().get(*hname) {
                        if let (Ok(hn), Ok(hv)) = (
                            HeaderName::from_bytes(hname.as_bytes()),
                            HeaderValue::from_bytes(val.as_bytes()),
                        ) {
                            builder = builder.header(hn, hv);
                        }
                    }
                }
                let out_bytes = resp.bytes().await.unwrap_or_default();
                return builder
                    .body(Body::from(out_bytes))
                    .unwrap_or_else(|_| Response::new(Body::empty()));
            }
            Err(e) => {
                last_err = format!("{}: {}", base, e);
            }
        }
    }

    state
        .preferred_hub_urls
        .write()
        .unwrap()
        .remove(&hub.hub_node_id);

    json_error_response(
        StatusCode::BAD_GATEWAY,
        json!({
            "ok": false,
            "code": "HUB_UNREACHABLE",
            "hubNodeId": hub.hub_node_id,
            "hubNodeName": hub.hub_node_name,
            "error": format!("Không kết nối được tới Hub {} ({})", hub.hub_node_name, last_err)
        }),
    )
}

pub async fn run_local_hub_proxy(state: Arc<AppState>, std_listener: std::net::TcpListener) {
    let Ok(listener) = tokio::net::TcpListener::from_std(std_listener) else {
        emit_log("error", "Failed to convert loopback proxy TcpListener to Tokio");
        return;
    };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let app = Router::new()
        .fallback(any(hub_proxy_handler))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(state.clone());

    let msg = format!("🔐 Loopback Hub AI proxy đang chạy trên 127.0.0.1:{}", port);
    state.push_log(msg.clone());
    emit_log("info", &msg);

    if let Err(e) = axum::serve(listener, app).await {
        emit_log("error", &format!("Loopback Hub proxy stopped: {}", e));
    }
}
