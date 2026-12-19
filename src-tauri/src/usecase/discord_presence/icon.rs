use super::{DiscordPresence, Payload, PrivacyStamp, Repository};
use futures::future::BoxFuture;
use reqwest::{multipart, Client, StatusCode};
use ring::digest::{digest, SHA256};
use std::{sync::Arc, time::Duration};

const API: &str = "https://catbox.moe/user/api.php";

// Polled by the IPC worker, not detached. Losing the selected game or
// revoking sharing drops the future, including any pending HTTP request.
#[derive(Default)]
pub(super) struct Lookup {
    stamp: Option<PrivacyStamp>,
    task: Option<BoxFuture<'static, Option<String>>>,
}

impl Lookup {
    pub(super) fn retain(&mut self, stamp: Option<PrivacyStamp>) {
        if self.stamp != stamp {
            *self = Self::default();
        }
    }

    pub(super) fn start(
        &mut self,
        service: &Arc<DiscordPresence>,
        stamp: PrivacyStamp,
        payload: &Payload,
    ) {
        if self.stamp == Some(stamp) || !matches!(payload, Payload::Named { icon: None, .. }) {
            return;
        }
        self.stamp = Some(stamp);
        let service = service.clone();
        self.task = Some(Box::pin(async move {
            let png = service
                .collection
                .discord_icon_png(stamp.owner.game_id())
                .await?;
            resolve(
                &service.repository,
                png,
                || service.icon_allowed(stamp),
                API,
                |client, url| client.head(url),
            )
            .await
        }));
    }

    pub(super) async fn finish(&mut self) -> Option<String> {
        let Some(task) = &mut self.task else {
            return std::future::pending().await;
        };
        let url = task.await;
        self.task = None;
        url
    }
}

fn valid_link(url: &str) -> bool {
    url.strip_prefix("https://files.catbox.moe/")
        .and_then(|file| file.strip_suffix(".png"))
        .is_some_and(|id| {
            (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

async fn resolve(
    repository: &Repository,
    png: Vec<u8>,
    allowed: impl Fn() -> bool,
    endpoint: &str,
    probe: impl FnOnce(&Client, &str) -> reqwest::RequestBuilder,
) -> Option<String> {
    let hash = digest(&SHA256, &png);
    let cached = repository.discord_icon_url(hash.as_ref()).await.ok()?;
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .ok()?;
    if let Some(url) = cached.filter(|link| valid_link(link)) {
        if !allowed() {
            return None;
        }
        // Anonymous files can expire. Never re-upload on transient errors.
        let status = probe(&client, &url).send().await.ok()?.status();
        if status.is_success() || status == StatusCode::METHOD_NOT_ALLOWED {
            return Some(url);
        }
        if !matches!(status, StatusCode::NOT_FOUND | StatusCode::GONE) {
            return None;
        }
    }
    let part = multipart::Part::bytes(png)
        .file_name("icon.png")
        .mime_str("image/png")
        .ok()?;
    let form = multipart::Form::new()
        .text("reqtype", "fileupload")
        .part("fileToUpload", part);
    if !allowed() {
        return None;
    }
    let mut response = client.post(endpoint).multipart(form).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 256 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    let url = std::str::from_utf8(&body).ok()?.trim();
    if !valid_link(url) {
        return None;
    }
    repository
        .cache_discord_icon(hash.as_ref(), url)
        .await
        .ok()?;
    Some(url.to_owned())
}

#[cfg(test)]
mod tests {
    use super::super::tests::fixture;
    use super::*;
    use axum::{body::Bytes, routing::post, Router};
    use tokio::sync::mpsc;

    #[test]
    fn only_direct_catbox_png_links_are_accepted() {
        assert!(valid_link("https://files.catbox.moe/abc123.png"));
        for invalid in [
            "https://files.catbox.moe/../a.png",
            "http://files.catbox.moe/abc123.png",
            "https://files.catbox.moe/a.png?secret=x",
            "https://files.catbox.moe.example/a.png",
            "https://catbox.moe/a.png",
            "error",
        ] {
            assert!(!valid_link(invalid));
        }
    }

    #[tokio::test]
    async fn anonymous_upload_reuses_cached_digest_and_rechecks_permission() {
        const LINK: &str = "https://files.catbox.moe/abc123.png";
        let (_root, service) = fixture().await;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let app = Router::new().route(
            "/",
            post(move |body: Bytes| async move {
                tx.send(body).unwrap();
                LINK
            })
            .head(|| async { axum::http::StatusCode::OK }),
        );
        let app = app
            .route(
                "/offline",
                axum::routing::head(|| async { axum::http::StatusCode::SERVICE_UNAVAILABLE }),
            )
            .route(
                "/expired",
                axum::routing::head(|| async { axum::http::StatusCode::GONE }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let probe = |client: &Client, link: &str| {
            assert_eq!(link, LINK);
            client.head(&url)
        };
        let data = b"synthetic icon".to_vec();
        for _ in 0..2 {
            let result = resolve(&service.repository, data.clone(), || true, &url, probe).await;
            assert_eq!(result.as_deref(), Some(LINK));
        }
        let body = String::from_utf8(rx.try_recv().unwrap().to_vec()).unwrap();
        assert!(body.contains("name=\"reqtype\"\r\n\r\nfileupload"));
        assert!(body.contains("name=\"fileToUpload\"; filename=\"icon.png\""));
        assert!(body.contains("synthetic icon"));
        assert!(!body.contains("userhash"));
        assert!(rx.try_recv().is_err());
        // A transient error must not cause another public upload.
        let offline = |client: &Client, _: &str| client.head(format!("{url}offline"));
        assert!(
            resolve(&service.repository, data.clone(), || true, &url, offline)
                .await
                .is_none()
        );
        assert!(rx.try_recv().is_err());
        // An expired cache entry can be replaced, unless sharing was stopped during HEAD.
        let expired = |client: &Client, _: &str| client.head(format!("{url}expired"));
        let calls = std::cell::Cell::new(0);
        let revoke = || {
            calls.set(calls.get() + 1);
            calls.get() == 1
        };
        assert!(
            resolve(&service.repository, data.clone(), revoke, &url, expired)
                .await
                .is_none()
        );
        assert_eq!(calls.get(), 2);
        assert!(rx.try_recv().is_err());
        assert!(resolve(&service.repository, data, || true, &url, expired)
            .await
            .is_some());
        assert!(rx.try_recv().is_ok());
        let result = resolve(&service.repository, vec![42], || false, &url, probe).await;
        assert!(result.is_none());
        assert!(rx.try_recv().is_err());
        assert!(resolve(&service.repository, vec![42], || true, &url, probe)
            .await
            .is_some());
        assert!(rx.try_recv().is_ok());
        server.abort();
    }
}
