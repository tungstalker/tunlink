use jni::objects::{GlobalRef, JByteArray, JObject, JString, JValue};
use jni::JavaVM;
use once_cell::sync::OnceCell;
use serde_json::{json, Value};

struct JniHost {
    vm: JavaVM,
    bridge_obj: GlobalRef,
}

static JNI_HOST: OnceCell<JniHost> = OnceCell::new();

pub fn init_jni_host(vm: JavaVM, bridge_obj: GlobalRef) {
    let _ = JNI_HOST.set(JniHost { vm, bridge_obj });
}

pub fn emit_log(level: &str, msg: &str) {
    match level {
        "error" => log::error!("{}", msg),
        "warn" => log::warn!("{}", msg),
        _ => log::info!("{}", msg),
    }
    let Some(host) = JNI_HOST.get() else { return };
    if let Ok(mut env) = host.vm.attach_current_thread() {
        let j_lvl = match env.new_string(level) {
            Ok(s) => s,
            Err(_) => return,
        };
        let j_msg = match env.new_string(msg) {
            Ok(s) => s,
            Err(_) => return,
        };
        let _ = env.call_method(
            host.bridge_obj.as_obj(),
            "onRustLog",
            "(Ljava/lang/String;Ljava/lang/String;)V",
            &[JValue::Object(&j_lvl), JValue::Object(&j_msg)],
        );
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
    }
}

pub fn platform_call(action: &str, payload: &Value) -> Result<Value, String> {
    let host = JNI_HOST
        .get()
        .ok_or_else(|| "JNI host not initialized".to_string())?;
    let mut env = host
        .vm
        .attach_current_thread()
        .map_err(|e| format!("JNI attach failed: {}", e))?;

    let j_action = env
        .new_string(action)
        .map_err(|e| format!("JNI string error: {}", e))?;
    let payload_str = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
    let j_payload = env
        .new_string(&payload_str)
        .map_err(|e| format!("JNI string error: {}", e))?;

    let res = env.call_method(
        host.bridge_obj.as_obj(),
        "platformCall",
        "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
        &[JValue::Object(&j_action), JValue::Object(&j_payload)],
    );

    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
        return Err(format!("Kotlin exception in platformCall({})", action));
    }

    let obj: JObject = res
        .map_err(|e| format!("platformCall({}) error: {}", action, e))?
        .l()
        .map_err(|e| format!("platformCall({}) non-object result: {}", action, e))?;

    if obj.is_null() {
        return Ok(json!({ "ok": true }));
    }

    let j_str = JString::from(obj);
    let rust_str: String = env
        .get_string(&j_str)
        .map_err(|e| format!("get_string failed: {}", e))?
        .into();

    serde_json::from_str(&rust_str).or_else(|_| Ok(json!({ "ok": true, "raw": rust_str })))
}

/// Calls Kotlin `RustBridge.captureScreenJpeg(quality, maxWidth)`
/// Returns `(width, height, jpeg_bytes)` packed as `[4B BE width][4B BE height][jpeg...]`
pub fn capture_screen_jpeg(quality: i32, max_width: i32) -> Result<(u32, u32, Vec<u8>), String> {
    let host = JNI_HOST
        .get()
        .ok_or_else(|| "JNI host not initialized".to_string())?;
    let mut env = host
        .vm
        .attach_current_thread()
        .map_err(|e| format!("JNI attach failed: {}", e))?;

    let res = env.call_method(
        host.bridge_obj.as_obj(),
        "captureScreenJpeg",
        "(II)[B",
        &[JValue::Int(quality), JValue::Int(max_width)],
    );

    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
        return Err("Chụp màn hình thất bại (cần cấp quyền Quay màn hình hoặc Trợ năng).".to_string());
    }

    let obj = res
        .map_err(|e| format!("captureScreenJpeg call failed: {}", e))?
        .l()
        .map_err(|e| format!("captureScreenJpeg return error: {}", e))?;

    if obj.is_null() {
        return Err(
            "Màn hình chưa sẵn sàng chụp. Hãy mở app TunLink trên điện thoại và bật quyền Quay màn hình (hoặc Trợ năng)."
                .to_string(),
        );
    }

    let arr = JByteArray::from(obj);
    let bytes = env
        .convert_byte_array(arr)
        .map_err(|e| format!("convert_byte_array failed: {}", e))?;

    if bytes.len() <= 8 {
        return Err("Dữ liệu ảnh màn hình rỗng.".to_string());
    }

    let width = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let height = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let jpeg = bytes[8..].to_vec();
    Ok((width, height, jpeg))
}
