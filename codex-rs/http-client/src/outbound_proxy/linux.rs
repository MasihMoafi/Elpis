//! GNOME system proxy discovery for Linux.
//!
//! Linux has no platform-wide proxy API. GNOME is the common desktop source on
//! systems which expose one; unsupported or absent settings deliberately fall
//! through to explicit proxy environment variables and then direct routing.

use super::RequestOrigin;
use super::SystemProxyDecision;
use std::net::IpAddr;
use std::net::Ipv6Addr;
use std::process::Command;

pub(super) fn resolve(_request_url: &str, origin: &RequestOrigin) -> SystemProxyDecision {
    resolve_with(origin, gsettings)
}

fn resolve_with(
    origin: &RequestOrigin,
    gsettings: impl Fn(&[&str]) -> Option<String>,
) -> SystemProxyDecision {
    let unavailable = || SystemProxyDecision::Unavailable {
        failure: super::RouteFailureClass::ProxyResolutionUnavailable,
    };
    let Some(mode) = gsettings(&["get", "org.gnome.system.proxy", "mode"])
        .and_then(|value| parse_gvariant_string(&value))
    else {
        return unavailable();
    };
    match mode.as_str() {
        "none" => return SystemProxyDecision::Direct,
        "manual" => {}
        _ => return unavailable(),
    }
    let ignores = gsettings(&["get", "org.gnome.system.proxy", "ignore-hosts"])
        .map(|value| parse_gvariant_string_list(&value))
        .unwrap_or_default();
    if ignores
        .iter()
        .any(|entry| ignored_host(&origin.host, entry))
    {
        return SystemProxyDecision::Direct;
    }
    let same = gsettings(&["get", "org.gnome.system.proxy", "use-same-proxy"])
        .is_some_and(|value| value.trim() == "true");
    let service = if same {
        "http"
    } else {
        match origin.scheme.as_str() {
            "http" | "ws" => "http",
            "https" | "wss" => "https",
            _ => "socks",
        }
    };
    for service in [service, "socks"] {
        let host_key = format!("org.gnome.system.proxy.{service}");
        let Some(host) =
            gsettings(&["get", &host_key, "host"]).and_then(|value| parse_gvariant_string(&value))
        else {
            continue;
        };
        if host.is_empty() {
            continue;
        }
        let port = gsettings(&["get", &host_key, "port"])
            .and_then(|value| value.trim().parse::<u16>().ok())
            .unwrap_or(0);
        if port == 0 {
            continue;
        }
        let scheme = if service == "socks" { "socks5" } else { "http" };
        let auth = if service == "http"
            && gsettings(&["get", &host_key, "use-authentication"])
                .is_some_and(|value| value.trim() == "true")
        {
            let user = gsettings(&["get", &host_key, "authentication-user"])
                .and_then(|value| parse_gvariant_string(&value))
                .unwrap_or_default();
            let password = gsettings(&["get", &host_key, "authentication-password"])
                .and_then(|value| parse_gvariant_string(&value))
                .unwrap_or_default();
            if user.is_empty() {
                String::new()
            } else {
                format!("{}:{}@", encode_userinfo(&user), encode_userinfo(&password))
            }
        } else {
            String::new()
        };
        let host = match host.parse::<Ipv6Addr>() {
            Ok(address) => format!("[{address}]"),
            Err(_) => host,
        };
        return SystemProxyDecision::Proxy {
            url: format!("{scheme}://{auth}{host}:{port}"),
        };
    }
    unavailable()
}

fn gsettings(args: &[&str]) -> Option<String> {
    let output = Command::new("gsettings").args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn parse_gvariant_string(value: &str) -> Option<String> {
    let inner = value.strip_prefix('\'')?.strip_suffix('\'')?;
    let mut output = String::new();
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            output.push(chars.next()?);
        } else {
            output.push(ch);
        }
    }
    Some(output)
}

fn parse_gvariant_string_list(value: &str) -> Vec<String> {
    let Some(inner) = value
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
    else {
        return Vec::new();
    };
    inner
        .split(',')
        .filter_map(|part| parse_gvariant_string(part.trim()))
        .collect()
}

fn ignored_host(host: &str, rule: &str) -> bool {
    let rule = rule.trim().to_ascii_lowercase();
    if rule == "*" {
        return true;
    }
    let rule = rule.strip_prefix("*.").unwrap_or(&rule).trim_matches('.');
    if rule.is_empty() {
        return false;
    }
    if host == rule || host.ends_with(&format!(".{rule}")) {
        return true;
    }
    if let Some((network, prefix)) = rule.split_once('/') {
        let Ok(host_ip) = host.parse::<IpAddr>() else {
            return false;
        };
        let Ok(network_ip) = network.parse::<IpAddr>() else {
            return false;
        };
        let Ok(prefix) = prefix.parse::<u8>() else {
            return false;
        };
        return match (host_ip, network_ip) {
            (IpAddr::V4(host), IpAddr::V4(network)) if prefix <= 32 => {
                prefix == 0 || {
                    let shift = 32 - prefix;
                    (u32::from(host) >> shift) == (u32::from(network) >> shift)
                }
            }
            (IpAddr::V6(host), IpAddr::V6(network)) if prefix <= 128 => {
                prefix == 0 || {
                    let shift = 128 - prefix;
                    (u128::from(host) >> shift) == (u128::from(network) >> shift)
                }
            }
            _ => false,
        };
    }
    false
}

fn encode_userinfo(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(char::from(byte));
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::ignored_host;
    use super::parse_gvariant_string;
    use super::parse_gvariant_string_list;

    #[test]
    fn chat_and_usage_follow_gnome_while_excluded_hosts_stay_direct() {
        for scheme in ["https", "wss"] {
            let origin = super::RequestOrigin {
                scheme: scheme.to_string(),
                host: "chatgpt.com".to_string(),
                port: 443,
            };
            let route = |mode: &str, ignored: &str| {
                super::resolve_with(&origin, |args| {
                    let value = match args {
                        ["get", "org.gnome.system.proxy", "mode"] => mode,
                        ["get", "org.gnome.system.proxy", "ignore-hosts"] => ignored,
                        ["get", "org.gnome.system.proxy", "use-same-proxy"] => "false",
                        ["get", "org.gnome.system.proxy.https", "host"] => "'127.0.0.1'",
                        ["get", "org.gnome.system.proxy.https", "port"] => "3128",
                        _ => return None,
                    };
                    Some(value.to_string())
                })
            };
            assert_eq!(
                route("'manual'", "['localhost']"),
                super::SystemProxyDecision::Proxy {
                    url: "http://127.0.0.1:3128".to_string(),
                }
            );
            assert_eq!(route("'none'", "[]"), super::SystemProxyDecision::Direct);
            assert_eq!(
                route("'manual'", "['chatgpt.com']"),
                super::SystemProxyDecision::Direct
            );
        }
    }

    #[test]
    fn parses_gvariant_strings_and_lists() {
        assert_eq!(
            parse_gvariant_string("'manual'"),
            Some("manual".to_string())
        );
        assert_eq!(
            parse_gvariant_string_list("['localhost', '127.0.0.0/8']"),
            vec!["localhost".to_string(), "127.0.0.0/8".to_string()]
        );
    }

    #[test]
    fn ignores_exact_domains_suffixes_and_cidrs() {
        assert!(ignored_host("localhost", "localhost"));
        assert!(ignored_host("api.example.com", "example.com"));
        assert!(ignored_host("api.example.com", "*.EXAMPLE.com"));
        assert!(ignored_host("localhost", "*"));
        assert!(ignored_host("fd00::7", "fd00::/8"));
        assert!(!ignored_host("notexample.com", "*.example.com"));
        assert!(ignored_host("127.4.5.6", "127.0.0.0/8"));
        assert!(!ignored_host("chatgpt.com", "example.com"));
    }
}
