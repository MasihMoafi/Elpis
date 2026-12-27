//! Per-chat Linux stdio transport. The desktop continues to own all state,
//! validate capabilities, authorize actions and implement the tools.
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::mpsc;
use std::time::Duration;

const LIMIT: u64 = 12 * 1024 * 1024;
const REQUEST_LIMIT: usize = 64 * 1024;

fn forward(params: &Value) -> Result<Value, Box<dyn std::error::Error>> {
    let thread = params["_meta"]["threadId"]
        .as_str()
        .map(String::from)
        .or_else(|| env::var("ELPIS_THREAD_ID").ok())
        .filter(|id| !id.is_empty())
        .ok_or("The browser requires host-owned session metadata.")?;
    // Re-read after each window restart. Never retry a write on disconnect.
    let socket = if let Some(file) = env::var_os("ELPIS_BROWSER_CONNECTION") {
        let connection: Value = serde_json::from_slice(&fs::read(file)?)?;
        connection["socketPath"].as_str().ok_or("Missing desktop socket")?.to_owned()
    } else {
        env::var("ELPIS_BROWSER_SOCKET")?
    };
    let mut stream = UnixStream::connect(socket)?;
    let timeout = Some(Duration::from_secs(34));
    stream.set_read_timeout(timeout)?;
    stream.set_write_timeout(timeout)?;
    let request = json!({
        "name": params["name"],
        "arguments": params.get("arguments").unwrap_or(&json!({})),
        "capability": env::var("ELPIS_BROWSER_CAPABILITY")?,
        "sessionId": thread,
    });
    let mut frame = serde_json::to_vec(&request)?;
    frame.push(b'\n');
    stream.write_all(&frame)?;
    let mut bytes = Vec::new();
    BufReader::new(stream).take(LIMIT + 1).read_until(b'\n', &mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err("Browser result is too large.".into());
    }
    if bytes.last() != Some(&b'\n') {
        return Err("The desktop browser disconnected.".into());
    }
    let mut reply: Value = serde_json::from_slice(&bytes)?;
    if let Some(error) = reply["error"].as_str() {
        return Err(error.to_owned().into());
    }
    Ok(reply["result"].take())
}

fn send(value: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}

fn failure(id: &Value, code: i32, message: &str) {
    send(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}));
}

fn main() -> io::Result<()> {
    let script = env::args().nth(1).unwrap_or_default();
    let (kind, server) = if script.ends_with("/bridge/browser-mcp.mts") {
        ("browser", "elpis-browser")
    } else if script.ends_with("/bridge/schedule-mcp.mts") {
        ("schedule", "elpis-automations")
    } else {
        return Err(io::Error::other("Unknown desktop tool server"));
    };
    let mut catalog: Value = serde_json::from_str(include_str!(env!("ELPIS_TOOL_CATALOG")))?;
    let tools = catalog[kind].as_array_mut().expect("built desktop catalog");
    if let ("schedule", Ok(help)) = (kind, env::var("ELPIS_SCHEDULE_RULE_HELP")) {
        for tool in tools.iter_mut() {
            if let Some(rule) = tool.pointer_mut("/inputSchema/properties/rule") {
                rule["description"] = Value::String(help.clone());
            }
        }
    }
    // Calls may overlap (a browser interaction can wait on another request).
    let (slots, available) = mpsc::sync_channel(16);
    for _ in 0..16 {
        slots.send(()).unwrap();
    }
    let mut input = io::stdin().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        let frame_limit = REQUEST_LIMIT + 2; // Allow a trailing CRLF.
        if input.by_ref().take(frame_limit as u64).read_until(b'\n', &mut line)? == 0 {
            // A client can close stdin while still waiting for its last replies.
            drop(slots);
            for _ in available {}
            return Ok(());
        }
        if line.len() == frame_limit && !line.ends_with(b"\n") {
            input.skip_until(b'\n')?;
        } else {
            if line.last() == Some(&b'\n') {
                line.pop();
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
        }
        if line.len() > REQUEST_LIMIT {
            failure(&Value::Null, -32700, "Invalid JSON request");
            continue;
        }
        let Ok(request) = serde_json::from_slice::<Value>(&line) else {
            failure(&Value::Null, -32700, "Invalid JSON request");
            continue;
        };
        let Some(method) = request["method"].as_str() else {
            failure(&Value::Null, -32600, "Invalid MCP request");
            continue;
        };
        let Some(id) = request.get("id") else { continue };
        let params = &request["params"];
        let result = match method {
            "initialize" => json!({
                "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2024-11-05"),
                "capabilities":{"tools":{}}, "serverInfo":{"name":server,"version":"1.0.0"}
            }),
            "ping" => json!({}),
            "tools/list" => json!({"tools":tools}),
            "tools/call" if tools.iter().any(|tool| tool["name"] == params["name"]) => {
                available.recv().unwrap();
                let release = slots.clone();
                std::thread::spawn(move || {
                    let result = match forward(&request["params"]) {
                        Ok(value) if kind == "browser" && value["content"].is_array() => value,
                        Ok(value) => json!({"content":[{"type":"text","text":value.to_string()}]}),
                        Err(error) => json!({"isError":true,"content":[{"type":"text","text":error.to_string()}]}),
                    };
                    send(json!({"jsonrpc":"2.0","id":request["id"],"result":result}));
                    let _ = release.send(());
                });
                continue;
            }
            "tools/call" => json!({"isError":true,"content":[{"type":"text","text":"Unknown desktop tool."}]}),
            _ => {
                failure(id, -32601, "Unknown MCP method");
                continue;
            }
        };
        send(json!({"jsonrpc":"2.0","id":id,"result":result}));
    }
}
