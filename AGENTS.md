# AGENTS.md

组织级 Agent 演示：Next.js App Router 前端 + Express 同源 `/api`。纯 JS/JSX，无类型、无 lint（现状，非疏漏）。

## 命令

- 装依赖：`npm ci`
- 测试：`npm test`（node:test，7 文件 42 case，约 4 秒）
- 本地：`npm run dev`（http://localhost:3400，需 `.env.local`）
- 生产构建：`npm run build && npm run start:production`

## 结构

- `src/` 服务端逻辑：`app.js` 组装、`store.js` 持久化、`security.js` 鉴权、`writing/` 写作管线
- `app/` Next.js 页面与组件；`pages/` 遗留路由
- `test/` 与 `src/` 模块一一对应
- `server.js` 入口；`.env.example` 是环境变量唯一清单

## 边界

- 首次克隆后执行 `git config --local core.hooksPath .githooks`，启用提交前检查
- 提交前 `npm test` 必须通过，不许 `--no-verify`
- 不提交：`.env*`（`.env.example`、`.env.prod.example` 除外）、`.data/`、`*.sqlite*`
- 不擅自加依赖；`devDependencies` 为空是刻意的
- 密钥只走服务端环境变量，绝不进前端或公开代码
- 改 `src/` 模块时同步新增或修正 `test/` 对应用例

## 约定

- Node 24（`.nvmrc`）。本地 22/26 与 CI 不一致会造成"本地过、上线挂"
- 生产是 `push main` 即构建部署（`deploy.yml`），合并前务必确认测试已过
