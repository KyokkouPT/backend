# 性能基线（2026-12-01）

**结论先说**：单进程 + SQLite 在 announce 上的拐点在 **并发 10 / 约 360 RPS（p95 44ms）**；
再往上加并发，吞吐**反而下降**（并发 30 → 270 RPS，并发 60 → 227 RPS），
p95 近似线性上升。这说明瓶颈是**写路径串行化**，不是 CPU 不够。

对私有 PT 站这是够用的：10k 常驻 peer、30 分钟 announce 间隔 ≈ **5.5 RPS**。

---

## 测试环境

| 项 | 值 |
| --- | --- |
| 机器 | 32 核（客户端与服务端**同机**，共享 CPU） |
| Node | 24.x |
| 后端 | 单进程，`node --import tsx dist/server.js` 等价形态 |
| 数据库 | SQLite（WAL），文件在本地盘 |
| 限流 | `RATE_LIMIT_MAX=0`（关闭，否则测到的是限流器） |
| 数据量 | 7 用户 / 8 种子 / 3 snatches（**小数据集**，真实站点更大） |

> 数据量小意味着 B 树很浅、缓存全命中。真实站点的 announce 会多一次索引查找，
> 但 announce 的查询都由 `(user_id, torrent_id)` 或 passkey 唯一索引命中，
> 规模增长的影响有限；真正会变差的是**排行榜/浏览页的聚合查询**。

## 结果

### announce（`GET /announce/<passkey>?...`）

| 并发 | RPS | p50 | p95 | p99 | max | 错误 |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | **360.3** | 26.1 | 44.0 | 56.7 | 70.4 | 0 |
| 30 | 269.7 | 109.5 | 138.8 | 153.6 | 167.2 | 0 |
| 60 | 226.8 | 261.2 | 314.0 | 331.0 | 345.4 | 0 |

单位：延迟 ms。

**怎么读这张表**：并发从 10 涨到 30，RPS 掉 25%、p95 涨 3 倍。
如果瓶颈是 CPU，RPS 应该持平或上升；现在同时出现「RPS 下降 + 延迟线性上升」，
说明请求在**排队**，队列的串行点在写事务上。

### 读路径

| 端点 | 并发 | RPS | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- |
| `GET /api/v1/torrents?limit=20`（浏览） | 10 | **1145.1** | 8.2 | 12.6 | 15.8 |
| `GET /api/v1/bootstrap` | 20 | **1355.7** | 14.1 | 20.1 | 24.1 |
| mixed（60% announce / 30% 浏览 / 10% bootstrap） | 20 | **312.5** | 75.6 | 114.1 | 134.1 |

读路径比写路径快一个数量级，符合预期：`bootstrap` 与浏览都是单次查询 + 内存组装。

## 为什么 announce 是写瓶颈

每次 announce 在一个事务里做：

1. `upsert peers`（peer 会话）
2. 累计 `snatches` 流量与 `tracker_sessions`
3. 更新 `users` 的 uploaded/downloaded/raw_*
4. `evaluateHnr`（可能写 `hnr_obligations`）
5. 可选：写 `announce_logs`（默认关闭）

SQLite 是**单写者**模型：写事务串行执行。并发再高也只是在排队，
所以吞吐不会随并发上升，只会让延迟变长。这不是代码写错了，是 SQLite 的模型。

## 什么时候该换

| 场景 | 建议 |
| --- | --- |
| 常驻 peer < 20k，announce 间隔 30 分钟 | SQLite 足够（峰值 < 15 RPS） |
| 需要多实例/多进程横向扩展 | 换 MySQL / MariaDB / PostgreSQL（见 `docs/23-performance-multi-instance.md`） |
| 开 `announce_log_enabled` | 每个 announce 多一次插入，写压力明显上升；只在排查时临时开 |
| 单机想再压 | 先把 `LOG_LEVEL` 从 debug/info 调到 warn，关闭 announce 日志，再测 |

## 怎么复现

```bash
# 1) 用隔离库启动后端，并关闭限流
DATABASE_URL=file:./data/qa-load.db RATE_LIMIT_MAX=0 PORT=31001 \
  node --import tsx src/server.ts

# 2) 压测（脚本会自己从 SQLite 读 passkey 与 info_hash）
pnpm loadtest --mode=announce --duration=10 --concurrency=10 --db=./data/qa-load.db
pnpm loadtest --mode=browse   --duration=10 --concurrency=10
pnpm loadtest --mode=mixed    --duration=15 --concurrency=20
```

脚本零依赖、不需要 k6/ab；非 2xx/3xx 会以非零码退出，可以进 CI 做回归。
`--mode=announce` 需要库里至少有一个 active 用户和一颗已通过种子，
也可以用 `--passkey=` / `--info-hash=` 显式给。

## 已知的测量偏差

1. **客户端与服务端同机**：压测进程自己也吃 CPU，真实部署里两者通常分开。
2. **数据集太小**：见上文说明。
3. **`tsx` 转译**：生产镜像用 `node --import tsx`，转译开销在启动时一次性完成，
   不在请求路径上，但比编译成纯 JS 略慢。若要极致性能，可以把契约包预编译成 JS 发布。
4. **TLS 未参与**：压测走明文 HTTP；生产在 Nginx 终止 TLS，那部分开销不在本表内。
