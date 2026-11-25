# backend 贡献指南

这是后端仓库。通用规则（CLA、提交规范、安全、跨仓库约定）见 [组织级贡献指南](https://github.com/KyokkouPT/.github/blob/main/CONTRIBUTING.md)。

## 环境

- Node.js 24+ 与 pnpm
- 默认 SQLite，不需要额外安装数据库服务

## 启动

```bash
pnpm install
cp .env.development.example .env
pnpm migrate && pnpm seed
pnpm dev
```

Windows PowerShell 用 `Copy-Item` 代替 `cp`。`pnpm seed` 只用于开发，会写入演示账号与数据；生产环境禁止执行。

## 目录

```text
src/
  app.ts               Fastify 组装
  server.ts            启动与优雅退出
  auth/                scrypt、会话、CSRF、权限
  db/migrations/       数据库迁移（按版本顺序执行）
  lib/                 业务逻辑
  routes/              API 路由
  tracker/             announce 解析与 peer 注册表
test/                  vitest
vendor/contracts/      共享 DTO（与前端保持一致）
vendor/config/         站点设置 schema 与默认值
```

## 提交前检查

```bash
pnpm typecheck && pnpm test && pnpm build
```

三项都通过才会合并；只“能编译”不算完成。

## 迁移

- 所有 schema 变更走迁移，不手改线上表；
- 迁移必须同时兼容 SQLite / MySQL / MariaDB / PostgreSQL；
- MySQL/MariaDB 的 DDL 非事务，迁移要可重入，或失败时能明确报错；
- 改动 SQL 时至少验证 SQLite；依赖方言时同时验证 MySQL 和 PostgreSQL。

## 测试

- 新增 API、业务规则或边界条件时补对应测试；
- `pnpm test` 必须全绿；
- 邮件相关改动可跑 `pnpm test:docker`（需要 Docker，非必需）。

## Pull Request

模板会要求：

- `pnpm typecheck && pnpm test && pnpm build` 通过；
- 涉及 SQL 时说明验证过哪些数据库；
- 签署 CLA。

## 不要提交

`node_modules/`、`data/`、`dist/`、`.env`、运行时上传的文件。
