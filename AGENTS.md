# AGENTS.md

组织级 Agent 演示：Next.js App Router 前端 + Express 同源 `/api`。纯 JS/JSX，无类型、无 lint（现状，非疏漏）。

## 命令

- 装依赖：`npm ci`
- 测试：`npm test`（node:test，以本次输出为准）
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

## 发布检查

- 本项目使用独立 Git。移动目录时保留原仓库、远端、钩子与工作流。用 `git status -sb` 检查未提交内容，另用 `git fetch origin` 和 `git log --left-right --oneline origin/main...HEAD` 核对提交差异。
- 改登录或部署逻辑时，用生产模式和配置了 `ANC_PUBLIC_ORIGIN` 的场景验证。ECS 游客只能浏览内置样书，`/api/auth/status` 返回 `readOnlyDemo: true`。真实工作区和模型调用要求登录。独立 Next.js 预览仅展示样书，开发环境默认保留游客工作区。保留开发和生产两类测试。
- 经 Nginx 验收时，Host 取运行容器内 `new URL(ANC_PUBLIC_ORIGIN).host`，包含非默认端口。健康检查须成功，匿名 GET `/api/auth/status` 应返回 200，GET `/api/state` 应返回 401。若两者均为 403，先核对 Host 和代理转发。
- 按推送的 SHA 核对 Actions 任务结论、响应码和回滚记录。回滚后的容器也可能健康，不能据此确认新版上线。
