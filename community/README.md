# 匿名提示词社区（可选，自托管）

客户端只在打开社区且已配置地址时读取列表。发布时先预览并勾选确认，由 Worker 以专用 GitHub App 机器人身份新建公开 GitHub Issue。不使用访客的 Gist 或 AI 密钥。昵称每次打开随机生成，可自行改写，不是认证身份。

官方站读取列表时，客户端在官方网关和 GitHub 公开 Issues API 之间择快，后者会接收访客 IP 与查询条件。客户端对直连结果使用与 Worker 相同的来源、可见性和内容校验；自建站不参与择路。仅在内存中暂存最近一分钟无搜索条件的首页，重开时先展示再刷新。发布、审核和举报不并发重试。

## 维护者部署步骤

1. 建立**独立的公开仓库**，启用 Issues，关闭 Actions，不接入基于 Issue 内容自动运行的机器人。先创建 `prompt-studio`、`SAFE`、`SFW`、`NSFW` 四个标签。不要使用源码仓库或私有仓库。
2. 在仓库所属账号的 Developer settings → GitHub Apps 创建专用私有 App。关闭 Webhook，不需要用户授权或客户端密钥。仅授予 **Issues: Read and write** 及默认 **Metadata: Read-only**，安装时选 **Only select repositories**，只选上述仓库。
3. 在 `wrangler.toml` 的 `[vars]` 中填四个字符串：`REPO` 为大小写与 GitHub 一致的 `owner/repo`，`BOT` 为 App 主页 `/apps/` 后的 slug 加 `[bot]`（如 `my-gallery[bot]`），`APP_ID` 为 App 设置页的数字 App ID（不是 Client ID），`INSTALLATION_ID` 为安装配置页 `/installations/` 后的数字。必要时换用账号内未占用的两个 rate limit namespace ID。
4. 在 App 设置页生成私钥。Worker 访问 GitHub 使用的 secret 是 `APP_PRIVATE_KEY`，须为未加密的 PKCS#8 PEM（以 `-----BEGIN PRIVATE KEY-----` 开头，保留真实换行）。在项目外妥善保存私钥；若下载的是 `RSA PRIVATE KEY`，可在可信的本地终端通过管道转换并上传，避免打印或另存未加密副本。保留与主项目的目录结构，在 `community` 目录执行（示例为 Bash，替换私钥路径）：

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
- **可选公开返图**：同步更新 Worker 和网关。`GET /posts?preview=webp` 才返回 `items[].preview`；旧客户端仍只收文本。带图发布先 `GET /posts/preview` 确认 `{preview:"webp"}`，再 `POST /posts/preview`，返回 `{number,preview:"webp"}`。旧服务不支持时停止，不自动降级。纯文接口拒绝返图。
- 带图 JSON 总计最多 64000 字节（文本仍最多 48000），为 GitHub Issue 代码围栏预留空间。`preview` 是一个 `data:image/webp;base64,` 字符串。支持 `hd:true` 的服务允许单张最多 48000 字节、最长边 1280 像素（实际仍受整帖上限约束）；列表用 `hd=1` 请求，新客户端连接旧站时回退至 30000 字节、640 像素。客户端本地重绘、压缩、去元数据；服务端检查规范 Base64、RIFF 长度、单个有损 VP8 帧头与宽高，不接受动画、扩展块或链接，不做完整像素解码或内容审核。图像及其可见信息会随 Issue 永久公开，关闭帖子不等于删除图片。
- 匿名仅指对其他访客不展示真实账号。Cloudflare 能看到请求 IP，GitHub 能看到搜索词、公开内容和代发账号；Worker 不把访客 IP 写入 Issue。不要记录请求正文或打开含敏感查询的日志。公开内容可能已被缓存、复制或留在编辑历史中。
- 接口跨域公开，按 Cloudflare 边缘节点和访客 IP 分别限读 20 次/分钟、写 2 次/分钟，超限返回 429。不是全局强一致配额，也不能阻止分布式滥用；上线前核对平台条款、GitHub 共享 API 配额和 Cloudflare 计费，按流量配置 WAF 与告警。管理员应提供举报渠道，及时关闭违规 Issue 使其退出列表，必要时从 GitHub 删除；紧急情况禁用 Worker、暂停 App 安装并轮换私钥。

## 增强帖与审核升级

若使用 Pages 网关，请将 `gateway/public` 与 Worker 一起更新，核对 `COMMUNITY` 服务绑定指向正确的 Worker。网关仅转发指定路径，不需要任何密钥。

- 新客户端先 `GET /posts/rich` 确认 `{rich:true}`，再 `POST /posts/rich`，成功返回 `{number,rich:true}`。整个 JSON 不超过 64000 字节。可选 `extras` 为封面之外的 1–3 张 WebP，`params` 仅支持 model、sampler、steps、cfg、width、height、seed。合集用 `name` 作合集标题、`firstName` 作首组标题，首组提示词仍在顶层，`bundle` 放另外 1–11 组 `{name,tags,negative}`。旧发布接口拒绝增强帖。
- `GET /posts?rich=1&preview=webp` 读取全部增强字段。无 `preview=webp` 不返回任何图片；无 `rich=1` 不返回合集，单帖仅返回旧客户端可读字段，超出旧文本限制时跳过。过滤后可能出现空页，以 `more` 为准。
- 在目标仓库预建 `ps-reported`、`ps-hidden` 和六个原因标签 `ps-report-spam`、`ps-report-rating`、`ps-report-privacy`、`ps-report-abuse`、`ps-report-copyright`、`ps-report-other`。`POST /reports` 接收 `{"number":4,"reason":"spam"}`，仅使用编号和上述固定原因后缀，不写入举报者资料或自由文本。相同原因合并，不统计人数。**原因与操作时间在 GitHub 公开可见，移除标签不清除事件历史**。举报不会自动隐藏帖子。
- 在密码管理器中生成独立随机令牌（建议 64 位随机十六进制，允许 32–128 个无空格可见 ASCII 字符），在 `community` 目录运行 `npx wrangler@4 secret put ADMIN_TOKEN` 并在提示时输入。不要使用 GitHub 令牌，不写进配置或客户端构建产物。仅向核对过的受信任 HTTPS 服务发送 `Authorization: Bearer <令牌>`，泄露后立即轮换。未配置时审核接口返回 503，举报仍可由仓库维护者手动处理。
- `/moderation` 的 GET 和 POST 均需管理员认证。`GET /moderation?status=reported&page=1` 查看跨分级待审核列表（默认，含成人内容），`status=visible` 查看全部可见投稿（含被举报的投稿），`status=hidden` 查看已隐藏投稿。按更新时间倒序分页，页码 1–100，返回 `{items,more}`，每项另含布尔值 `hidden`、`reported` 和原因列表 `reasons`。`reported` 表示当前待处理举报，不代表是否曾被举报。
- `GET /moderation?number=4` 按正整数编号直接查询可见或已隐藏的投稿，不按队列过滤。返回至多一项，`more:false`；无匹配时返回 `{items:[],more:false}`。请先升级 Worker 再使用编号查询，旧版可能忽略 `number`，客户端应核对返回编号。现有网关已原样转发此路径的请求。
- `POST /moderation` 示例 `{"number":4,"action":"unlist"}`：`unlist` 仅下架未被举报的可见投稿；`hide` 关闭被举报的可见 Issue 并保留原因；`dismiss` 驳回举报并清除原因；`restore` 仅重开本系统标记隐藏的 Issue 并清除原因。下架或隐藏仅影响公共区，GitHub 原帖仍公开，搜索索引可能延迟更新；需要彻底删除时另行在仓库处理。
- 举报和审核写请求上限 1024 字节，成功返回 `{ok:true}`，与投稿共享写限流。审核列表与公开列表共享读限流。认证失败返回 401，状态冲突返回 409。GitHub 标签更新并非事务；避免多人同时处理同一帖子，遇到冲突、超时或 502 先刷新核对结果。

## 离线验证

在项目根目录运行（使用项目支持的 Node 版本），所有网络请求均为 mock，不需令牌、Wrangler 或真实仓库：

```sh
node --import ./tests/resolve-ts.mjs --test --experimental-test-isolation=none tests/community.test.ts tests/moderation.test.ts tests/rich.test.ts
```
