//! A Navidrome that accepts connections and then stalls must not hang
//! gateway requests, while slow-but-alive audio must keep playing.

use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header::AUTHORIZATION};
use http_body_util::BodyExt;
use music_gateway::build_router;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tower::ServiceExt;

mod common;

/// Upstream answering every request with `head` at once, then `tail`
/// after `delay`. An empty `head` models a server that never responds.
async fn slow_upstream(head: &'static str, delay: Duration, tail: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let _ = socket.write_all(head.as_bytes()).await;
                tokio::time::sleep(delay).await;
                let _ = socket.write_all(tail.as_bytes()).await;
            });
        }
    });
    url
}

async fn app(upstream: &str) -> Router {
    let mut cfg = common::test_config_with_upstream(upstream, "alice", "sesame");
    cfg.upstream.request_timeout_seconds = 1;
    build_router(common::build_state(cfg).await)
}

fn get(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(AUTHORIZATION, format!("Bearer {}", common::TEST_BEARER))
        .body(Body::empty())
        .unwrap()
}

const NEVER: Duration = Duration::from_secs(60);
const HEADERS_ONLY: &str = "HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\n";

#[tokio::test]
async fn silent_upstream_fails_every_proxy_path() {
    let app = app(&slow_upstream("", NEVER, "").await).await;
    for uri in [
        "/rest/getAlbumList2?type=newest",
        "/rest/getCoverArt?id=al-1",
        "/rest/getSong?id=tr-1",
        "/rest/stream?id=tr-1",
    ] {
        let started = Instant::now();
        let resp = app.clone().oneshot(get(uri)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY, "{uri}");
        assert!(started.elapsed() < Duration::from_secs(5), "{uri} hung");
    }
}

#[tokio::test]
async fn browse_body_that_stalls_after_headers_fails() {
    let app = app(&slow_upstream(HEADERS_ONLY, NEVER, "").await).await;
    let resp = app
        .oneshot(get("/rest/getAlbumList2?type=newest"))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn audio_body_may_outlast_the_timeout() {
    let slow = Duration::from_millis(1500);
    let app = app(&slow_upstream(HEADERS_ONLY, slow, "song").await).await;
    let resp = app.oneshot(get("/rest/stream?id=tr-1")).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&body[..], b"song");
}
