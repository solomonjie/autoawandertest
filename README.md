# 电瓶车躲大鹅（暂定名）

浏览器单机小游戏 + 服务端对局记录与全局排行榜。零构建：原生 HTML/CSS/ES Modules + Canvas 2D 前端，Node.js 单进程服务端（内置 `node:http` + `node:sqlite`，SQLite WAL）。

## 环境要求

- Node.js >= 22.5.0（服务端使用内置 `node:sqlite`，无需安装数据库）
- 运行 E2E 验收需要已安装的 Chrome / Edge 浏览器，并执行 `npm install` 安装 Playwright

## 启动

```bash
npm start
# 默认监听 http://127.0.0.1:3000
```

可用环境变量：`HOST`（默认 `127.0.0.1`）、`PORT`（默认 `3000`）、`DB_PATH`（默认 `data/app.db`，首次启动自动建表并初始化 `schema.sql`）。

## 测试

```bash
npm test                 # 前端逻辑单测 + 服务端单测 + API 集成测试（node:test）
npm run test:unit        # 单测：校验、数据库约束、状态机/幂等 seq、排行榜聚合、前端逻辑
npm run test:integration # HTTP API 集成测试
npm run test:e2e         # Playwright 真实浏览器验收（Chrome + Edge，串行）
```

E2E 截图默认输出到 `test-results/e2e/`，可通过 `E2E_ARTIFACT_DIR` 指定目录。

## 目录结构

- `schema.sql`：SQLite v1 表结构与索引（`rounds`、`score_events`）
- `src/server/`：服务端（配置、仓储、对局服务、排行榜服务、只读查验、HTTP 层、启动入口）
- `public/`：前端单页（`index.html`、`styles.css`、`js/` 下游戏引擎、渲染、输入、上报队列、排行榜视图等）
- `test/unit/`：服务端与前端逻辑单元测试
- `test/integration/`：HTTP API 集成测试
- `test/e2e/`：Playwright 真实浏览器验收测试

## 接口概览

- `POST /api/rounds`：开局创建对局（昵称去首尾空白后 1–12 个 Unicode 码点）
- `POST /api/rounds/{roundId}/scores`：上报得分事件（`seq` 连续、幂等重放、冲突与终态保护）
- `POST /api/rounds/{roundId}/finish`：碰撞结束结算（可携带待补传 `pendingEvents`，时长合理性校验）
- `POST /api/rounds/{roundId}/abort`：中断上报（`pagehide` + `sendBeacon`，幂等）
- `GET /api/leaderboard`：全局排行榜 Top 10（仅 `ended`，同名取最高分，同分先达成者在前）
- `GET /api/rounds/{roundId}`、`GET /api/rounds`：只读查验单局明细与对局列表
- `GET /api/health`：健康检查
