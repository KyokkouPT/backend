# KyokkouPT · backend

通用、可配置、可自部署的私有 PT 站引擎后端。**独立 Git 仓库**，不属于任何根 workspace。

- 运行时：Node.js 24+（ESM）
- 框架：Fastify 5 + Kysely 0.29
- 数据库：SQLite（better-sqlite3）默认，同时支持 MySQL/MariaDB/PostgreSQL
- 端口：`31001`
- 校验：zod 3

> 当前进度：Phase 5 纵切（2FA + 账号设置 + 密码找回 + Staff 审核/举报/反作弊/审计/申诉 + 站点设置/分区编辑 + SMTP 邮件通知）。健康检查、配置、三库连接、迁移（001–030）、seed、认证/CSRF、site/bootstrap/home/rules/me、目录/上传/下载、审核与通知、announce/scrape、H&R、魔力值/兑换、RSS/downhash、邀请注册、求种悬赏、排行/主页、TOTP 2FA、设置与偏好、举报/反作弊/审计/申诉、站点设置与分区编辑、标准 SMTP 邮件通知已实现；MySQL/PG 实跑与部署验证尚未完成。

## 目录

```text
backend/
├── src/
│   ├── app.ts              # Fastify 组装（插件、错误处理、路由）
│   ├── server.ts           # 启动、自动迁移、优雅退出
│   ├── config.ts           # 环境变量 zod 校验（生产强制 secret）
│   ├── auth/               # scrypt、session、CSRF、权限
│   ├── db/
│   │   ├── db.ts           # Kysely + better-sqlite3 / mysql2 / pg
│   │   ├── types.ts        # Database 类型（迁移 001–007）
│   │   ├── migrate.ts      # 有序迁移执行器
│   │   ├── migrations/     # 001_init · 002_notifications · 003_tracker · 004_economy · 005_community · 006_twofa · 007_moderation
│   │   ├── seed.ts         # 幂等 seed
│   │   └── check.ts        # 库检查
│   ├── lib/                # bencode/.torrent、查询、通知、邮件、H&R、魔力、downhash、TOTP、申诉、problem+json
│   ├── tracker/            # 原始 query 解析、内存 peer 注册表、announce 持久化
│   └── routes/             # health / auth / site / me / torrents / staff / notifications / tracker / economy / invites / requests / top / users / settings / staff-admin / appeals / reports / staff-settings
├── test/                   # vitest（157 条）
├── vendor/contracts/       # 共享 DTO/zod（复制维护）
├── vendor/config/          # 站点设置 schema 与默认值
├── data/                   # 运行时 SQLite（git 忽略）
└── pnpm-workspace.yaml     # 仅 pnpm 设置，不是工作区
```

## 启动

```bash
pnpm install
cp .env.development.example .env   # Windows: Copy-Item .env.development.example .env
pnpm migrate                # 建表（server 启动时也会自动跑一次）
pnpm seed                   # 仅用于尚未安装的开发数据库；已安装实例拒绝执行
pnpm dev                    # http://127.0.0.1:31001
curl http://127.0.0.1:31001/api/v1/health
```

seed 开发账号（密码规则：未设置 `SEED_PASSWORD` 时随机生成，并在 seed 输出中只显示一次；设置时使用该值）。注意：seed 不会覆盖已存在账号的密码，已有账号时随机密码不会生效。

正式安装通过 `/setup` 创建管理员，使用向导中填写的账号和密码，不使用 seed 密码。生产环境禁止 seed。
开发环境恢复管理员使用 `pnpm seed --force-owner <username>`：只创建或恢复指定 owner 账号、补齐偏好并撤销其会话，不生成演示用户、不覆盖站点设置或分区。必须已存在有效 owner 等级；不会静默回退到低等级。密码来自 `SEED_PASSWORD`，未设置时生成并只输出一次随机密码；现有 2FA 不会被清除。

账号修改邮箱始终需要验证新地址，与注册验证模式独立；SMTP 不可用时拒绝申请并保留原地址。验证前保留旧邮箱及会话，验证成功后撤销全部会话和旧密码重置链接。验证令牌绑定用途及申请时的邮箱，账号状态改变后不能借验证链接恢复。重发账号级冷却默认 15 分钟，用户名与邮箱共享冷却；打开验证页不会消费链接，需要显式点击确认。密码修改和找回会取消尚未确认的换邮箱申请。

| 用户名 | 角色 | 说明 |
| --- | --- | --- |
| `lightbringer` | admin | 主测试账号 |
| `root` | admin | 站务/公告作者 |
| `阿雪` | user | 普通用户 |

## 命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | tsx + watch 启动，自动读取 `.env`（存在时） |
| `pnpm build` | `tsc -p tsconfig.build.json` 输出到 `dist/` |
| `pnpm start` | 用 tsx 加载器运行 `dist/server.js`（原因见下） |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test` | vitest（170 条：认证/CSRF、密码找回、bootstrap/home/rules/me、目录筛选、上传审核、下载原始字节、通知、Tracker/compact/H&R、兑换/幂等/冻结、RSS/downhash、邀请注册、求种悬赏、排行/主页、迁移/seed 幂等、2FA/设置、Staff 处置/举报/申诉、站点设置/分区、SMTP 配置与邮件偏好） |
| `pnpm test:docker` | 在 Docker 中启动两个 Mailpit，并运行 typecheck、全量测试和 build；测试环境使用 Docker，主项目运行不依赖 Docker |
| `pnpm migrate` | 执行未应用的迁移 |
| `pnpm seed` | 幂等 seed（**仅限 development/test**；production 与已安装实例会直接拒绝） |
| `pnpm seed --force-owner <用户名>` | 开发环境强制把该用户设为最高权限 owner 并覆盖密码（`SEED_PASSWORD`），同时撤销其全部会话 |
| `pnpm db:check` | 打印驱动、schema 版本与各表行数 |

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | production 下强制校验 secret |
| `HOST` / `PORT` | `127.0.0.1` / `31001` | 只监听本机，生产由 Nginx 反代 |
| `LOG_LEVEL` | `info` | fatal…trace |
| `DATABASE_DRIVER` | `sqlite` | sqlite / mysql / mariadb / postgres；`mysql` 自动探测 MariaDB，`mariadb` 强制指定 |
| `DATABASE_URL` | `file:./data/kyokkou.db` | mysql:// 或 postgres:// |
| `INSTANCE_ID` | 自动生成 | 多实例部署时每个后端实例的唯一标识，用于 cron 租约 |
| `KYOKKOU_BASE_URL` | `http://localhost:31002` | 公开前端地址（announce/download/RSS 链接）；不要用 `BASE_URL` |
| `SESSION_SECRET` | 开发默认值 | 32+ 字节；生产未替换会拒绝启动 |
| `SEED_PASSWORD` | 无（随机生成） | 仅 `pnpm seed` 使用；设置则用该密码，否则随机生成并只打印一次。生产环境禁止 seed，因此生产模板不包含此项 |

## 数据库与迁移

四库测试在 Docker 内运行：`docker compose -f docker-compose.test.yml --profile matrix run --rm backend-db-test`。
MySQL/MariaDB/PostgreSQL 为测试专用容器，无宿主数据库端口；SQLite 在测试 runner 内使用临时内存库。
矩阵覆盖迁移重入、seed、隔离 owner 恢复和邮箱令牌并发消费；不读取开发 `.env` 或现有站点数据库。

- 迁移在 `src/db/migrations/NNN_name.ts`，按 `version` 顺序执行，记录在 `schema_migrations`。
- `DATABASE_DRIVER=mysql` 会在启动/迁移时自动探测服务端是 MySQL 还是 MariaDB；需要强制时用 `mariadb`。`pnpm db:check` 会显示实际识别的方言。
- 当前：001_init 到 028_class_recovery_bands（011 魔力公式/浮点/零魔；012 调度租约与索引；013 DB 化 Tracker peers；014 用户名规则与颗粒化 user_edit 权限；015 管理组默认字段清理；016 魔力值商店/H&R 机会/头衔；017 邀请预注册邮箱；018 邀请预注册用户名；019 邀请码统一大写；020 Tracker 会话流量；021 站内信群发任务；022 考核/任务系统；023 考核自动发现；024 做种积分；025 运营设置权限；026 受限等级恢复规则；027 等级奖励只发一次；028 受限恢复分段）。
- SQLite 只支持单实例；多实例必须 MySQL/MariaDB/PostgreSQL，详见 `../docs/23-performance-multi-instance.md`。
- SQLite / PostgreSQL 的迁移在一个事务里；MySQL/MariaDB 的 DDL 非事务，失败会明确抛错，重试前需人工检查。
- 主键按方言生成：SQLite `integer primary key autoincrement`、MySQL `bigint auto_increment`、PostgreSQL `bigserial`。
- 计数/时间戳是 bigint 列，应用层统一 number（写入 < 2^53）；PostgreSQL 的 int8 在 `db.ts` 里解析为 number。
- 换库：改 `DATABASE_DRIVER`/`DATABASE_URL` 后执行 `pnpm migrate && pnpm seed`。SQLite 是默认路径；MySQL 8.4、MariaDB 11、PostgreSQL 16 已实测 migrate/seed/db:check/API/Tracker/bonus。

## 已实现 API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/health` | 探活 |
| GET | `/api/v1/site` | 站点身份/注册/页脚/主题/模块 |
| GET | `/api/v1/bootstrap` | site/nav/sections/permissions/counts/me |
| GET | `/api/v1/home` | 统计、最新发布、公告、促销 |
| GET | `/api/v1/rules` | 注册/审核/Tracker/H&R/分区规范 |
| GET | `/api/v1/auth/csrf` | 发放/轮换 CSRF（已登录时同步 session） |
| POST | `/api/v1/auth/login` | `{username,password}`，需 CSRF |
| POST | `/api/v1/auth/logout` | 需 session + CSRF |
| GET | `/api/v1/auth/me` | 当前用户/权限/待办 |
| GET | `/api/v1/me` | 用户/统计/H&R/snatches |
| GET | `/api/v1/torrents` | 列表；section/category/promo/uploader/q/sort/since/until/`field.*` + limit/cursor |
| GET | `/api/v1/torrents/:id` | 详情：files/description/info_hash/related |
| POST | `/api/v1/torrents` | multipart 上传（`file/section/category/name/description/promo/tags/meta`，≤5MB） |
| GET | `/t/:id/download` | `.torrent` 下载；替换 announce 并注入当前 passkey，info 原始字节不变 |
| GET | `/api/v1/staff/review` | 待审队列（`staff.review`） |
| GET | `/api/v1/staff/review/reasons` | 驳回模板 |
| POST | `/api/v1/staff/review/:id/:action` | approve / reject / return；写审计并通知发布者 |
| GET | `/api/v1/notifications` | 站内通知 + 未读数 |
| POST | `/api/v1/notifications/:id/read`、`/read-all` | 单条 / 全部已读 |
| GET | `/announce`、`/announce/:passkey` | Tracker announce；原始字节 info_hash/peer_id |
| GET | `/scrape`、`/scrape/:passkey` | scrape；返回 20 字节原始 info_hash |
| GET | `/rss`、`/rss.xml` | passkey RSS；enclosure 使用短期 downhash |
| GET | `/api/v1/me/bonus` | 余额/每小时产出/账本/兑换项/冻结 |
| GET | `/api/v1/me/ledger` | 魔力账本 |
| POST | `/api/v1/me/exchange/:key` | 兑换；支持 `Idempotency-Key` |
| GET | `/api/v1/me/rss` | 个人 RSS 地址 |
| GET/POST | `/api/v1/me/invites` | 邀请码列表 / 生成（30 天、一次性、上限 5） |
| GET | `/api/v1/invites/:code` | 邀请码公开预览 |
| POST | `/api/v1/auth/signup` | 邀请码注册并自动登录 |
| GET/POST | `/api/v1/requests` | 求种列表 / 发布（冻结悬赏） |
| POST | `/api/v1/requests/:id/cancel`、`/fulfill` | 取消退款 / Staff 结算 |
| GET | `/api/v1/top` | 用户与种子榜单 |
| GET | `/api/v1/users/:name` | 公开用户主页（尊重隐私偏好） |
| GET/PUT | `/api/v1/me/settings` | 账号设置；改密码会撤销全部 session |
| GET/PUT | `/api/v1/me/preferences` | 通知/隐私偏好 |
| POST | `/api/v1/me/passkey/rotate` | 轮换 passkey（旧 Tracker/RSS 地址立即失效） |
| POST | `/api/v1/me/2fa/setup`、`/enable`、`/disable`、`/recovery-codes` | TOTP 2FA 生命周期 |
| POST | `/api/v1/reports` | 举报种子/用户 |
| GET | `/api/v1/staff/summary` | 站务概览计数 + schema 版本 |
| GET | `/api/v1/staff/users?q=` | 用户搜索 |
| POST | `/api/v1/staff/users/:id/warn\|suspend\|ban\|restore` | 用户处置（停用/封禁撤销 session） |
| GET/POST | `/api/v1/staff/reports`、`/:id/resolve` | 举报队列与处理 |
| GET/POST | `/api/v1/staff/anomalies`、`/:id/resolve` | 反作弊队列；freeze/ban |
| GET | `/api/v1/staff/audit`、`/staff/audit/export` | 审计列表与 CSV |
| GET/POST | `/api/v1/staff/appeals`、`/:id/resolve` | 申诉队列与处理 |
| GET/POST | `/api/v1/me/appeals`、`/:id/messages`、`/withdraw` | 用户申诉 |
| POST | `/api/v1/appeals/public` | 免登录封禁申诉（校验邮箱+密码） |
| GET/PUT | `/api/v1/staff/settings` | 站点设置（仅 admin，schema 校验后写审计） |
| GET | `/api/v1/staff/sections` | 分区/分类读取 |
| PUT | `/api/v1/staff/sections/:slug`、`/staff/categories/:slug` | 分区/分类编辑（写审计） |

错误统一为 `application/problem+json`（`type/title/status/code/request_id/fields`）。

## 认证与安全

登录安全配置位于 `/staff/login-security`，默认关闭。启用后，`login_security` 控制同 IP/同账号失败上限、滚动时间窗和日志保留期；用户名与邮箱共用账号额度。失败与拦截事件跨进程存库，短事务锁定 IP/账号额度再决定是否创建会话。正确密码不能绕过已触发的窗口限制；被拦截的请求不延长窗口；缺少 2FA 码的首次提示不扣额度，错误 2FA 码计入失败。原有接口限流和图形验证码继续执行。

API：`GET/PUT /api/v1/staff/login-security`、`GET /api/v1/staff/login-events`（limit/before/user_id/ip/outcome）、`GET /api/v1/staff/shared-ips`。历史查询需要 `staff.ip_view`，策略写入需要 `staff.settings` 与 CSRF。历史仅返回必要客户端/IP/结果，未匹配的标识使用带密钥哈希，不保存密码、验证码或完整提交体。重复 IP 只统计成功登录的不同账号，不自动处罚；后台维护按保留天数清理历史和锁记录。

- 密码：`node:crypto` scrypt，存储 `scrypt$1$N$r$p$salt$hash`。
- Session：`kp_session` HttpOnly、SameSite=Lax、生产 Secure；数据库存 token 的 SHA-256。
- CSRF：`kp_csrf` 非 HttpOnly Cookie + `X-CSRF-Token` header；已登录时与 `sessions.csrf_hash` 绑定。
- 登录失败统一返回 `invalid_credentials`，不泄露账号是否存在；用户不存在也跑一次等价 KDF。
- 停用/封禁用户：`status` 非 active 时拒绝登录，并在解析 session 时清除旧会话。
- 全局 rate limit 600/min，登录 20/min；helmet 已启用。

## `.torrent` 与 info 原始字节

### 下载规则确认

`/staff/download-rules` 管理草稿、启用状态和明确发布；`/download-rules` 由账号确认当前版本。未发布时默认不拦截。草稿保存不触发重新确认；发布新版本后，网页下载、`/rss`、`/rss.xml` 和旧 downhash 下载均重新检查账号确认记录，未确认返回 `403 download_rules_confirmation_required` 的 problem+json，并禁止缓存。Tracker announce/scrape 不受此规则影响。

接口：`GET /api/v1/download-rules`、`POST /api/v1/download-rules/accept`（version）；Staff `GET/PUT /api/v1/staff/download-rules`（markdown/revision/可选 enabled），`POST /api/v1/staff/download-rules/publish`（revision）。写接口校验 CSRF；Staff 沿用 `staff.settings` 权限。草稿和发布采用修订号校验，陈旧提交返回 409。确认按账号/版本幂等保存；有发布或确认历史的账号不能直接物理删除。

- 上传时用自研 bencode 解析器取 `info` 字典的原始区间，`info_hash = sha1(info 原始字节)`；数据库同时保存原始 `.torrent`（`torrents.torrent_blob`）。
- 下载时只重写顶层 `announce`（删除 `announce-list`），其余字段沿用原始字节片段，`info` 完全不动，所以 info_hash 不变。
- 下载端点接受 Cookie 或 `?downhash=`（RSS 场景）；两者都注入对应用户 passkey，未通过校验返回 401。
- 上传大小上限 5MB（multipart + handler 双重校验），`info_hash` 重复返回 409。

## Tracker、H&R 与经济

- announce/scrape 从 `request.raw.url` 自行解析，`info_hash`/`peer_id` percent-decode 成 Buffer，永不先做 UTF-8 解码。
- peer 注册表在内存（Map），重启后 peers 丢失是可接受行为；统计计数已持久化。维护任务按 TTL 清理过期 peer。
- 计数只增不减（`max(old, new)`）；`event=completed` 只累计一次；promo 影响站点统计（free 不计下载、2x 上传双倍、50/30 打折）。
- 下载量达到策略阈值创建 H&R 义务；维护任务每 10 分钟结算 `reached` / `unreached`。
- 魔力值在 `/me/bonus` 按 `last_bonus_at` 结算（按需，不依赖后台）；冻结期间产出 0、兑换返回 403。
- 兑换支持库存/限次/幂等键；余额变更写 `bonus_ledger`，兑换写 `redemptions`。
- RSS enclosure 使用 `uid|JWT` 形式的 downhash（HS256，key = sha256(SESSION_SECRET + passkey)），下载无需 Cookie。

> **Tracker 也走前端**：announce/scrape 由前端 `server.mjs` 在 Next 之前用原始 `req.url` 转发（保留 percent-encoding），本地经 `http://127.0.0.1:31002/announce/...` 即可验证；生产只需要一条 Nginx `location /` → 前端 31002（或直连后端 31001）。

## 首次安装与管理员账号

**唯一受支持的正式初始化路径是 `/setup` 安装向导**，由运营者在浏览器里填写站点名与第一个管理员账号：

1. `pnpm migrate`
2. 启动后端与前端
3. 打开 `/setup`，填写站点信息 + 管理员用户名/邮箱/密码
4. 安装完成后自动以该管理员身份登录

正式安装通过 setup 写入 `instance_meta.install_state=ready`；开发演示 seed 也会写入此状态，不能用于正式初始化。

### 为什么生产环境禁止 `pnpm seed`

`pnpm seed` 是**开发演示数据**工具，会：

- 创建 `lightbringer` / `root` 两个演示管理员；
- 写入演示种子、公告、分区；
- 把 `instance_meta` 置为 `ready`。

一旦 seed 先跑过，setup 向导就再也不会出现，正式管理员只能来自 `SEED_PASSWORD`。因此：

- `NODE_ENV=production` 时 `pnpm seed` 直接报错退出；
- 即使 `NODE_ENV` 不是 production，只要实例已安装（`instance_meta=ready` 且已有用户），seed 同样拒绝执行。

生产环境如需在 setup 之外补充管理员，请用 Staff → 用户管理，或 `pnpm admin:create`。

### 开发环境：强制重置最高权限管理员

开发/联调时如果忘记了管理员密码，可以强制把任意用户提升为最高权限 `owner` 并覆盖密码：

```powershell
# SEED_PASSWORD 为空时会随机生成并打印一次
pnpm seed --force-owner lightbringer
# 或显式指定
$env:SEED_PASSWORD="dev-password"; pnpm seed --force-owner=lightbringer
```

该命令会把目标用户设置为：

- `role=admin`
- `class_key=owner`（rank 160，拥有全部权限）
- `status=active`、`email_verified_at` 重置为当前时间
- `password_hash` 覆盖为 `SEED_PASSWORD`
- 撤销该用户全部登录会话

生产环境不受影响：`pnpm seed` 在 `NODE_ENV=production` 下会直接报错退出。

## 注册邮箱验证（可配置）

`registration.verification` 支持三档（NexusPHP 语义）：

| 值 | 行为 |
| --- | --- |
| `automatic` | 注册即生效，直接登录（默认，保持既有行为） |
| `email` | 注册后发送验证邮件，`pending_email` 状态下不能登录；验证通过后转 `active` |
| `admin` | 注册后进入 `pending`，等待管理员审核 |

- 入口：`POST /api/v1/auth/verify-email`、`POST /api/v1/auth/verify-email/resend`。
- token 只存 SHA-256，一次性、可配置有效期（`verification_token_ttl_hours`，1–720 小时）。
- 防枚举：重发接口对不存在账号返回相同 200 响应。
- 所有模式下修改邮箱均先验证新地址；确认前保留旧邮箱和会话，确认后切换并撤销会话。
- 迁移 030 会把存量用户标记为已验证，避免升级后账号被锁死。

## 注册风控

Staff → 站点设置提供 `max_users`、`max_accounts_per_ip`、`pending_ttl_hours`（均默认 0，即不限制），以及邮箱域名允许/禁止名单（默认空）。禁止名单优先；根域精确匹配，`*.example.com` 仅匹配子域；国际域名使用 Punycode。新邮箱变更也遵守域名规则。
开放与邀请注册执行相同限制；事务先锁定注册计数，再检查名额、消费邀请和创建账号。名额失败不消耗邀请。IP 使用带密钥哈希保存，旧账号不补写或追溯封锁。已有账号计入站点总量，待确认期限仅在新注册时设置；过期确认不能激活账号，需管理员处理，不在此步骤删除账号。

## 密码找回（可配置）

- 入口：`POST /api/v1/auth/password/request`、`POST /api/v1/auth/password/reset`。
- 请求接口对存在/不存在账号返回相同 200 响应；token 只存 SHA-256，默认 60 分钟过期、一次性使用。
- 同邮箱冷却、同 IP 小时限额、开关和有效期由 Staff 设置页的 `password_reset` 组控制。
- 改密成功后撤销该用户全部会话，并作废其余未使用 token；2FA 配置和恢复码不受影响。
- 邮件通过现有 SMTP 通道发送；SMTP 未配置时接口返回 `503 mail_unavailable`，不会伪装成已发送。

## SMTP 邮件通知（可选）

- 配置 `SMTP_HOST` + `SMTP_FROM` 即启用；`SMTP_USER`/`SMTP_PASS` 必须成对配置；`SMTP_PORT` 默认 587（`SMTP_SECURE=true` 时 465）。
- 发送器基于 nodemailer（标准 SMTP），连接/握手超时 5s、socket 10s。
- 站内通知始终写库；邮件按用户偏好异步发送：`kind` 映射到 `email_review` / `email_hnr` / `email_invite` / `email_social` / `email_weekly`，未列出的 kind 不发邮件；未配置 SMTP 或偏好关闭直接跳过。
- 发送失败只写 `smtp send failed` warn 日志并返回 false，不阻塞 API；停用/封禁用户不发邮件。
- 开发环境通常不配置 SMTP；`.env.development.example` 有示例配置。
- SMTP 集成测试：`pnpm test:docker`。Compose 启动两个 Mailpit：`smtp-primary` 验证密码找回真实收件，`smtp-reject` 验证正确认证成功与错误认证失败。

## 本地无 `X-Kyou-Secret`

本地开发不配置、不发送、不校验 `X-Kyou-Secret`；生产由前端 Nginx 注入、后端 Nginx 校验，**后端 Node 本身不校验该 header**。直连 Node 能工作是刻意设计。

## vendor 契约同步

- `vendor/contracts` 与 `frontend/vendor/contracts` **内容必须一致**。
- 改 DTO：先改本仓库契约，复制到 `../frontend/vendor/contracts`，两边各自 `pnpm install && pnpm typecheck` 后再分别提交。
- `file:` 目录依赖是复制（不是链接），**改完契约必须重新 `pnpm install`** 才会进入 `node_modules`。
- 依赖用 `file:vendor/...`，禁止 `workspace:*`。当前 `@kyokkou/contracts@0.1.0`（含 bootstrap/auth/torrent DTO）。

## 关于 `pnpm-workspace.yaml`

pnpm 11 只从 `pnpm-workspace.yaml` 读取 build scripts 严格度设置。本文件只有 `strictDepBuilds: false`，**没有 `packages`/`catalog`**，不构成工作区、不共享依赖；根目录仍然没有该文件。

## 为什么 `start` 用 tsx 加载器

`@kyokkou/contracts` 以 `file:vendor/contracts` 引入，包里是 TypeScript 源码。`tsc` 只编译 `src/`，运行 `dist/server.js` 时 Node 会去 `node_modules/.pnpm/.../node_modules/@kyokkou/contracts/index.ts` 加载契约；Node 24 的原生 type stripping 拒绝 `node_modules` 下的 `.ts`（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），已实测。因此 `start` 使用 `node --import tsx dist/server.js`：tsx 负责转译契约 TS，业务代码仍是 `tsc` 的构建产物。

若未来把契约改成“构建出 JS + d.ts”的发布形态，可以移除这个加载器。

## 路线

Phase 1 → 目录与上传审核 → Tracker/H&R/经济 → 社区 → 2FA/设置/Staff/站点设置（当前）→ SMTP 与部署验证。验收标准见仓库外 `docs/16`–`docs/20`。

## 许可证

GPL-3.0-or-later（GNU General Public License 第 3 版或更新版本）。完整文本见 [LICENSE](LICENSE)。

### 账号停放

后台 /staff/account-lifecycle 使用 staff.settings 权限启用 account_lifecycle.parking_enabled（默认关闭）。用户在 /me/settings 登记或解除停放；关闭策略后仍可解除，重复或并发申请不重复记录状态变更。停放不改变账号状态、权限、H&R、考核或账本；本纵切没有自动停用或销毁任务。API：GET /api/v1/me/lifecycle、PUT /api/v1/me/lifecycle/parking，写接口校验 CSRF；读取及响应禁止缓存。

### 不活跃账号策略试算（只读）

POST /api/v1/staff/account-lifecycle/preview 需要 staff.settings 与 CSRF。后台 /staff/account-lifecycle 可试算无实际流量、普通不活跃、已停放三个档位，支持 0 关闭档位、通知提前期和等级豁免；管理角色/有效站务权限始终豁免，缺失等级保护性跳过。按账号 ID 游标分页，返回当前页，不把页内数量当全站总数。试算不保存策略、不发通知、不改变账号状态；自动执行和匿名化仍待后续纵切。

活跃依据为最后登录、有效会话 API 请求及有效 Tracker announce，更新持久化 last_seen_at；网页/API 与 Tracker 写入按五分钟节流，并通过条件更新防止并发旧时间倒退。试算按精确毫秒阈值判断，不依赖页面四舍五入后的天数。

### 逐条警告与到期

Staff 用户编辑页提供警告原因、有效天数（0 为永久）、历史记录与仅结算已到期警告。发出需要 `staff.users` + `staff.user_warn`，不能警告自己；写接口继续校验 CSRF，记录响应为 `private, no-store`。新记录写入计数、审计和站内通知同一事务；旧的 `/staff/users/:id/warn` 快捷入口仍兼容，默认永久。

- `GET /api/v1/staff/users/:id/warnings`：按 ID 游标分页；累计次数包含旧警告和考核处罚，不声称每一项都有历史明细。
- `POST /api/v1/staff/users/:id/warnings`：`reason`、`duration_days`（0–3650）。
- `POST /api/v1/staff/users/:id/warnings/settle`：仅解除已经到期的记录，不能提前解除。
- 数据库租约调度器每五分钟运行一次到期任务，每轮最多 200 条。每条在事务内锁账号、原子消费、扣除一次并通知；重复执行不重复扣减。大量积压可能跨多个周期处理。
- 原有警告不追溯设置期限；自动解除只针对管理员明确设置期限的新记录。直接编辑累计次数会取消已有逐条警告的自动到期，采用新总数作为永久基数；考核警告继续永久累计，并改用原子增量以免与到期并发丢失。

账号不活跃提醒、自动停用与匿名化销毁仍在后续纵切，不由此任务执行。