use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;
use tokio::net::UdpSocket;

pub fn normalize_mac(raw: &str) -> Option<String> {
    let hex: String = raw.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != 12 {
        return None;
    }
    let up = hex.to_uppercase();
    if up == "000000000000" || up == "020000000000" {
        return None;
    }
    let parts: Vec<&str> = (0..12).step_by(2).map(|i| &up[i..i + 2]).collect();
    Some(parts.join(":"))
}

fn build_magic_packet(norm_mac: &str) -> Result<[u8; 102], String> {
    let hex: String = norm_mac.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    let mac_bytes = hex::decode(&hex).map_err(|e| format!("MAC không hợp lệ: {}", e))?;
    if mac_bytes.len() != 6 {
        return Err("MAC phải đủ 6 byte.".to_string());
    }
    let mut pkt = [0u8; 102];
    pkt[0..6].fill(0xFF);
    for i in 0..16 {
        pkt[6 + i * 6..12 + i * 6].copy_from_slice(&mac_bytes);
    }
    Ok(pkt)
}

pub async fn send_wake_on_lan_many(mac_list: &[String], broadcast_ip: &str) -> Result<Value, String> {
    let mut unique_macs = Vec::new();
    for m in mac_list {
        if let Some(norm) = normalize_mac(m) {
            if !unique_macs.contains(&norm) {
                unique_macs.push(norm);
            }
        }
    }
    if unique_macs.is_empty() {
        return Err("Chưa có địa chỉ MAC hợp lệ để gửi Wake-on-LAN.".to_string());
    }

    let mut targets = HashSet::new();
    targets.insert("255.255.255.255".to_string());
    let clean_bcast = broadcast_ip.trim();
    if !clean_bcast.is_empty() && clean_bcast.split('.').count() == 4 {
        targets.insert(clean_bcast.to_string());
    }

    let sock = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("Không mở được UDP socket WoL: {}", e))?;
    let _ = sock.set_broadcast(true);

    let ports = [9u16, 7u16];
    let target_list: Vec<String> = targets.into_iter().collect();

    for mac in &unique_macs {
        let pkt = build_magic_packet(mac)?;
        for burst in 0..3 {
            for addr in &target_list {
                for port in ports {
                    let dest = format!("{}:{}", addr, port);
                    let _ = sock.send_to(&pkt, &dest).await;
                }
            }
            if burst < 2 {
                tokio::time::sleep(Duration::from_millis(75)).await;
            }
        }
    }

    Ok(json!({
        "ok": true,
        "mac": unique_macs[0],
        "macs": unique_macs,
        "targets": target_list,
        "ports": [9, 7],
        "bursts": 3
    }))
}
