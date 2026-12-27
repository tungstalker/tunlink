mod network;
mod platform;
mod proto;
mod router;
mod state;
mod wol;

use crate::network::{
    bind_local_hub_proxy_listener, control_hub_pc, join_by_pin, join_by_uri,
    refresh_hub_control_acl, relinquish_hub_control_acl, run_local_http_server,
    run_local_hub_proxy, run_tunnel_supervisor, run_udp_discovery_beacon, unlock_hub_control_acl,
    wake_mac_smart, wake_target_smart,
};
use crate::platform::{emit_log, init_jni_host};
use crate::state::AppState;
use jni::objects::{JClass, JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;
use once_cell::sync::OnceCell;
use serde_json::json;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::runtime::Runtime;

static RUNTIME: OnceCell<Runtime> = OnceCell::new();
static APP_STATE: OnceCell<Arc<AppState>> = OnceCell::new();
static STARTED: Mutex<bool> = Mutex::new(false);

fn get_runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .enable_all()
            .build()
            .expect("Failed to create Tokio runtime")
    })
}

fn jstr_to_string(env: &mut JNIEnv, s: JString) -> String {
    env.get_string(&s)
        .map(|js| js.into())
        .unwrap_or_default()
}

fn to_jstring(env: &mut JNIEnv, s: &str) -> jstring {
    env.new_string(s)
        .map(|js| js.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeInitAndStart(
    mut env: JNIEnv,
    _class: JClass,
    bridge_obj: JObject,
    data_dir: JString,
    default_node_name: JString,
) -> jstring {
    android_logger::init_once(
        android_logger::Config::default()
            .with_max_level(log::LevelFilter::Info)
            .with_tag("TunLinkRust"),
    );

    if let Ok(vm) = env.get_java_vm() {
        if let Ok(gref) = env.new_global_ref(bridge_obj) {
            init_jni_host(vm, gref);
        }
    }

    let dir_str = jstr_to_string(&mut env, data_dir);
    let name_str = jstr_to_string(&mut env, default_node_name);

    let state = APP_STATE
        .get_or_init(|| AppState::load_or_create(PathBuf::from(dir_str), name_str))
        .clone();

    let mut started = STARTED.lock().unwrap();
    if !*started {
        *started = true;
        let rt = get_runtime();
        let s1 = state.clone();
        rt.spawn(async move { run_local_http_server(s1).await });
        let s2 = state.clone();
        rt.spawn(async move { run_udp_discovery_beacon(s2).await });
        let s3 = state.clone();
        rt.spawn(async move { run_tunnel_supervisor(s3).await });
        if let Some((listener, port)) = bind_local_hub_proxy_listener() {
            *state.proxy_port.lock().unwrap() = port;
            let s4 = state.clone();
            rt.spawn(async move { run_local_hub_proxy(s4, listener).await });
        } else {
            emit_log("error", "Failed to bind loopback Hub proxy listener on 127.0.0.1:0");
        }
        state.push_log("🦀 TunLink Rust Core đã khởi động!".to_string());
        emit_log("info", "TunLink Rust Core started");
    }

    let cfg = state.config.read().unwrap().clone();
    let out = json!({
        "ok": true,
        "nodeId": cfg.node_id,
        "nodeName": cfg.node_name,
        "httpPort": cfg.http_port
    })
    .to_string();
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeJoinInvite(
    mut env: JNIEnv,
    _class: JClass,
    uri_str: JString,
) -> jstring {
    let raw = jstr_to_string(&mut env, uri_str);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string(),
        );
    };

    let rt = get_runtime();
    let res = rt.block_on(async move { join_by_uri(state, &raw).await });
    let out = match res {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeJoinByPin(
    mut env: JNIEnv,
    _class: JClass,
    hub_url: JString,
    pin_str: JString,
) -> jstring {
    let url = jstr_to_string(&mut env, hub_url);
    let pin = jstr_to_string(&mut env, pin_str);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string(),
        );
    };

    let rt = get_runtime();
    let res = rt.block_on(async move { join_by_pin(state, &url, &pin).await });
    let out = match res {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeGetStatusJson(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    let Some(state) = APP_STATE.get() else {
        return to_jstring(&mut env, &json!({ "running": false }).to_string());
    };
    let cfg = state.config.read().unwrap().clone();
    let statuses = state.hub_status.read().unwrap().clone();
    let logs: Vec<String> = state.logs.lock().unwrap().iter().cloned().collect();
    let busy = *state.busy.lock().unwrap();
    let cur = state.current_task.lock().unwrap().clone();

    let hubs_list: Vec<serde_json::Value> = cfg
        .hubs
        .values()
        .map(|h| {
            let st = statuses.get(&h.hub_node_id);
            json!({
                "hubNodeId": h.hub_node_id,
                "hubNodeName": h.hub_node_name,
                "lanUrl": h.lan_url,
                "pubUrl": h.pub_url,
                "macAddress": h.mac_address,
                "macAddresses": h.mac_addresses,
                "broadcastIp": h.broadcast_ip,
                "connected": st.map(|s| s.connected).unwrap_or(false),
                "activeUrl": st.map(|s| s.active_url.clone()).unwrap_or_default(),
                "lastError": st.map(|s| s.last_error.clone()).unwrap_or_default(),
                "controlAllowed": st.map(|s| s.control_allowed).unwrap_or(h.control_allowed),
                "pairedAt": h.paired_at
            })
        })
        .collect();

    let known_peers_list: Vec<serde_json::Value> = cfg
        .known_peers
        .values()
        .map(|p| {
            let via_allowed = cfg
                .hubs
                .get(&p.via_hub_id)
                .map(|h| statuses.get(&h.hub_node_id).map(|s| s.control_allowed).unwrap_or(h.control_allowed))
                .unwrap_or(false);
            json!({
                "nodeId": p.node_id,
                "nodeName": p.node_name,
                "platform": p.platform,
                "macAddress": p.mac_address,
                "macAddresses": p.mac_addresses,
                "broadcastIp": p.broadcast_ip,
                "controlAllowed": p.control_allowed || via_allowed
            })
        })
        .collect();

    let out = json!({
        "running": true,
        "nodeId": cfg.node_id,
        "nodeName": cfg.node_name,
        "httpPort": cfg.http_port,
        "busy": busy,
        "currentTask": cur,
        "hubs": hubs_list,
        "knownPeers": known_peers_list,
        "logs": logs
    })
    .to_string();
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeWakeTarget(
    mut env: JNIEnv,
    _class: JClass,
    target_node_id: JString,
) -> jstring {
    let tid = jstr_to_string(&mut env, target_node_id);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string(),
        );
    };

    let rt = get_runtime();
    let res = rt.block_on(async move { wake_target_smart(state, &tid).await });
    let out = match res {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeWakeMac(
    mut env: JNIEnv,
    _class: JClass,
    mac_address: JString,
    broadcast_ip: JString,
) -> jstring {
    let mac = jstr_to_string(&mut env, mac_address);
    let bcast = jstr_to_string(&mut env, broadcast_ip);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string(),
        );
    };

    let rt = get_runtime();
    let res = rt.block_on(async move { wake_mac_smart(state, &mac, &bcast).await });
    let out = match res {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeUnpairHub(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
) -> jstring {
    let id = jstr_to_string(&mut env, hub_id);
    let ok = APP_STATE
        .get()
        .map(|s| s.remove_hub(&id))
        .unwrap_or(false);
    to_jstring(&mut env, &json!({ "ok": ok }).to_string())
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeNotifyNetworkChanged(
    _env: JNIEnv,
    _class: JClass,
) {
    if let Some(state) = APP_STATE.get() {
        state.clear_preferred_hub_urls();
        state.push_log("📡 Mạng thay đổi — kiểm tra lại kết nối Hub...".to_string());
        state.tunnel_wakeup.notify_waiters();
    }
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeGetHubProxyInfo(
    mut env: JNIEnv,
    _class: JClass,
) -> jstring {
    let Some(state) = APP_STATE.get() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "port": 0, "hasHubs": false }).to_string(),
        );
    };
    let port = *state.proxy_port.lock().unwrap();
    let cfg = state.config.read().unwrap().clone();
    let statuses = state.hub_status.read().unwrap().clone();
    let connected_count = cfg
        .hubs
        .keys()
        .filter(|id| statuses.get(*id).map(|s| s.connected).unwrap_or(false))
        .count();
    let active_hub_id = state
        .get_active_hub()
        .map(|h| h.hub_node_id)
        .unwrap_or_default();

    let out = json!({
        "ok": port > 0,
        "port": port,
        "token": state.proxy_token,
        "activeHubId": active_hub_id,
        "hasHubs": !cfg.hubs.is_empty(),
        "connectedCount": connected_count
    })
    .to_string();
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeSetActiveHub(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
) -> jstring {
    let hid = jstr_to_string(&mut env, hub_id);
    let Some(state) = APP_STATE.get() else {
        return to_jstring(
            &mut env,
            &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string(),
        );
    };
    let ok = state.set_active_hub(&hid);
    let active_id = state
        .get_active_hub()
        .map(|h| h.hub_node_id)
        .unwrap_or_default();
    to_jstring(
        &mut env,
        &json!({ "ok": ok, "activeHubId": active_id }).to_string(),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeRefreshHubControl(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
) -> jstring {
    let hid = jstr_to_string(&mut env, hub_id);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(&mut env, &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string());
    };
    let out = match get_runtime().block_on(async move { refresh_hub_control_acl(state, &hid).await }) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeUnlockHubControl(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
    pin_str: JString,
) -> jstring {
    let hid = jstr_to_string(&mut env, hub_id);
    let pin = jstr_to_string(&mut env, pin_str);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(&mut env, &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string());
    };
    let out = match get_runtime().block_on(async move { unlock_hub_control_acl(state, &hid, &pin).await }) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeRelinquishHubControl(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
) -> jstring {
    let hid = jstr_to_string(&mut env, hub_id);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(&mut env, &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string());
    };
    let out = match get_runtime().block_on(async move { relinquish_hub_control_acl(state, &hid).await }) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}

#[no_mangle]
pub extern "system" fn Java_com_tunlink_agent_RustBridge_nativeControlHubPc(
    mut env: JNIEnv,
    _class: JClass,
    hub_id: JString,
    action_str: JString,
) -> jstring {
    let hid = jstr_to_string(&mut env, hub_id);
    let action = jstr_to_string(&mut env, action_str);
    let Some(state) = APP_STATE.get().cloned() else {
        return to_jstring(&mut env, &json!({ "ok": false, "error": "Rust Core chưa khởi động." }).to_string());
    };
    let out = match get_runtime().block_on(async move { control_hub_pc(state, &hid, &action).await }) {
        Ok(v) => v.to_string(),
        Err(e) => json!({ "ok": false, "error": e }).to_string(),
    };
    to_jstring(&mut env, &out)
}
