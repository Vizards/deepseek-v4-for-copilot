# 代理与网络排障

DeepSeek 请求通过扩展宿主的全局 `fetch()` 发出。VS Code 会用 `@vscode/proxy-agent` 对该 `fetch` 打补丁，因此每个请求都会遵循 VS Code 的代理配置：

- 配置了 `http.proxy` 时使用该代理。
- `http.proxy` 为空时使用操作系统系统代理（Windows 的 `ProxyEnable` / `ProxyServer`）。
- `http.noProxy` 中的条目始终绕过代理。

配置了代理时，请求不会直连 DeepSeek API；因此代理停止运行或配置错误时，表现出来的就是 DeepSeek 连接失败。

## 现象

Copilot Chat 只给出通用失败提示，例如 `Could not connect to local model provider at http://127.0.0.1:<port>/v/deepseek`，而扩展输出面板（命令面板 `DeepSeek: Show Logs`）里才有真实原因：

```text
DeepSeek request failed: kind=network code=ECONNREFUSED
message="fetch failed"
cause={"message":"connect ECONNREFUSED 127.0.0.1:9674","address":"127.0.0.1","port":9674}
```

将 `deepseek-copilot.debugMode` 设为 `metadata` 才会记录这些行。

目标为回环地址（`127.0.0.1`、`localhost`、`::1`）说明请求没有离开本机：要么代理客户端没在监听，要么自定义 `baseUrl` 指向的本地服务没启动。

## 检查当前系统代理

Windows PowerShell：

```powershell
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' |
  Select-Object ProxyEnable, ProxyServer, ProxyOverride
```

`ProxyEnable` 为 `1` 时，请求会走 `ProxyServer`。如果直接退出代理客户端而没有关闭它的系统代理，这个值会残留，之后每次请求都会失败，直到代理重新启动或系统代理被关闭。

## 放行 API 域名

把 API 主机加入 `http.noProxy`，只让 DeepSeek 请求绕过代理：

```json
{
  "http.noProxy": ["api.deepseek.com"]
}
```

当 `deepseek-copilot.baseUrl` 指向本地网关时，`127.0.0.1`、`localhost`、`::1` 这类回环条目同样有用。

`http.noProxy` 是扩展宿主使用的 Node 侧放行名单；Windows 的 `ProxyOverride` 属于 WinINET/Chromium，对这些请求无效，因此在其中加入 `127.*` 没有作用。

## 在扩展之外验证连通性

```powershell
# 直连：返回 401 说明请求已到达 DeepSeek。
curl.exe -s -o NUL -w "%{http_code}`n" --noproxy "*" -X POST -H "Content-Type: application/json" --data "{}" https://api.deepseek.com/chat/completions

# 走已配置的代理。
curl.exe -s -o NUL -w "%{http_code}`n" -x http://127.0.0.1:9674 -X POST -H "Content-Type: application/json" --data "{}" https://api.deepseek.com/chat/completions
```

返回 `000` 表示连接未建立；对比两条命令即可区分「代理已死」和「网络被阻断」。