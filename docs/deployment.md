# 部署手册（生产）

面向：一台 Linux 服务器 + Docker Compose。

**这套产物已经实际验证过**（2026-12-01）：

- 后端镜像构建成功、容器内 `/api/v1/health` 200、启动即完成迁移（schema 62）；
- 前端镜像构建成功、`/login` 200；
- 两层 Nginx 串起来：直连后端 Nginx **不带** `X-Kyou-Secret` → 403，带上 → 200；
- `GET /announce/<passkey>?...` 经前端 Nginx 到达后端并返回 Tracker 协议响应
  （`d14:failure reason15:invalid passkeye`），证明二进制 query 没有被重新编码。

---

## 0. 拓扑

```
浏览器
  │  :80 / :443
  ▼
frontend-nginx        ← 唯一对外入口，注入 X-Kyou-Secret
  ├─ /api/            → backend-nginx
  ├─ /announce /scrape → backend-nginx（原样转发 $request_uri）
  ├─ /rss /t/:id/download → backend-nginx
  └─ 其它             → frontend (Next.js :31002)
                          │ 服务端 RSC fetch（内网）
                          ▼
                     backend-nginx  ← 校验 X-Kyou-Secret
                          ▼
                     backend (Node :31001) ── SQLite 卷 / 外部 MySQL·PostgreSQL
```

## 1. 构建镜像

两个仓库**各自独立构建**，镜像名固定（编排文件按名字引用）：

```bash
# 后端
cd backend
docker build -f deploy/Dockerfile -t kyokkoupt-backend:latest .

# 前端（API_ORIGIN 必须是浏览器看到的公开地址）
cd ../frontend
docker build -f deploy/Dockerfile -t kyokkoupt-frontend:latest \
  --build-arg API_ORIGIN=https://pt.example.com .
```

## 2. 准备配置

```bash
cd backend/deploy
mkdir -p env
cp env/backend.env.example  env/backend.env
cp env/frontend.env.example env/frontend.env
```

必改项：

| 文件 | 变量 | 说明 |
| --- | --- | --- |
| backend.env | `SESSION_SECRET` | `openssl rand -base64 48`，**不要**重复使用示例值 |
| backend.env | `KYOKKOU_BASE_URL` | 公开 HTTPS 地址 |
| backend.env | `KYOU_SHARED_SECRET` | 与下面同一个值 |
| frontend.env | `BACKEND_SECRET` | **必须等于** `KYOU_SHARED_SECRET` |
| frontend.env | `API_ORIGIN` | 公开地址（与 `KYOKKOU_BASE_URL` 一致） |
| frontend.env | `BACKEND_API_ORIGIN` | `http://backend:31001`（容器名，内网） |

`X-Kyou-Secret` 由 Nginx 官方镜像的 envsubst 在容器启动时写进配置，
**不需要手工 sed**。编排文件通过 `KYOU_SHARED_SECRET` 环境变量把它传给两个 Nginx。

## 3. 启动

```bash
cd backend/deploy
KYOU_SHARED_SECRET="$(grep '^KYOU_SHARED_SECRET=' env/backend.env | cut -d= -f2-)" \
FRONTEND_NGINX_DIR="$PWD/../../frontend/deploy/nginx" \
docker compose -f docker-compose.prod.yml up -d

docker compose -f docker-compose.prod.yml ps
```

`FRONTEND_NGINX_DIR` 指向前端仓库的 Nginx 配置目录：两个仓库独立，
所以**不复制**那份配置，而是通过路径引用。

## 4. 初始化（只做一次）

```bash
# 创建管理员（不要在容器里跑 seed，那只用于本地演示）
docker compose -f docker-compose.prod.yml exec backend \
  node --import tsx dist/db/admin-cli.js
```

或者用环境变量非交互创建：

```bash
docker compose -f docker-compose.prod.yml exec \
  -e ADMIN_USERNAME=admin -e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD='***' \
  backend node --import tsx dist/db/admin-cli.js
```

## 5. 备份与恢复

工具在 `backend/src/db/backup-cli.ts`，容器里同样可用：

```bash
# 迁移演练（推荐每次升级前都跑）：备份 → 迁移副本 → 逐表内容比对 → 权限回填校验
docker compose exec backend node --import tsx dist/db/backup-cli.js rehearse

# 创建备份（SQLite 用 better-sqlite3 的快照 API，WAL 下也一致）
docker compose exec backend node --import tsx dist/db/backup-cli.js create --out data/backup

# 校验备份（schema 版本 + 关键表行数 + integrity_check）
docker compose exec backend node --import tsx dist/db/backup-cli.js verify --file data/backup/kyokkou-YYYYMMDD-HHMMSS.db

# 恢复（会先给现有库留档为 *.before-restore-*）
docker compose exec backend node --import tsx dist/db/backup-cli.js restore \
  --file data/backup/kyokkou-YYYYMMDD-HHMMSS.db --yes

# 迁移演练：在临时副本上跑迁移，不动生产库（仅 SQLite）
docker compose exec backend node --import tsx dist/db/backup-cli.js dry-run
```

**MySQL / MariaDB / PostgreSQL**：`create` 会调用 `mysqldump` / `pg_dump`；
容器里没有这些客户端时不会假装成功，而是打印出应执行的命令。
生产建议用数据库自带的定时备份方案，本工具作为"升级前手动快照"的兜底。

## 6. 升级流程（必须按顺序）

```bash
# 1) 备份
docker compose exec backend node --import tsx dist/db/backup-cli.js create --out data/backup

# 2) 在副本上演练迁移并比对数据（SQLite）
docker compose exec backend node --import tsx dist/db/backup-cli.js rehearse

# 3) 拉新镜像 / 重新构建
docker compose -f docker-compose.prod.yml up -d --build

# 4) 确认
curl -fsS http://127.0.0.1/api/v1/health
docker compose logs --tail=50 backend
```

迁移在容器**启动时**自动执行；失败会阻止启动，不会带着半套 schema 提供服务。

## 7. 反向代理与 HTTPS

编排只暴露 `frontend-nginx` 的 80 端口。上 HTTPS 两种方式：

- **外层负载均衡/证书管理**（推荐）：由它终止 TLS，转到本机 80；
- **本机终止**：把证书挂进 `frontend-nginx`（compose 里有注释掉的 `./certs` 挂载），
  在 `frontend.conf.template` 里补 443 server 块。

启用 HTTPS 后必须确认：

- `COOKIE_SECURE=true`（默认已是）；
- `TRUST_PROXY=true`（让后端读到 `X-Forwarded-For`）；
- `KYOKKOU_BASE_URL` 是 `https://` 地址，否则下载/RSS 链接会生成 http 地址。

## 8. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 502 / upstream not found | 容器名与 Nginx upstream 不一致 | 编排里服务名必须叫 `backend`、`backend-nginx`、`frontend` |
| 全站 403 | 两边 secret 不一致 | 核对 `backend.env` 的 `KYOU_SHARED_SECRET` 与 `frontend.env` 的 `BACKEND_SECRET` |
| Tracker 报 `torrent not found` 但种子存在 | 中间层重编码了 info_hash | 确认 `/announce` 用的是 `proxy_pass ...$request_uri`，且没有开 `merge_slashes`/重写规则 |
| 上传大文件 413 | Nginx `client_max_body_size` 太小 | 配置里已是 8m；要更大就同时调大 Nginx 与后端 multipart 限制 |
| 容器健康但页面 500 | 服务端 RSC 连不上后端 | 检查 `BACKEND_API_ORIGIN` 是否为 `http://backend:31001` |
