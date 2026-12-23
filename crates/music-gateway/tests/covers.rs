//! Larger album covers, end to end: a mock Navidrome and mock catalogues, the
//! real scan, and the real router on top.

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use http_body_util::BodyExt;
use image::{DynamicImage, Rgb, RgbImage};
use music_gateway::covers::matching::{decode, to_jpeg};
use music_gateway::covers::providers::Providers;
use music_gateway::covers::{CoverScout, CoverStatus, CoverStore};
use music_gateway::state::AppState;
use music_gateway::{Config, build_router};
use serde_json::{Value, json};
use tower::ServiceExt;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

mod common;

const COVER_ID: &str = "al-1_abc";

/// Coarse shapes, plus fine stripes when `fine`.
fn picture(side: u32, tint: [u8; 3], fine: bool) -> Vec<u8> {
    let img = RgbImage::from_fn(side, side, |x, y| {
        let (u, v) = (x * 100 / side, y * 100 / side);
        let shape = (u.abs_diff(30).pow(2) + v.abs_diff(60).pow(2) < 500) || (u > 70 && v < 40);
        let stripe = fine && (x / 2 + y / 2) % 2 == 0;
        let level = if shape { 220 } else { 60 } - if stripe { 40 } else { 0 };
        Rgb(tint.map(|t| u8::try_from(u32::from(t) * level / 255).unwrap()))
    });
    to_jpeg(&DynamicImage::ImageRgb8(img), side, 95).unwrap()
}

const WARM: [u8; 3] = [255, 200, 120];
const BLUE: [u8; 3] = [60, 90, 255];

struct World {
    navidrome: MockServer,
    catalogue: MockServer,
    config: Config,
}

fn jpeg(body: Vec<u8>) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(body, "image/jpeg")
}

impl World {
    async fn new() -> Self {
        let navidrome = MockServer::start().await;
        let config = common::test_config_with_upstream(&navidrome.uri(), "alice", "sesame");
        Self { navidrome, catalogue: MockServer::start().await, config }
    }

    async fn album(&self, cover_id: &str) {
        let body = json!({"subsonic-response": {"status": "ok", "version": "1.16.1",
            "albumList2": {"album": [{"id": "1", "name": "Night Bus (Remastered)",
                "artist": "The Test Pressings", "coverArt": cover_id}]}}});
        Mock::given(path("/rest/getAlbumList2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(&self.navidrome)
            .await;
    }

    async fn current(&self, body: Vec<u8>) {
        Mock::given(path("/rest/getCoverArt"))
            .respond_with(jpeg(body))
            .mount(&self.navidrome)
            .await;
    }

    /// Apple offers `body` for the album; the other two know nothing.
    async fn apple_has(&self, body: Vec<u8>) {
        let art = format!("{}/art/100x100bb.jpg", self.catalogue.uri());
        Mock::given(path("/search"))
            .and(query_param("term", "The Test Pressings Night Bus"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"results": [
                {"artistName": "The Test Pressings", "collectionName": "Night Bus", "artworkUrl100": art}
            ]})))
            .mount(&self.catalogue)
            .await;
        for file in ["600x600bb.jpg", "3000x3000bb.jpg"] {
            Mock::given(path(format!("/art/{file}")))
                .respond_with(jpeg(body.clone()))
                .mount(&self.catalogue)
                .await;
        }
        self.others_empty().await;
    }

    async fn others_empty(&self) {
        for (p, body) in [
            ("/search/album", json!({"data": []})),
            ("/ws/2/release-group", json!({"release-groups": []})),
        ] {
            Mock::given(path(p))
                .respond_with(ResponseTemplate::new(200).set_body_json(body))
                .mount(&self.catalogue)
                .await;
        }
    }

    async fn state(&self) -> (AppState, CoverStore) {
        let state = common::build_state(self.config.clone()).await;
        let store = CoverStore::open_in_memory().await.unwrap();
        state.attach_covers(store.clone());
        (state, store)
    }

    fn scout(&self, state: &AppState, store: &CoverStore) -> CoverScout {
        let providers = Providers::for_tests(&self.config.covers, &self.catalogue.uri());
        CoverScout::new(state.clone(), store.clone(), providers).unwrap()
    }

    async fn searches(&self) -> usize {
        let all = self.catalogue.received_requests().await.unwrap();
        all.iter().filter(|r| r.url.path() == "/search").count()
    }
}

async fn send(state: &AppState, verb: &str, uri: &str, body: Option<Value>) -> Response {
    let request = Request::builder()
        .method(verb)
        .uri(uri)
        .header(header::AUTHORIZATION, format!("Bearer {}", common::TEST_BEARER))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
        .unwrap();
    build_router(state.clone()).oneshot(request).await.unwrap()
}

async fn bytes(response: Response) -> Vec<u8> {
    assert_eq!(response.status(), StatusCode::OK);
    response.into_body().collect().await.unwrap().to_bytes().to_vec()
}

/// Width of the cover `/rest/getCoverArt` serves at `size`.
async fn served(state: &AppState, size: u32) -> u32 {
    let uri = format!("/rest/getCoverArt?id={COVER_ID}&size={size}");
    decode(&bytes(send(state, "GET", &uri, None).await).await).unwrap().width()
}

async fn status(store: &CoverStore) -> CoverStatus {
    store.get("1").await.unwrap().expect("album was examined").status
}

#[tokio::test]
async fn a_larger_copy_replaces_the_cover_at_every_size() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    w.apple_has(picture(1500, WARM, true)).await;
    let (state, store) = w.state().await;
    assert_eq!(served(&state, 1200).await, 300);

    let done = w.scout(&state, &store).scan().await.unwrap();

    assert_eq!((done.albums, done.checked, done.replaced), (1, 1, 1));
    for (size, want) in [(1200, 1200), (600, 600), (96, 96), (5000, 1200)] {
        assert_eq!(served(&state, size).await, want, "asked for {size}");
    }
    // Cached the second time round, and revalidation is a 304.
    let uri = format!("/rest/getCoverArt?id={COVER_ID}&size=600");
    let etag = send(&state, "GET", &uri, None).await.headers()[header::ETAG].clone();
    let again = Request::builder()
        .uri(&uri)
        .header(header::AUTHORIZATION, format!("Bearer {}", common::TEST_BEARER))
        .header(header::IF_NONE_MATCH, etag)
        .body(Body::empty())
        .unwrap();
    let again = build_router(state.clone()).oneshot(again).await.unwrap();
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
}

#[tokio::test]
async fn a_settled_album_is_not_looked_up_again() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    w.apple_has(picture(1500, WARM, true)).await;
    let (state, store) = w.state().await;
    let scout = w.scout(&state, &store);
    scout.scan().await.unwrap();
    assert_eq!(scout.scan().await.unwrap().checked, 0);
    assert_eq!(w.searches().await, 1);
}

#[tokio::test]
async fn a_new_cover_id_keeps_the_result_only_for_the_same_picture() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    w.apple_has(picture(1500, WARM, true)).await;
    let (state, store) = w.state().await;
    let scout = w.scout(&state, &store);
    scout.scan().await.unwrap();

    // Navidrome rescanned: new id, same bytes.
    w.navidrome.reset().await;
    w.album("al-1_def").await;
    w.current(picture(300, WARM, false)).await;
    scout.scan().await.unwrap();
    assert_eq!(w.searches().await, 1, "no new lookup");
    assert!(store.active_version("al-1_def").is_some());
    assert!(store.active_version(COVER_ID).is_none());

    // The user put in another picture: the old replacement must go.
    w.navidrome.reset().await;
    w.album("al-1_ghi").await;
    w.current(picture(300, BLUE, false)).await;
    scout.scan().await.unwrap();
    assert_eq!(w.searches().await, 2);
    assert!(store.active_version("al-1_ghi").is_none());
}

#[tokio::test]
async fn a_doubtful_match_waits_for_a_decision_and_can_be_undone() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, BLUE, false)).await;
    w.apple_has(picture(1500, WARM, true)).await;
    let (state, store) = w.state().await;
    w.scout(&state, &store).scan().await.unwrap();
    assert_eq!(status(&store).await, CoverStatus::Review);
    assert_eq!(served(&state, 1200).await, 300);

    let body: Value =
        serde_json::from_slice(&bytes(send(&state, "GET", "/v1/admin/covers", None).await).await).unwrap();
    assert_eq!(body["enabled"], true);
    assert_eq!(body["counts"]["review"], 1);
    assert_eq!(body["covers"][0]["album_id"], "1");
    assert_eq!(body["covers"][0]["current"], json!([300, 300]));
    assert_eq!(body["covers"][0]["new"], json!([1500, 1500]));
    for (which, width) in [("current", 300), ("new", 1200)] {
        let r = send(&state, "GET", &format!("/v1/admin/covers/1/{which}"), None).await;
        assert_eq!(decode(&bytes(r).await).unwrap().width(), width);
    }

    for (choice, width) in [("new", 1200), ("current", 300), ("new", 1200)] {
        let r = send(&state, "POST", "/v1/admin/covers/1", Some(json!({"use": choice}))).await;
        assert_eq!(r.status(), StatusCode::NO_CONTENT);
        assert_eq!(served(&state, 1200).await, width, "after choosing {choice}");
    }
    let r = send(&state, "POST", "/v1/admin/covers/nope", Some(json!({"use": "new"}))).await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn an_unreachable_catalogue_is_not_recorded_as_no_match() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    Mock::given(path("/search"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&w.catalogue)
        .await;
    w.others_empty().await;
    let (state, store) = w.state().await;
    w.scout(&state, &store).scan().await.unwrap();
    assert_eq!(status(&store).await, CoverStatus::Retry);
}

#[tokio::test]
async fn a_scan_stops_when_no_catalogue_answers() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&w.catalogue)
        .await;
    let (state, store) = w.state().await;
    let scout = w.scout(&state, &store);
    scout.scan().await.unwrap(); // pauses all three
    w.navidrome.reset().await;
    w.album("al-1_new").await;
    assert_eq!(scout.scan().await.unwrap().checked, 0);
}

#[tokio::test]
async fn nothing_better_leaves_the_cover_alone() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    // The right picture, but too small to help.
    w.apple_has(picture(600, WARM, true)).await;
    let (state, store) = w.state().await;
    w.scout(&state, &store).scan().await.unwrap();
    assert_eq!(status(&store).await, CoverStatus::None);
    assert_eq!(served(&state, 1200).await, 300);
}

#[tokio::test]
async fn a_large_cover_is_never_looked_up() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(1200, WARM, true)).await;
    let (state, store) = w.state().await;
    w.scout(&state, &store).scan().await.unwrap();
    assert_eq!(status(&store).await, CoverStatus::Fine);
    assert_eq!(w.catalogue.received_requests().await.unwrap().len(), 0);
}

#[tokio::test]
async fn an_unreadable_current_cover_is_never_replaced() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(b"not an image".to_vec()).await;
    let (state, store) = w.state().await;
    w.scout(&state, &store).scan().await.unwrap();
    assert_eq!(status(&store).await, CoverStatus::None);
    assert_eq!(w.catalogue.received_requests().await.unwrap().len(), 0);
}

#[tokio::test]
async fn while_off_the_page_says_so_and_nothing_is_replaced() {
    let w = World::new().await;
    w.current(picture(300, WARM, false)).await;
    let state = common::build_state(w.config.clone()).await;
    let body: Value =
        serde_json::from_slice(&bytes(send(&state, "GET", "/v1/admin/covers", None).await).await).unwrap();
    assert_eq!(body["enabled"], false);
    assert_eq!(served(&state, 1200).await, 300);
    let r = send(&state, "POST", "/v1/admin/covers/1", Some(json!({"use": "new"}))).await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert!(!music_gateway::config::CoversConfig::default().enabled, "off unless configured");
}

#[tokio::test]
async fn results_survive_a_restart() {
    let w = World::new().await;
    w.album(COVER_ID).await;
    w.current(picture(300, WARM, false)).await;
    w.apple_has(picture(1500, WARM, true)).await;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("covers.sqlite");
    let state = common::build_state(w.config.clone()).await;
    let store = CoverStore::open(&file).await.unwrap();
    w.scout(&state, &store).scan().await.unwrap();
    drop(store);
    let reopened = CoverStore::open(&file).await.unwrap();
    assert!(reopened.active_version(COVER_ID).is_some());
}
