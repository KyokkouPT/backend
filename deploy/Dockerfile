# KyokkouPT 后端镜像。
#
# 只做一件事：把 TypeScript 编译成 dist/，然后用 node 跑起来。
# 数据库不在镜像里 —— 默认 SQLite（挂卷），或外接 MySQL/PostgreSQL。
#
# 构建：
#   docker build -f deploy/Dockerfile -t kyokkoupt-backend:latest .
FROM node:24-bookworm-slim AS build

# better-sqlite3 在部分平台没有预编译包，需要本地编译工具链。
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

WORKDIR /app

# 先只装依赖，利用层缓存：源码改动不会重新装依赖。
# pnpm-workspace.yaml 不是工作区定义，而是 pnpm 11 的构建脚本策略；
# 不带上它，`pnpm install` 会因为未批准的 build script 直接失败。
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY vendor ./vendor
RUN pnpm install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

# 装生产的依赖树（不含 devDependencies），单独一层。
FROM node:24-bookworm-slim AS deps
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY vendor ./vendor
RUN pnpm install --frozen-lockfile --prod

FROM node:24-bookworm-slim AS runtime

WORKDIR /app

# 只带运行时需要的东西：编译产物、生产依赖、契约与配置副本。
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/vendor ./vendor
COPY --from=build /app/dist ./dist
COPY package.json ./

# 非 root 运行；数据目录预先建好并授权，方便直接挂卷。
RUN mkdir -p /app/data && chown -R node:node /app
USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=31001
# SQLite 默认落在卷里；用 MySQL/PostgreSQL 时覆盖 DATABASE_DRIVER/DATABASE_URL。
ENV DATABASE_DRIVER=sqlite
ENV DATABASE_URL=file:./data/kyokkou.db

EXPOSE 31001

# 用内置的 health 端点做容器健康检查，避免"进程活着但事件循环卡住"被误判为健康。
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||31001)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 必须用 tsx 启动：`@kyokkou/contracts` / `@kyokkou/config` 以 TS 源码形式
# 通过 file: 依赖引入，纯 node 无法在 node_modules 里做类型剥离
# （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。tsx 已在 dependencies 里。
CMD ["node", "--import", "tsx", "dist/server.js"]
