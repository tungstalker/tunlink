use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use url::Url;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedHub {
    pub hub_node_id: String,
    pub hub_node_name: String,
    pub lan_url: String,
    #[serde(default)]
    pub ts_url: String,
    #[serde(default)]
    pub pub_url: String,
    pub shared_secret: String,
    #[serde(default = "default_ws_path")]
    pub ws_path: String,
    #[serde(default)]
    pub mac_address: String,
    #[serde(default)]
    pub mac_addresses: Vec<String>,
    #[serde(default)]
    pub broadcast_ip: String,
    #[serde(default)]
    pub control_allowed: bool,
    pub paired_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownPeerMac {
    pub node_id: String,
    pub node_name: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub mac_address: String,
    #[serde(default)]
    pub mac_addresses: Vec<String>,
    #[serde(default)]
    pub broadcast_ip: String,
    #[serde(default)]
    pub control_allowed: bool,
    #[serde(default)]
    pub via_hub_id: String,
}

fn default_ws_path() -> String {
    "/api/agent/ws".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub node_id: String,
    pub node_name: String,
    #[serde(default = "default_http_port")]
    pub http_port: u16,
    #[serde(default = "default_discovery_port")]
    pub discovery_port: u16,
    #[serde(default)]
    pub hubs: HashMap<String, TrustedHub>,
    #[serde(default)]
    pub known_peers: HashMap<String, KnownPeerMac>,
    #[serde(default)]
    pub unlock_pin: String,
    #[serde(default)]
    pub auto_unlock_enabled: bool,
    #[serde(default = "default_unlock_type")]
    pub unlock_type: String,
}

fn default_unlock_type() -> String {
    "pin".to_string()
}

fn default_http_port() -> u16 {
    48788
}

fn default_discovery_port() -> u16 {
    48787
}

#[derive(Debug, Clone)]
pub struct ParsedJoinUri {
    pub hub_node_id: String,
    pub hub_name: String,
    pub lan_url: String,
    pub ts_url: String,
    pub pub_url: String,
    pub token: String,
}

impl ParsedJoinUri {
    pub fn candidate_urls(&self) -> Vec<String> {
        let mut list = Vec::new();
        for u in [&self.lan_url, &self.ts_url, &self.pub_url] {
            let clean = u.trim().trim_end_matches('/').to_string();
            if !clean.is_empty() && !list.contains(&clean) {
                list.push(clean);
            }
        }
        list
    }
}

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn generate_mobile_node_id() -> String {
    format!("node-mob-{}", random_hex(4))
}

/// Exact match with TunLink Node.js src/pairing.mjs `deriveSharedSecret` (tunlink-v3)
pub fn derive_shared_secret(half_a: &str, half_b: &str, node_id_a: &str, node_id_b: &str) -> String {
    let mut pairs = vec![(node_id_a, half_a), (node_id_b, half_b)];
    pairs.sort_by(|x, y| x.0.cmp(y.0));
    let input = format!(
        "tunlink-v3:{}:{}:{}:{}",
        pairs[0].0, pairs[0].1, pairs[1].0, pairs[1].1
    );
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Exact match with TunLink Node.js src/pairing.mjs `computeNonceProof`
pub fn compute_nonce_proof(shared_secret: &str, nonce: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(shared_secret.as_bytes()).expect("HMAC accepts any key size");
    mac.update(nonce.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Constant-time comparison using SHA-256 digest
pub fn verify_secret(input: &str, expected: &str) -> bool {
    if input.is_empty() || expected.is_empty() {
        return false;
    }
    let a = Sha256::digest(input.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for i in 0..a.len() {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

pub fn parse_join_uri(raw: &str) -> Result<ParsedJoinUri, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Link kết nối không được để trống.".to_string());
    }
    let low = trimmed.to_lowercase();
    if low.ends_with(".apk") || low.contains("/tunlink-agent.apk") || low.contains("/api/mobile/apk") {
        return Err("Bạn vừa quét nhầm mã QR tải App (.apk)! Hãy quét mã QR Kết nối ghép đôi ở Dòng 2.".to_string());
    }

    let url = Url::parse(trimmed).map_err(|e| format!("Link kết nối không hợp lệ: {}", e))?;
    let mut hub_node_id = String::new();
    let mut hub_name = String::new();
    let mut lan_url = String::new();
    let mut ts_url = String::new();
    let mut pub_url = String::new();
    let mut token = String::new();

    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "hub" => hub_node_id = v.into_owned(),
            "name" => hub_name = v.into_owned(),
            "lan" => lan_url = v.into_owned(),
            "ts" => ts_url = v.into_owned(),
            "pub" => pub_url = v.into_owned(),
            "tok" | "token" => token = v.into_owned(),
            _ => {}
        }
    }

    if token.is_empty() {
        return Err("Thiếu mã token (tok=) trong link QR TunLink.".to_string());
    }
    if lan_url.is_empty() && ts_url.is_empty() && pub_url.is_empty() {
        // Allow http(s)://host:port/join?tok=... shorthand
        if url.scheme() == "http" || url.scheme() == "https" {
            let mut origin = format!("{}://{}", url.scheme(), url.host_str().unwrap_or(""));
            if let Some(port) = url.port() {
                origin.push_str(&format!(":{}", port));
            }
            lan_url = origin;
        } else {
            return Err("Link QR không chứa địa chỉ máy chủ TunLink (lan/ts/pub).".to_string());
        }
    }

    Ok(ParsedJoinUri {
        hub_node_id,
        hub_name,
        lan_url,
        ts_url,
        pub_url,
        token,
    })
}

pub fn http_to_ws_url(http_base: &str, ws_path: &str) -> Option<String> {
    let clean = http_base.trim().trim_end_matches('/');
    if clean.is_empty() {
        return None;
    }
    let path = if ws_path.starts_with('/') {
        ws_path.to_string()
    } else {
        format!("/{}", ws_path)
    };
    if let Some(rest) = clean.strip_prefix("https://") {
        Some(format!("wss://{}{}", rest, path))
    } else if let Some(rest) = clean.strip_prefix("http://") {
        Some(format!("ws://{}{}", rest, path))
    } else {
        None
    }
}
