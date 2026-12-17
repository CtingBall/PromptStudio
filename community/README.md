# 匿名提示词社区（可选，自托管）

客户端只在打开社区且已配置地址时读取列表。发布时先预览并勾选确认，由 Worker 以专用 GitHub App 机器人身份新建公开 GitHub Issue。不使用访客的 Gist 或 AI 密钥。昵称每次打开随机生成，可自行改写，不是认证身份。

## 维护者部署步骤

1. 建立**独立的公开仓库**，启用 Issues，关闭 Actions，不接入基于 Issue 内容自动运行的机器人。先创建 `prompt-studio`、`SAFE`、`SFW`、`NSFW` 四个标签。不要使用源码仓库或私有仓库。
2. 在仓库所属账号的 Developer settings → GitHub Apps 创建专用私有 App。关闭 Webhook，不需要用户授权或客户端密钥。仅授予 **Issues: Read and write** 及默认 **Metadata: Read-only**，安装时选 **Only select repositories**，只选上述仓库。
3. 在 `wrangler.toml` 的 `[vars]` 中填四个字符串：`REPO` 为大小写与 GitHub 一致的 `owner/repo`，`BOT` 为 App 主页 `/apps/` 后的 slug 加 `[bot]`（如 `my-gallery[bot]`），`APP_ID` 为 App 设置页的数字 App ID（不是 Client ID），`INSTALLATION_ID` 为安装配置页 `/installations/` 后的数字。必要时换用账号内未占用的两个 rate limit namespace ID。
4. 在 App 设置页生成私钥。Worker 的唯一认证 secret 是 `APP_PRIVATE_KEY`，须为未加密的 PKCS#8 PEM（以 `-----BEGIN PRIVATE KEY-----` 开头，保留真实换行）。在项目外妥善保存私钥；若下载的是 `RSA PRIVATE KEY`，可在可信的本地终端通过管道转换并上传，避免打印或另存未加密副本。保留与主项目的目录结构，在 `community` 目录执行（示例为 Bash，替换私钥路径）：

   ```sh
   npx wrangler@4 login
   openssl pkcs8 -topk8 -nocrypt -in /secure/path/app.pem | npx wrangler@4 secret put APP_PRIVATE_KEY
   npx wrangler@4 deploy
   ```

5. 将 HTTPS 根地址（不带 `/posts`）填入应用的「匿名社区 → 设置服务地址」，或构建前设 `VITE_COMMUNITY_URL`。手动保存的地址优先。首次连接检查空列表；用无敏感内容的测试帖核对署名、分级和标签。搜索有索引延迟。未部署时仍可预览；不要将私密内容发送至陌生服务。

Worker 使用 WebCrypto RS256 签短期 JWT，换取仅目标仓库、仅 Issues 写入及默认元数据读取权限的安装令牌。仅在当前运行实例内复用，过期前一分钟刷新；401 后丢弃，不自动重发投稿。不要把私钥或令牌放进源码、Vite 环境变量、命令行参数、客户端或日志。迁移旧服务时撤销旧个人令牌并移除旧 secret；旧账号发布的帖子不会出现在新机器人列表中。若发布返回 502，先核对仓库内是否已创建 Issue 以及 `BOT` 配置，避免重复发布。

## 接口、隐私与管理

- `GET /posts?category=SAFE&page=1&q=...` 返回 `{items,more}`。默认仅全年龄，另可单选 `SFW`（16+）或 `NSFW`（18+）；每页 10 条，最多 100 页。空关键词按创建时间倒序，非空使用 GitHub Issues 标题与正文短语搜索（最多 64 字）。仅接收指定仓库、账号、标签、分级匹配且未关闭的 Issue。满页时普通列表可能多出一页空结果。
- `POST /posts` 接收 `application/json`，最多 48000 字节。例：`{"nickname":"匿名画师","name":"花园","category":"SAFE","tags":[{"en":"garden","weight":1}],"negative":""}`。可选分段名 `tags[].section`。返回 `{number}`。只保留上述白名单字段；这些自由文本内的隐私仍须自行检查。分级由发布者声明，并非内容检测或年龄验证。
- 匿名仅指对其他访客不展示真实账号。Cloudflare 能看到请求 IP，GitHub 能看到搜索词、公开内容和代发账号；Worker 不把访客 IP 写入 Issue。不要记录请求正文或打开含敏感查询的日志。公开内容可能已被缓存、复制或留在编辑历史中。
- 接口跨域公开，按 Cloudflare 边缘节点和访客 IP 分别限读 20 次/分钟、写 2 次/分钟，超限返回 429。不是全局强一致配额，也不能阻止分布式滥用；上线前核对平台条款、GitHub 共享 API 配额和 Cloudflare 计费，按流量配置 WAF 与告警。管理员应提供举报渠道，及时关闭违规 Issue 使其退出列表，必要时从 GitHub 删除；紧急情况禁用 Worker、暂停 App 安装并轮换私钥。

## 离线验证

在项目根目录运行（使用项目支持的 Node 版本），所有网络请求均为 mock，不需令牌、Wrangler 或真实仓库：

```sh
node --import ./tests/resolve-ts.mjs --test --experimental-test-isolation=none tests/community.test.ts
```
