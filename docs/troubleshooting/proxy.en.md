# Proxy and Network Troubleshooting

DeepSeek requests leave the extension through the Extension Host global `fetch()`. VS Code patches that `fetch` with `@vscode/proxy-agent`, so every request follows VS Code's proxy configuration:

- `http.proxy` when set.
- The operating system proxy when `http.proxy` is empty (Windows `ProxyEnable` / `ProxyServer`).
- `http.noProxy` entries always bypass the proxy.

Requests are never sent to the DeepSeek API directly when a proxy is configured, which is why a stopped or misconfigured proxy shows up as a DeepSeek connection error.

## Symptom

Copilot Chat reports a generic failure such as `Could not connect to local model provider at http://127.0.0.1:<port>/v/deepseek` while the extension output channel (`DeepSeek: Show Logs`) reports the real cause:

```text
DeepSeek request failed: kind=network code=ECONNREFUSED
message="fetch failed"
cause={"message":"connect ECONNREFUSED 127.0.0.1:9674","address":"127.0.0.1","port":9674}
```

Set `deepseek-copilot.debugMode` to `metadata` to record these lines.

A loopback target (`127.0.0.1`, `localhost`, `::1`) means the request never left the machine: a proxy client or a local gateway on your custom `baseUrl` is not listening.

## Check the active system proxy

Windows PowerShell:

```powershell
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' |
  Select-Object ProxyEnable, ProxyServer, ProxyOverride
```

When `ProxyEnable` is `1`, the request will use `ProxyServer`. Closing a proxy client without turning off its system proxy leaves this value behind, and every later request fails until the proxy is started again or the system proxy is disabled.

## Exempt the API host

Add the API host to `http.noProxy` to bypass the proxy only for DeepSeek:

```json
{
  "http.noProxy": ["api.deepseek.com"]
}
```

Loopback entries such as `127.0.0.1`, `localhost`, and `::1` are useful when `deepseek-copilot.baseUrl` points at a local gateway.

`http.noProxy` is the Node-side bypass list used by the Extension Host. The Windows `ProxyOverride` value belongs to WinINET/Chromium and does not affect these requests, so adding `127.*` there has no effect.

## Verify connectivity outside the extension

```powershell
# Direct connection: 401 means the request reached DeepSeek.
curl.exe -s -o NUL -w "%{http_code}`n" --noproxy "*" -X POST -H "Content-Type: application/json" --data "{}" https://api.deepseek.com/chat/completions

# Through the configured proxy.
curl.exe -s -o NUL -w "%{http_code}`n" -x http://127.0.0.1:9674 -X POST -H "Content-Type: application/json" --data "{}" https://api.deepseek.com/chat/completions
```

A `000` result means the connection was not established; compare the two commands to tell a dead proxy apart from a blocked network.