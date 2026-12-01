# 功能补齐实施记录

依据：docs/29 第 12 章；对标记录不是当前代码事实。未核对项不视为已完成。

范围：不做论坛；插件系统/兼容后置。评论、私信、WebAuthn/OAuth/API 令牌纳入；简繁英可扩展。

## 进度

- A1 已提交：d069352，独立 owner 恢复；Docker 类型检查、186 测试、构建通过。
- A2 已提交：backend 3bd85b6 / frontend 052083c；邮箱用途绑定、冷却、延迟换址、显式确认；ego-browser + Docker SMTP 成功。
- B1 已提交：backend e10b2ae / frontend 0f068b4；注册总量、同 IP、域名名单、待确认期限。四库并发测试与浏览器域名拒绝流程通过。
- C1 已提交：backend d8511e2 / frontend eee48e9；下载确认前后 RSS 403→200，网页确认、发布和手机截图已保存。
- B2a 登录安全已实现：默认关闭的账号/IP 滚动限流、TOTP 失败计数、权限化历史/重复 IP 检查和保留期清理；账号生命周期仍待实现。C2、D–H 与 I 总体验收尚未完成。
- B2e：不活跃策略保存、站内提前通知、分批自动停用、管理/等级豁免、执行预览与站务恢复已实现；匿名化销毁仍待实现。
- 当前 Docker 后端：38 文件 / 238 测试通过，typecheck/build 通过；前端 Docker typecheck/build 通过。
- 测试基础设施提交：backend 999f8f7 / frontend 6fcf3df。原生隔离验收：API 31101、前端 31102；原站 31001/31002 未迁移。

## 对标逐项清单

| 功能 | 当前状态 | 证据/处理 |
| --- | --- | --- |
| 用户列表 | 待核对 | 检查当前代码与回归测试后归类 |
| 用户搜索 | 待核对 | 检查当前代码与回归测试后归类 |
| 用户详情编辑 | 待核对 | 检查当前代码与回归测试后归类 |
| 用户删除 | 待核对 | 检查当前代码与回归测试后归类 |
| 账号停放 | 已完成 | B2b：迁移035、账号停放API/后台策略/个人设置；四库并发及浏览器持久化验证 |
| 自动禁用（无流量） | 已完成 | B2e：实际流量分档、完整通知期、默认关闭、并发幂等 |
| 自动禁用（不活跃） | 已完成 | B2e：有效活动重判、撤销会话、审计和站务恢复 |
| 自动禁用（停放超期） | 已完成 | B2e：停放档优先、改变停放重新通知、四库执行验证 |
| 彻底删除已禁用 | 已补齐匿名化 | B2f：仅对因不活跃停用的账号自动匿名化；清除身份与凭证，保留历史主体、发布、账本、H&R、申诉和审计 |
| 永不清理等级线 | 已补齐停用豁免 | 管理角色/实际 staff 权限始终豁免，可配置 rank 起点；未来销毁须复用 |
| 警告系统 | 已补齐到期 | B2d：逐条警告、期限、兼容旧快捷入口、原子消费、总数重设取消到期；其他策略联动仍待核对 |
| 申诉 | 待核对 | 检查当前代码与回归测试后归类 |
| 两步验证 | 待核对 | 检查当前代码与回归测试后归类 |
| Passkey 登录 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 登录日志 | 已完成 | B2a：src/lib/login-security.ts、src/routes/login-security.ts；8 项专项测试及四库并发验证 |
| 失败登录统计 | 已完成 | B2a：src/lib/login-security.ts、src/routes/login-security.ts；8 项专项测试及四库并发验证 |
| 重复 IP 检查 | 已完成 | B2a：src/lib/login-security.ts、src/routes/login-security.ts；8 项专项测试及四库并发验证 |
| IP 历史 | 已完成 | B2a：src/lib/login-security.ts、src/routes/login-security.ts；8 项专项测试及四库并发验证 |
| 账号状态通知 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子列表管理 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子审核 | 待核对 | 检查当前代码与回归测试后归类 |
| 审核设置 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子删除 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子置顶 | 待核对 | 检查当前代码与回归测试后归类 |
| 一级/二级置顶背景色 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子促销 | 待核对 | 检查当前代码与回归测试后归类 |
| 促销超时转换 | 待核对 | 检查当前代码与回归测试后归类 |
| 链式促销 | 待核对 | 检查当前代码与回归测试后归类 |
| 随机促销 | 待核对 | 检查当前代码与回归测试后归类 |
| 大种子自动促销 | 待核对 | 检查当前代码与回归测试后归类 |
| 自动热门 | 待核对 | 检查当前代码与回归测试后归类 |
| 特殊标签 | 待核对 | 检查当前代码与回归测试后归类 |
| 零魔力标签 | 待核对 | 检查当前代码与回归测试后归类 |
| 官方标签加成 | 待核对 | 检查当前代码与回归测试后归类 |
| 付费种子 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子认领 | 待核对 | 检查当前代码与回归测试后归类 |
| 种子移动 | 待核对 | 检查当前代码与回归测试后归类 |
| 特殊分区 | 待核对 | 检查当前代码与回归测试后归类 |
| NFO 查看 | 待核对 | 检查当前代码与回归测试后归类 |
| MediaInfo/BDInfo | 待核对 | 检查当前代码与回归测试后归类 |
| 种子结构查看 | 待核对 | 检查当前代码与回归测试后归类 |
| 匿名发布 | 待核对 | 检查当前代码与回归测试后归类 |
| 求种 | 待核对 | 检查当前代码与回归测试后归类 |
| 多 Tracker URL | 待核对 | 检查当前代码与回归测试后归类 |
| announce 日志 | 待核对 | 检查当前代码与回归测试后归类 |
| 客户端黑白名单 | 待核对 | 检查当前代码与回归测试后归类 |
| 死种清理 | 待核对 | 检查当前代码与回归测试后归类 |
| 上传速度档 | 待核对 | 检查当前代码与回归测试后归类 |
| 下载速度档 | 待核对 | 检查当前代码与回归测试后归类 |
| 分区自定义字段 | 待核对 | 检查当前代码与回归测试后归类 |
| 分类/编码/规格等元数据 | 待核对 | 检查当前代码与回归测试后归类 |
| 魔力公式 | 待核对 | 检查当前代码与回归测试后归类 |
| 公式软上限 | 待核对 | 检查当前代码与回归测试后归类 |
| 做种基础魔力 | 待核对 | 检查当前代码与回归测试后归类 |
| 做种数上限 | 待核对 | 检查当前代码与回归测试后归类 |
| 最小种子体积 | 待核对 | 检查当前代码与回归测试后归类 |
| 捐赠者倍数 | 待核对 | 检查当前代码与回归测试后归类 |
| 勋章加成 | 待核对 | 检查当前代码与回归测试后归类 |
| 后宫加成 | 待核对 | 检查当前代码与回归测试后归类 |
| 官方标签加成 | 待核对 | 检查当前代码与回归测试后归类 |
| 魔力商店 | 待核对 | 检查当前代码与回归测试后归类 |
| 商品 buy/sell 双向 | 待核对 | 检查当前代码与回归测试后归类 |
| 商品库存/限购/等级 | 待核对 | 检查当前代码与回归测试后归类 |
| 魔力赠送 | 已存在/待回归 | src/lib/exchange.ts gift_bonus |
| 自助解封 | 待核对 | 检查当前代码与回归测试后归类 |
| 改名卡 | 已存在/待回归 | src/lib/username-change.ts |
| 彩虹 ID | 待核对 | 检查当前代码与回归测试后归类 |
| 自定义头衔 | 待核对 | 检查当前代码与回归测试后归类 |
| 魔力流水 | 待核对 | 检查当前代码与回归测试后归类 |
| 每日签到 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 签到初始奖励 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 连续递增 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 奖励上限 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 连续天数阶梯 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 补签卡 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 勋章定义 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 勋章发放 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 勋章有效期 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 勋章魔力加成 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 佩戴上限 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 勋章商店 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| H&R 模式 | 待核对 | 检查当前代码与回归测试后归类 |
| 考察时长 | 待核对 | 检查当前代码与回归测试后归类 |
| 做种时间要求 | 待核对 | 检查当前代码与回归测试后归类 |
| 下载时间要求 | 待核对 | 检查当前代码与回归测试后归类 |
| 分享率豁免 | 待核对 | 检查当前代码与回归测试后归类 |
| 次数封禁 | 待核对 | 检查当前代码与回归测试后归类 |
| 命中率计入 | 待核对 | 检查当前代码与回归测试后归类 |
| 豁免态（Pardoned） | 待核对 | 检查当前代码与回归测试后归类 |
| 批量豁免 | 待核对 | 检查当前代码与回归测试后归类 |
| 自动禁用联动 | 待核对 | 检查当前代码与回归测试后归类 |
| 按分区配置 | 待核对 | 检查当前代码与回归测试后归类 |
| 取消 H&R | 待核对 | 检查当前代码与回归测试后归类 |
| 论坛版块 | 不适用 | 用户明确不做论坛 |
| 论坛主题/回复 | 不适用 | 用户明确不做论坛 |
| 版主 | 不适用 | 用户明确不做论坛 |
| 帖子奖励 | 不适用 | 用户明确不做论坛 |
| 评论系统 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| Shoutbox | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 趣味盒 Funbox | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 投票 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 候选 Offers | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 字幕 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 收藏 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 好友/黑名单 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 站内信 | 待核对 | 检查当前代码与回归测试后归类 |
| 编年史 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 新闻/公告 | 待核对 | 检查当前代码与回归测试后归类 |
| FAQ | 待核对 | 检查当前代码与回归测试后归类 |
| 规则 | 待核对 | 检查当前代码与回归测试后归类 |
| 友情链接 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 广告 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 管理团队页 | 待核对 | 检查当前代码与回归测试后归类 |
| 排行榜 | 已存在/待回归 | src/routes/top.ts |
| 求种 | 待核对 | 检查当前代码与回归测试后归类 |
| 群发 PM | 待核对 | 检查当前代码与回归测试后归类 |
| 群发邮件 | 待核对 | 检查当前代码与回归测试后归类 |
| 邮件通知开关 | 待核对 | 检查当前代码与回归测试后归类 |
| 批量发放 | 待核对 | 检查当前代码与回归测试后归类 |
| 捐赠记录 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 推广链接 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 审计日志 | 待核对 | 检查当前代码与回归测试后归类 |
| 站点统计 | 待核对 | 检查当前代码与回归测试后归类 |
| 上传统计 | 待核对 | 检查当前代码与回归测试后归类 |
| 客户端统计 | 待核对 | 检查当前代码与回归测试后归类 |
| 异常上传检测 | 待核对 | 检查当前代码与回归测试后归类 |
| 清缓存 | 不适用 | 无 memcached 强依赖 |
| MySQL 状态 | 待核对 | 检查当前代码与回归测试后归类 |
| IP 测试 | 待核对 | 检查当前代码与回归测试后归类 |
| 站点设置 | 待核对 | 检查当前代码与回归测试后归类 |
| 多语言 | 待核对 | 检查当前代码与回归测试后归类 |
| 多主题 | 待核对 | 检查当前代码与回归测试后归类 |
| 游客访问模式 | 待核对 | 检查当前代码与回归测试后归类 |
| 注册验证方式 | 已完成 | src/lib/email-verification.ts；test/email-verification.test.ts；A2/B1 |
| 邀请系统 | 待核对 | 检查当前代码与回归测试后归类 |
| 临时邀请 | 待核对 | 检查当前代码与回归测试后归类 |
| 最大 IP 数 | 已完成 | 注册 IP 账号上限；src/lib/registration-controls.ts + SQLite/三库并发测试 |
| 最大登录尝试 | 已完成 | B2a：src/lib/login-security.ts、src/routes/login-security.ts；8 项专项测试及四库并发验证 |
| 挑战响应认证 | 待核对 | 检查当前代码与回归测试后归类 |
| 图片验证码 | 待核对 | 检查当前代码与回归测试后归类 |
| 安全 SSL | 待核对 | 检查当前代码与回归测试后归类 |
| 作弊检测等级 | 待核对 | 检查当前代码与回归测试后归类 |
| 附件系统 | 待核对 | 检查当前代码与回归测试后归类 |
| 插件系统 | 后置 | 用户明确插件后做 |
| OAuth 服务端 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| OAuth 客户端 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| API 访问令牌 | 需新增 | 当前 src 路由/数据模型未实现对应模块；权限占位不视为实现 |
| 资源式后台 | 待核对 | 检查当前代码与回归测试后归类 |
| 仪表盘 | 待核对 | 检查当前代码与回归测试后归类 |
| 数据库支持 | 待核对 | 检查当前代码与回归测试后归类 |
| 类型安全 | 待核对 | 检查当前代码与回归测试后归类 |
| 自动化测试 | 待核对 | 检查当前代码与回归测试后归类 |

## 本轮截图与隔离验收

- `_screenshots/a2-explicit-email-confirmation.png` / `a2-email-confirmed-success.png`：真实 SMTP 邮件验证，打开页面不消费令牌，点击后成功。
- `_screenshots/b1-domain-policy-enforced.png` / `b1-registration-controls-settings.png`：后台域名策略保存、注册页拒绝，临时名单已恢复。
- `_screenshots/c1-rule-publication-success.png` / `c1-rule-confirmation-success.png` / `c1-confirmation-mobile.png`：发布、账号确认、RSS 403→200 和移动布局。
- 截图位于项目根目录，不在任一业务 Git 仓库内。截图均经实际读取检查；原站未启用新规则。
- Docker 全量命令：`docker compose -f backend/docker-compose.test.yml --profile matrix run --rm backend-db-test`；前端：`docker compose -f frontend/docker-compose.test.yml run --rm frontend-test`。
- 根目录 docs/16 已解除评论/私信非目标，docs/30 记录确认范围。根目录不是 Git 仓库，不为提交根文档而创建第三个仓库。

## B2a 登录安全验收（2026-11-26）

- Docker 后端 typecheck/test/build 通过：215 测试；SQLite/MySQL/MariaDB/PostgreSQL 迁移及六请求并发额度检查通过。前端 Docker typecheck/build 通过。
- ego-browser 在隔离站 31103/31104 验收策略保存、无效 IP 报错、空历史及 390px 布局；临时开关已恢复关闭。未自动处理验证码，真实登录分支由 API 集成测试覆盖。
- 截图：_screenshots/b2-login-policy-saved.png、b2-login-filter-error.png、b2-login-security-mobile.png，均已查看。
- 原站 31001/31002 未启用新策略。新版验收后端仅为隔离 QA 数据库增量迁移到 34。

## B2b 账号停放验收（2026-11-26）

- 后端 Docker typecheck、219 测试及 build 通过，含四库迁移重入/并发停放/关闭后解除。
- ego-browser：后台启用→个人设置停放→刷新仍停放→解除→后台关闭；隔离QA已还原未停放和默认关闭。
- 截图：_screenshots/b2-parking-policy-saved.png、b2-account-parked.png，已查看；个人设置截图仅截停放区域，避免包含 passkey。
- 自动警告到期、不活跃通知/停用、豁免、预览及匿名化销毁仍待实现；B 阶段未完成。

## B2c 活跃记录与只读策略预览（2026-11-26）

- B2a 提交：backend 552500d / frontend 99b187c；B2b 提交：backend d348d4b / frontend 436c376。
- 修复仅登录更新 last_seen_at 的问题：会话 API 与有效 announce 更新活跃，五分钟节流、防倒退；避免下一阶段误判浏览和保种用户。
- 预览无实际流量/普通/停放档、提前通知窗口、管理与等级豁免；按 ID 分页，明确只读，不保存或执行策略。
- Docker 后端 typecheck、224 测试、build 通过；四库覆盖活跃时间条件更新和预览查询。前端错误状态经浏览器复核，移动表格内部滚动且文档宽度等于 390px。
- 截图：_screenshots/b2-lifecycle-readonly-preview.png、b2-lifecycle-preview-mobile.png，已查看。验收站只有两账号，因此列表分页边界由集成测试覆盖。
- 尚未实现：警告到期、自动提前通知、租约任务停用、保留期/阻塞条件和匿名化销毁。预览不等于自动生命周期已交付。

## B2d 逐条警告与到期（2026-11-26）

- 迁移036新增逐条警告记录，不回填旧警告期限；默认永久，只有明确设期限的新记录才自动到期。
- 复用数据库租约调度器，每五分钟结算最多200条；手工结算也只能处理已到期记录。发出/到期的计数、审计与站内通知均同事务，账号锁顺序一致，重复任务不重复扣减。
- 直接重设总数取消已有逐条记录的到期任务；考核处罚改原子增量，防止与到期互相覆盖。后台增加权限化表单、历史分页、刷新、结算及总数重设说明。
- ego-browser：隔离账号 qa-verify-1795666143476 发出一天警告，刷新后保留；加速该唯一测试记录的到期时间后，页面结算次数1→0，再次结算0条，用户表单总数同步为0。
- SQLite样本准备最初在Docker内被Windows原生进程的WAL共享文件锁阻止，没有写入；最终仅用原生SQLite驱动准备隔离样本的 expires_at，未直接改次数。正式类型检查/自动化测试/构建均在Docker，应用与浏览器验收仍使用原生QA服务。
- 截图：_screenshots/b2-warning-issued.png、b2-warning-expired.png、b2-warning-mobile.png，均已实际查看，390px文档宽度未溢出。QA警告现已到期，总数恢复0，保留历史与审计。
- 原站未应用新迁移或警告；不活跃提醒/停用、保留期/阻塞条件和匿名化销毁仍未交付。
- 最终Docker验证：后端typecheck / 37文件232测试 / build通过，含四库迁移重入与并发到期、租约调度器无浏览器请求自动解除；前端typecheck/build通过。两份契约已同步。

## B2e 不活跃通知与自动停用（2026-11-26）

- B2d 提交：backend 8ea4df9 / frontend 52fb6e0。本轮迁移037独立保存策略版本、扫描游标、通知和停用时间，旧站默认关闭；不修改原站31001/31002数据。
- `GET/PUT /api/v1/staff/account-inactivity` 保存策略，版本冲突返回409；`GET /api/v1/staff/account-inactivity/preview` 分页展示已保存策略实际下一步。原草稿试算接口保留只读，前端启用前必须预览当前草稿并确认。
- 五分钟数据库租约任务，每批最多100账号，游标持久化并循环扫描。停用可晚于最早期限，不会早于通知期；大站完成一轮扫描所需时间随账号数增加。
- 本轮提醒渠道为站内通知，不自动发送邮件。通知、状态、会话撤销、审计、游标同事务；账号活动/停放/策略改变使旧通知失效，已超期账号也给完整提前期。策略关闭取消待停用，已停用账号不会自动恢复。
- 管理角色、实际staff权限、配置等级豁免；不活跃停用有独立记录，考核恢复任务不能覆盖。站务恢复和申诉恢复刷新活跃基线，历史通知和审计保留。
- Docker：SQLite/MySQL/MariaDB/PostgreSQL迁移升级/重复执行、并发通知与停用通过；238测试覆盖通知边界、版本/CSRF/权限、活动取消、停放、策略修改、关闭再开启、分页扫描、调度与恢复。前后端typecheck/build通过。
- ego-browser隔离站31103/31104：校验错误、草稿预览、确认启用、通知期展示、停用展示、390px移动布局、关闭策略、管理页面恢复样本全部通过。仅专用账号 `qa-inactive-20261126` 作不活跃样本，时间加速由忽略目录内的原生QA准备脚本完成，未直接修改账号停用状态；业务状态变化执行真实函数。正式自动化测试仍全部Docker运行。
- 截图已实际查看：`_screenshots/b2-inactivity-invalid-policy.png`、`b2-inactivity-notified.png`、`b2-inactivity-suspended.png`、`b2-inactivity-mobile.png`。QA现已关闭策略、样本恢复active。
- 自动匿名化销毁、保留期与阻塞条件尚未实现，不将B阶段或全计划标记完成。

## 账号收尾暂停交接（2026-11-26）

用户要求先做到这里，剩余下次继续。下列状态覆盖上文旧进度，自动匿名化尚未交付。

### 已验证并分别提交

- 邀请有效期按整数小时配置，范围1–8760，默认720。仅影响新生成的邀请码，既有到期时间保留。后端 `b7618fc`，前端 `78890b4`。Docker后端239测试及类型检查/构建通过，前端类型检查/构建通过。ego-browser验证设置6小时后的邀请页显示，QA设置已恢复720小时。
- 生命周期邮件开关、持久化投递记录、并发领取、失败重试与失效通知取消。后端 `2a79a35`，前端 `610f096`。Docker后端243测试及类型检查/构建通过，包含真实Mailpit SMTP投递。前端类型检查/构建通过。SMTP已接受不代表最终收件成功，发送确认后崩溃的极端情况可能重投，邮件使用稳定Message-ID。
- 截图已保存到根目录 `_screenshots/b2-invite-hours-settings.png`、`b2-invite-hours-user.png`、`b2-lifecycle-mail-settings.png`。本轮这些截图尚未逐张用图片工具检查，不能记作最终视觉验收完成。

### 工作区草稿，尚未提交

- 迁移039新增匿名化策略、通知期限、预览凭证、匿名主体标记。策略默认关闭，初始保留期180天、提前通知30天、豁免rank100。
- 当前实现范围为因不活跃停用且有 `inactivity_notices.disabled_at` 记录的账号。已实现后台预览、保存、默认关闭、通知与调度、阻塞检查、凭证清除、历史主体保留和恢复保护。尚未对手工停用/封禁账号建立自动匿名化时间基线。
- 相关草稿为 `src/lib/account-erasure.ts`、`src/lib/account-identity.ts`、`src/db/migrations/039_account_anonymization.ts`、API/调度/身份保护改动，以及前端 `components/account-erasure-policy.tsx`。查看两个仓库 `git status` 获取完整清单，保留当前工作区继续。
- 初版曾达到250测试全通过。随后补充种子举报阻塞、历史种子/H&R保留、旧下载签名/Tracker身份撤销、租约调度测试后，最新Docker结果为252项中248通过、4失败。失败包括MySQL/MariaDB各一项矩阵测试，以及账号匿名化专项中的两项。失败栈涉及 `blockersFor` 新增的举报/种子关联查询，具体原因待下次诊断，不能沿用先前通过结论。
- 最后一次失败后未再次运行构建链。前端草稿曾通过Docker类型检查和构建，匿名化完整浏览器流程、移动截图、错误/空/加载状态及最终契约核对仍待做。源码在最后一次服务启动后还有改动，QA进程不一定覆盖全部最新源码。
- 下一步先修复四项失败，补齐业务阻塞与历史保留的验收，完成全量四库测试及浏览器流程后，再分别提交匿名化纵切。未启用配置和当前范围需要在最终交接中说明。

### 隔离环境与恢复入口

- QA数据库为 `backend/data/qa-20261126-a2.db`，仅此数据库增量迁移至39。原站31001/31002未应用本轮迁移。
- 专用账号 `qa-erasure-20261126`，ID4，已通过真实不活跃处理函数停用。准备脚本仅在此隔离账号上加速时间，尚未执行匿名化。停用时间被准备为约400天前。
- 原生QA准备脚本在忽略目录 `backend/data/qa-account-closure.mjs`，必须先阅读，`due`模式会加速并执行匿名化。停止时不运行此模式。
- 进程环境文件在 `%TEMP%/kyokkou-qa-20261126-a2/backend.env` 与 `frontend.env`，浏览器脚本在 `%TEMP%/kyokkou-account-closure-20261126/`。
- 暂停前已通过ego-browser关闭QA生命周期邮件，匿名化开关为关闭，不活跃自动处理也已关闭。浏览器任务空间5已结束。仅本轮原生QA31103/31104进程收尾停止，Docker测试依赖保留。
- 全部提交保留本地。两个仓库的匿名化草稿与本交接记录仍在工作区。

## B2f 保留期与匿名化（2026-11-26）

- 上文暂停交接中的4项失败已修复。MySQL/MariaDB 举报关联不再比较不同排序规则的字符串列，改为先读取该用户上传的种子ID，再按目标ID集合查询。两项专项测试的隔离数据准备改为显式创建兑换项并选择无开放举报的种子。
- 迁移039新增策略版本、预览凭证、通知期限和匿名主体标记。当前自动处理范围是因不活跃而停用的账号，手工停用/封禁账号仍不自动匿名化。
- 默认关闭。启用必须用当前策略最近30分钟的预览凭证。账号获得完整通知期，管理角色、实际staff权限和配置等级豁免；未结求种、兑换、申诉、举报、异常和进行中的考核阻止执行。阻塞出现时取消旧期限，解除后重新给予完整通知期。
- 匿名化清除邮箱、密码哈希、TOTP、恢复码、会话、邮件令牌、Tracker peers/passkey、个人偏好和邀请预留邮箱/用户名；保留用户ID、历史发布、账本、H&R、申诉及审计关联，并阻止后续身份写入、会话创建和恢复。旧 downhash 与 passkey 不再可用。
- 调度复用数据库租约任务，在停用处理后执行匿名化并投递生命周期邮件。策略保存和批处理使用同一策略锁，新增申诉/求种/考核等写路径使用账号身份锁，避免并发越过阻塞条件。
- Docker后端 typecheck、41文件252测试、build及SQLite/MySQL/MariaDB/PostgreSQL迁移重入和并发匿名化通过；前端 typecheck/build通过。契约SHA256一致。
- ego-browser隔离站31103/31104验收：预览、启用、通知期、开放申诉阻塞、解除后重新通知、加速到期匿名化、390px移动布局全部通过。截图 `_screenshots/b2-erasure-preview.png`、`b2-erasure-notified.png`、`b2-erasure-blocked.png`、`b2-erasure-completed.png`、`b2-erasure-mobile.png` 已逐张查看，移动端文档宽度390px。
- QA专用账号已匿名化为 `anon_...`，策略已关闭，原站31001/31002未迁移。时间加速仅修改隔离QA样本，业务状态变化执行真实函数。自动匿名化仍默认关闭。

## C2 分区字段类型筛选与 URL/RSS 一致性（2026-11-27）

- 提交：backend `2df59bb` / frontend `9be6ef7`。C1 下载规则版本确认此前已完成（backend d8511e2 / frontend eee48e9）。
- 契约字段类型新增 `boolean`。迁移040给 `torrent_field_values` 增加可空 `value_number` 与索引，按 `sections.config_json` 判定字段类型后在应用层回填，不使用方言 cast；加列与建索引可重入，SQLite/MySQL/MariaDB/PostgreSQL 迁移重入均通过。
- 筛选语义（`src/lib/torrent-fields.ts`，浏览与 RSS 共用 `src/lib/torrent-filters.ts`）：
  - text → 大小写不敏感子串，LIKE 元字符用 `!` 转义（该字符在四种数据库中都是普通单字符字面量）；
  - select / multiselect → 精确匹配；
  - boolean → 接受 true/false、1/0、yes/no，统一存 `1`/`0`；
  - number → `field.<key>` 精确值，`field.<key>.min` / `.max` 为闭区间，比较走 `value_number`。
- 未知字段、未标记 filterable 的字段、不属于当前分区的字段一律忽略（RSS 订阅可能长期保留旧参数，直接 400 会让订阅整体失效）；浏览页对残留字段显示提示。上传按类型规范化，非法值返回 `field_invalid`。
- RSS 删除自建参数解析，改走与浏览页同一份解析器（含 `cat` 别名与 uploader），并新增 `test/torrent-field-filters.test.ts` 13 项覆盖四种类型、忽略规则、组合交集、RSS 条目集合一致与分页。
- 前端以 URL 为筛选唯一真相：改筛选即 `router.push`，刷新、分享、前进/后退都能复原；「加载更多」把游标链写入 URL（`cursor=a&cursor=b`），服务端按链逐页取回合并；切换分区自动清理不适用的分类与字段。控件按类型渲染：选项下拉、布尔下拉、数字最小/最大、文本输入（文本与数字用草稿 + 失焦/回车提交，避免逐字符请求）。
- 修复两处实现缺陷：文本字段最初写成大小写不敏感精确比较，与文档语义不符，已改为子串；数字区间两个输入框先后提交会互相覆盖，已改为一次提交合并 patch。
- Docker 验证：后端 typecheck、42 文件 265 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA：新建 `backend/data/qa-c2-20261127.db`（迁移至40并 seed），原生进程后端31111 / 前端31112；未触碰原站31001/31002与旧QA库。QA 给 movie 分区补 `year`(number) 与 `remux`(boolean) 字段，用真实上传与审核接口建 3 条样本；分页验收另在隔离库直接插入 25 条 approved fixture（仅数据准备，未改业务状态）。
- ego-browser 验收：字段控件按类型渲染（select×4、number×2、text×1）；布尔是/否 2条/1条；数字下限、上限、区间均正确；文本子串 `计算机` 命中1条；空结果有空状态；刷新、分享链接、前进/后退、两页「加载更多」（20→40→46 条）全部复原；切分区清空 topic；RSS 与浏览页条目集合完全一致；390px 文档宽度390px、无横向溢出。
- 截图：`_screenshots/c2-filters-types.png`、`c2-filters-empty.png`、`c2-pagination.png`、`c2-rss-consistent.png`、`c2-filters-mobile.png`。**本轮 Agent 所用模型不支持读取图片，截图未做视觉复核**；布局结论来自 DOM 度量（`scrollWidth`/`innerWidth`）与页面快照，视觉验收仍需人工或具备图片能力的模型补看。
- 未做：分区字段的编辑界面与 API 仍不存在（`updateSectionBody` 无 `fields`，staff 分区页只能改名称/顺序/审核模式/章程），因此 number/boolean 字段目前只能通过 seed、安装向导或直接改配置产生；这属于 CFG-7 的既有缺口，建议在 D/E 阶段补。multiselect 因 `(torrent_id, field_key)` 唯一约束只能存单值，按精确匹配处理。

## D1 站务种子管理与分区字段编辑（2026-11-27）

- 提交：backend `dabdc2b` / frontend `547f00f`。
- 补掉两个挡在 D 阶段前面的缺口：站务没有种子写入口；运营者无法编辑分区字段（docs/16 CFG-7，C 阶段遗留）。
- 新增 `src/routes/staff-torrents.ts`：
  - `GET /api/v1/staff/torrents` 列表（q/section/status/promo/uploader 筛选、游标分页、total）；
  - `GET /api/v1/staff/torrents/:id` 详情（含标签、meta、当前分区字段定义）；
  - `PATCH /api/v1/staff/torrents/:id` 修改种子；
  - `GET /api/v1/staff/torrents/promo-options` 促销取值。
- 权限分两级：内容类改动（name/description/tags/meta/promo/zero_bonus）需 `staff.review`；结构类（section/category）额外需 `staff.settings`。换分区会改变浏览归类、字段定义与分区策略，因此更严。
- 改促销是**真实生效**的：`tracker/persist.ts` 的 uploadFactor/downloadFactor 读 `torrents.promo`，所以保存后对后续 announce 立即生效；接口返回 `affects_traffic`，前端提示这一点。未改动倍率计算逻辑本身（留给 D2）。
- `PUT /staff/sections/:slug` 支持 `fields` 整体替换：key 唯一、选项型字段必须有选项、最多 40 个；返回 `orphaned_fields` 说明被删但仍有历史数据的字段。`GET /staff/sections` 现在返回 `fields`。
- 字段值改动按类型规范化（布尔存 1/0、数字同时写 value_number），并与 `meta_json` 同事务先删后插，避免被移除字段残留。
- 测试：`test/staff-torrents.test.ts` 19 项，覆盖列表筛选/分页、内容类改动与审计、重复提交无变更、标签去重与上限、分类归属校验、换分区联动、CSRF、只读账号（`staff.review` 无 `staff.settings`）只能改内容不能改分区、字段值类型校验与清除、分区字段编辑的重复 key/缺选项/权限。
  - 注意：测试里临时建的等级必须带 `staff.available`，否则 `gateStaffPermissions` 会忽略全部 `staff.*`（踩过一次）。
- Docker 后端 typecheck、43 文件 284 测试（含 SQLite/MySQL/MariaDB/PostgreSQL 矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-d1.db`，原生 31121/31122，原站 31001/31002 未触碰）：ego-browser 验证列表 8 条、分区筛选 4 条并刷新保持、编辑页 3 个字段与 5 个分类、改促销保存后提示「流量计算立即生效」且刷新持久化、分区字段编辑器新增 boolean 字段 `remux` 并保存持久化、该字段在种子编辑页渲染为「未设置/是/否」、设为「是」后浏览页出现布尔筛选且筛选命中 1 条、普通用户访问返回 404、390px 无横向溢出。
- 截图：`_screenshots/d1-torrents-list.png`、`d1-torrent-edit.png`、`d1-torrent-saved.png`、`d1-section-fields.png`、`d1-section-fields-saved.png`、`d1-browse-bool-filter.png`、`d1-torrents-mobile.png`、`d1-torrent-edit-mobile.png`、`d1-forbidden.png`。**当前模型不支持读图，截图未做视觉复核**；布局结论来自 DOM 度量与快照，需人工或具备图片能力的模型补看。
- 未做（留给 D2/D3）：促销到期自动转换、随机促销、全站促销、大种子自动促销、自动热门、置顶、匿名发布、种子删除/恢复、批量操作。

## D2 促销体系（2026-11-28）

- 提交：backend `b8d0541` + `0ae51b5` / frontend `2f5d156`。
- 迁移041新增 `promo_policy` 单行策略表（默认全关）、`torrents.promo_ends_at`、`torrents.promo_source` 与到期索引。
- `src/lib/promo.ts` 是唯一的促销计算来源：
  - `downloadFactorOf` / `uploadFactorOf` 取代 `tracker/persist.ts` 里写死的三元表达式；
  - `resolveEffectivePromo` 按 `stack_mode` 合并多来源促销：`best`（默认，取最优惠）、`stack`（下载取最优、上传取最大，free 优先）、`site_override`（全站覆盖单种，自动规则仍参与）；
  - `rollRandomPromo` 只在上传时抽一次并写库，不在每次 announce 重掷，避免促销「刷新一次就变」。
- **展示与结算共用同一函数**：浏览页/详情/RSS 通过 `promoResolverFrom(policy)` 得到 `effective_promo`，Tracker 结算用 `effectivePromoFor`，两者都来自 `resolveEffectivePromo`。这解决了「页面显示免费、结算却扣流量」的风险。
  - `torrentSummary` 新增 `effective_promo`（含 `promo`/`source`/`candidates`）；`promo` 仍是单种设置原值，不被全站促销写回。
- 到期自动转换 `src/lib/promo-expiry.ts`：`runPromoExpiry` 由调度器每 5 分钟批量处理（每批 200 条），按策略 `expire_promo` 转换，清空到期时间并写 `promo.expire` 审计（记录前后值）；策略未配置转换时只清空到期时间。
- `GET/PUT /api/v1/staff/promo-policy`：`staff.settings` 权限 + CSRF + `revision` 乐观锁（冲突 409）；全站促销结束时间必须是未来。
- 上传时若单种促销为 `none` 且策略启用随机促销，按命中率抽取一次写入 `promo`；`promo_source` 标记来源。
- 站务种子编辑支持 `promo_ends_at`（必须晚于当前时间），改促销时 `promo_source` 归为 `torrent`。
- 测试：`test/promo.test.ts` 22 项，覆盖系数、三种叠加模式、全站到期失效、大种子自动促销、随机抽取命中/未命中、策略默认值与乐观锁、接口权限/CSRF/409/过去时间拒绝、浏览展示与结算一致、到期转换与审计、未配置转换时只清空。
- Docker 后端 typecheck、44 文件 306 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-d2.db`，原生 31131/31132，原站未触碰）：ego-browser 验证默认全关、启用全站 free 后 8 条种子全部显示 FREE 且 title 标「来自全站活动」、API 确认 `promo:"none"` 但 `effective:"free"`（来源 site）、切 `stack` 模式保存成功、关闭后恢复混合原值、到期转换策略设为 50、种子编辑页可设到期时间且 payload 正确落库、390px 无横向溢出。
- 到期转换的真实执行在隔离库用 `runPromoExpiry` 跑了一次：`free` → `50`，`promo_source` 变 `auto`，审计 `{"before":"free","after":"50","converted":true}`。
- 截图：`_screenshots/d2-promo-default.png`、`d2-promo-site-free.png`、`d2-browse-site-free.png`、`d2-promo-stack.png`、`d2-torrent-edit-promo.png`、`d2-torrent-promo-ends.png`、`d2-promo-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 工具踩坑：ego-browser 的 `page.fill()` 对 `datetime-local` 不会触发 React 的 onChange，导致按钮仍显示「没有变更」。改用原生 value setter + `input`/`change` 事件后正常。这是测试工具限制，不是应用缺陷。
- 未做（留给 D3）：置顶（一级/二级 + 背景色）、自动热门、匿名发布、移动分区批量操作、种子删除/恢复。

## D3a 置顶、匿名发布、软删除与恢复（2026-11-28）

- 提交：backend `9b9f2d7` / frontend `d2df48b`。后端后续补修：站务详情不过滤 `deleted_at`、已删除禁止编辑。
- 迁移042新增 `torrents.pin_level`（0/1/2）、`pin_note`、`anonymous`、`delete_reason` 与置顶索引。
- 置顶：`added_desc` 排序改为「`pin_level` 倒序 → 发布时间倒序」，二级优先于一级；浏览列表显示置顶徽章与悬浮说明。
- 匿名发布：`torrentSummary.uploader` 在匿名时为 null，`anonymous` 对外可见；**站务列表与详情仍显示真实发布者**，否则运营无法定位上传者。
- 软删除：`DELETE /staff/torrents/:id` 需 `torrent.delete` 权限 + 理由必填，写审计并给发布者发站内通知；删除后公开列表、详情、RSS、首页全部不可见。`POST /staff/torrents/:id/restore` 恢复。
- 权限分项：置顶需 `torrent.pin`、匿名需 `torrent.anonymous`、删除需 `torrent.delete`，与 `staff.review` 解耦。契约 `PERMISSIONS` 补上 `torrent.*` 键（此前只有字符串字面量，TS 无法引用）。
- **修掉一个真实权限绕过**：置顶/匿名的权限检查原先写在「值有变化」分支里，于是把值设成与当前相同即可绕过检查。改为权限判断先于变更判断，并补了回归用例。
- 站务详情不再过滤 `deleted_at`（否则删除后打不开编辑页，无法恢复）；已删除种子编辑返回 409 `torrent_deleted` 而不是 404，让用户知道「先恢复再编辑」。
- 测试：`test/torrent-pin-anonymous.test.ts` 10 项，覆盖置顶排序优先级、越界拒绝、无 pin 权限时内容改动仍允许、匿名对外隐藏但站务可见、删除后公开不可见+通知+审计、`status=deleted` 可查、恢复后可见、重复删除/恢复 409、权限与 CSRF、RSS 与首页不含已删除、已删除详情可打开但编辑被拒。
- Docker 后端 typecheck、45 文件 316 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-d3.db`，原生 31141/31142，原站未触碰）：ego-browser 验证编辑页置顶/匿名/删除控件齐全、二级置顶后浏览页该种子排首位且带置顶标记、匿名保存后公开详情 `uploader:null` 且刷新保持、删除后公开详情 404 且编辑页显示「已删除」与原因、恢复后公开详情 200、列表状态筛选含「已删除」、匿名徽章正确、390px 无横向溢出。
- 截图：`_screenshots/d3-torrent-pin-anon.png`、`d3-browse-pinned.png`、`d3-torrent-anonymous.png`、`d3-delete-confirm.png`、`d3-deleted.png`、`d3-torrents-list.png`、`d3-torrent-edit-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 工具踩坑：React 受控 `checkbox`/`datetime-local`/`textarea` 用 `page.fill()` 或原生 setter 都不会触发 onChange，必须用 `page.click()` 走 CDP 真实输入事件。上一轮 D2 记录里说「原生 setter + input 事件可行」对 checkbox 不成立，此处更正。
- 未做（留给 D3b/D3c）：自动热门、移动分区批量操作、技术信息/文件树/NFO/MediaInfo、多 Tracker URL、客户端策略、SeedBox、速度档、announce 日志、死种清理。

## D3b 自动热门与批量移动分区（2026-11-28）

- 提交：backend `3c9c432` + `2377dc4` / frontend `8167b99`。
- 迁移043新增 `torrents.hot`、`torrents.hot_source`（auto/manual）、`hot_policy` 单行策略表（默认关闭）。
- 热门判定口径 `seeders * 3 + completed`：做种数权重更高，避免只按下载完成数选出「下完就跑」的死种。排序在应用层做，跨库无需计算列。
- 三条硬约束：人工标记（`hot_source = manual`）永不被自动重算覆盖；只处理 approved 且未删除的种子；策略关闭时只清 auto 标记。
- `GET/PUT /api/v1/staff/hot-policy`（`staff.settings` + CSRF + revision 乐观锁）与 `POST /staff/hot-policy/recompute`（立即重算 + 写审计）；`PUT /staff/torrents/:id/hot` 人工标记需 `torrent.pin`。
- 调度器在 warnings 任务里顺带重算热门（每 5 分钟）；`homeResponse` 新增 `hot` 列表，首页按需渲染「热门」板块，策略关闭时板块不出现。
- 批量移动 `POST /staff/torrents/bulk-move`（`staff.settings`）：逐个处理而不是一条 UPDATE，因为换分区后必填字段会变，需要按目标分区校验；单条失败不影响其余，返回 `skipped` 与原因。
- 测试：`test/hot-and-bulk.test.ts` 14 项，覆盖默认关闭、revision 冲突、评分排序与 max_marked、min_seeders 过滤、关闭时保留人工标记、自动不覆盖人工、接口权限/CSRF/409/重算审计、人工标记权限、首页 hot 列表、批量移动的必填字段跳过与分类归属校验。
- Docker 后端 typecheck、46 文件 330 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-d3b.db`，原生 31151/31152，原站未触碰）：ego-browser 验证热门设置默认关闭、启用并放宽阈值后重算标记 5 个、首页出现「热门」板块与热门徽章、批量移动勾选 2 个后出现批量面板、移动到 ebook 时正确跳过缺「语言」的种子并显示原因、同分区移动成功 1 个、390px 无横向溢出。
- **修掉一个 UX 缺陷**：批量移动成功后 `router.refresh()` 会重建组件，`moveResult` state 丢失，用户看不到操作结果。改为结果先写入 sessionStorage、挂载时读回并显示一次（不写进 URL，避免把操作结果塞进可分享链接），且结果面板不再依赖「有选中项」才显示。
- 截图：`_screenshots/d3b-hot-default.png`、`d3b-hot-enabled.png`、`d3b-home-hot.png`、`d3b-bulk-selected.png`、`d3b-bulk-result.png`、`d3b-hot-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 未做（留给 D3c）：技术信息/文件树/NFO/MediaInfo、多 Tracker URL、客户端策略、SeedBox、速度档、announce 日志、死种清理。

## D3c Tracker 运营：客户端识别、announce 日志、死种清理、多 Tracker（2026-11-28）

- 提交：backend `030c0d0` + `49fd1ca` / frontend `e666a7a`。D 阶段至此完成。
- 迁移044新增 `peers.client_name/client_family`、`torrents.dead_at`、`announce_logs`、`tracker_urls`、`tracker_settings`（策略默认全关）。
- `src/tracker/client-id.ts`：从 peer_id 十六进制前缀识别客户端（qBittorrent/Transmission/Deluge/uTorrent/KTorrent/rtorrent 等），并解出版本号。**识别不出返回 unknown，不猜测**。输入按原始字节处理，不做 UTF-8 解码。
- 客户端信息在 `upsertPeer` 三个分支（更新/插入/并发冲突回退）都会写入，版本升级后下次 announce 即刷新。
- announce 日志默认关闭；开启后按 `announce_log_retention_days` 保留，由定时任务清理。热路径写库开销大，所以不在默认开启。
- 死种清理：判定 `seeders=0` 且 `leechers<=dead_min_seeders` 且发布时间早于 `dead_after_days`；`mark` 只打标记（列表显示「死种」仍可见），`delete` 走软删除（可恢复），都写审计。热门列表已排除死种。
- 多 Tracker 地址：`GET/POST/PUT/DELETE /staff/tracker-urls` + 公开 `GET /api/v1/tracker-urls`（只返回启用的）。协议只允许 http/https/udp，URL 唯一。
- 新增 `GET /staff/client-stats`（按家族聚合，leechers = peers − seeders）与 `GET /staff/announce-logs`（游标分页）。
- **修掉一个跨模块缺陷**：策略保存原先直接 `{...current, ...patch}` 合并，越界值会真的落库（只有读取时才纠偏）。`tracker/policy.ts`、`lib/hot.ts`、`lib/promo-policy.ts` 三处统一改为写入时也走 `parsePolicy` 收敛。这是写 D3c 测试时发现的，D2/D3b 的代码同样受影响。
- 测试：`test/tracker-ops.test.ts` 18 项，覆盖客户端识别（含 unknown 不猜测）、策略默认值与 revision 冲突、越界值收敛、死种 mark/delete 两种处理、有做种不清理、重复不重复处理、日志保留期清理、接口权限/CSRF/409、Tracker 地址创建去重协议校验上下线删除、客户端统计聚合、announce 日志分页与权限、announce 写入客户端信息。
- Docker 后端 typecheck、47 文件 348 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-d3c.db`，原生 31161/31162，原站未触碰）：ego-browser 验证页面五个板块齐全且默认全关、添加备用 Tracker 地址后列表与公开接口都可见、死种清理 `marked 1` 且浏览页出现死种徽章、真实 announce（手工构造原始字节 query）后日志与客户端统计都显示 `qBittorrent 4.6`、390px 无横向溢出。
- 截图：`_screenshots/d3c-tracker-default.png`、`d3c-tracker-url.png`、`d3c-dead-cleanup.png`、`d3c-browse-dead.png`、`d3c-tracker-with-data.png`、`d3c-tracker-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 工具踩坑（再次确认）：React 受控输入必须用 `page.keyboard.type()` 或 `page.click()` 触发真实输入事件；`page.fill()` 与原生 value setter 对受控组件都不生效。
- D 阶段未做：技术信息/文件树/NFO/MediaInfo 展示、SeedBox、上传/下载速度档、客户端黑白名单（当前只做识别与统计，未做拦截）。

## E1 每日签到（2026-11-28）

- 提交：backend `95df4bf` + `e579784` / frontend `a93251c`。
- 迁移045新增 `checkin_policy`（默认关闭）与 `checkin_records`；`(user_id, day)` 唯一索引直接表达「一天只能签一次」。
- **日期按基准时区存成 `YYYY-MM-DD` 字符串**，不存时间戳：用时间戳会让「今天」在跨时区/夏令时下产生歧义，也无法直接做唯一约束。默认东八区（480 分钟），可配。
- 连续天数由「昨天是否有记录」逐日回溯推导，不额外维护计数器 —— 补签后连续天数自动重算，不需要修复脚本。
- 奖励模型：首日 `base`，连续每天 `+increment`，上限 `max`；断签重置为 base。另有阶梯奖励（连续到指定天数当天额外发一笔）。
- 补签：只能补今天之前、最近 30 天内、无记录的日期；按当时应有的连续天数计奖励，扣补签费，写**两条账本**（`checkin_makeup_fee` 与 `checkin`）便于审计区分。
- 冻结保护：收益冻结期间不能签到/补签（与兑换一致）；账号非 active/suspended 拒绝。
- 并发：签到与补签都在事务内先查后写，并用唯一索引兜底，重复请求返回 409 `already_checked_in`。
- 接口：`GET/POST /me/checkin`、`POST /me/checkin/makeup`、`GET/PUT /staff/checkin-policy`（`staff.settings` + CSRF + revision 乐观锁）。未登录读状态只返回 `enabled`，不泄露他人数据。
- 测试：`test/checkin.test.ts` 19 项，覆盖时区切日与跨月跨年、奖励递增与上限、阶梯只在命中日发、策略默认值与越界收敛/冲突、签到幂等、连续与断签重置、冻结拒绝、状态接口的今日/明日预告、补签扣费与两条账本、补签的今天/未来/超期/重复/余额不足边界、接口权限与 CSRF。
- Docker 后端 typecheck、48 文件 367 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-e1.db`，原生 31171/31172，原站未触碰）：ego-browser 验证设置页默认关闭与前 8 天奖励预览、启用后 `/me/bonus` 出现签到卡片与日历、实际签到余额 7714→7724 且刷新后保持、连续 7 天命中阶梯时奖励 22+20=42 且账本记「连续 7 天（含阶梯奖励 20）」、390px 无横向溢出。
- **修掉一个缓存缺陷**：`/me/bonus` 在 Next dev 模式下会缓存 RSC 结果，签到后立刻刷新仍显示旧状态（streak 1 而非 7）。给页面加 `fetchCache = "force-no-store"` 明确声明不可缓存。生产构建下 `force-dynamic` 本已足够，但 dev 模式会误导验收，所以显式声明。
- 截图：`_screenshots/e1-checkin-policy.png`、`e1-checkin-enabled.png`、`e1-checkin-user.png`、`e1-checkin-done.png`、`e1-checkin-streak.png`、`e1-checkin-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- E 阶段剩余：勋章、收藏/好友/屏蔽、付费种子/认领、公式预设/邀请奖励/商店补缺、H&R 运营能力。

## E2 勋章（2026-11-28）

- 提交：backend `462bd2f` + `a80c2c4` / frontend `3dac322`。
- 迁移046新增 `medals`、`user_medals`（`(user_id, medal_id)` 唯一）、`medal_policy`（默认关闭，佩戴上限默认 3）。
- **同一勋章不重复持有**：重复发放按「续期」处理（取较晚的过期时间；永久不会退化成有期限），不插新行 —— 否则佩戴状态与过期时间会有多份真相。
- **加成按乘数相乘**：两枚 ×1.1 等于 ×1.21，与站内促销/等级倍率语义一致。只有「佩戴中 + 未过期 + 勋章启用」的条目参与。
- 加乘位置在**公式结果之后**相乘（`bonus.ts` 两处结算路径）：公式仍只管基础产出，改公式不该影响已发勋章的收益。
- 佩戴上限精确到边界：达到上限拒绝并返回当前上限，不静默替换最早佩戴的勋章 —— 用户应明确知道自己换下了什么。
- 策略关闭时乘数恒为 1，且不能佩戴（关闭意味着整体失效，而非保留已发效果）。
- 过期处理：定时任务 `expireWornMedals` 取消过期勋章的佩戴，避免过期勋章继续占佩戴位。
- 接口：`GET /me/medals`、`PUT /me/medals/wear`、`GET /users/:name/medals`（公开只返回佩戴中）、`GET/POST /staff/medals`、`PUT /staff/medals/:slug`、`POST /staff/medals/grant`、`POST /staff/medals/revoke`、`GET/PUT /staff/medal-policy`。
- 测试：`test/medals.test.ts` 18 项，覆盖策略默认值与越界收敛/冲突、slug 重复、更新、首次发放与续期（含永久不退化成有期限）、撤销与重复撤销、佩戴上限边界、乘数相乘与未佩戴不计、策略关闭恒为 1、停用勋章立即不参与、过期不能佩戴且乘数归 1、公开主页只暴露佩戴中、接口权限与 CSRF。
- **修掉一个测试隔离缺陷**：勋章用例共享同一测试库，佩戴位会跨用例累积导致误报 `wear_limit_reached`。加 `beforeEach` 清空该用户持有记录；另有一条用例依赖前序数据，改为自己造数据。
- Docker 后端 typecheck、49 文件 385 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-e2.db`，原生 31181/31182，原站未触碰）：ego-browser 验证管理页四板块齐全且默认关闭、启用后用真实键入创建 ×1.2 勋章并发放给 axue、用户设置页出现「我的勋章」与「佩戴 0/3」、点佩戴后显示「佩戴中」与「魔力产出 ×1.20」、`medalMultiplier` 实测 axue=1.2 其余=1、关闭策略后回到 1、390px 无横向溢出。
- 截图：`_screenshots/e2-medals-admin.png`、`e2-medal-created.png`、`e2-medal-granted.png`、`e2-medals-user.png`、`e2-medal-worn.png`、`e2-medals-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 环境记录：本轮 Docker 拉取 npm 包时多次 `ECONNRESET`，改用不重装依赖的临时 compose（复用 `kyokkoupt-test_backend_node_modules` 卷 + 重新链接 `vendor/contracts`）跑完四库矩阵；已确认 MySQL/MariaDB/PostgreSQL 三个真实执行。临时 compose 文件已删除，未提交。
- E 阶段剩余：收藏/好友/屏蔽、付费种子/认领、公式预设/邀请奖励/商店补缺、H&R 运营能力。

## E3 收藏（2026-11-28）

- 提交：backend `03e6321` + `a428c13` / frontend `585d279`。
- 迁移047新增 `favorites`，`(user_id, torrent_id)` 唯一索引 —— 并发点两次由数据库直接拒绝，不需要应用层加锁。三个索引分别服务「我的收藏分页」「按种子聚合热度」「唯一约束」。
- 只允许收藏 `approved` 且未删除的种子；取消收藏与重复收藏都**幂等**，避免前端重试时出现无意义的 404。
- **种子下架后收藏记录保留**，列表返回 `unavailable: true` 并显示「已下架」占位行 —— 直接删记录会让用户以为收藏无故消失。
- `torrentSummary` 新增 `favorite_count`；列表/详情用**批量查询**填充（`favoriteCountsFor`），不做逐行子查询（20 条列表会变成 20 次额外查询）。
- 接口：`GET/PUT /torrents/:id/favorite`（未登录可读状态与总数，写需登录 + CSRF）、`GET /me/favorites`（游标分页 + total）。
- 测试：`test/favorites.test.ts` 10 项，覆盖重复收藏/取消幂等、未登录只读总数、拒绝非 approved/已删除、多用户计数累加、接口 CSRF 与 401、列表分页与「最近优先」、下架条目仍返回且标 unavailable、列表与详情带出 favorite_count。
- **修掉一个真实缺陷**：`favorite_count` 只写进了 row 对象却没作为第 5 个参数传给 `toTorrentSummary`，导致 zod 校验时该字段缺失被剥离。本地测试因 `node_modules` 里的旧契约副本「碰巧」通过，是 Docker 四库矩阵暴露的。已改为显式传参。
- Docker 后端 typecheck、50 文件 395 测试（含四库矩阵）、build 通过；前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-e3.db`，原生 31191/31192，原站未触碰）：ego-browser 验证未登录详情页显示「收藏」并指向登录、登录后点收藏变「已收藏 1」且刷新保持、我的收藏页 1 条、把种子置为已删除后收藏页显示「已下架」且总数不变、取消收藏后回到空状态、390px 无横向溢出。
- 截图：`_screenshots/e3-favorite-anon.png`、`e3-favorite-added.png`、`e3-favorites-list.png`、`e3-favorite-unavailable.png`、`e3-favorites-empty.png`、`e3-favorite-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- **环境问题（影响验收可信度，已记录）**：本机 `node_modules/.pnpm` 里存的是 `vendor/contracts` 的**副本**而非符号链接，因此本地 typecheck 与测试可能用到旧契约。本轮起在 Docker 矩阵里显式把 `vendor/contracts`、`vendor/config` 复制进 pnpm 副本并清 `.vite` 缓存后再跑，避免误判。建议后续统一用 Docker 作为唯一判据。
- E 阶段剩余：好友/屏蔽、付费种子/认领、公式预设/邀请奖励/商店补缺、H&R 运营能力。

## E5-a 捐赠记录与支付网关接口（2026-11-29）

- 提交：backend `b1591ac` / frontend `e2af4e3`。
- **明确边界：本项目不接法币资金流。** 只提供捐赠记录、人工记账与一份**空的网关适配器接口**，
  日后接入 Stripe/支付宝时实现 `PaymentGateway` 并改 `resolvePaymentGateway` 即可，其余流程不动。
- 迁移048新增 `donations` 与 `payment_settings`（默认关闭）。
- **金额用「最小单位整数 + 小数位数」**（`amount_minor` + `amount_scale`），不用浮点：
  CNY=2、JPY=0、KWD=3，只存"分"会让后两者算错。展示由 `formatAmount` 整数拼接，不经除法。
- 记录字段齐全：`provider`、`provider_ref`（外部单号）、`method`（支付方式文本）、`currency`、
  `amount_minor/scale`、`note`、`paid_at`、`reviewed_by`、`donor_granted_at/expires_at`。
- 幂等：
  - `(provider, provider_ref)` 唯一索引，回调重试不会重复入账；
  - 已 `paid` 的记录再次标记返回 `duplicate: true`，**不重复授予权益**。
- 权益授予走 `user_permission_overrides`（`user.donor`，grant + 可选 `expires_at`），
  与站内其他权限同一套机制，不引入第二套"捐赠者"标记。永久（null）不会被限期覆盖；
  重复授予取较晚到期时间。另提供回收接口（退款场景）。
- 默认 `auto_grant_donor = false`：退款/拒付时回收困难，所以默认人工确认后再授予。
  可在策略里改成自动，并配置授予天数。
- 状态流转受控：已取消不能标记已付；已付不能取消（需走退款流程），避免账目自相矛盾。
- 网关状态与"捐赠功能是否开启"是两件事：`gateway.configured` 独立返回，
  未接入时前端明确显示"人工记账"，`checkout_url` 为 null，`/payments/webhook` 返回 **501**，
  不假装成功。webhook 用独立作用域安装保留原始请求体的 JSON 解析器（签名通常基于原始字节）。
- 测试：`test/donations.test.ts` 24 项，覆盖金额格式化（含 0.1+0.2 这类浮点对照）、
  空网关拒绝伪造签名、策略默认值/冲突/越界收敛/上下限倒置纠正、金额上下限与币种校验、
  创建意向、幂等入账、外部单号冲突、取消与已付互斥、权益永久/限期/续期/回收、
  接口权限与 CSRF、站务列表字段（snake_case）、webhook 501、策略乐观锁。
- Docker 后端 typecheck、51 文件 419 测试（含 MySQL/MariaDB/PostgreSQL 真实执行）、build 通过；
  前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-e5a.db`，原生 31201/31202，原站未触碰）：ego-browser 验证
  默认关闭、网关显示"未接入/人工记账/501"、启用后用户提交 200.00 意向、
  站务列表显示待确认与备注、确认收款（填单号 ALI-QA-001 + 方式支付宝 + 勾选授予权益）
  后变为已付款且权益显示"永久"、出现"回收权益"按钮、390px 无横向溢出；
  直接 curl webhook 返回 501。数据库核对：`donor_expires_at` 为 null（永久）、
  `user_permission_overrides` 有 `user.donor` grant 记录。
- **修掉两个真实缺陷**：
  1. `listStaffDonations` 返回 camelCase（`userId`/`reviewedByName`）而契约是 snake_case，
     导致 zod 校验失败 500。原测试只在空列表下断言，掩盖了它 —— 已补"带数据"的列表用例。
  2. 测试隔离：`beforeEach` 只关 `enabled` 不重置整份策略，前一用例改过的 `amount_scale`
     污染后续金额断言（期望 `100.00` 得到 `1.0000`）。已改为整体重置为默认值。
- 更正 E3 记录中的一处误判：`node_modules/.pnpm` 里的契约是**硬链接**（同 inode），
  并非"副本"，本地从未读到旧契约。E3 那次 Docker 失败的真实原因是
  `backend_node_modules` 卷里的 **Vite 转换缓存**（`.vite`）；矩阵运行前清掉即可。
- 截图：`_screenshots/e5a-donations-default.png`、`e5a-donation-pending.png`、
  `e5a-donation-paid.png`、`e5a-donations-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 未做（留给后续）：`/me/donations` 用户侧页面（当前只有 API）、真实网关适配器、
  退款自动回收权益、捐赠与魔力/邀请额度的兑换比例。

## 转种链接预填（2026-11-29）

- 提交：frontend `88b0f5f`。纯前端改动，无后端契约变化。
- 支持 URL fragment 预填上传表单，兼容两种格式：
  1. **NexusPHP**：`/upload#separator#<base64>`，base64 解出是 URL 编码的
     `字段#linkstr#值#linkstr#字段#linkstr#值…`。
     **实测确认分隔符是 `#linkstr#`（不是我最初误读的 `#linksstr#`）**，
     且结构是「字段/值」交替，空值会产生连续分隔符。
  2. **本项目原生**：`/upload#<base64(JSON)>`，键名直接用表单字段名，
     支持嵌套 `meta` 对象（展开为 `meta.<key>`）。
- 实现：`frontend/lib/upload-transfer.ts`（`parseTransferHash` + `buildPrefill`），
  在 `components/upload-form.tsx` 挂载时与 `hashchange` 时应用。
- 字段映射：先按字段 key、`<key>_sel`、`meta.<key>` 与别名表查找；
  选项型字段做大小写不敏感匹配，并有值别名（H264/H.264/AVC → x264、HEVC → x265 等）；
  匹配不上时用标题正则兜底推断分辨率/来源/编码。
- 分区推断：显式 `section` 优先；否则按「能匹配到多少个分区字段」打分选最高分，
  避免把影视种子塞进游戏分区。
- **信息不丢失**：未识别字段统一收进描述末尾的「转种参考信息」块；
  已出现在描述里的值、空值、`0`/`false` 占位值不重复追加；
  描述总长上限 20000 字符，防止超大 payload 撑爆界面。
- 安全：只预填、**不自动提交**；所有值截断（短字段 255、长文本 20000）并剔除控制字符；
  fragment 超过 512KB 直接忽略；解析失败给明确提示而不是静默。
- **修掉一个真实缺陷**：初版只在 `useEffect([sections])` 里应用，
  但用户在本页地址栏粘贴带 fragment 的链接时浏览器只做**同文档导航**、不重载页面，
  effect 不会重跑，预填完全不生效。已改为同时监听 `hashchange`。
  （从站外点链接是新加载，所以初版看起来"能用"，只有粘贴场景失败。）
- 验证：用 Node 24 直接跑 `.ts`（`node lib/upload-transfer.ts` 依赖的类型剥离）做了
  解析器单测式检查，覆盖 NexusPHP 结构、原生 JSON、6 类异常输入（空串、`#`、
  `#separator#`、非 base64、`####`、超长）与标题兜底推断。
- ego-browser（隔离站 31202）：同页改 hash 触发预填成功（预填 6 项、3 项未识别进参考块）、
  坏链接显示「无法解析」、原生 JSON 格式正确切到 game 分区并填 platform、
  390px 无横向溢出。
- 截图：`_screenshots/transfer-prefill.png`、`transfer-prefill-mobile.png`。
  **当前模型不支持读图，截图未做视觉复核**。
- 未做：反向生成转种链接（导出按钮）、NexusPHP `poster`/`mediainfo_cmct` 等字段的
  专门渲染（目前统一进参考块）。

## 富文本双格式与转种文件交付（2026-11-29）

- 提交：frontend `c678bc1`。
- **Markdown + BBCode 双兼容**：新增 `frontend/lib/bbcode.ts`，先把 BBCode 归一成 Markdown，
  再交给已有的 `react-markdown` 渲染。
  - 理由：本站已有 Markdown 渲染器且默认不渲染原始 HTML；归一后只需维护一套样式与一套安全边界，
    不必为 BBCode 引入第二个渲染器或 `rehype-raw`。
  - 覆盖：`[b] [i] [u] [s]/[del] [url]/[url=] [img] [quote]/[quote=] [list]/[list=1] [code]/[pre]/[php]/[mediainfo]/[nfo] [hr]`，
    以及 `[size] [color] [font] [center] [spoiler]` 等无 Markdown 对应语义的标签（去标签保留文字）。
  - 链接与图片**只允许 http/https**，`javascript:` / `data:` 退化为纯文本。
  - 代码块先占位再还原，围栏长度按内容里最长反引号串 +1，避免提前闭合。
  - 纯 Markdown 内容原样通过（转换器幂等），不影响现有数据。
- **转种可以带 .torrent 文件**：payload 内嵌 base64（`torrent` / `torrent_b64` + 可选 `torrent_name`），
  打开 `/upload#…` 时文件**已经出现在输入框里**（发布仍需用户自己点）。
  - 同时实现 `input.files` 赋值，否则原生控件仍显示"未选择文件"，用户会以为没转成功。
  - 支持三种交付方式，均已实测：URL 内嵌 base64、`kyokkou:transfer` 自定义事件、标准 DOM 自动化
    （`DataTransfer` 赋值 + `change` 事件，auto_feed_js 用的就是这一种）。
  - 为此把 `components/ui/field.tsx` 的 `Input` 改为 `forwardRef`，上传页需要拿到原生 input。
- **按用户要求去掉所有"猜测/兜底"**（这是本轮最重要的修正）：
  - 删除按标题正则推断分辨率/来源/编码的 `guessFromName`；
  - 删除编码值别名表（`H264`→`x264` 这类语义猜测）与前缀匹配；
  - 删除按「命中字段数」打分推断分区，改为**只在 payload 显式给出 `section` 时才映射分区字段**，
    否则不动分区、全部字段进参考块，并提示"链接未声明分区，请手动选择"；
  - 删除格式嗅探：`#separator#` 前缀决定 NexusPHP 格式，否则按本项目 JSON 解析，
    失败即返回 null，不再"试试另一种解码"。
  - 保留的唯一归一化是**大小写**：`1080P` 视为 `1080p`（选项匹配忽略大小写，返回原始选项写法）。
- 验证：Node 24 直跑 `.ts` 做了解析器检查 —— NexusPHP 无 section（`needsSection: true`、不填 meta、
  字段全进参考块）、原生 JSON 含 section 与内嵌种子（正确取字节）、
  选项值不匹配时不填（`1080P` 在忽略大小写下能匹配，`H.265` 不匹配 `x265` 而进参考块）、
  6 类错误格式均返回 null、BBCode 全标签转换与危险协议过滤、纯 Markdown 原样通过。
- ego-browser（隔离站 31201/31202）：
  - 内嵌 base64 → 输入框显示 `qa-transfer.torrent`（14 B），section/meta/name 正确预填，提示"已载入种子文件"；
  - `kyokkou:transfer` 事件 → 文件挂上；
  - `DataTransfer` + `change` → 文件挂上；
  - 用站务接口把 /t/1 描述改成 BBCode 后，页面渲染出 `strong/em/del/blockquote/a/li×2/code/hr`，
    **无裸露方括号标签**；验证后已把描述还原为原文；
  - 390px 无横向溢出。
- 截图：`_screenshots/transfer-with-file.png`、`transfer-with-file-mobile.png`、`bbcode-rendered.png`。
  **当前模型不支持读图，截图未做视觉复核**。
- 未做：反向生成转种链接（导出按钮/复制按钮）、`[img]` 走图床转存、BBCode 之外的第三方格式（如 HTML 简介）。

## E4 好友与屏蔽（2026-11-29）

- 提交：backend `a42214c` / frontend `ce240a6`。
- 迁移049新增 `friendships`（requester/addressee + `pending`/`accepted`，`(requester, addressee)` 唯一）
  与 `user_blocks`（单向屏蔽，`(blocker, blocked)` 唯一）。
- **好友关系只存一行**，不做双向各存一行：双向写会在并发下留下「半条关系」。
  「我的好友」从两个方向查再合并去重。
- 状态机单向推进：`none → pending_out（对方视角 pending_in）→ friends`。
  反向申请不自动接受，返回 409 `request_incoming` 提示去申请列表确认 —— 自动接受等于替用户做决定。
- 删除入口统一：删好友 / 取消自己发出的申请 / 拒绝收到的申请走同一个 `DELETE`。
  不存在关系时幂等返回。
- **屏蔽是单向的，且会终止既有关系**：屏蔽时在同一事务里删除两边的好友与待处理申请。
- **隐私语义**：被任意一方屏蔽时，双方在对方视角下「不存在」——
  主页、`/users/id/:id`、`/users/:id/clients`（IP/客户端信息）一律 404。
  不是隐藏按钮，避免通过主页存在性反推「我被谁拉黑了」。匿名访问不受影响。
- 接口：`GET/POST /users/:name/friendship`、`POST /users/:name/friendship/accept`、
  `DELETE /users/:name/friendship`、`POST/DELETE /users/:name/block`、`GET /users/:name/friendship`、
  `GET /me/friends`。全部只需登录 + CSRF。
- 测试：`test/friends.test.ts` 16 项，覆盖申请→接受→互为好友（并断言只存一行）、
  重复申请/已是好友/反向待确认三种拒绝、加自己与不存在用户、删除幂等、取消申请、
  屏蔽终止好友并能重新申请、屏蔽后双向不可申请、屏蔽/解除幂等、不能屏蔽自己、黑名单列表、
  主页 404 双向与匿名不受影响、接口全流程、CSRF/401。
- **修掉一个 UX 缺陷**：屏蔽成功后 `router.refresh()` 会让当前主页立刻 404（隐私语义是双向的），
  用户被踢到一个 404 页且无法就地解除屏蔽。改为屏蔽成功后跳转 `/me/friends`，
  在黑名单里解除 —— 行为与「屏蔽后互相不可见」的语义一致。
- Docker 后端 typecheck、52 文件 435 测试（含 MySQL/MariaDB/PostgreSQL 真实执行）、build 通过；
  前端 typecheck、build 通过。契约 SHA256 一致。
- 隔离 QA（新库 `qa-e4.db`，原生 31211/31212，原站未触碰）：ego-browser 验证
  用户主页出现「加好友」→ 点后变「已发出申请/取消申请」→ 好友页四个板块齐全且出现发出的申请
  → 对方好友页出现收到的申请并接受 → 双方成为好友 → 屏蔽后跳转 `/me/friends` 且黑名单出现该用户
  → 被屏蔽者访问对方主页得到「页面不存在」→ 解除屏蔽后黑名单恢复为空 → 390px 无横向溢出。
- 截图：`_screenshots/e4-friend-requested.png`、`e4-friend-accepted.png`、`e4-blocked.png`、
  `e4-blocked-404.png`、`e4-friends-mobile.png`。**当前模型不支持读图，截图未做视觉复核**。
- 未做：好友动态/时间线、好友分组、屏蔽的连带效果（评论/私信在 F 阶段实现后再接入）、
  好友数量上限、好友专属可见内容（目前只做主页可见性）。

## E7 · H&R 运营能力（schema 50）

### 之前的状态
只有 `lib/hnr.ts` 的三个函数（`loadHnrPolicy` / `evaluateHnr` / `settleHnr`），
站务**看不到任何 H&R 记录**，也不能豁免；策略只能改 seed。用户只能在魔力值商店用消除卡，
看不到「哪颗种子差多少、什么时候到期」。

### 本次补齐
- 迁移 `050_hnr_pardon`：`hnr_obligations` 增加 `pardoned_by` / `pardon_reason`。
  原来只有 `resolved_at`，答不出「谁因为什么豁免的」；处罚类动作必须可追溯。
- 状态机保持 4 态，`pardoned` 直接复用 varchar(16)，不新增枚举列。
- `lib/hnr.ts` 新增：
  - `listHnrPolicies`：全局 + 各分区，带 `section_slug/section_name`；
  - `saveHnrPolicy`：按分区 upsert，分区不存在报 404（不静默建分区）；
  - `listHnrObligations`：状态/用户名/分区筛选 + id 倒序游标分页；
    `counts` 是**全量**统计，不受筛选影响，用于页头「待处理 N 条」；
  - `pardonHnrObligations`：逐条条件更新（`where status in (inspecting, unreached)`），
    并发下只有一个请求能改成 pardoned；每条写 `hnr.pardon` 审计；
  - `listMyHnr`：用户视角列表 + 待处理计数。
- 接口：
  - `GET /me/hnr`（登录即可）
  - `GET /staff/hnr/policies`、`PUT /staff/hnr/policies`（读 `staff.users`，写 `staff.settings` + CSRF + 审计）
  - `GET /staff/hnr/obligations`、`POST /staff/hnr/obligations/:id/pardon`、
    `POST /staff/hnr/obligations/pardon-bulk`、`POST /staff/hnr/settle`（均 `staff.users` + CSRF + 审计）
- 前端：`/me/hnr`（进度条 + 状态 + 截止时间 + 商店消除卡引导）、
  `/staff/hnr`（策略卡片 + 义务表 + 筛选 + 单条/批量豁免 + 立即结算）。
  导航由后端按权限生成：用户侧「我的 → H&R」，站务侧「运营 → H&R 管理」。

### 设计取舍
- **豁免理由必填（≥2 字）**，与审核台/举报处理一致；`reached` 与已 `pardoned` 的返回 skipped 而不是报错，
  批量操作里「部分失败」不能中断其余记录。
- **`include_rate` 接线为百分比，与 `min_download` 取较大值（两道门槛都要满足）**。
  用户确认单位是「百分比、按种子自身大小」，所以 `requiredDownloaded = max(size * rate / 100, min_download)`。
  两个参数因此各有明确分工：
  - `include_rate`：按比例自适应大小（100 = 下完整颗种子才欠义务）；
  - `min_download`：绝对下限，小种子不追究。
  任一填 0 就等于关掉那道门槛；`include_rate` 超过 100 收敛到 100。
  比例结果向上取整（`ceil`），避免 1/3 这类比例差一字节永远不触发。
  实现是纯函数 `hnrDownloadThreshold(policy, torrentSize)`，可单测、不依赖 DB。
- **`exempt_json` 已接线，按用户 id 与按等级 slug 两种都支持**（用户确认"两者都支持"）。
  存储形状固定为 `{"users":[1,2],"classes":["vip"]}`；损坏/旧格式/数组/字符串一律当空名单 ——
  配置读不懂时宁可不豁免，也不凭空豁免半个站。两个列表都空时存 `null`。
  另发现 `classes.exempt_hr`（等级编辑页里的「免 H&R」）**建表后就一直是死开关**，
  一起接进同一个判定：等级级豁免 / 策略豁免等级 / 策略豁免用户，命中任一即不产生新义务。
- 策略只在**创建义务时**读取，已有义务保留创建时的 `required_seconds` / `deadline_at`，
  改策略不追溯历史 —— 已生效的处罚不能因为改配置而改变。

### 验收
- Docker 四库矩阵：`typecheck` + **53 文件 455 测试**（含 MySQL/MariaDB/PostgreSQL 真实执行）+ build 通过。
- `test/hnr-ops.test.ts` 21 项：策略 upsert 不重复建行、分区与全局并存、分区不存在 404、
  状态/用户名/分区筛选、counts 不受筛选影响、游标分页、单条/批量豁免、重复豁免与已达标跳过、
  理由过短拒绝、审计留痕、`/me/hnr` 只返回本人、权限矩阵（普通用户 403、只有 `staff.users`
  能看不能存、缺 CSRF 403）。
- 隔离 QA（`qa-e7.db`，原生 31001/31002）：ego-browser 走通
  改全局策略（1024 字节 / 10 天）→ 加 movie 分区策略 → 单条豁免 → 批量豁免 3 条 →
  立即结算 → 切用户看 `/me/hnr`。审计表核对 `hnr_policy.save ×3`、`hnr.pardon ×4`、`hnr.settle ×2`。
- 截图：`_screenshots/e7-staff-hnr.png`、`e7-staff-hnr-policy.png`、`e7-staff-hnr-pardoned.png`、
  `e7-staff-hnr-final.png`、`e7-me-hnr.png`。**当前模型不支持读图，截图未做视觉复核**。

### 浏览器验收时修掉的三个真 bug
1. 新增分区策略后卡片**不渲染** —— 渲染循环只遍历 `policies.items`，新草稿在 `drafts` 里没有对应行。
   改为「已有策略 + 本次新加草稿」合并成 `cards`。
2. 单条豁免按钮提示「先在上方填写豁免理由」，但理由栏只在勾选后才出现 → **死锁**。
   理由栏改为常驻，批量按钮按勾选数显示 `豁免所选 N 条`。
3. `reload()` 里 `setNotice(null)` 把刚设置的提示清掉，点完豁免/结算**看不到任何反馈**。
   改为先 `await reload()` 再 `setNotice(...)`。

### 未做 / 待决策
- 未做：按用户批量豁免（当前按记录 id）、H&R 申诉与站内信通知（未达标时自动发信）、
  H&R 排行/统计图、自动扣魔力值（当前只有消除卡手动清除）。

### 补记 · include_rate 接线（schema 未变，仍为 50）
- `evaluateHnr` 新增入参 `torrentSize`（由 `tracker/persist.ts` 传 `torrent.size`），
  触发判定改为 `downloaded >= hnrDownloadThreshold(policy, torrentSize)`。
- 契约 `hnrPolicy` / `updateHnrPolicyBody` 增加 `include_rate`（0–100 整数），
  站务页策略卡片从 4 个字段变 5 个，提示文案写清「两个都要满足」、「0 = 关闭该门槛」。
- 测试新增 7 项：两个门槛取较大值的两种情形、向上取整、任一为 0 的退化、
  超 100 收敛、整链路（没下够比例不产生、下够了产生、绝对下限生效）。
- 四库矩阵 463 项通过；前端 typecheck + build 通过；ego-browser 验证
  全局 `100% / 10GB` → 改成 `40% / 0` 保存成功，DB 与审计记录一致
  （`{"include_rate":40,"min_download":0,...}`），截图 `_screenshots/e7-hnr-include-rate.png`。

### E7 前端实现（frontend `ef9aa23`）
- `/me/hnr`：`components/hnr-list.tsx` 展示状态、进度条（`seeded/required`）、应做种时长、
  截止或解决时间；有待处理时顶部提示「继续做种到满 / 去魔力值商店用消除卡」，不在这里扣费。
- `/staff/hnr`：`components/hnr-admin-panel.tsx`
  - 策略卡片：全局 + 已配置分区；做种时间用**小时**输入、提交换算成秒（运维按小时思考）；
  - 未配置的分区以 `+ 分区名` 追加草稿卡片，保存后成为正式策略；
  - 只有 `staff.users` 没有 `staff.settings` 时输入与保存按钮全部禁用/隐藏，顶部说明原因；
  - 义务表：状态/用户名筛选、游标分页、行内单条豁免、勾选批量豁免、立即结算；
  - `reached` / `pardoned` 行不渲染勾选框，避免制造「必然被跳过」的无效操作。
- 验收：前端 `typecheck`、`build` 通过；ego-browser 走通策略保存、分区策略新增、
  单条/批量豁免、立即结算、`/me/hnr` 用户视角。

### 补记 · 豁免名单接线（schema 未变，仍为 50）
- `lib/hnr.ts`：
  - `parseHnrExemptions` / `serializeHnrExemptions`：只认 `{users, classes}`，去重排序；坏数据 → 空名单；
  - `isHnrExempt`：三个来源（`classes.exempt_hr` / 策略豁免等级 / 策略豁免用户）命中任一即豁免；
  - `evaluateHnr` 在「已达门槛且还没有义务」时调用，不是每次 announce 都查库；
  - **豁免只挡新建，已有义务照常结算**：事后把人加进名单不会自动抹掉历史处罚，
    符合"改配置不追溯"；要清历史用批量豁免（带理由 + 审计）。
- `saveHnrPolicy`：不存在的用户 id / 等级 slug 报 400（`exempt_user_not_found` / `exempt_class_not_found`），
  不静默丢弃 —— 否则运营以为加上了实际没生效。
- 契约：`hnrPolicy` 增加 `exempt_users[{id,username}]` / `exempt_classes[{slug,name}]`（读时解析成名字）；
  `updateHnrPolicyBody` 增加 `exempt_user_ids` / `exempt_class_slugs`。
- 测试新增 6 项：解析（含非法输入、去重、类型过滤）、序列化、按用户豁免、按等级豁免、
  不存在的 id/slug 被拒、`classes.exempt_hr` 生效、豁免只挡新建不抹历史。
- 四库矩阵 469 项通过；前端 typecheck + build 通过。
- ego-browser 验证：填 `3, 2` + 勾 VIP → 保存成功，`exempt_json = {"users":[2,3],"classes":["vip"]}`，
  审计记录同值，页面回显「当前：2 root、3 axue」；填 `999999` → 显示「用户不存在：999999」且不提交。
  截图 `_screenshots/e7-hnr-exemptions.png`、`e7-hnr-exempt-error.png`。

### 补记 · 撤销豁免（schema 未变，仍为 50）
- 原来豁免是**单向**的：`status` 改成 `pardoned` 就再也回不去。
- `revokeHnrPardon(db, { ids, actorId, reason })`：
  - **不存「豁免前状态」**，按当前时间重新判定 —— 考察期没过回 `inspecting`，
    已过直接落 `unreached`。理由：结果唯一可预测，且历史遗留的 `pardoned` 记录也能撤销
    （存旧状态的话，迁移前的记录就永远撤销不了）。
  - `seeded_seconds` 全程不动，判定依据准确。
  - 清空 `pardoned_by` / `pardon_reason`，撤销动作本身进审计（`hnr.pardon_revoke`，
    记 `restored_status`），豁免→撤销→再豁免 全程可追。
  - 非 `pardoned` 记录、重复撤销都进 `skipped`，不报错中断批量。
- 接口：`POST /staff/hnr/obligations/:id/revoke`、`POST /staff/hnr/obligations/revoke-bulk`
  （`staff.users` + CSRF + 审计）。
- 测试新增 7 项：未超期回 `inspecting`、超期落 `unreached`、做种秒数不变、
  未豁免记录不能撤销、重复撤销 skipped、理由太短 400、接口单条/批量/409/403。
- **又修掉一个 UI 陷阱**：豁免后理由会被清空，于是「撤销」按钮处于 disabled，
  点下去**毫无反应**。改为按钮不再因「理由没填」而 disabled，点击时给出可见报错
  `请填写撤销理由（至少 2 个字）`；行内按钮保留 `acting` 与状态判断。
- 四库矩阵 477 项通过；前端 typecheck + build 通过。
- ego-browser 验证：豁免 → 行尾按钮变「撤销」→ 空理由点击得到可见报错 →
  填理由撤销成功（提示「已撤销 1 条豁免。」，状态回到「考察中」，计数 `已豁免 0`）→
  另用已超期记录验证撤销后直接是「未达标」且 `resolved_at` 非空、`pardon_reason` 已清空。
  截图 `_screenshots/e7-hnr-revoke-before.png`、`e7-hnr-revoked.png`。

## E6-a · 魔力值公式预设（schema 未变，仍为 50）

### 缺口
DSL 灵活但学习成本高：不懂表达式的站长只能一直用默认公式。docs/29 §7.7.64 建议给一组预设模板。

### 本次补齐
- `src/lib/formula-presets.ts`：4 套模板，每套同时提供 `bonus` 与 `seed_points` 两个版本
  （做种积分不叠加捐赠/勋章倍率，所以「经典模式」两套文本不同）：
  | key | 名称 | 口径 |
  | --- | --- | --- |
  | `classic` | 经典模式（NexusPHP 等价） | 体积 × 时间衰减 × 稀缺加权 + atan 软上限 |
  | `decay_only` | 仅时间衰减（无软上限） | 同上但去掉 atan |
  | `linear_seeders` | 简单线性（按做种数） | `seeders * 0.5` |
  | `size_only` | 纯体积 | `sum(t.size_gb) * 1.5` |
- 接口 `GET /staff/bonus/formula/presets?kind=bonus|seed_points`：
  **权限与"能打开编辑器"对齐**（`staff.settings` 或 `staff.operations` 任一），
  否则只有运营权限的站务会看到一个永远 403 的下拉框。
- 前端 `BonusFormulaPanel` 增加「套用预设」下拉 + 套用按钮 + 一句话说明；
  套用只填文本并提示"还未保存"，不隐式生效。
- 测试 `test/formula-presets.test.ts` 6 项：每套都能编译（两种 kind）、
  都能算出有限非负结果、线性预设结果等于 `seeders × 系数`、
  纯体积结果与 `total_gb × 系数` 一致（顺带验证 `sum(t.size_gb) == total_gb`）、
  kind 只换文本不换顺序、非法公式抛 `FormulaError`。
- 验收：后端 54 文件 476 测试通过；前端 typecheck + build 通过；
  ego-browser 走通「选简单线性 → 套用（提示未保存）→ 校验并预览（1 魔力值/小时）→ 保存」，
  `site_settings.bonus.formula` 落库为该预设文本。
  截图 `_screenshots/e6-presets.png`、`e6-presets-applied.png`（未做视觉复核）。

## E6-b · 后宫加成（邀请奖励，schema 未变，仍为 50）

### 缺口
docs/29 §13.7 的差距表里，「后宫加成 `harem_addition`」标为 ❌：KyokkouPT 有邀请系统，
但**邀请来的人对邀请人没有任何返利**，邀请纯靠"做善事"。

### 做法：不给 DSL 加新语法，只加两个变量
GNexusPHP 是在固定公式里加 `harem_addition` 常量。本项目是 DSL，所以正确做法是
**把"后宫现状"暴露成变量**，让站长自己在公式里写加乘：

```text
harem_count    我邀请来且状态 active 的用户数
harem_seeding  其中当前有在保种的用户数

result = result * (1 + 0.05 * harem_seeding)
```

- `FormulaUserMetrics` 增加 `haremCount` / `haremSeeding`，加入 `USER_METRICS` 白名单与求值分支。
- `loadBonusContexts` 增加**两次批量聚合**（不是逐用户查）：
  `users where invited_by in (...) and status='active'` 分组计数；
  再 join `snatches` 统计其中在保种的人数（`count(distinct user_id)`）。
- **用 `harem_seeding` 而不是 `harem_count` 做返利**：空号/已停用账号不该产生收益。
  文档里明确写了这个建议。
- 不做「按邀请人数自动加魔力」的隐式逻辑 —— 那会和自定义公式打架。

### 验收
- 测试：`bonus-formula.test.ts` 增加变量求值用例（默认 0，不会凭空加成）；
  `bonus-settlement.test.ts` 增加集成用例（造 2 个被邀请用户，1 个在保种 →
  `haremCount=2 / haremSeeding=1`；停用其中一个后 `haremCount=1`；
  公式 `harem_count * 5` 在无邀请时结算为 0）。
- 四库矩阵 54 文件 486 测试通过；前端 typecheck + build 通过；
  DSL 编辑器的快捷插入按钮增加 `harem_count` / `harem_seeding`。
- `docs/22-bonus-formula-dsl.md` §2.3 补充两个变量与推荐写法。

## E6-c · 彩虹 ID（schema 51）

### 缺口
docs/29 §13.7：NexusPHP 商店 22 种商品里有「彩虹 ID（用户名渐变）」，
本项目商店 10 种类型里没有。属于纯装饰项，代价 S。

### 本次补齐
- 迁移 `051_user_rainbow`：`users.rainbow_id integer not null default 0`
  （用 int 而非 bool，与项目其它开关列一致，将来扩成多档不用改列）。
  `types.ts` 里声明为 `Generated<number>`，避免所有 `insertInto("users")` 都要补字段。
- 商店类型新增 `rainbow_id`（buy，无数量参数）：
  - 已拥有时返回 400 `already_owned`，**不静默扣费**；
  - 一次扣款 + 置位，走既有 `redemptions` / `bonus_ledger` / 审计。
- 契约：`exchangeType` 增加 `rainbow_id`；`userProfile` 增加 `rainbow_id: boolean`。
- 前端：商店商品类型下拉与标签增加「彩虹 ID（用户名渐变）」；
  该类型不显示数量输入框；个人主页用户名加 `.rainbow-name` 渐变。
- 样式：`background-clip: text` + 6s 渐变动画；
  `prefers-reduced-motion` 下停动画，`@supports not (background-clip: text)` 退回单色 ——
  不支持时不至于变成透明文字（这是该写法最常见的翻车点）。
- 测试：`shop.test.ts` 增加 2 项（购买置位且扣款、重复购买 400 `already_owned`；
  `/users/:name` 返回 `rainbow_id: true`）；`db.test.ts` / `database-matrix.test.ts` 注册 051；
  `security.test.ts` schema_version → 51。
- 四库矩阵 54 文件 488 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：`/me/bonus` 出现「彩虹 ID」→ 兑换成功（余额 5000 → 4500）→
  `/user/3` 用户名带 `rainbow-name` 且 `background-clip: text` 生效。
  截图 `_screenshots/e6-rainbow-id.png`（未做视觉复核）。

### 踩坑
- 起后端时旧进程仍占用 31001，新进程 `EADDRINUSE` 后**静默退出**，
  于是测到的是旧库（无商品）→ 误以为兑换 404 是代码问题。
  结论：起服务后要确认端口是**新进程**在监听（看日志有没有 EADDRINUSE）。

### 未做（有意）
- **自助解封**（`self_enable`）：本项目已有申诉系统，封禁用户走申诉由站务判断；
  再开一条"花魔力即可解封"会绕过站务判断，且封禁用户无法登录，需要另建免登录入口。
  这是产品决策，不在本轮自行实现。

## F1 · 种子评论（schema 52）

### 缺口
全站没有评论能力：`torrents` 表连 `comments` 计数字段都没有。
docs/29 §16.5 把 `comment.php`（12.7KB）标为 ❌，§9 标代价 L。

### 本次实现
- 迁移 `052_comments`：`comments`
  （`torrent_id` / `user_id` / `parent_id` / `body` / `edited_at` / `edited_by` /
  `deleted_at` / `deleted_by` / `delete_reason` / `created_at`），
  索引：`(torrent_id, id)`、`user_id`、`parent_id`。
- `lib/comments.ts`：
  - `listComments`：顶层评论分页（`before` 游标）+ 一次取该页所有回复；
    `total` 与列表**同口径**（扣掉被屏蔽者），避免"显示 10 条实际 8 条"；
  - `createComment`：一层回复校验（回复的回复 → 400 `reply_depth_exceeded`）、
    跨种子回复 → 404、回复被屏蔽者 → 403 `comment_blocked`；
  - `updateComment`：**只允许作者本人**；站务改别人的话被拒 —— 那是篡改证据；
  - `deleteComment`：软删 + 理由 + 审计；删顶层连带隐藏回复，返回 `removed` 条数；
  - `listCommentsForStaff`：含已删评论，供举报核查。
- 接口：
  - `GET /torrents/:id/comments`（登录即可，返回 `can_comment` / `cannot_reason` / `can_moderate`）
  - `POST /torrents/:id/comments`（`comment.post` + CSRF）
  - `PUT /comments/:id`（作者本人 + CSRF）
  - `DELETE /comments/:id`（作者自删免理由；站务 `comment.moderate` + 理由 + 审计）
  - `GET /staff/torrents/:id/comments`（`staff.reports` 或 `comment.moderate`）
- 权限点复用已有的 `comment.post` / `comment.moderate`（B 阶段就在类默认值里，
  一直没被消费 —— 这轮才真正接线）。

### 设计取舍
- **只做一层回复**：再深就是论坛，而项目明确不做论坛。两层足够表达"问答"。
- **屏蔽是双向不可见**：被任一方屏蔽时评论不进列表、也不进 `total`，
  与好友模块"看不到这个人"的语义一致；也不能回复被屏蔽者的评论。
- **评论不做点赞/感谢**：`thanks` 是 NexusPHP 的独立玩法，本项目未规划，
  不建半套（建了不用比没有更糟）。
- **未登录不请求评论接口**：接口要求登录，详情页直接给"登录后查看"提示。

### 验收
- `test/comments.test.ts` 18 项：发表/列表/作者可编辑删除、他人不可编辑删除、
  空内容与超长、缺 CSRF/未登录、回复与 `reply_to`、禁止二层回复、跨种子回复 404、
  屏蔽后不可见且 `total` 同口径、不能回复被屏蔽者、编辑写 `edited_at`、
  站务不能改别人内容、作者自删免理由、站务删需理由+审计、连删回复计数、
  重复删除 400、分页游标、站务视图含已删、无权限 403、`can_moderate` 标记。
- 四库矩阵 55 文件 505 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：发评论 → 计数 1 条 → 回复（占位符变「回复 axue…」，列表显示「回复 axue」、
  计数 2 条）→ 编辑（显示「已编辑」）→ 换 root 屏蔽 axue 后**看不到**该评论且计数归零 →
  换 lightbringer 出现「站务删除」→ 填理由删除 → 占位文案 + 「已删除：广告刷屏」。
  截图 `_screenshots/f1-comments.png`、`f1-comments-reply.png`、
  `f1-comments-blocked.png`、`f1-comments-moderated.png`（未做视觉复核）。

## F2 · 私信（schema 53）

### 缺口
全站没有一对一私信。`notifications` 只是单向通知流，
docs/16 §"不做论坛；评论与用户私信已纳入功能补齐计划，不能以通知流替代"。

### 模型
- `pm_threads(id, user_lo, user_hi, last_message_at, last_message_id, created_at)`
  —— 会话用**规范化的一对**（恒有 `lo < hi`），`unique(lo, hi)` 保证两人之间只有一条会话，
  谁先发都落到同一条；并发建会话时靠唯一索引 + 回读兜住。
- `pm_messages(id, thread_id, sender_id, body, created_at)`
  —— 不存"已读"：已读是每个人自己的状态。
- `pm_thread_views(thread_id, user_id, last_read_id, hidden_at)`
  —— 已读游标用**消息 id**（不用时间戳：同一毫秒两条消息会算错），
  `hidden_at` 做单向隐藏。
- `user_preferences.accept_pm`（默认 1）：自己关掉收件。

### 语义（刻意区分三种"不想收"）
| 手段 | 效果 | 连带 |
| --- | --- | --- |
| `accept_pm = 0` | 谁都发不进来（含进行中的会话），历史仍可读 | 主页/评论照常可见 |
| 屏蔽 | 双向都发不了 | 主页、评论、好友全部互相不可见 |
| 隐藏会话 | 只是我从列表里移除 | 对方完全无感，再发消息会顶回来 |

- 已有会话在屏蔽后**也不能回复**；屏蔽优先于一切。
- 隐藏是单向的：对方发新消息时 `hidden_at` 被清空，会话重新出现。
- 新会话被 `accept_pm` 拒绝时**不留空会话**（建了再删，避免列表里冒出空壳）。

### 接口
- `GET /me/pm`：会话列表（预览、未读、最后一条是否我发的）
- `GET /me/pm/:id`：会话详情，**读取即已读**（推游标 + 取消隐藏），`before` 游标翻更早
- `POST /me/pm`：按用户名或 id 发信（首次自动建会话）
- `POST /me/pm/:id`：回复
- `DELETE /me/pm/:id`：单向隐藏
- `GET /me/preferences` / `PUT`：新增 `accept_pm`
- `bootstrap.counts` 增加 `pm_unread`，顶栏显示未读徽标

### 验收
- `test/pm.test.ts` 17 项：首次发信建会话、收件人未读与预览、
  互发只产生一条会话、读一次清零、给自己发 400、收件人不存在 404、空内容 400、
  缺 CSRF 403、未登录 401、非参与者 404、分页游标、双方回复与 `from_me`、
  回复他人会话 404、隐藏单向、隐藏后新消息顶回来、屏蔽双向、屏蔽后回复也拒、
  关闭收件新会话 403 且不留空会话、关闭收件进行中会话也拒但历史可读、
  preferences 读写、bootstrap `pm_unread`。
- 四库矩阵 56 文件 523 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：axue 发信 → 落到 `/me/pm/1` → root 列表显示「1 未读」、顶栏「私信（1 条未读）」
  → 打开会话未读清零（修了徽标滞后，见下）→ 回复 → root 删除会话（自己列表消失，axue 仍可见且有 1 条未读）
  → axue 屏蔽 root 后打开会话：显示「你们之间存在屏蔽关系，无法继续发送」，输入框不渲染，历史仍可读。
  截图 `_screenshots/f2-pm-thread.png`、`f2-pm-inbox.png`、`f2-pm-reply.png`、
  `f2-pm-read.png`、`f2-pm-blocked.png`（未做视觉复核）。

### 修掉的一个 UX 缺陷
打开会话时后端已标记已读，但顶栏徽标来自 `bootstrap`（页面加载时算的旧值），
于是会出现"消息看了、红点还在"。在会话组件里挂载后 `router.refresh()` 一次让布局重取计数；
依赖数组为空，不会循环刷新。

## F3 · 求种投票与超时裁决（schema 55）

### 缺口
求种已有「悬赏托管 + 站务结算」，但**没有任何筛选机制**：
没人想看的求种会永远挂在那里占版面，托管魔力也一直冻着。
docs/29 §14.2 的 offers 机制是「先投票、够票才允许上传」，本项目取它的**意图**（筛选）而非形态。

### 本次实现
- 迁移 `054_request_votes`：`request_votes(request_id, user_id, vote, created_at, updated_at)`，
  `unique(request_id, user_id)`；`requests` 增加 `deadline_at`、`reject_reason`。
- `lib/request-votes.ts`：
  - `voteRequest`：`1` 支持 / `-1` 反对 / `0` 撤票（点击同一个按钮即撤销）；
    不能给自己投；求种已结束或投票期已过拒绝；
  - `voteSummaries`：批量取票数 + 我的票（列表用，避免 N+1）；
  - `expireRequestVotes`：到点裁决 —— 支持票 ≥ `min_votes` **且** 支持 > 反对 →
    通过（清掉 `deadline_at`，继续等人交付）；否则 → `rejected` + **退还托管悬赏** + 通知。
    条件更新带 `status = open`，重复运行不会二次退款。
- 设置：`economy.request_vote_days`（默认 7，0 = 不设投票期）、`economy.request_min_votes`（默认 3），
  运营设置页可改；创建求种时按 `vote_days` 写入 `deadline_at`。
- 接口：`POST /requests/:id/vote`（`request.vote` + CSRF）；列表返回 `votes` / `my_vote` /
  `can_vote` / `deadline_at` / `reject_reason` / `policy`。
- 调度：挂在每 5 分钟的过期任务里（与警告、促销、勋章同一批），失败不影响其它任务。
- 前端：求种卡片显示票数、投票截止时间、未通过原因；「支持 / 反对」按钮高亮我的票；
  运营设置增加两个数字框。

### 踩到并修掉的两个跨切面问题
1. **`loadSettings` 原来是浅合并**：库里存的 `economy` 快照会整体覆盖默认值，
   新加字段直接变成 `undefined` → 用到它的接口 500。
   这在容器里先炸（30 个测试红），在真实老站升级时同样会炸。
   改成**一层深合并**（只接受默认值里已有的字段，避免脏数据撑爆 schema），
   并新增 `test/settings-merge.test.ts` 三个用例锁住。
2. **新增权限点不会出现在已有等级里**：`BASE_PERMISSIONS` 只影响新建的等级行，
   老库的 `classes.permissions_json` 是历史快照，结果是「功能上线了但没人能用，且不报错」。
   新增迁移 `055_backfill_request_vote`：给已有 `request.create` 的等级补 `request.vote`，
   可重入、JSON 损坏时跳过；`test/permission-backfill.test.ts` 四个用例覆盖。

### 验收
- `test/request-votes.test.ts` 12 项：投票/改票/撤票、不能给自己投、404/400、
  缺 CSRF、列表票数与 `can_vote`、创建时写期限、达标通过不退款、不足驳回退款+通知、
  支持多但未达最低票数也驳回、已结束不能再投、投票期过了不能再投、`voteSummaries` 零值、撤票不留行。
- 四库矩阵 59 文件 542 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：axue 发求种（自己看不到投票按钮，符合预期）→ root 看到「支持 / 反对」→
  投支持（1/0）→ 再点变撤票（0/0）→ 投反对（0/1）→ 改回支持（1/0）；
  运营设置里「求种投票期 = 7」「最低支持票 = 3」。
  截图 `_screenshots/f3-request-votes.png`、`f3-vote-settings.png`（未做视觉复核）。

## F4 · 字幕（schema 57）

### 缺口
全站没有字幕能力（docs/29 §14.3 的 `subs`）。`subtitle.upload` 权限点从 B 阶段就存在，
但没有任何代码消费它。

### 本次实现
- 迁移 `056_subtitles`：`subtitles`
  （`torrent_id` / `user_id` / `lang` / `title` / `filename` / `ext` / `size` /
  `anonymous` / `hits` / `subtitle_blob` / `deleted_*` / `created_at`），
  索引 `(torrent_id, id)` 与 `user_id`。
- `lib/subtitles.ts`：
  - 文件名**只取最后一段**（挡路径穿越）+ 扩展名白名单（srt/ass/ssa/vtt/sub/idx/sup，
    不收二进制字幕格式）；
  - 语言白名单（14 种，`SUBTITLE_LANGS`），不接受任意字符串 ——
    否则"语言"会退化成第二个自由标签系统；
  - 单文件 ≤ 2MB；同种子 + 同语言 + 同标题判重（字幕版本有差异，
    不该被静默覆盖）；
  - 下载时 `hits + 1`，响应 `no-store` + RFC 5987 文件名（中文名不乱码）；
  - 匿名：对别人隐藏上传者，**本人与站务仍可见**；
  - 软删：作者自删免理由，站务删别人的必须给理由并写审计。
- 接口：`GET/POST /torrents/:id/subtitles`、`GET /subtitles/:id/download`、`DELETE /subtitles/:id`。
- 权限：新增 `subtitle.manage`；沿用已有的 `subtitle.upload`。
- 前端：详情页字幕区（语言下拉、标题、匿名勾选、下载、删除），
  游客可看列表但不能上传；自己删不需要理由，删别人的会先要理由。

### 顺带修掉一个真实的数据隐患
`001_init` 用 Kysely 的 `blob` 建 `torrents.torrent_blob`，而 Kysely **不做类型映射**：
- PostgreSQL 上 `blob` 直接报 `type "blob" does not exist`（这次建字幕表时撞出来的）；
- MySQL/MariaDB 上 `blob` = **64KB 上限**，而接口允许上传 5MB 的 `.torrent`
  —— 超过 64KB 就会 `Data too long`。SQLite 无限制、PG 用 bytea，
  所以本地与 PG 一直是绿的，问题只在 MySQL/MariaDB 上潜伏。

处理：
- 字幕表按方言建：PG `bytea`、SQLite `blob`、MySQL/MariaDB `LONGBLOB`
  （Kysely 的类型白名单里没有 `longblob`，用 `sql` 片段绕过校验）；
- 新增迁移 `057_torrent_blob_longblob`：只对 MySQL/MariaDB 把 `torrent_blob` 改成 `longblob`，
  可重复执行；
- 四库矩阵增加**大二进制回归**：写入并读回 1.2MB 的 `subtitle_blob` 与 `torrent_blob`，
  长度必须一致 —— 这条用例专门盯"类型写小了，SQLite/PG 绿、MySQL 红"。

### 验收
- `test/subtitles.test.ts` 14 项：路径剥离、扩展名/语言白名单、上传成功、
  重复判重、匿名对他人隐藏（本人/站务可见）、游客只读、缺 CSRF、超大文件、
  下载内容与 `hits` 递增、不存在 404、作者自删免理由、他人删 403、
  站务删需理由+审计、重复删除 400。
- 四库矩阵 60 文件 556 测试通过（含大二进制回归）；前端 typecheck + build 通过。
- ego-browser 验证：详情页出现字幕区（上限 2.00MB、扩展名提示）→ 上传 `test.chs.srt`
  → 列表显示「简体中文测试 / 简体中文 / 下载 0」→ 点下载返回原文且 `no-store`、
  `hits` 变 1 → 自己删除**不弹理由框**直接成功、列表回到空状态。
  截图 `_screenshots/f4-subtitles.png`、`f4-subtitles-empty.png`（未做视觉复核）。

## F5 · 自定义 Markdown 页面（schema 58）

### 需求
站务需要能自己加静态页（玩法说明、FAQ、捐赠说明），用 Markdown 写，slug 自定。

### 设计
- 表 `custom_pages`：`slug`（唯一）/ `title` / `body`（Markdown 原文）/
  `published` / `show_in_nav` / `nav_order` / `min_class_rank` / 作者与更新者 / 时间戳。
- **页面统一挂在 `/p/<slug>` 下**，因此不需要保留字黑名单 ——
  不会和 `/browse`、`/t/:id`、`/u/:name` 抢路径。
  如果哪天改成顶层 `/<slug>`，才需要反过来维护一份"不能用的 slug"清单。
- slug 规则：`^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`（2–64 位，首尾不能是连字符），
  入库前统一小写；冲突返回 409 `page_slug_taken`。
- 可见性两道闸：
  - `published = 0` 是草稿，只有 `staff.pages` 能看到；
  - `min_class_rank`：0 = 连游客都能看；>0 要求登录且等级 **rank** 足够
    （用 rank 而不是 class id：等级表可重建，rank 才是稳定语义）。
- **不可见一律 404**，不是 403：403 会泄露"这里有个草稿"。
- 导航：只有「已发布 + 勾了进导航 + 当前视角可见」才出现在 bootstrap 的 `nav`
  里（单独一组「页面」，按 `nav_order` 排序）；草稿即便勾了开关也不会进。
- Markdown 渲染复用既有 `Markdown` 组件（同时兼容 BBCode、默认不渲染原始 HTML），
  不引入第二套渲染器。
- 权限新增 `staff.pages`，并在迁移里回填给已有 `staff.settings` 的等级
  （老库 `permissions_json` 是历史快照，只改默认值不会生效 —— 这已经是第三次踩到，
  统一约定：**新增权限点必须写回填迁移**）。
- 接口：`GET /pages`、`GET /pages/:slug`、`GET|POST /staff/pages`、
  `PUT|DELETE /staff/pages/:id`；写操作带 CSRF，create/update/delete 都写审计
  （`page.create` / `page.update` / `page.delete`）。

### 验收
- `test/custom-pages.test.ts` 15 项：slug 正规化与非法值拒绝、创建时规范化、
  slug 重复 409、游客可读已发布页、草稿对普通用户 404（站务管理列表可见）、
  `min_class_rank` 挡游客与低等级、`isPageVisible` 纯函数边界、列表只返回可见并按序、
  bootstrap 导航只含「已发布 + 进导航」、局部更新保留未提供字段、改 slug 校验唯一、
  三动作写审计且删除后行消失、普通用户 403 / 缺 CSRF 403、空正文 400。
- 四库矩阵 61 文件 571 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：`/staff/pages` 新建「发种教程」（slug `upload-guide`、排序 7、
  勾发布与进导航）→ 列表出现 → 访问 `/p/upload-guide` 标题/二级标题/列表均正常渲染 →
  站内导航出现「导航测试」「发种教程」两条（按 nav_order 5、7 排序）→
  切普通用户访问草稿页：API 404、页面显示未找到。
  截图 `_screenshots/f5-staff-pages.png`、`f5-custom-page.png`（未做视觉复核）。

### 踩坑
- 浏览器脚本里「长正文 + 立刻点创建」会拿到 400：输入框的 React 状态还没跟上就提交了。
  脚本里每次 setValue 后固定等 400–600ms，问题消失（是脚本时序问题，不是功能问题）。

## F6 · 统一上传（图片），管理员可关（schema 59）

### 需求
自定义页面里的图片只能贴外链图床。要能站内上传，**统一调用一个上传接口**，
且管理员可以关闭（关闭后不删老图，只挡新上传）。

### 实现
- 表 `uploads`：`user_id` / `kind`（现为 `image`）/ `mime` / `ext` / `filename` /
  `size` / `sha256` / `blob` / `created_at`。
  一张表管所有上传，将来加头像/附件不用再建表。
  MySQL/MariaDB 用 `LONGBLOB`（普通 `BLOB` 只有 64KB）。
- `lib/uploads.ts`：
  - **按 magic bytes 判类型**（PNG/JPEG/GIF/WebP），不看扩展名也不看 `Content-Type`
    —— 否则把 HTML 改名成 `.png` 就能传上来再诱导别人打开；
  - **明确拒收 SVG**：SVG 是 XML，可带 `<script>`，直出就是 XSS；
  - 文件名只取最后一段并清洗，且**不参与 URL**（URL 只带 id，避免编码/穿越问题）；
  - 存 `sha256`，用于强 ETag。
- 接口：
  - `POST /uploads/image`（登录 + CSRF + 开关打开 + 账号 active）；
  - `GET /uploads/:id`：**不要求登录、也不看开关**，`nosniff` + 固定 Content-Type +
    `content-security-policy: default-src 'none'; sandbox` + `immutable` 缓存 + ETag(304)；
  - `DELETE /uploads/:id`：本人或 `staff.pages` 可删。
- 设置组 `uploads`：`images_enabled`（默认开）+ `max_image_bytes`（默认 2MB，上限 5MB 与全局
  multipart 限制对齐）；`bootstrap.uploads` 暴露给前端决定是否显示入口。
- 前端：
  - 站点设置页新增「上传」面板（开关 + 单张上限）；
  - 自定义页面编辑器加「上传图片」按钮：选文件 → 上传 → 把 `![](/api/v1/uploads/ID)`
    插到**正文光标处**；
  - 关掉开关时按钮消失并说明「已上传的图片仍可访问」；
  - `Markdown` 组件补 `img` 渲染（`max-w-full` + 懒加载 + 圆角边框），
    避免超宽图把正文撑出横向滚动。

### 语义（按需求原话落地）
| 状态 | 新上传 | 已上传的图 | 老页面里的引用 |
| --- | --- | --- | --- |
| 开启 | 允许 | 可访问 | 正常 |
| 关闭 | 403 `uploads_disabled` | **仍可访问** | **仍然显示** |

关闭只挡新上传，不做任何删除/失效 —— 否则关一下开关历史文章里的图全裂。

### 验收
- `test/uploads.test.ts` 12 项：magic bytes 识别 PNG/GIF、拒收 SVG/HTML/文本、
  文件名清洗、上传返回站内 URL、改名的 HTML 被拒、直出响应头与 ETag 304、
  404/缺 CSRF 403/未登录 401、超限 400、**关闭后新上传 403 且老图仍 200**、
  bootstrap 暴露开关、站务设置读写 `uploads` 组（未提供字段保持原值）、删除权限。
- 四库矩阵 62 文件 583 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：编辑器上传 1x1 PNG → 正文插入 `![shot.png](/api/v1/uploads/1)` →
  图片直出 `image/png` / `nosniff` / `immutable` → 建「带图页面」→ `/p/with-image`
  渲染出 `<img>` 且懒加载 → 站点设置关掉开关（保存成功）→ 编辑器上传按钮消失并提示 →
  直接调接口 403 `uploads_disabled` → 老图仍 200、老页面图片 `naturalWidth=1` 正常渲染。
  截图 `_screenshots/f6-upload-inserted.png`、`f6-page-with-image.png`、
  `f6-uploads-setting.png`（未做视觉复核）。

### 未做 / 已知边界
- 没有 per-user 配额或频率限制：只靠「全局开关 + 单张上限 + 登录要求」。
  如果对外开放注册，建议再加每用户每日张数上限（未做，避免这轮范围失控）。
- 工具改动未接入：头像、评论配图等仍走各自逻辑，将来可复用同一张表与接口。

## F7 · 上传配额（schema 未变，仍为 59）

### 为什么加
F6 只有「全局开关 + 单张上限 + 必须登录」三层。一旦开放注册，
任何人都能把它当免费图床用 —— 磁盘和备份体积都是站长的成本。

### 规则
| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `uploads.daily_image_count` | 30 | 每人 **滚动 24 小时**最多张数；0 = 不限 |
| `uploads.total_bytes_per_user` | 100 MB | 每人累计占用上限；0 = 不限 |

- 用**滚动 24 小时**而不是「自然日 + 时区」：站点可能跨时区，
  自然日会带来"几点算明天"的歧义，滚动窗口对用户也更公平，也不需要新配置项。
- 超张数 → `429 upload_daily_limit`；超容量 → `403 upload_storage_limit`。
  两个分开是因为一个是"太快"（等一等就好），一个是"满了"（要清理）。
- 配额只拦**新上传**：已上传的图片计数会随时间自然滑出窗口，
  容量满了也只是这个用户不能继续传，已有图片照常显示。
- 检查顺序：先确认是合法图片（magic bytes），再谈额度 ——
  避免用"额度不足"掩盖"这不是图片"。

### 接口与前端
- `GET /uploads/quota`：返回 `used_today` / `daily_limit` / `used_bytes` / `total_limit`。
  **不塞进 bootstrap**：bootstrap 每次导航都会请求，为两个聚合查询加成本不划算；
  编辑器挂载时取一次，上传成功后刷新。
- 站点设置页新增「每人 24 小时张数上限」「每人累计空间（MB）」两个字段。
- 页面编辑器在「上传图片」按钮旁显示 `今天已传 2/2 张 · 空间 140 B / 1.00 MB`。

### 验收
- `test/uploads.test.ts` 增加 5 项（共 17 项）：超张数 429、只算最近 24 小时
  （塞一条 25 小时前的记录不占额度）、超容量 403 且 0 表示不限、配额按用户隔离、
  `quota` 接口返回用量与限额。
- 四库矩阵 62 文件 588 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：把配额调成 2 张 / 1MB → 编辑器显示「今天已传 0/2 张 · 空间 0 B / 1.00 MB」
  → 连传 3 张，第 3 张返回 429 `upload_daily_limit` → 刷新后显示「今天已传 2/2 张 · 空间 140 B」。
  截图 `_screenshots/f7-upload-quota.png`（未做视觉复核）。

### 仍未做
- 单用户单日「字节」上限（现在只有张数 + 总容量），
  理论上可以一天传满整个总容量；因为总容量本身就是硬上限，暂时够用。
- 失效图片的自动清理（删除文章后图片仍占空间）。要做得先有引用统计，属于后续优化。

## G1 · 客户端黑白名单（schema 60）

### 缺口
`identifyClient` 早就能认客户端家族（D3c），但认出来只用于统计，
**不能拦**：迅雷这类只下载不上传的客户端照样能连 Tracker。
docs/29 的 NexusPHP `agent_allowed_family` + `agent_allowed_exception` 是正则 + 版本阈值模型，
运营基本配不对。

### 做法：保留意图，简化形式
- 表 `client_rules`：`name` / `pattern`（正则）/ `action`（allow|deny）/ `priority` / `enabled` / `comment`。
- 匹配对象是 `identifyClient` 的**家族键**（`xunlei`）与**展示名**（`Xunlei 0.0.1`），任一命中即算。
  不搞 peer_id 正则 + 匹配组数 + 版本起点那套。
- 三种模式（存在 `tracker_settings.policy_json.client_mode`，与其它 tracker 策略同一 revision 链路）：
  | 模式 | 行为 |
  | --- | --- |
  | `off`（默认） | 不检查，升级后现有客户端行为不变 |
  | `blacklist` | 命中 deny 就拒，其余放行 |
  | `whitelist` | 只有命中 allow 才放行 |
- 规则按 `priority` 升序，**第一条命中的生效**：想把某客户端从黑名单里放出来，
  加一条更高优先级的 allow 就行，不用改别的规则。
- 判定放在 announce 的**最前面**（早于建 peer / 写日志 / 算流量）：
  被拒的客户端不该留下任何副作用。
- 5 秒进程内缓存（announce 是热路径），但站务增删改后**主动清缓存**，
  所以"改完立刻生效"，不靠过期。

### 验收
- `test/client-rules.test.ts` 15 项：off 不看规则、blacklist 命中才拒、whitelist 只放行命中、
  priority 第一条生效（allow 盖过 deny）、停用规则不参与、announce 被拒且不写 peer、
  未被拒照常 announce、off 模式不拦、**改规则后立刻生效**（不依赖缓存过期）、
  列表返回模式、非法正则 400 且不入库、更新/删除、普通用户 403 / 缺 CSRF 403、
  `isValidPattern`、`identifyClient` 家族识别。
- 四库矩阵 63 文件 603 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：`/staff/tracker` 出现「客户端黑白名单」面板 → 添加「禁迅雷 / xunlei / 拒绝 / 优先级 10」
  → 列表出现 → 填 `([unclosed` 得到「正则无法编译」提示 → 把模式切成 blacklist 并保存成功。
- 直连后端验证真实 announce：`-XL0012-` 返回 `d14:failure reason32:client not allowed: Xunlei 0.0.1e`，
  `-qB4650-` 正常返回 peer 列表。截图 `_screenshots/g1-client-rules.png`。

### 发现一个既有缺口（未在本轮修）
`next.config.ts` 的注释说 announce/scrape 由 `app/announce/[[...passkey]]/route.ts` 手动反代，
但**这个路由文件不存在**：走前端端口请求 `/announce/...` 直接 404。
生产靠 Nginx 把 `/announce`、`/scrape` 直连后端，所以不影响线上；
但本地不经 Nginx 时，Tracker 只能直连后端端口。已在文档记下，属于部署阶段该补的产物。

## G2 · 速度档（schema 61）

### 先说清楚它不是什么
**不做限速。** BitTorrent 协议里 Tracker 只能记账，无法给客户端限速。
核对 NexusPHP 源码也证实了：`app/Models/UploadSpeed.php` 的 `$fillable = ['name']`，
表里只有名称一列 —— 它就是一个**用户自报的下拉选项**，用于展示与统计。

所以按真实语义实现，不假装能限速，UI 上也写明这一点。

### 实现
- 迁移 `061_speed_tiers`：`speed_tiers`（`kind`=upload|download / `name` / `sort_order` / `enabled`），
  并预置 11 个常见档位（≤1 Mbps … ≥1 Gbps / SeedBox）；`users.upload_speed_id`、`download_speed_id`。
- `lib/speed-tiers.ts`：字典 CRUD + `setUserSpeed`（**上传档不能填进下载字段**）+ `getUserSpeed`。
- 删档位时**先把引用它的用户字段置空**：不建外键就要自己维护一致性，
  否则用户资料会指向不存在的档位。
- 接口：
  - `GET/PUT /me/speed`（登录 + CSRF）：读取选项与当前选择、保存申报；
  - `GET/POST /staff/speed-tiers`、`PUT/DELETE /staff/speed-tiers/:id`（`staff.settings` + 审计）。
- 前端：
  - 站务新增页 `/staff/speed-tiers`（上传/下载两组列表 + 新增 + 停用 + 删除），导航「系统 → 速度档」；
  - 用户「账号设置」新增「带宽档位」面板（两个下拉 + 保存）；
  - 用户主页显示 `自报带宽：↑ … / ↓ …（用户自行申报，不代表实际限速）`。

### 验收
- `test/speed-tiers.test.ts` 8 项：预置档位存在、站务增删改 + 审计、普通用户 403、
  保存后读回并在主页显示名称、上传/下载混用被拒、不存在的档位报错、null 表示清除、
  **删档位把引用用户置空**、缺 CSRF 403。
- 四库矩阵 64 文件 611 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：`/staff/speed-tiers` 两组档位都在；
  `/me/settings` 选「10–50 Mbps / 50–100 Mbps」保存成功；
  `/u/lightbringer` 显示「自报带宽：↑ 10–50 Mbps / ↓ 50–100 Mbps（用户自行申报，不代表实际限速）」。
  截图 `_screenshots/g2-speed-tiers.png`。

## G3 · 种子认领（保种任务，schema 62）

### 语义
对**当前无人做种**的种子发起认领，承诺在有效期内达到两条标准之一：
做种满 `standard_seed_hours` 小时，**或**上传满 `standard_uploaded_times × 种子体积`。

| 结果 | 处理 |
| --- | --- |
| 达标 | `reached`，不扣费 |
| 主动放弃（未达标） | `given_up`，扣 `give_up_deduct`（默认 400） |
| 到期未达标 | `unreached`，扣 `unreached_deduct`（默认 600） |

放弃比到期便宜是**刻意**的：拖着不处理更贵，任务能尽快被别人接手。

### 实现要点
- 表 `claims`：基线（`seed_time_begin` / `uploaded_begin`）+ `expires_at` + `status`。
- **进度用基线差值算**（`user.seedtime - begin`、`snatch.uploaded - begin`），
  不在 announce 里累加 —— 差值天然幂等：重复结算、进程重启、多次 announce 都不会重复计数。
- 扣费走 `bonus_ledger`（`kind = claim_deduct`），和购买/悬赏同一口径，用户查流水能看到。
- **余额不足扣到 0，不产生负魔力**：负余额会让后续所有扣费都要加特判。
- 结算条件更新带 `status = 'active'`，重复跑不会二次扣费。
- 配置组 `claims`（默认 **关闭**）：有效期/人数上限/达标线/两种扣费额度。
- 认领加成**不硬编码倍率**：把 `claim_count` 暴露成公式变量，
  站长自己写 `result = result * (1 + 0.2 * claim_count)`（与 harem_count 同一思路）。
- 接口：`GET /torrents/:id/claim`（详情页状态）、`POST /torrents/:id/claim`、
  `GET /me/claims`、`DELETE /me/claims/:id`（放弃）、`POST /staff/claims/settle`（手动结算）。
- 定时：挂在每 5 分钟的过期任务里，与促销过期、求种投票、勋章过期同一批。

### 验收
- `test/claims.test.ts` 16 项：无人做种才可认领、有人做种拒绝、重复认领 409、关闭时 403、
  每人上限、做种时长按基线差值达标、上传量按倍数达标、
  到期未达标扣费且**幂等**（跑两次不二次扣）、余额不足扣到 0、
  放弃扣 400、已达标放弃不扣并记 reached、不能放弃他人认领、
  详情页状态、列表进度、接口全流程、缺 CSRF 403。
- 四库矩阵 65 文件 627 测试通过；前端 typecheck + build 通过。
- ego-browser 验证：关闭时详情页**无**认领面板 → 站点设置开启并保存 →
  详情页出现「认领补种」→ 点击后显示「已认领 · 到期 2026/12/31」→
  我的认领页显示「进行中 / 0h / 300h 00m (0%) / 0 B / 51.20 MB (0%)」→
  放弃后提示「已放弃，扣除 400 魔力值」，余额 5000 → 4600，
  数据库 `claims.status = given_up`、账本 `claim_deduct -400`。
  截图 `_screenshots/g3-claims.png`、`g3-claims-given-up.png`。

### 浏览器验收时修掉的 bug
认领关闭时，种子详情页仍会渲染一个**空面板**（按钮组件内部返回 null，外层没判断）。
改成只有 `claimState.enabled` 为真才渲染面板。

## I1 · 备份/恢复/演练 + 生产部署产物（schema 未变，仍为 62）

### 为什么先做这块
功能已经很厚，但此前**没有任何可交付的部署产物，也没有备份恢复演练** ——
真上线那天会卡在这里，比再做几个功能更要命。

### 备份工具 `src/db/backup-cli.ts`
命令：`create` / `verify` / `restore` / `dry-run` / `list`
（package.json 里另有 `backup:create`、`backup:verify`、`backup:dry-run` 快捷入口）。

- **SQLite 用 better-sqlite3 的 `backup()` 快照 API**，不用 `cp`：
  WAL 模式下直接复制文件可能拿到"半个事务"的状态，`backup()` 拿到的是一致的。
  测试里专门验证了「写入但不 checkpoint」的数据在备份里存在。
- **MySQL/MariaDB/PostgreSQL 调用 `mysqldump` / `pg_dump`**，
  工具不存在时**不假装成功**，而是打印出应执行的命令。
- `verify` 只读：`integrity_check` + schema 版本 + 9 张关键表行数。
- `restore` 必须 `--yes`；SQLite 恢复前先把现有库复制成 `*.before-restore-<时间>`，
  并清掉 `-wal`/`-shm`（残留的 WAL 会把旧数据混回新库）。
- `dry-run` 在**临时副本**上跑迁移，打印 `旧版本 → 新版本` 与应用的迁移清单，
  跑完删临时库；只支持 SQLite（其它库应在 staging 实例演练，而不是在生产实例里复制库）。

实测：把主库副本（schema 50）演练了一遍 → `50 → 62，应用 12 个迁移`，
临时库清理正常，源库版本不变。

### 部署产物
两个仓库各自独立构建镜像，**编排文件不跨仓库取构建上下文**：

| 文件 | 作用 |
| --- | --- |
| `backend/deploy/Dockerfile` | 多阶段构建，非 root 运行，内置 healthcheck |
| `backend/deploy/nginx/backend.conf.template` | 校验 `X-Kyou-Secret`，健康检查免校验 |
| `backend/deploy/docker-compose.prod.yml` | backend + backend-nginx + frontend + frontend-nginx |
| `backend/deploy/env/*.env.example` | 两份环境变量模板 |
| `frontend/deploy/Dockerfile` | Next 构建 + `next start` |
| `frontend/deploy/nginx/frontend.conf.template` | 注入 secret、原样转发 `/announce`、`/scrape` |
| `backend/docs/deployment.md` | 部署/升级/备份/排错手册 |

`X-Kyou-Secret` 用 Nginx 官方镜像的 **envsubst 模板机制**注入，
不再需要手工 sed。前端 Nginx 配置通过 `FRONTEND_NGINX_DIR` 环境变量引用，
避免把另一仓库的文件复制一份（复制必然漂移）。

### 实际验证（不是"写完就算"）
- 后端镜像构建成功；容器内 `/api/v1/health` 200、`/api/v1/setup/status` 显示 schema 62；
- 前端镜像构建成功；`/login` 200；
- 两层 Nginx 串起来跑真实请求：
  - 直连后端 Nginx **不带** secret → **403**
  - 带 secret → **200**
  - `/api/v1/health` 免 secret → **200**（编排探活需要）
  - 经前端 Nginx 访问 `/api/v1/bootstrap` → **200**、`/login` → **200**
  - `GET /announce/<passkey>?info_hash=<二进制百分号编码>...` 经前端 Nginx →
    返回 `d14:failure reason15:invalid passkeye`，说明 query **没有被重新编码**
    （被重编码的话会是 `invalid info_hash`）。
- 两份 Nginx 配置都过了 `nginx -t`。

### 构建期踩到的两个坑（已写进 Dockerfile 注释）
1. `pnpm install` 在容器里失败（`ERR_PNPM_IGNORED_BUILDS`）：
   必须把 `pnpm-workspace.yaml` 一起 COPY 进镜像，它是 pnpm 11 的构建脚本策略文件。
2. 纯 `node dist/server.js` 启动失败（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`）：
   `@kyokkou/contracts` / `config` 以 TS 源码形式通过 `file:` 依赖引入，
   必须用 `tsx` 启动（`node --import tsx dist/server.js`），与项目 `start` 脚本一致。
   另外补了 `.dockerignore`：不带它会把宿主 `node_modules` 拷进镜像，
   导致 pnpm 尝试重建目录并在无 TTY 构建里失败。

### 顺手修正
`frontend/next.config.ts` 的注释原来写着"announce/scrape 由 app/announce/[[...passkey]]/route.ts 反代"，
但**那个文件不存在**。改成如实描述：生产由前端 Nginx 原样转发，本地不经 Nginx 时 Tracker 需直连后端端口。

## I2 · 性能压测基线 + 可调限流

### 先解决一个前置问题
全局限流原本硬编码 600/min，压测会被它挡住 —— 测到的只是限流器性能。
新增环境变量 `RATE_LIMIT_MAX`（0 = 关闭）与 `RATE_LIMIT_WINDOW`，
`server.ts` 按配置传给 `buildApp`；默认值保持不变（600 / 1 minute），
所以升级不改变现有行为。`test/config-rate-limit.test.ts` 四个用例锁住解析。

### 压测脚本 `scripts/loadtest.mjs`（零依赖）
不用 k6/ab：目标机器不一定有，而用 Node 打自己就能说明「单进程 + 数据库」的真实表现。
- 模式 `announce` / `browse` / `bootstrap` / `mixed`；
- 自动从 SQLite 读 passkey 与 info_hash（也可 `--passkey` / `--info-hash` 显式给）；
- announce 用真实 `-qB4650-` 前缀（命中 qbittorrent 分支），每请求不同 peer_id；
- 必须读完 body 才记延迟（否则测的是响应头到达）；
- 有 20 次预热，避免冷启动污染 p95；
- 非 2xx/3xx 以非零码退出，可进 CI。

### 实测结果（32 核，客户端与服务端同机，SQLite WAL，限流关闭）
**announce：**

| 并发 | RPS | p50 | p95 | p99 |
| --- | --- | --- | --- | --- |
| 10 | **360.3** | 26.1 | 44.0 | 56.7 |
| 30 | 269.7 | 109.5 | 138.8 | 153.6 |
| 60 | 226.8 | 261.2 | 314.0 | 331.0 |

**读路径：** 浏览 1145 RPS（p95 12.6ms，并发 10）、bootstrap 1356 RPS（p95 20.1ms，并发 20）；
mixed（60% announce）312 RPS（p95 114ms，并发 20）。

### 关键发现：吞吐随并发**下降**
并发 10 → 30，RPS 掉 25%，p95 涨 3 倍。如果是 CPU 不够，RPS 应该持平或上升；
现在「RPS 下降 + 延迟线性上升」是**排队**的典型形态。
串行点在 announce 的写事务上（peers / snatches / users / hnr 四张表一个事务），
SQLite 是单写者模型 —— 这是模型限制，不是代码 bug。

对私有站够用：10k 常驻 peer × 30 分钟间隔 ≈ 5.5 RPS，离 360 很远。
需要横向扩展时按 `docs/23-performance-multi-instance.md` 换 MySQL/PostgreSQL + 多实例。

### 文档
新增 `backend/docs/performance.md`：环境、结果表、读法、瓶颈归因、
「什么时候该换库」的判断表、复现命令，以及四条**已知测量偏差**
（同机测、数据集小、tsx 转译、未含 TLS）。

### 验收
- 四库矩阵 67 文件 637 测试通过；后端 typecheck + build 通过。
- 压测脚本在隔离库 `qa-load.db` 上跑出上表数据，跑完已清理。

## I3 · 主站迁移演练 + Docker 部署实测

### 演练（新增 `backup rehearse` 子命令）
`dry-run` 只能证明"迁移跑得完"，不能证明"数据没被动过"。所以加了 `rehearse`：
备份 → 迁移副本 → **逐表比对行数与内容哈希** → 校验权限回填 → 报告。

比对的是 7 张有业务含义的表（users / torrents / snatches / bonus_ledger / classes /
invites / requests），列为两边都存在的字段（迁移新增列不算数据变化）。

**主站库实测结果（schema 50 → 62，12 个迁移）：**

```
[1/4] 已备份主库：data/backup/kyokkou-20261201-093755.db
[2/4] 迁移前 schema 50，已记录 7 张表的内容指纹
[3/4] 迁移完成：50 → 62，应用 12 个迁移
  ✓ 完整性检查 ok
  ✓ users          7 行，内容一致
  ✓ torrents       8 行，内容一致
  ✓ snatches       3 行，内容一致
  ✓ bonus_ledger   179 行，内容一致
  ~ classes        17 行，内容变化（权限回填，符合预期）
  ✓ invites        1 行，内容一致
  ✓ requests       1 行，内容一致
  权限回填：
    ✓ 有 request.create 的等级都已补上 request.vote
    ✓ 有 comment.moderate 的等级都已补上 subtitle.manage
    ✓ 有 staff.settings 的等级都已补上 staff.pages
  预置数据：speed_tiers 11 行
演练通过。
```

`classes` 是唯一内容变化的表，且变化只来自 `permissions_json` 回填 —— 这正是迁移 055/056/058 的预期行为。

### Docker 部署实测
用**演练后的主站数据**（schema 62）挂进容器，按 `docker-compose.prod.yml` 起整套
（backend + backend-nginx + frontend + frontend-nginx），逐项验证：

| 检查 | 结果 |
| --- | --- |
| 后端容器健康、启动即迁移 | ✓ healthy，`/api/v1/health` 200 |
| 经前端 Nginx 的 `bootstrap` | ✓ 200，返回真实站点配置 |
| 经前端 Nginx 的 `torrents` 列表 | ✓ 返回真实种子（Dune / Oppenheimer） |
| 经前端 Nginx 的 `announce`（真实 passkey + 二进制 info_hash） | ✓ 返回 peer 列表 `d8:completei1e...` |
| 浏览器登录（经 Nginx） | ✓ 200，lightbringer |
| 页面渲染 `/` `/browse` `/rules` `/staff/pages` `/t/1` | ✓ 无"后端返回/加载失败"错误；详情页有评论与字幕区 |
| 直连后端 Nginx **不带** secret | ✓ **403** |
| 直连后端 Nginx 带 secret | ✓ 200 |

### 顺带改进
- 编排里对外端口改成 `${FRONTEND_PORT:-80}`：同一台机器上 80 常被占用，
  E2E 时用 `FRONTEND_PORT=31990` 就能避让，不必复制一份 compose。
- 部署文档补上 `rehearse` 命令，并把升级流程第 2 步从 `dry-run` 换成 `rehearse`。

### 结论
主站库具备升级条件（演练全绿），Docker 部署链路可用。
**但正式迁移尚未执行** —— `data/kyokkou.db` 仍是 schema 50，等确认后再跑 `pnpm migrate`。

## I4 · NexusPHP → KyokkouPT 导入（schema 63）

### 三条必须先讲清的事实
1. **密码不能转换**。NexusPHP 是 `sha256(secret + sha256(password))`（老库还有 `md5(secret+pw+secret)`），
   我们是 scrypt。所以把旧 `secret`/`passhash` 存进 `legacy_passwords`，
   用户**第一次用原密码登录成功后立刻升级成 scrypt 并删除旧记录**。
2. **`.torrent` 文件必须存在**。NexusPHP 只存 `filename`；info_hash 是文件内容的函数，
   没有文件**无法重建**（重建会变 hash，所有客户端现有任务失效）→ 跳过并写进报告。
3. **id 会变**。用户/种子都通过映射表换算，导入后不要拿旧 id 对新库。

### 实现
- 迁移 `063_legacy_passwords`：`user_id`(唯一) / `scheme` / `secret_hex` / `passhash`。
- `auth/legacy-password.ts`：按两种旧算法校验（`nexusphp-sha256` / `nexusphp-md5`）。
- `auth/legacy-upgrade.ts`：校验通过 → **先写新哈希再删旧记录**（顺序反了会在中途崩溃时把用户锁在门外）。
- 登录流程接入：scrypt 失败且存在 legacy 记录时给旧算法一次机会；升级后同步更新内存中的
  `user.password_hash`，避免后续 `current.password_hash !== user.password_hash` 的 TOCTOU 检查误判。
- **三处改密码都会删 legacy 记录**（找回密码 / 用户改密 / 站务重置）：
  否则旧密码仍然能登录，等于安全性倒退。
- `lib/import-nexusphp.ts`：读源库（裸 SQL，不套 Kysely 类型 —— 源结构随版本变）、
  写目标库、返回可读报告。幂等：用户名 / info_hash / `(user_id, torrent_id)` 三处判重。
- `db/import-nexusphp-cli.ts`：`pnpm import:nexusphp --source=<mysql://…|file:*.db>`，
  **默认 dry-run**，要 `--apply` 才写库；支持 `--category-map` / `--class-map` / `--torrents-dir` / `--limit`。
- 兜底分类不存在时**直接失败**，不会导入一半。

### 验收
- `test/import-nexusphp.test.ts` 12 项：用户导入并保存旧密码、重复导入幂等、
  disabled→banned、种子导入且 info_hash 与原站一致、缺文件跳过并记录、
  文件与库中 hash 不一致跳过、分类映射与兜底、下载记录 id 映射、重复不重复写、
  dry-run 不写库、**旧密码真实登录后自动升级 scrypt 且旧记录被删**、旧密码错误不升级。
- 四库矩阵 68 文件 649 测试通过；后端 typecheck + build 通过。

### 顺手修掉一个脆弱的测试
`backup.test.ts` 每条用例要 fork 子进程 + 跑 60+ 个迁移（0.7–1.7s），
负载高时会到 4–5s，正好贴着 vitest 默认 5s 超时 → 偶发红。
给它显式 60s 超时（这是结构性慢，不是偶发），不再让假红掩盖真问题。

### 补记 · 评论 / 求种 / 邀请 / 勋章 / 魔力流水（schema 未变，仍为 63）

在用户/种子/下载记录之上，补齐另外五类内容。每一类都有"不能照搬"的地方：

| 来源 | 处理 | 为什么不照搬 |
| --- | --- | --- |
| `comments` | 只导种子评论（`torrent>0`）；`offer>0` 的候选评论跳过 | 我们的求种是别的模型，没有"候选评论"这个位置 |
| `offers` | **只导 `allowed`**，`bounty_bonus` 记 0 | pending 还在投票、denied 已驳回，导过来只会制造噪音；旧站没有悬赏托管，凭空造魔力等于凭空发钱 |
| `invites` | 保留 `hash` 作为邀请码；已用过的标 `used` 并挂到受邀人 | 邀请码是用户手里的凭据，改成新码等于让所有人手里的码失效 |
| `medals` | slug 用 `nexus-<id>`；**`bonus_multiplier` 强制 1** | 旧的加成是另一套经济参数，搬过来会直接改变魔力产出 |
| `bonus_logs` | `balance_after` 用旧站「变动后余额」，`business_type` 映射成我们的 `kind` | 流水要对得上账，不能把历史余额抹成 0；但后续结算从 `users.bonus` 重新开始 |

幂等补强：评论按 `(torrent, user, created_at)` 判重（旧站没有稳定外部 id），
魔力流水按 `ref_type='import' + ref_id=<旧 id>` 判重。这两类原本没做幂等检查，
被「重复导入不重复写」这条用例抓出来了 —— 一并修掉。

测试从 12 项增到 19 项：评论跳过候选、求种只导 allowed 且悬赏为 0、
已用邀请挂受邀人、勋章不带旧倍率、流水 kind 映射与余额接续、
五类重复导入为 0、dry-run 不写五类。四库矩阵 68 文件 **656** 测试通过。

## G4 · H&R 对齐常见 PT 站规则（schema 66）

对照某站点的 H&R 规则逐条落地。**不是全部照搬**，差异见下。

### 本次实现
| 需求 | 实现 |
| --- | --- |
| 下载**完成**时开始考核 | `evaluateHnr` 新增 `completedNow`，由 `persist.ts` 的 `event=completed && !alreadyCompleted` 传入 |
| 种子级开关 | `torrents.hr`：`inherit` / `on` / `off`，发布者上传时可选 |
| 未达标发通知 | 站内信 `kind=hnr`，链接到 `/me/hnr`；达标不打扰 |
| 自动 ban 规则 | `auto_rules` 表 + `hnr_ban` 执行器；默认关闭、支持 dry_run、可配阈值 |
| 等级线 | `hnr_policies.exempt_min_class_rank`：rank 达到即不产生义务 |
| 列表/详情 HR 标记 | `torrentSummary` 新增 `hnr` / `hnr_mode`（已把种子级覆盖与分区策略合算） |
| RSS `[HR]` | 被考核种子的 `<title>` 末尾加 `[HR]`，方便盒子按关键词过滤 |

### 与参考站点的差异（有意为之）
1. **通知用站内信，不用私信。** H&R 是系统判定，混进私信收件箱会让「谁给我发的」变得混乱；
   站内信带链接，首页与通知列表都能直达处理页。
2. **契约（contract）免疫未做。** 参考站点有「参与契约期间免疫」，
   本项目没有契约系统；等契约功能落地后再接，不预先造一个假开关。
3. **自动规则做成通用表。** `auto_rules` 有 `kind` + `params_json`，
   目前只实现 `hnr_ban`，`class_demote` / `warn` / `notify` 留了位置但不假装已实现。
4. **默认值改为 7 天 / 24 小时**（对齐参考站点），但 `requirement` 默认仍是 `seed_time`，
   没有跟着改成「做种与分享率都要」——那会让存量站点突然变严。

### 关键实现细节
- **终态后重新下载从 0 重新算**：义务进入 `reached/unreached/pardoned/voided` 时记下
  `reset_downloaded`；之后 `downloaded - baseline` 达到门槛才把同一行重置为 `inspecting`
  （唯一约束不允许新建第二条）。进行中则继续累计，不重置。
- **自动封禁的免疫规则**：管理员/版主、等级线以上、等级自带 `exempt_hr` 一律跳过。
- **封禁即踢会话**：同一事务里删 `sessions`，避免已登录客户端继续用。
- **坏参数不执行**：`params_json` 解析失败视为空参数，宁可不封也不误封。

### 验收
- 新增 `test/hnr-ratio.test.ts` 26 项 + `test/hnr-torrent-switch.test.ts` 21 项，
  覆盖：完成才起算、种子级三态、等级线豁免、未达标通知（达标不通知）、
  自动封禁（阈值/dry_run/免疫/禁用）、RSS `[HR]`、规则 CRUD 与权限。
- 全量 70 文件 **696 测试通过**；四库矩阵此前已验证到 682，本轮改动后再跑。

### 顺手修掉的两个测试脆弱点
1. `test/tracker.test.ts` 依赖「达门槛就建义务」，改成完成起算后失效 —— 这是**语义变更**导致，已确认符合预期。
2. `test/username.test.ts` 手工补列模拟旧库，又漏了新列（第三次）。已补齐并加注释说明「加列时要同步」。
