mod capsule;
mod chat;
mod mailbox;
mod mcp;
use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chat::{Chat, Shared};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Notify;

const HOST: &str = "127.0.0.1:17643";
const ORIGIN: &str = "http://127.0.0.1:17643";
pub const URL: &str = "http://127.0.0.1:17643/";
const HEALTH: &str = "dchat-lite/v1";
const UI: &str = include_str!("../web/index.html");

fn home() -> Result<PathBuf> {
    let base = if cfg!(windows) {
        "LOCALAPPDATA"
    } else {
        "HOME"
    };
    Ok(PathBuf::from(env::var_os(base).context("未找到本机用户目录")?).join(".dchat-lite"))
}
#[derive(Clone)]
struct App {
    chat: Shared,
    quit: Arc<Notify>,
    last: Arc<Mutex<Instant>>,
    stop_key: String,
}

async fn protect(State(st): State<App>, req: Request, next: Next) -> Response {
    {
        let headers = req.headers();
        let hdr = |n: &str| headers.get(n).and_then(|s| s.to_str().ok());
        if hdr("host") != Some(HOST) {
            return StatusCode::FORBIDDEN.into_response();
        }
        if req.uri().path().starts_with("/api/") {
            if hdr("x-dchat") != Some("1")
                || hdr("origin").is_some_and(|o| o != ORIGIN)
                || (req.method() == Method::POST && hdr("origin") != Some(ORIGIN))
                || hdr("sec-fetch-site").is_some_and(|s| s != "same-origin")
            {
                return StatusCode::FORBIDDEN.into_response();
            }
            *st.last.lock().unwrap() = Instant::now();
        }
    }
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app://app"));
    res
}
fn result(r: Result<()>) -> Response {
    match r {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":e.to_string()})),
        )
            .into_response(),
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Join {
    invite: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Peer {
    peer: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cancel {
    peer: String,
    id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Clear {
    peer: Option<String>,
    group: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SendText {
    peer: String,
    text: String,
}
async fn send(State(st): State<App>, Json(data): Json<SendText>) -> Response {
    let task = tokio::spawn(async move { st.chat.send(&data.peer, data.text).await });
    result(task.await.context("发送任务中断").and_then(|r| r))
}
fn routes(st: App) -> Router {
    Router::<App>::new()
        .route("/", get(|| async { axum::response::Html(UI) }))
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/style.css"),
                )
            }),
        )
        .route("/health", get(|| async { HEALTH }))
        .route(
            "/api/state",
            get(
                |State(s): State<App>, h: axum::http::HeaderMap| async move {
                    s.chat.panel_poll();
                    // Hidden panels receive badges too. No panel means no requests.
                    s.chat.check_directory();
                    s.chat.check_mail();
                    let known = h.get("x-dchat-revision").and_then(|v| v.to_str().ok());
                    let wait = h.get("x-dchat-wait").is_some_and(|v| v == "1");
                    match s.chat.wait_delta(known, wait).await {
                        Some(data) => Json(data).into_response(),
                        None => StatusCode::NO_CONTENT.into_response(),
                    }
                },
            ),
        )
        .route(
            "/api/pair",
            post(|State(s): State<App>, Json(p): Json<Peer>| async move {
                result(s.chat.pair(&p.peer))
            }),
        )
        .route(
            "/api/unpair",
            post(|State(s): State<App>, Json(p): Json<Peer>| async move {
                result(s.chat.unpair(&p.peer))
            }),
        )
        .route("/api/send", post(send))
        .route(
            "/api/contacts/email_captcha",
            post(|State(s): State<App>, Json(data): Json<Value>| async move {
                match s.chat.email_captcha(data).await {
                    Ok(captcha) => Json(captcha).into_response(),
                    Err(e) => result(Err(e)),
                }
            }),
        )
        .route(
            "/api/contacts/{action}",
            post(
                |State(s): State<App>,
                 axum::extract::Path(action): axum::extract::Path<String>,
                 Json(data): Json<Value>| async move {
                    // A closed tab must not abandon an in-flight registration.
                    result(
                        tokio::spawn(async move { s.chat.contacts(&action, data).await })
                            .await
                            .context("好友操作中断")
                            .and_then(|r| r),
                    )
                },
            ),
        )
        .route(
            "/api/cancel",
            post(|State(s): State<App>, Json(p): Json<Cancel>| async move {
                result(s.chat.cancel(&p.peer, &p.id))
            }),
        )
        .route(
            "/api/cloud/join",
            post(|State(s): State<App>, Json(p): Json<Join>| async move {
                result(
                    tokio::spawn(async move { s.chat.join(p.invite).await })
                        .await
                        .context("加入中断")
                        .and_then(|r| r),
                )
            }),
        )
        .route(
            "/api/cloud/leave",
            post(|State(s): State<App>, Json(_): Json<Value>| async move {
                result(
                    tokio::spawn(async move { s.chat.leave().await })
                        .await
                        .context("退出中断")
                        .and_then(|r| r),
                )
            }),
        )
        .route(
            "/api/cloud/poll",
            post(|State(s): State<App>, Json(_): Json<Value>| async move {
                result(
                    tokio::spawn(async move { s.chat.poll().await })
                        .await
                        .context("收信中断")
                        .and_then(|r| r),
                )
            }),
        )
        .route(
            "/api/clear",
            post(|State(s): State<App>, Json(p): Json<Clear>| async move {
                if let Some(group) = p.group {
                    if p.peer.is_some() {
                        return StatusCode::BAD_REQUEST.into_response();
                    }
                    result(s.chat.clear_group(&group))
                } else {
                    result(s.chat.clear_for(p.peer.as_deref()))
                }
            }),
        )
        .route(
            "/api/stop",
            post(
                |State(s): State<App>, h: axum::http::HeaderMap| async move {
                    if h.get("x-stop-key").and_then(|v| v.to_str().ok())
                        == Some(s.stop_key.as_str())
                    {
                        s.quit.notify_one();
                        StatusCode::OK
                    } else {
                        StatusCode::FORBIDDEN
                    }
                },
            ),
        )
        .layer(DefaultBodyLimit::max(16384))
        .layer(middleware::from_fn_with_state(st.clone(), protect))
        .with_state(st)
}
async fn serve() -> Result<()> {
    let listener = tokio::net::TcpListener::bind(HOST)
        .await
        .context("本机端口 17643 无法使用")?;
    let dir = home()?;
    let chat = Chat::open(dir.clone())?;
    let stop_key = uuid::Uuid::new_v4().to_string();
    let path = dir.join("control");
    if path.exists() {
        fs::remove_file(&path)?;
    }
    chat::private_file(&path, stop_key.as_bytes())?;
    let quit = Arc::new(Notify::new());
    let last = Arc::new(Mutex::new(Instant::now()));
    let app = routes(App {
        chat: chat.clone(),
        quit: quit.clone(),
        last: last.clone(),
        stop_key,
    });
    let worker = tokio::spawn(chat.network());
    axum::serve(listener,app).with_graceful_shutdown(async move{
   loop{
    tokio::select!{
     _=quit.notified()=>break,
     _=tokio::signal::ctrl_c()=>break,
     _=tokio::time::sleep(Duration::from_secs(30))=>if last.lock().unwrap().elapsed()>Duration::from_secs(1800){break}
    }
   }
 }).await?;
    worker.abort();
    Ok(())
}
fn local(method: &str, path: &str, extra: &str) -> Result<String> {
    let mut s =
        TcpStream::connect_timeout(&HOST.parse::<SocketAddr>()?, Duration::from_millis(400))?;
    s.set_read_timeout(Some(Duration::from_secs(1)))?;
    write!(s,"{method} {path} HTTP/1.1\r\nHost: {HOST}\r\nConnection: close\r\n{extra}Content-Length: 0\r\n\r\n")?;
    let mut reply = String::new();
    s.take(4096).read_to_string(&mut reply)?;
    ensure!(reply.starts_with("HTTP/1.1 200 "), "服务未就绪");
    Ok(reply
        .split_once("\r\n\r\n")
        .context("服务未就绪")?
        .1
        .to_owned())
}
fn healthy() -> bool {
    local("GET", "/health", "").is_ok_and(|s| s == HEALTH)
}
fn start() -> Result<()> {
    if healthy() {
        return Ok(());
    }
    let mut cmd = Command::new(env::current_exe()?);
    cmd.arg("serve")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn()?;
    for step in 0..60 {
        std::thread::sleep(Duration::from_millis(90));
        if healthy() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(());
        }
        if step > 5 && child.try_wait()?.is_some() {
            break;
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    bail!("启动失败，请检查本机 17643 端口和用户目录权限")
}
fn main() -> Result<()> {
    match env::args().nth(1).as_deref() {
        Some("serve") => tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?
            .block_on(serve())?,
        Some("start") => {
            start()?;
            println!("{URL}")
        }
        Some("stop") => {
            if healthy() {
                let key = fs::read_to_string(home()?.join("control"))?;
                let token = uuid::Uuid::parse_str(&key)?;
                local(
                    "POST",
                    "/api/stop",
                    &format!("X-DChat: 1\r\nOrigin: {ORIGIN}\r\nX-Stop-Key: {token}\r\n"),
                )?;
            }
            println!("已停止本机 DeepChat")
        }
        Some("mcp") => mcp::run()?,
        _ => println!(
            "DeepChat {}  |  start / stop / mcp / serve",
            env!("CARGO_PKG_VERSION")
        ),
    }
    Ok(())
}
