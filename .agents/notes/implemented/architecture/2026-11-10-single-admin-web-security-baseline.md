# Agent Note: 单管理员认证与 Web 安全基线

Status: implemented

## 问题

控制台只有站长一个人用，但会经 Caddy 反代暴露到公网，里面有 DeepSeek 额度、个人记忆、上传的资料。需要一套足够硬、又不引入用户体系和第三方库的认证与浏览器侧防护：防暴力破解、防 CSRF、防 XSS 与被嵌入，并且在反代后面限流仍然按真实客户端计算。

## 决策

**单管理员，凭据来自环境变量。** 没有用户表。`OPC_ADMIN_USER` 与 `OPC_ADMIN_HASH` 必填，`loadConfig({ requireAuth: true })` 缺失或格式不是 `scrypt$…` 时拒绝启动。哈希由 `npm run hash-password` 生成：scrypt，`N=32768, r=8, p=1`，16 字节随机盐、64 字节输出，密码先做 NFKC 规范化，格式 `scrypt$N$r$p$salt$hash`。`verifyPassword` 只接受范围内的参数（N 为 2 的幂且 ≤ 2^20 等），用 `timingSafeEqual` 比较；用户名用 SHA-256 后定长比较，无论用户名对错都会算一次密码哈希。

**会话 token 只存哈希。** 登录成功生成 32 字节随机 token（base64url）写进 Cookie `opc_sid`（`HttpOnly; SameSite=Strict; Path=/`，`OPC_PUBLIC_ORIGIN` 为 https 时加 `Secure`），库里 `sessions` 表只存它的 SHA-256（`token_hash` 主键）和过期时间，有效期 7 天；新建会话时顺带删除过期行，退出登录删除对应行。数据库泄露也拿不到可用的 Cookie。

**登录限流。** `LoginLimiter` 在内存里按客户端 IP 记录失败时间：15 分钟内失败 10 次后返回 429，登录成功清零。重启服务会清空计数。

**反代后的客户端 IP。** `clientIp(req, trustProxy)`：只有 `OPC_TRUST_PROXY` 为 `1/true/on` **且** TCP 连接来自本机（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`）时才读 `X-Forwarded-For`，并取最右一段（由本机代理追加）；取到的不是合法 IP 时回退到 socket 地址。其他情况一律用 socket 地址。

**写操作同源校验。** `/api/` 下所有非 GET/HEAD 请求（包括登录）必须带 `Origin`（没有时看 `Referer`），并且等于 `OPC_PUBLIC_ORIGIN` 或 `http(s)://<Host>`，否则 403。结合 `SameSite=Strict` 防跨站请求。非 `/api/` 路径只接受 GET/HEAD。

**统一安全响应头。** 每个响应都经过 `securityHeaders()`：CSP `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`，以及 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Cross-Origin-Opener-Policy: same-origin`、`Permissions-Policy` 关闭摄像头/麦克风/定位，https 时加 HSTS。页面不写内联脚本和内联样式；`app.js` 约定外部数据只经 `textContent` 写入 DOM，链接只接受 http(s)。附件下载、原型预览、知识库网页预览在此基础上各自返回更严格的 CSP。

**其他默认值。** 默认只监听 `127.0.0.1:4180`；JSON 请求体默认上限 64KB，登录 4KB；`headersTimeout` 20 秒、`requestTimeout` 180 秒；未登录访问 `/` 跳转 `/login`，API 返回 401。

## 备选方案

**按 TCP 连接地址限流（`9c79cb9` 之前的做法）。** 登录限流原来直接用 `req.socket.remoteAddress`。经本机 Caddy 反代后，所有请求的连接地址都是本机，失败计数无法区分客户端：任何人连续输错都会把所有人（包括站长）一起锁 15 分钟。`9c79cb9` 改为在开启 `OPC_TRUST_PROXY` 时读 `X-Forwarded-For`。

**无条件信任 `X-Forwarded-For`，或取最左一段。** 该头可以由客户端随意填写。`clientIp` 的注释与 `http.test.ts` 明确：非本机来源的连接忽略这个头；本机来源时取最右一段，因为它由本机代理写入、客户端无法伪造，最左一段可以被伪造来绕过限流。

## 影响

收益：没有用户体系和第三方认证库，攻击面集中在 `packages/core/auth.ts` 与 `apps/server/http.ts` 两个小文件；会话表泄露不等于会话被盗；CSP 不放行任何内联脚本，模型输出或抓取内容即使混进页面也难以执行。

代价：
- 只有一个账号，没有多用户和权限分级；改密码要重新生成哈希、改环境变量并重启。
- 限流状态在内存里，重启即清零；多实例部署时互不共享。
- 不带 `Origin` / `Referer` 的非 GET 请求一律被拒，命令行工具调写接口要自己补头。
- `OPC_TRUST_PROXY` 只认本机反代；反代在另一台机器上时，限流会退化为按代理地址计算。
- 严格 CSP 让前端不能用内联脚本/样式，也不能直接加载外部 CDN。

## 来源

- 提交：`962783f`（认证、会话、限流、同源校验、安全头）、`9c79cb9`（`clientIp`、`OPC_TRUST_PROXY`）
- 代码：[packages/core/auth.ts](../../../../packages/core/auth.ts)、[apps/server/http.ts](../../../../apps/server/http.ts)（`securityHeaders`、`clientIp`、`sameOrigin`）、[apps/server/main.ts](../../../../apps/server/main.ts)（`handleApi` 开头、`cookieHeader`）、[packages/core/config.ts](../../../../packages/core/config.ts)、[apps/server/http.test.ts](../../../../apps/server/http.test.ts)、[scripts/hash-password.ts](../../../../scripts/hash-password.ts)
