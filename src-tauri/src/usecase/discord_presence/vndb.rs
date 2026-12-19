use super::{DiscordPresence, Payload, PrivacyStamp};
use futures::future::BoxFuture;
use reqwest::Client;
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};

const API: &str = "https://api.vndb.org/kana/release";
const MAX_RESPONSE: usize = 128 * 1024;
type Resolver = fn(Arc<DiscordPresence>, PrivacyStamp) -> BoxFuture<'static, Option<String>>;

// Poll in the IPC worker so revoking the grant also cancels pending HTTP requests.
pub(super) struct Lookup {
    resolve: Resolver,
    stamp: Option<PrivacyStamp>,
    task: Option<BoxFuture<'static, Option<String>>>,
}

impl Lookup {
    pub(super) fn new(resolve: Resolver) -> Self {
        Self {
            resolve,
            stamp: None,
            task: None,
        }
    }

    pub(super) fn retain(&mut self, stamp: Option<PrivacyStamp>) {
        if self.stamp != stamp {
            self.stamp = None;
            self.task = None;
        }
    }

    pub(super) fn start(
        &mut self,
        service: &Arc<DiscordPresence>,
        stamp: PrivacyStamp,
        payload: &Payload,
    ) {
        if self.stamp == Some(stamp) || !matches!(payload, Payload::Named { cover: None, .. }) {
            return;
        }
        self.stamp = Some(stamp);
        self.task = Some((self.resolve)(service.clone(), stamp));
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

pub(super) fn resolve(
    service: Arc<DiscordPresence>,
    stamp: PrivacyStamp,
) -> BoxFuture<'static, Option<String>> {
    Box::pin(async move {
        request(
            stamp.owner.game_id(),
            || service.cover_allowed(stamp),
            API,
            |client, url| client.head(url),
        )
        .await
    })
}

#[derive(Deserialize)]
struct Response {
    more: bool,
    results: Vec<Release>,
}

#[derive(Deserialize)]
struct Release {
    vns: Vec<Novel>,
}

#[derive(Deserialize)]
struct Novel {
    id: String,
    image: Image,
}

#[derive(Deserialize, PartialEq)]
struct Image {
    url: String,
    sexual: f64,
    violence: f64,
    votecount: u64,
}

fn valid_url(url: &str) -> bool {
    let Some((dir, id)) = url
        .strip_prefix("https://t.vndb.org/cv/")
        .and_then(|s| s.strip_suffix(".jpg"))
        .and_then(|s| s.split_once('/'))
    else {
        return false;
    };
    dir.len() == 2
        && (1..=16).contains(&id.len())
        && dir.bytes().chain(id.bytes()).all(|b| b.is_ascii_digit())
}

fn select_cover(body: &[u8]) -> Option<String> {
    let data: Response = serde_json::from_slice(body).ok()?;
    if data.more {
        return None;
    }
    // Multiple releases can refer to the same VN. Never guess between
    // different titles or choose one title from a bundle.
    let mut selected: Option<Novel> = None;
    for release in data.results {
        let [vn]: [Novel; 1] = release.vns.try_into().ok()?;
        if let Some(previous) = &selected {
            if previous.id != vn.id || previous.image != vn.image {
                return None;
            }
        }
        selected = Some(vn);
    }
    let vn = selected?;
    let image = vn.image;
    if vn.id.is_empty()
        || image.votecount == 0
        || image.sexual != 0.0
        || image.violence != 0.0
        || !valid_url(&image.url)
    {
        return None;
    }
    Some(image.url)
}

async fn request(
    game_id: i32,
    allowed: impl Fn() -> bool,
    endpoint: &str,
    probe: impl FnOnce(&Client, &str) -> reqwest::RequestBuilder,
) -> Option<String> {
    if game_id <= 0 {
        return None;
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .user_agent("Launcherg-Mod/DiscordPresence")
        .build()
        .ok()?;
    // collection_elements.id is the ErogameScape ID. No title or local file
    // is needed to match an external link on a VNDB release.
    let query = json!({
        "filters": ["extlink", "=", ["egs", game_id]],
        "fields": "id,vns.id,vns.image.url,vns.image.sexual,vns.image.violence,vns.image.votecount",
        "results": 100
    });
    if !allowed() {
        return None;
    }
    let mut response = client.post(endpoint).json(&query).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > MAX_RESPONSE {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    let url = select_cover(&body)?;
    if !allowed() {
        return None;
    }
    let check = probe(&client, &url).send().await.ok()?;
    let mime = check
        .headers()
        .get(reqwest::header::CONTENT_TYPE)?
        .to_str()
        .ok()?;
    (check.status().is_success()
        && mime
            .split(';')
            .next()?
            .trim()
            .eq_ignore_ascii_case("image/jpeg")
        && allowed())
    .then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::StatusCode,
        routing::{head, post},
        Json, Router,
    };
    use serde_json::Value;
    use tokio::sync::mpsc;

    const COVER: &str = "https://t.vndb.org/cv/04/75904.jpg";

    fn sample() -> Value {
        json!({"more":false,"results":[{"id":"r7898","vns":[{"id":"v4060",
            "image":{"url":COVER,"sexual":0,"violence":0,"votecount":14}}]}]})
    }

    #[test]
    fn requires_one_unambiguous_rated_cover() {
        let select = |v: &Value| select_cover(&serde_json::to_vec(v).unwrap());
        let mut data = sample();
        assert_eq!(select(&data).as_deref(), Some(COVER));
        data["results"][0]["vns"] = json!([]);
        assert_eq!(select(&data), None);
        let mut data = sample();
        data["more"] = json!(true);
        assert_eq!(select(&data), None);
        data = sample();
        let release = data["results"][0].clone();
        data["results"].as_array_mut().unwrap().push(release);
        assert_eq!(select(&data).as_deref(), Some(COVER));
        data["results"][1]["vns"][0]["id"] = json!("v2");
        assert_eq!(select(&data), None);
        for (field, value) in [
            ("sexual", json!(0.1)),
            ("violence", json!(1)),
            ("sexual", Value::Null),
            ("votecount", json!(0)),
            ("url", json!("https://t.vndb.org.example/cv/04/75904.jpg")),
            ("url", json!("https://t.vndb.org/cv/04/75904.jpg?key=x")),
            ("url", json!("https://t.vndb.org/cv/../secret.jpg")),
        ] {
            let mut data = sample();
            data["results"][0]["vns"][0]["image"][field] = value;
            assert_eq!(select(&data), None);
        }
    }

    #[tokio::test]
    async fn only_sends_egs_id_and_checks_permission_and_cover_availability() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let app = Router::new()
            .route(
                "/",
                post(move |Json(query): Json<Value>| async move {
                    tx.send(query).unwrap();
                    Json(sample())
                }),
            )
            .route("/ok", head(|| async { [("content-type", "image/jpeg")] }))
            .route("/missing", head(|| async { StatusCode::NOT_FOUND }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let probe = |client: &Client, link: &str| {
            assert_eq!(link, COVER);
            client.head(format!("{url}ok"))
        };
        assert_eq!(request(13877, || false, &url, probe).await, None);
        assert_eq!(request(0, || true, &url, probe).await, None);
        assert!(rx.try_recv().is_err());
        assert_eq!(
            request(13877, || true, &url, probe).await.as_deref(),
            Some(COVER)
        );
        let query = rx.try_recv().unwrap();
        assert_eq!(query["filters"], json!(["extlink", "=", ["egs", 13877]]));
        assert_eq!(query.as_object().unwrap().len(), 3);
        assert_eq!(
            request(13877, || true, &url, |c, _| c.head(format!("{url}missing"))).await,
            None
        );
        let active = std::cell::Cell::new(true);
        assert_eq!(
            request(
                13877,
                || active.replace(false),
                &url,
                |_, _| panic!("revoked")
            )
            .await,
            None
        );
        server.abort();
    }
}
