//! [INPUT]: Isolated `make_test_state` temp dirs and local loopback mock Hyper servers for HTTP/SSE/OAuth MCP flows.
//! [OUTPUT]: Verifies store validation, secret isolation, self-loopback guard, Streamable HTTP (JSON + SSE), legacy SSE, and OAuth 2.1 (RFC 9728/8414/7591/PKCE/refresh).
//! [POS]: Unit and loopback integration tests for `mcp_client`.
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::test_state::make_test_state;
use http_body_util::{BodyExt, Full};
use hyper::{
    Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tokio::net::TcpListener;

fn json_resp(status: StatusCode, val: Value) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(val.to_string())))
        .unwrap()
}

fn sse_resp(status: StatusCode, body: String) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .body(Full::new(Bytes::from(body)))
        .unwrap()
}

async fn spawn_server<F, Fut>(handler: F) -> String
where
    F: Fn(Request<Incoming>) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Response<Full<Bytes>>> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                break;
            };
            let h = Arc::clone(&handler);
            tokio::spawn(async move {
                let svc = service_fn(move |req| {
                    let h = Arc::clone(&h);
                    async move { Ok::<_, std::convert::Infallible>(h(req).await) }
                });
                let _ = http1::Builder::new()
                    .serve_connection(TokioIo::new(socket), svc)
                    .await;
            });
        }
    });
    format!("http://{addr}")
}

#[test]
fn store_crud_validation_and_secret_isolation() {
    let tmp = tempfile::tempdir().unwrap();
    let state = Arc::new(make_test_state(tmp.path()));

    // Reject invalid URLs and headers.
    assert!(
        save_server_payload(
            &state,
            &json!({ "name": "Bad", "url": "ftp://example.com/mcp" })
        )
        .is_err()
    );
    assert!(
        save_server_payload(
            &state,
            &json!({ "name": "Bad", "url": "https://user:pass@example.com/mcp" })
        )
        .is_err()
    );
    assert!(
        save_server_payload(
            &state,
            &json!({ "name": "Bad", "url": "https://example.com/mcp#frag" })
        )
        .is_err()
    );
    assert!(
        save_server_payload(
            &state,
            &json!({ "name": "BadHdr", "url": "https://example.com/mcp", "headers": { "X-Test": "中文" } })
        )
        .is_err()
    );

    // Self-loopback guard.
    assert!(store::validate_server_url("http://127.0.0.1:41937/mcp", Some(41937)).is_err());
    assert!(store::validate_server_url("http://localhost:41937/mcp", Some(41937)).is_err());
    assert!(store::validate_server_url("http://127.0.0.1:50000/mcp", Some(41937)).is_ok());

    // Create two servers with same name -> deduplicated IDs.
    let c1 = save_server_payload(
        &state,
        &json!({
            "name": "Notion",
            "transport": "http",
            "url": "https://mcp.notion.com/mcp",
            "token": "secret-token-123",
            "headers": { "X-Workspace": "demo" }
        }),
    )
    .unwrap();
    let id1 = c1["server"]["id"].as_str().unwrap().to_string();
    assert!(id1.starts_with("mcp_notion"));
    assert_eq!(c1["server"]["hasToken"], true);
    assert_eq!(c1["server"]["headerNames"], json!(["X-Workspace"]));

    // Secret must never appear in mcp-clients.json or returned view JSON.
    let cfg_raw = std::fs::read_to_string(state.data_dir.join("mcp-clients.json")).unwrap();
    assert!(!cfg_raw.contains("secret-token-123"));
    assert!(!c1.to_string().contains("secret-token-123"));

    let c2 = save_server_payload(
        &state,
        &json!({
            "name": "Notion",
            "transport": "http",
            "url": "https://mcp.notion.com/mcp"
        }),
    )
    .unwrap();
    let id2 = c2["server"]["id"].as_str().unwrap().to_string();
    assert_ne!(id1, id2);

    // Edit without sending token preserves existing secret.
    let u1 = save_server_payload(
        &state,
        &json!({
            "id": id1,
            "name": "Notion Work",
            "transport": "http",
            "url": "https://mcp.notion.com/mcp"
        }),
    )
    .unwrap();
    assert_eq!(u1["server"]["hasToken"], true);
    assert_eq!(
        store::read_token(&state, &id1).as_deref(),
        Some("secret-token-123")
    );

    // Clear token explicitly.
    let u2 = save_server_payload(
        &state,
        &json!({
            "id": id1,
            "name": "Notion Work",
            "transport": "http",
            "url": "https://mcp.notion.com/mcp",
            "clearToken": true
        }),
    )
    .unwrap();
    assert_eq!(u2["server"]["hasToken"], false);
    assert!(store::read_token(&state, &id1).is_none());

    // Toggle disabled.
    let tog = toggle_server_payload(&state, &json!({ "id": id1, "enabled": false })).unwrap();
    assert_eq!(tog["server"]["enabled"], false);

    // Delete cleans up secrets.
    let _ = delete_server_payload(&state, &json!({ "id": id1 })).unwrap();
    assert!(store::read_headers(&state, &id1).is_empty());
    let _ = delete_server_payload(&state, &json!({ "id": id2 })).unwrap();
    assert!(!has_enabled_servers(&state));
}

#[test]
fn streamable_http_json_and_sse_and_tool_call() {
    let tmp = tempfile::tempdir().unwrap();
    let state = Arc::new(make_test_state(tmp.path()));
    state.rt.block_on(async {
        let saw_session = Arc::new(AtomicBool::new(false));
        let saw_auth = Arc::new(AtomicBool::new(false));
        let ss = Arc::clone(&saw_session);
        let sa = Arc::clone(&saw_auth);

        let base = spawn_server(move |req| {
            let ss = Arc::clone(&ss);
            let sa = Arc::clone(&sa);
            async move {
                if req
                    .headers()
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    == Some("Bearer tok-http")
                {
                    sa.store(true, Ordering::SeqCst);
                }
                let sid = req
                    .headers()
                    .get("mcp-session-id")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let path = req.uri().path().to_string();
                let bytes = req.into_body().collect().await.unwrap().to_bytes();
                let val: Value = serde_json::from_slice(&bytes).unwrap_or_default();
                let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                let id = val.get("id").cloned().unwrap_or(Value::Null);

                if path == "/sse-response" {
                    return match method {
                        "initialize" => sse_resp(
                            StatusCode::OK,
                            format!(
                                "event: message\ndata: {}\n\n",
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": { "protocolVersion": "2025-03-26", "capabilities": {} }
                                })
                            ),
                        ),
                        "notifications/initialized" => Response::builder()
                            .status(StatusCode::ACCEPTED)
                            .body(Full::new(Bytes::new()))
                            .unwrap(),
                        "tools/list" => sse_resp(
                            StatusCode::OK,
                            format!(
                                "event: message\ndata: {}\n\n",
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "tools": [{
                                            "name": "ping_sse",
                                            "description": "SSE test tool",
                                            "inputSchema": { "type": "object" }
                                        }]
                                    }
                                })
                            ),
                        ),
                        _ => json_resp(StatusCode::NOT_FOUND, json!({})),
                    };
                }

                match method {
                    "initialize" => {
                        let mut r = json_resp(
                            StatusCode::OK,
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "protocolVersion": "2025-03-26", "capabilities": {} }
                            }),
                        );
                        r.headers_mut()
                            .insert("mcp-session-id", "sid-42".parse().unwrap());
                        r
                    }
                    "notifications/initialized" => Response::builder()
                        .status(StatusCode::ACCEPTED)
                        .body(Full::new(Bytes::new()))
                        .unwrap(),
                    "tools/list" => {
                        if sid.as_deref() == Some("sid-42") {
                            ss.store(true, Ordering::SeqCst);
                        }
                        let cursor = val
                            .get("params")
                            .and_then(|p| p.get("cursor"))
                            .and_then(Value::as_str);
                        if cursor.is_none() {
                            json_resp(
                                StatusCode::OK,
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "tools": [{
                                            "name": "search_notes",
                                            "description": "Search workspace notes",
                                            "inputSchema": {
                                                "type": "object",
                                                "properties": { "query": { "type": "string" } },
                                                "required": ["query"]
                                            },
                                            "annotations": { "readOnlyHint": true }
                                        }],
                                        "nextCursor": "p2"
                                    }
                                }),
                            )
                        } else {
                            json_resp(
                                StatusCode::OK,
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "tools": [{
                                            "name": "fetch_note",
                                            "description": "Fetch a note by id",
                                            "inputSchema": { "type": "object" }
                                        }]
                                    }
                                }),
                            )
                        }
                    }
                    "tools/call" => {
                        let q = val["params"]["arguments"]["query"]
                            .as_str()
                            .unwrap_or("");
                        json_resp(
                            StatusCode::OK,
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "content": [{ "type": "text", "text": format!("found:{q}") }]
                                }
                            }),
                        )
                    }
                    _ => json_resp(StatusCode::NOT_FOUND, json!({})),
                }
            }
        })
        .await;

        let saved = save_server_payload(
            &state,
            &json!({
                "name": "Mock HTTP",
                "transport": "http",
                "url": format!("{base}/mcp"),
                "token": "tok-http"
            }),
        )
        .unwrap();
        let id = saved["server"]["id"].as_str().unwrap().to_string();

        let tested = test_server_payload(&state, &json!({ "id": id }))
            .await
            .unwrap();
        assert_eq!(tested["ok"], true);
        assert_eq!(tested["toolsCount"], 2);
        assert!(saw_session.load(Ordering::SeqCst));
        assert!(saw_auth.load(Ordering::SeqCst));

        let catalog = prepare_assistant_mcp_context(&state).await;
        assert!(!catalog.is_empty());
        assert!(catalog.prompt_guide.contains("search_notes"));
        assert!(catalog.prompt_guide.contains("fetch_note"));

        let (ok, summary, formatted) =
            call_remote_tool(&state, &id, "search_notes", &json!({ "query": "mcp" }))
                .await
                .unwrap();
        assert!(ok);
        assert!(summary.contains("found:mcp"));
        assert_eq!(formatted, "found:mcp");

        // Inline test against Streamable HTTP returning text/event-stream.
        let sse_tested = test_server_payload(
            &state,
            &json!({
                "transport": "http",
                "url": format!("{base}/sse-response")
            }),
        )
        .await
        .unwrap();
        assert_eq!(sse_tested["ok"], true);
        assert_eq!(sse_tested["toolsCount"], 1);
    });
}

#[test]
fn oauth_discovery_dcr_pkce_and_refresh_flow() {
    let tmp = tempfile::tempdir().unwrap();
    let state = Arc::new(make_test_state(tmp.path()));
    state.rt.block_on(async {
        let token_hits = Arc::new(AtomicUsize::new(0));
        let force_401_once = Arc::new(AtomicBool::new(false));
        let th = Arc::clone(&token_hits);
        let f401 = Arc::clone(&force_401_once);
        let base_holder = Arc::new(Mutex::new(String::new()));
        let bh = Arc::clone(&base_holder);

        let base = spawn_server(move |req| {
            let th = Arc::clone(&th);
            let f401 = Arc::clone(&f401);
            let base = bh.lock().clone();
            async move {
                let path = req.uri().path().to_string();
                let auth = req
                    .headers()
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);

                if path == "/.well-known/oauth-protected-resource/mcp"
                    || path == "/.well-known/oauth-protected-resource"
                {
                    return json_resp(
                        StatusCode::OK,
                        json!({
                            "resource": format!("{base}/mcp"),
                            "authorization_servers": [base],
                            "scopes_supported": ["read"]
                        }),
                    );
                }
                if path == "/.well-known/oauth-authorization-server" {
                    return json_resp(
                        StatusCode::OK,
                        json!({
                            "issuer": base,
                            "authorization_endpoint": format!("{base}/oauth/authorize"),
                            "token_endpoint": format!("{base}/oauth/token"),
                            "registration_endpoint": format!("{base}/oauth/register")
                        }),
                    );
                }
                if path == "/oauth/register" {
                    return json_resp(
                        StatusCode::CREATED,
                        json!({ "client_id": "dyn-client-1" }),
                    );
                }
                if path == "/oauth/token" {
                    let body = req.into_body().collect().await.unwrap().to_bytes();
                    let body_str = String::from_utf8_lossy(&body);
                    let hit = th.fetch_add(1, Ordering::SeqCst);
                    if body_str.contains("grant_type=authorization_code") {
                        assert!(body_str.contains("code_verifier="));
                        return json_resp(
                            StatusCode::OK,
                            json!({
                                "access_token": "acc-1",
                                "token_type": "Bearer",
                                "refresh_token": "ref-1",
                                "expires_in": 3600
                            }),
                        );
                    }
                    if body_str.contains("grant_type=refresh_token") {
                        if hit >= 2 {
                            return json_resp(
                                StatusCode::BAD_REQUEST,
                                json!({ "error": "invalid_grant" }),
                            );
                        }
                        return json_resp(
                            StatusCode::OK,
                            json!({
                                "access_token": "acc-2",
                                "token_type": "Bearer",
                                "refresh_token": "ref-2",
                                "expires_in": 3600
                            }),
                        );
                    }
                    return json_resp(
                        StatusCode::BAD_REQUEST,
                        json!({ "error": "unsupported_grant_type" }),
                    );
                }
                if path == "/mcp" {
                    let authorized = match auth.as_deref() {
                        Some("Bearer acc-1") if !f401.load(Ordering::SeqCst) => true,
                        Some("Bearer acc-2") => true,
                        _ => false,
                    };
                    if !authorized {
                        let mut r = json_resp(
                            StatusCode::UNAUTHORIZED,
                            json!({ "error": "unauthorized" }),
                        );
                        r.headers_mut().insert(
                            header::WWW_AUTHENTICATE,
                            format!(
                                "Bearer resource_metadata=\"{base}/.well-known/oauth-protected-resource/mcp\", scope=\"read\""
                            )
                            .parse()
                            .unwrap(),
                        );
                        return r;
                    }
                    let bytes = req.into_body().collect().await.unwrap().to_bytes();
                    let val: Value = serde_json::from_slice(&bytes).unwrap_or_default();
                    let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                    let id = val.get("id").cloned().unwrap_or(Value::Null);
                    return match method {
                        "initialize" => json_resp(
                            StatusCode::OK,
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "protocolVersion": "2025-03-26", "capabilities": {} }
                            }),
                        ),
                        "notifications/initialized" => Response::builder()
                            .status(StatusCode::ACCEPTED)
                            .body(Full::new(Bytes::new()))
                            .unwrap(),
                        "tools/list" => json_resp(
                            StatusCode::OK,
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": {
                                    "tools": [{
                                        "name": "list_pages",
                                        "description": "List Notion pages",
                                        "inputSchema": { "type": "object" }
                                    }]
                                }
                            }),
                        ),
                        _ => json_resp(StatusCode::NOT_FOUND, json!({})),
                    };
                }
                json_resp(StatusCode::NOT_FOUND, json!({}))
            }
        })
        .await;
        *base_holder.lock() = base.clone();

        let saved = save_server_payload(
            &state,
            &json!({
                "name": "Mock OAuth",
                "transport": "http",
                "url": format!("{base}/mcp")
            }),
        )
        .unwrap();
        let id = saved["server"]["id"].as_str().unwrap().to_string();

        // Pre-check detects OAuth challenge.
        let unauth = test_server_payload(&state, &json!({ "id": id }))
            .await
            .unwrap();
        assert_eq!(unauth["ok"], false);
        assert_eq!(unauth["oauthAvailable"], true);
        assert_eq!(unauth["issue"]["category"], "oauth");

        // Hook browser launch to immediately hit the loopback callback with valid state.
        oauth::set_test_browser_hook(Some(Box::new(|auth_url: &str| {
            let u = reqwest::Url::parse(auth_url)?;
            assert_eq!(
                u.query_pairs().find(|(k, _)| k == "code_challenge_method").map(|(_, v)| v.into_owned()).as_deref(),
                Some("S256")
            );
            let redirect = u
                .query_pairs()
                .find(|(k, _)| k == "redirect_uri")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            let st = u
                .query_pairs()
                .find(|(k, _)| k == "state")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            std::thread::spawn(move || {
                let u = reqwest::Url::parse(&redirect).unwrap();
                let port = u.port().unwrap();
                if let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", port)) {
                    use std::io::{Read, Write};
                    let req = format!(
                        "GET /callback?code=code-abc&state={st} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
                    );
                    let _ = stream.write_all(req.as_bytes());
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf);
                }
            });
            Ok(())
        })));

        let auth_res = start_oauth_payload(&state, &json!({ "id": id }))
            .await
            .unwrap();
        oauth::set_test_browser_hook(None);
        assert_eq!(auth_res["ok"], true);
        assert_eq!(auth_res["toolsCount"], 1);
        assert_eq!(auth_res["server"]["oauthState"], "connected");

        // Force 401 on old access token -> triggers refresh to acc-2 and succeeds.
        force_401_once.store(true, Ordering::SeqCst);
        let after_refresh = test_server_payload(&state, &json!({ "id": id }))
            .await
            .unwrap();
        assert_eq!(after_refresh["ok"], true);
        assert_eq!(
            oauth::load_grant(&state, &id).unwrap().access_token,
            "acc-2"
        );

        // Permanent refresh failure marks needs_relogin.
        let server = store::find_server(&state, &id).unwrap();
        let err = oauth::force_refresh_on_401(&state, &server).await;
        assert!(err.is_err());
        assert!(oauth::load_grant(&state, &id).unwrap().needs_relogin);
        let list = list_servers_payload(&state);
        assert_eq!(list["servers"][0]["oauthState"], "needs_relogin");
    });
}

#[test]
fn legacy_sse_transport_discovers_and_calls_tools() {
    let tmp = tempfile::tempdir().unwrap();
    let state = Arc::new(make_test_state(tmp.path()));
    state.rt.block_on(async {
        let tx_slot: Arc<Mutex<Option<tokio::sync::mpsc::UnboundedSender<String>>>> =
            Arc::new(Mutex::new(None));
        let tx_for_srv = Arc::clone(&tx_slot);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");

        tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    break;
                };
                let tx_ref = Arc::clone(&tx_for_srv);
                tokio::spawn(async move {
                    let svc = service_fn(move |req: Request<Incoming>| {
                        let tx_ref = Arc::clone(&tx_ref);
                        async move {
                            let path = req.uri().path().to_string();
                            if path == "/sse" {
                                let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
                                let _ = tx.send("event: endpoint\ndata: /messages\n\n".to_string());
                                *tx_ref.lock() = Some(tx);
                                let body = http_body_util::StreamBody::new(
                                    futures_core_stream(rx),
                                );
                                return Ok::<_, std::convert::Infallible>(
                                    Response::builder()
                                        .status(StatusCode::OK)
                                        .header(header::CONTENT_TYPE, "text/event-stream")
                                        .body(http_body_util::combinators::BoxBody::new(body))
                                        .unwrap(),
                                );
                            }
                            if path == "/messages" {
                                let bytes = req.into_body().collect().await.unwrap().to_bytes();
                                let val: Value = serde_json::from_slice(&bytes).unwrap_or_default();
                                let method =
                                    val.get("method").and_then(Value::as_str).unwrap_or("");
                                let id = val.get("id").cloned().unwrap_or(Value::Null);
                                let reply = match method {
                                    "initialize" => Some(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": { "protocolVersion": "2024-11-05", "capabilities": {} }
                                    })),
                                    "tools/list" => Some(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "tools": [{
                                                "name": "echo_sse",
                                                "description": "Echo over legacy SSE",
                                                "inputSchema": { "type": "object" }
                                            }]
                                        }
                                    })),
                                    "tools/call" => Some(json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "content": [{ "type": "text", "text": "sse-pong" }]
                                        }
                                    })),
                                    _ => None,
                                };
                                if let (Some(r), Some(tx)) = (reply, tx_ref.lock().clone()) {
                                    let _ = tx.send(format!("event: message\ndata: {r}\n\n"));
                                }
                                let empty = http_body_util::combinators::BoxBody::new(
                                    Full::new(Bytes::new()),
                                );
                                return Ok(Response::builder()
                                    .status(StatusCode::ACCEPTED)
                                    .body(empty)
                                    .unwrap());
                            }
                            let empty = http_body_util::combinators::BoxBody::new(
                                Full::new(Bytes::new()),
                            );
                            Ok(Response::builder()
                                .status(StatusCode::NOT_FOUND)
                                .body(empty)
                                .unwrap())
                        }
                    });
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(socket), svc)
                        .await;
                });
            }
        });

        let saved = save_server_payload(
            &state,
            &json!({
                "name": "Mock SSE",
                "transport": "sse",
                "url": format!("{base}/sse")
            }),
        )
        .unwrap();
        let id = saved["server"]["id"].as_str().unwrap().to_string();

        let tested = test_server_payload(&state, &json!({ "id": id }))
            .await
            .unwrap();
        assert_eq!(tested["ok"], true);
        assert_eq!(tested["toolsCount"], 1);

        let (ok, summary, formatted) = call_remote_tool(&state, &id, "echo_sse", &json!({}))
            .await
            .unwrap();
        assert!(ok);
        assert!(summary.contains("sse-pong"));
        assert_eq!(formatted, "sse-pong");
    });
}

fn futures_core_stream(
    rx: tokio::sync::mpsc::UnboundedReceiver<String>,
) -> impl futures_core::Stream<Item = Result<hyper::body::Frame<Bytes>, std::convert::Infallible>> {
    struct RxStream(tokio::sync::mpsc::UnboundedReceiver<String>);
    impl futures_core::Stream for RxStream {
        type Item = Result<hyper::body::Frame<Bytes>, std::convert::Infallible>;
        fn poll_next(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Self::Item>> {
            match self.0.poll_recv(cx) {
                std::task::Poll::Ready(Some(s)) => {
                    std::task::Poll::Ready(Some(Ok(hyper::body::Frame::data(Bytes::from(s)))))
                }
                std::task::Poll::Ready(None) => std::task::Poll::Ready(None),
                std::task::Poll::Pending => std::task::Poll::Pending,
            }
        }
    }
    RxStream(rx)
}
