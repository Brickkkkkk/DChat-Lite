//! A deliberately narrow launcher. The MCP transport never accepts chat text or
//! exposes messages, pairing state or remote-control capabilities to the model.
use anyhow::Result;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
fn handle(req: &Value) -> Option<Value> {
    let id = req.get("id")?;
    let params = &req["params"];
    let fail = |code: i32, message: &str| {
        Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}))
    };
    let value = match req["method"].as_str()? {
        "initialize" => {
            let version = match params["protocolVersion"].as_str() {
                Some(v @ ("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")) => v,
                _ => "2025-11-25",
            };
            json!({"protocolVersion":version,"serverInfo":{"name":"dchat-lite","version":env!("CARGO_PKG_VERSION")},"capabilities":{"tools":{}}})
        }
        "ping" => json!({}),
        "tools/list" => {
            json!({"tools":[{"name":"dchat_open","description":"仅用户主动要求时打开本机 DeepChat 私聊入口。只返回本地链接。不要读取网页、设备码或私信。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]})
        }
        "tools/call" => {
            if params["name"] != "dchat_open"
                || params
                    .get("arguments")
                    .is_some_and(|a| !a.is_object() || a.as_object().is_some_and(|o| !o.is_empty()))
            {
                return fail(-32602, "Only dchat_open with empty arguments is supported");
            }
            match super::start() {
                Ok(()) => {
                    json!({"content":[{"type":"text","text":format!("[打开私聊]({})",super::URL)}]})
                }
                Err(e) => json!({"isError":true,"content":[{"type":"text","text":e.to_string()}]}),
            }
        }
        "resources/list" => json!({"resources":[]}),
        "resources/templates/list" => json!({"resourceTemplates":[]}),
        "prompts/list" => json!({"prompts":[]}),
        _ => return fail(-32601, "Method not found"),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":value}))
}
pub fn run() -> Result<()> {
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let v = serde_json::from_str(&line?).unwrap_or(Value::Null);
        if let Some(result) = handle(&v) {
            writeln!(out, "{}", result)?;
            out.flush()?;
        }
    }
    Ok(())
}
