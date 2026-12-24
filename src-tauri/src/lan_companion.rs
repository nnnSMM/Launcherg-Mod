use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{sse::Event, IntoResponse, Response, Sse},
    routing::{get, post},
    Router,
};
use futures::stream;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter};
use tokio::sync::{broadcast, oneshot};

#[derive(Default)]
pub struct LanCompanion(Mutex<Option<Session>>);
struct Session {
    runtime: Arc<Runtime>,
    stop: oneshot::Sender<()>,
}
struct Runtime {
    app: AppHandle,
    token: String,
    host: String,
    active: AtomicBool,
    messages: broadcast::Sender<String>,
    screenshot: Mutex<Option<(String, Vec<u8>)>>,
}

impl LanCompanion {
    pub(crate) fn publish_capture(&self, token: &str, id: String, png: Vec<u8>) {
        if let Ok(session) = self.0.lock() {
            if let Some(session) = session.as_ref().filter(|s| s.runtime.token == token) {
                if let Ok(mut slot) = session.runtime.screenshot.lock() {
                    *slot = Some((id, png));
                }
            }
        }
    }
}

fn take_capture(slot: &mut Option<(String, Vec<u8>)>, id: &str) -> Option<Vec<u8>> {
    if slot.as_ref()?.0 != id {
        return None;
    }
    slot.take().map(|(_, png)| png)
}

async fn screenshot(State(runtime): State<Arc<Runtime>>, headers: HeaderMap) -> Response {
    if !authorized(&runtime, &headers, bearer(&headers)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(id) = headers.get("x-capture-id").and_then(|v| v.to_str().ok()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let png = runtime
        .screenshot
        .lock()
        .ok()
        .and_then(|mut slot| take_capture(&mut slot, id));
    match png {
        Some(bytes) => (
            [
                (header::CONTENT_TYPE, "image/png"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn bearer(headers: &HeaderMap) -> &str {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("")
}
#[derive(Deserialize)]
struct Credentials {
    token: String,
}
#[derive(Serialize)]
pub struct LanInfo {
    url: String,
}
#[derive(Serialize)]
pub struct LanAddress {
    name: String,
    address: String,
}
fn local_network_address(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => {
            let bytes = ip.octets();
            ip.is_private() || (bytes[0] == 100 && (64..=127).contains(&bytes[1]))
        }
        std::net::IpAddr::V6(ip) => ip.segments()[0] & 0xfe00 == 0xfc00,
    }
}
#[tauri::command]
pub fn lan_companion_addresses() -> Result<Vec<LanAddress>, String> {
    Ok(local_ip_address::list_afinet_netifas()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|(_, ip)| local_network_address(*ip))
        .map(|(name, ip)| LanAddress {
            name,
            address: ip.to_string(),
        })
        .collect())
}

fn allowed_host(host: &str, headers: &HeaderMap) -> bool {
    headers.get(header::HOST).and_then(|v| v.to_str().ok()) == Some(host)
        && headers
            .get(header::ORIGIN)
            .map(|v| v.to_str().ok() == Some(format!("http://{host}").as_str()))
            .unwrap_or(true)
}
fn allowed(runtime: &Runtime, headers: &HeaderMap) -> bool {
    runtime.active.load(Ordering::SeqCst) && allowed_host(&runtime.host, headers)
}
fn authorized(runtime: &Runtime, headers: &HeaderMap, token: &str) -> bool {
    allowed(runtime, headers) && token == runtime.token
}

async fn page(
    State(runtime): State<Arc<Runtime>>,
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Response {
    if !allowed(&runtime, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() {
        "companion.html"
    } else {
        path
    };
    if path.contains("..")
        || !(path == "companion.html" || path == "icon.png" || path.starts_with("assets/"))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    match runtime.app.asset_resolver().get(path.to_owned()) {
        Some(asset) => (
            [
                (header::CONTENT_TYPE, asset.mime_type.as_str()),
                (header::CACHE_CONTROL, "no-store"),
                (header::REFERRER_POLICY, "no-referrer"),
            ],
            asset.bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
async fn receive(
    State(runtime): State<Arc<Runtime>>,
    headers: HeaderMap,
    body: String,
) -> StatusCode {
    let token = bearer(&headers);
    if !authorized(&runtime, &headers, token) {
        return StatusCode::FORBIDDEN;
    }
    if serde_json::from_str::<serde_json::Value>(&body).is_err() {
        return StatusCode::BAD_REQUEST;
    }
    if runtime
        .app
        .emit_to(
            "main",
            "lan-companion-message",
            serde_json::json!({"token":runtime.token,"data":body}),
        )
        .is_err()
    {
        return StatusCode::SERVICE_UNAVAILABLE;
    }
    StatusCode::NO_CONTENT
}
async fn events(
    State(runtime): State<Arc<Runtime>>,
    headers: HeaderMap,
    Query(credentials): Query<Credentials>,
) -> Response {
    if !authorized(&runtime, &headers, &credentials.token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let receiver = runtime.messages.subscribe();
    let output = stream::unfold((receiver, runtime), |(mut receiver, runtime)| async move {
        if !runtime.active.load(Ordering::SeqCst) {
            return None;
        }
        match receiver.recv().await {
            Ok(value) if runtime.active.load(Ordering::SeqCst) => Some((
                Ok::<_, std::convert::Infallible>(Event::default().data(value)),
                (receiver, runtime),
            )),
            _ => None,
        }
    });
    Sse::new(output)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

#[tauri::command]
pub async fn start_lan_companion(
    app: AppHandle,
    state: tauri::State<'_, LanCompanion>,
    address: Option<String>,
) -> Result<LanInfo, String> {
    if app.asset_resolver().get("companion.html".into()).is_none() {
        return Err("連携画面がありません。npm run build 後にアプリを起動してください。".into());
    }
    let addresses = lan_companion_addresses()?;
    let selected = address
        .or_else(|| local_ip_address::local_ip().ok().map(|ip| ip.to_string()))
        .filter(|ip| addresses.iter().any(|entry| &entry.address == ip))
        .or_else(|| addresses.first().map(|entry| entry.address.clone()))
        .ok_or("Wi-Fi、LAN または VPN に接続してください。")?;
    let ip: std::net::IpAddr = selected
        .parse()
        .map_err(|_| "LANのIPアドレスを取得できませんでした。")?;
    if !local_network_address(ip) {
        return Err("プライベートな Wi-Fi、LAN または VPN に接続してください。".into());
    }
    let listener = tokio::net::TcpListener::bind((ip, 0))
        .await
        .map_err(|e| e.to_string())?;
    let host = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .to_string();
    let token = uuid::Uuid::new_v4().to_string();
    let (messages, _) = broadcast::channel(512);
    let runtime = Arc::new(Runtime {
        app,
        token: token.clone(),
        host: host.clone(),
        active: AtomicBool::new(true),
        messages,
        screenshot: Mutex::new(None),
    });
    let (stop, stopped) = oneshot::channel();
    let router = Router::new()
        .route("/screenshot", get(screenshot))
        .route("/message", post(receive))
        .route("/events", get(events))
        .fallback(page)
        .layer(axum::extract::DefaultBodyLimit::max(65536))
        .with_state(runtime.clone());
    let mut session = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = session.take() {
        old.runtime.active.store(false, Ordering::SeqCst);
        let _ = old.runtime.messages.send(String::new());
        let _ = old.stop.send(());
    }
    *session = Some(Session { runtime, stop });
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    Ok(LanInfo {
        url: format!("http://{host}/companion.html#/companion?lanToken={token}&mode=controller"),
    })
}
#[tauri::command]
pub fn stop_lan_companion(
    state: tauri::State<'_, LanCompanion>,
    token: String,
) -> Result<(), String> {
    let mut session = state.0.lock().map_err(|e| e.to_string())?;
    if session.as_ref().map(|s| s.runtime.token.as_str()) != Some(token.as_str()) {
        return Ok(());
    }
    if let Some(old) = session.take() {
        old.runtime.active.store(false, Ordering::SeqCst);
        let _ = old.runtime.messages.send(String::new());
        let _ = old.stop.send(());
    }
    Ok(())
}
#[tauri::command]
pub fn send_lan_companion(
    state: tauri::State<'_, LanCompanion>,
    packet: serde_json::Value,
    token: String,
) -> Result<(), String> {
    let session = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(session) = session.as_ref().filter(|s| s.runtime.token == token) {
        let _ = session.runtime.messages.send(packet.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_matching_capture_can_be_taken_once() {
        let mut slot = Some(("latest".to_owned(), vec![1, 2]));
        assert_eq!(take_capture(&mut slot, "older"), None);
        assert_eq!(take_capture(&mut slot, "latest"), Some(vec![1, 2]));
        assert_eq!(take_capture(&mut slot, "latest"), None);
    }
    #[test]
    fn supports_lan_and_vpn_without_public_interfaces() {
        for address in [
            "192.168.1.3",
            "10.8.0.1",
            "100.64.0.1",
            "100.127.255.254",
            "fd7a:115c:a1e0::1",
        ] {
            assert!(local_network_address(address.parse().unwrap()));
        }
        for address in [
            "8.8.8.8",
            "100.63.255.255",
            "100.128.0.1",
            "127.0.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "2001:4860:4860::8888",
        ] {
            assert!(!local_network_address(address.parse().unwrap()));
        }
        assert_eq!(
            std::net::SocketAddr::new("fd7a:115c:a1e0::1".parse().unwrap(), 4567).to_string(),
            "[fd7a:115c:a1e0::1]:4567"
        );
    }
    #[test]
    fn rejects_cross_origin_and_rebound_hosts() {
        let host = "192.168.1.3:4567";
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        assert!(allowed_host(host, &headers));
        headers.insert(header::ORIGIN, format!("http://{host}").parse().unwrap());
        assert!(allowed_host(host, &headers));
        headers.insert(header::ORIGIN, "https://example.com".parse().unwrap());
        assert!(!allowed_host(host, &headers));
        headers.remove(header::ORIGIN);
        headers.insert(header::HOST, "attacker.example:4567".parse().unwrap());
        assert!(!allowed_host(host, &headers));
    }
}
