use crate::proto::{generate_mobile_node_id, random_hex, AgentConfig, KnownPeerMac, TrustedHub};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::Notify;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HubRuntimeStatus {
    pub hub_node_id: String,
    pub hub_node_name: String,
    pub connected: bool,
    pub active_url: String,
    pub last_error: String,
    pub last_connected_at: String,
    pub control_allowed: bool,
}

#[derive(Debug, Clone)]
pub struct DragTracker {
    pub active: bool,
    pub start_nx: f64,
    pub start_ny: f64,
    pub last_nx: f64,
    pub last_ny: f64,
    pub started_ms: u128,
}

impl Default for DragTracker {
    fn default() -> Self {
        Self {
            active: false,
            start_nx: 0.0,
            start_ny: 0.0,
            last_nx: 0.0,
            last_ny: 0.0,
            started_ms: 0,
        }
    }
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub config: RwLock<AgentConfig>,
    pub hub_status: RwLock<HashMap<String, HubRuntimeStatus>>,
    pub drag: Mutex<DragTracker>,
    pub logs: Mutex<VecDeque<String>>,
    pub tunnel_wakeup: Notify,
    pub busy: Mutex<bool>,
    pub current_task: Mutex<Option<String>>,
    pub proxy_port: Mutex<u16>,
    pub proxy_token: String,
    pub active_hub_id: RwLock<String>,
    pub preferred_hub_urls: RwLock<HashMap<String, String>>,
}

impl AppState {
    pub fn load_or_create(data_dir: PathBuf, default_node_name: String) -> Arc<Self> {
        let _ = fs::create_dir_all(&data_dir);
        let cfg_path = data_dir.join("tunlink.mobile.json");
        let config = if cfg_path.exists() {
            fs::read_to_string(&cfg_path)
                .ok()
                .and_then(|s| serde_json::from_str::<AgentConfig>(&s).ok())
                .unwrap_or_else(|| Self::new_default_config(&default_node_name))
        } else {
            let fresh = Self::new_default_config(&default_node_name);
            let _ = fs::write(&cfg_path, serde_json::to_string_pretty(&fresh).unwrap_or_default());
            fresh
        };

        Arc::new(Self {
            data_dir,
            config: RwLock::new(config),
            hub_status: RwLock::new(HashMap::new()),
            drag: Mutex::new(DragTracker::default()),
            logs: Mutex::new(VecDeque::with_capacity(80)),
            tunnel_wakeup: Notify::new(),
            busy: Mutex::new(false),
            current_task: Mutex::new(None),
            proxy_port: Mutex::new(0),
            proxy_token: random_hex(24),
            active_hub_id: RwLock::new(String::new()),
            preferred_hub_urls: RwLock::new(HashMap::new()),
        })
    }

    fn new_default_config(default_node_name: &str) -> AgentConfig {
        let clean = default_node_name.trim();
        AgentConfig {
            node_id: generate_mobile_node_id(),
            node_name: if clean.is_empty() {
                "Android Agent".to_string()
            } else {
                clean.to_string()
            },
            http_port: 48788,
            discovery_port: 48787,
            hubs: HashMap::new(),
            known_peers: HashMap::new(),
            unlock_pin: String::new(),
            auto_unlock_enabled: false,
            unlock_type: "pin".to_string(),
        }
    }

    pub fn update_hub_mac_and_peers(
        &self,
        hub_node_id: &str,
        mac_address: &str,
        mac_addresses: &[String],
        broadcast_ip: &str,
        peers: Vec<KnownPeerMac>,
    ) {
        let mut dirty = false;
        {
            let mut cfg = self.config.write().unwrap();
            if let Some(hub) = cfg.hubs.get_mut(hub_node_id) {
                if !mac_address.is_empty() && hub.mac_address != mac_address {
                    hub.mac_address = mac_address.to_string();
                    dirty = true;
                }
                if !broadcast_ip.is_empty() && hub.broadcast_ip != broadcast_ip {
                    hub.broadcast_ip = broadcast_ip.to_string();
                    dirty = true;
                }
                let mut merged = hub.mac_addresses.clone();
                if !mac_address.is_empty() && !merged.contains(&mac_address.to_string()) {
                    merged.push(mac_address.to_string());
                }
                for m in mac_addresses {
                    if !m.is_empty() && !merged.contains(m) {
                        merged.push(m.clone());
                    }
                }
                if merged.len() != hub.mac_addresses.len() {
                    hub.mac_addresses = merged;
                    dirty = true;
                }
            }
            for mut p in peers {
                if !p.node_id.is_empty() && (!p.mac_address.is_empty() || !p.mac_addresses.is_empty()) {
                    if p.via_hub_id.is_empty() {
                        p.via_hub_id = hub_node_id.to_string();
                    }
                    cfg.known_peers.insert(p.node_id.clone(), p);
                    dirty = true;
                }
            }
        }
        if dirty {
            self.save_config();
        }
    }

    pub fn save_config(&self) {
        let cfg = self.config.read().unwrap().clone();
        let cfg_path = self.data_dir.join("tunlink.mobile.json");
        if let Ok(json) = serde_json::to_string_pretty(&cfg) {
            let _ = fs::write(cfg_path, json);
        }
    }

    pub fn add_hub(&self, hub: TrustedHub) {
        {
            let mut cfg = self.config.write().unwrap();
            cfg.hubs.insert(hub.hub_node_id.clone(), hub);
        }
        self.save_config();
        self.tunnel_wakeup.notify_waiters();
    }

    pub fn remove_hub(&self, hub_node_id: &str) -> bool {
        let removed = {
            let mut cfg = self.config.write().unwrap();
            cfg.hubs.remove(hub_node_id).is_some()
        };
        if removed {
            self.hub_status.write().unwrap().remove(hub_node_id);
            self.preferred_hub_urls.write().unwrap().remove(hub_node_id);
            {
                let mut active = self.active_hub_id.write().unwrap();
                if *active == hub_node_id {
                    active.clear();
                }
            }
            self.save_config();
            self.tunnel_wakeup.notify_waiters();
        }
        removed
    }

    pub fn get_active_hub(&self) -> Option<TrustedHub> {
        let cfg = self.config.read().unwrap();
        let active_id = self.active_hub_id.read().unwrap().clone();
        if !active_id.is_empty() {
            if let Some(h) = cfg.hubs.get(&active_id) {
                return Some(h.clone());
            }
        }
        let statuses = self.hub_status.read().unwrap();
        for h in cfg.hubs.values() {
            if statuses.get(&h.hub_node_id).map(|s| s.connected).unwrap_or(false) {
                return Some(h.clone());
            }
        }
        cfg.hubs.values().next().cloned()
    }

    pub fn set_active_hub(&self, hub_id: &str) -> bool {
        let exists = self.config.read().unwrap().hubs.contains_key(hub_id);
        if exists {
            *self.active_hub_id.write().unwrap() = hub_id.to_string();
        }
        exists
    }

    pub fn clear_preferred_hub_urls(&self) {
        self.preferred_hub_urls.write().unwrap().clear();
    }

    pub fn get_unlock_credentials(&self) -> (String, bool, String) {
        let cfg = self.config.read().unwrap();
        let ltype = if cfg.unlock_type.eq_ignore_ascii_case("pattern") {
            "pattern".to_string()
        } else {
            "pin".to_string()
        };
        (cfg.unlock_pin.clone(), cfg.auto_unlock_enabled, ltype)
    }

    pub fn set_unlock_credentials(
        &self,
        pin: Option<String>,
        enabled: Option<bool>,
        lock_type: Option<String>,
    ) {
        let mut dirty = false;
        {
            let mut cfg = self.config.write().unwrap();
            if let Some(p) = pin {
                if cfg.unlock_pin != p {
                    cfg.unlock_pin = p;
                    dirty = true;
                }
            }
            if let Some(en) = enabled {
                if cfg.auto_unlock_enabled != en {
                    cfg.auto_unlock_enabled = en;
                    dirty = true;
                }
            }
            if let Some(lt) = lock_type {
                let norm = if lt.trim().eq_ignore_ascii_case("pattern") {
                    "pattern".to_string()
                } else {
                    "pin".to_string()
                };
                if cfg.unlock_type != norm {
                    cfg.unlock_type = norm;
                    dirty = true;
                }
            }
        }
        if dirty {
            self.save_config();
        }
    }

    pub fn set_hub_control_allowed(&self, hub_node_id: &str, allowed: bool) {
        let mut dirty = false;
        {
            let mut cfg = self.config.write().unwrap();
            if let Some(hub) = cfg.hubs.get_mut(hub_node_id) {
                if hub.control_allowed != allowed {
                    hub.control_allowed = allowed;
                    dirty = true;
                }
            }
        }
        if dirty {
            self.save_config();
        }
        let mut map = self.hub_status.write().unwrap();
        if let Some(st) = map.get_mut(hub_node_id) {
            st.control_allowed = allowed;
        }
    }

    pub fn set_hub_status(
        &self,
        hub_node_id: &str,
        hub_node_name: &str,
        connected: bool,
        active_url: &str,
        last_error: &str,
    ) {
        let cfg_allowed = self
            .config
            .read()
            .unwrap()
            .hubs
            .get(hub_node_id)
            .map(|h| h.control_allowed)
            .unwrap_or(false);
        let mut map = self.hub_status.write().unwrap();
        let prev = map.get(hub_node_id);
        let prev_connected_at = prev.map(|s| s.last_connected_at.clone()).unwrap_or_default();
        let control_allowed = prev.map(|s| s.control_allowed).unwrap_or(cfg_allowed);
        map.insert(
            hub_node_id.to_string(),
            HubRuntimeStatus {
                hub_node_id: hub_node_id.to_string(),
                hub_node_name: hub_node_name.to_string(),
                connected,
                active_url: active_url.to_string(),
                last_error: last_error.to_string(),
                last_connected_at: if connected {
                    chrono::Utc::now().to_rfc3339()
                } else {
                    prev_connected_at
                },
                control_allowed,
            },
        );
    }

    pub fn push_log(&self, line: String) {
        let ts = chrono::Local::now().format("%H:%M:%S");
        let entry = format!("[{}] {}", ts, line);
        let mut guard = self.logs.lock().unwrap();
        if guard.len() >= 80 {
            guard.pop_front();
        }
        guard.push_back(entry);
    }
}
