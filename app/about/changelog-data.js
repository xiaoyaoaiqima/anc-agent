export const CHANGELOG = [
  {
    version: 'v0.6',
    date: '2026-12-10',
    tag: '体验与可运维性',
    title: '品牌定名「小墨」、页面加密托管 Embedding Key 与架构文档页',
    why: '之前切换阿里云百炼或硅基流动向量 Key 仍需 SSH 改 .env.prod；同时希望向访客与评审者透明展示架构演进和每次迭代动机。',
    changes: [
      '将 dashscope（百炼 text-embedding-v3）与 siliconflow（免费 BAAI/bge-m3）接入统一 AES-256-GCM 加密凭证库，支持前端实时校验、落库与切换，告别手工改配置文件。',
      '修复 Docker Compose 滚动重建容器后 Nginx 静态 upstream 缓存旧 IP 导致的 502 问题，改用 Docker 内置 DNS（127.0.0.11）动态解析 + 自动 reload。',
      '新增免登录公开的 /about 架构设计与更新日志页，集成线上 /api/health 实时中间件探活状态。',
    ],
  },
  {
    version: 'v0.5',
    date: '2026-12-09',
    tag: '基础设施与上线',
    title: 'All-in 长篇小说创作 + 阿里云 2核 2GiB 五容器生产上线',
    why: '原项目同时背负品牌营销演示壳与小说创作，定位撕裂且依赖 Vercel 托管无法体现完整服务端部署与中间件治理能力。',
    changes: [
      '彻底剥离品牌营销工作台与 PDF RAG，聚焦「小墨」长篇小说创作单一业务线。',
      '在阿里云北京 2核 2GiB ECS 上落地 Docker Compose 五容器架构（Nginx + Next.js/Express + BullMQ Worker + PostgreSQL/pgvector + Redis），精细调优后全栈常态总内存仅 ~239 MiB。',
      '搭建 GitHub Actions → 阿里云 ACR（北京 VPC 内网拉取）→ ECS 滚动部署全自动流水线，内置 41 项单测门禁、不可变 SHA 镜像标签与 /api/health 失败自动回滚。',
    ],
  },
  {
    version: 'v0.4',
    date: '2026-12-07',
    tag: '架构重构',
    title: '统一全站 React App Router 架构与严格 CSP 零内联样式',
    why: '旧版混合了 vanilla-DOM 控制台与 React 页面，模型切换器与设置弹窗在两端样式和交互不一致，且生产环境严格 nonce CSP 会拦截 React 内联 style。',
    changes: [
      '删除 14 个遗留 vanilla-DOM 文件，全站统一为单一 AppProvider + AppShell + 共享 ModelSwitcher / SettingsDialog / AccountGate。',
      '将所有组件样式迁移至 globals.css，实现 app/ 目录下零 inline style 属性，100% 通过严格生产 CSP。',
      '将 AI 拆书问答（SSE）与 TXT 导入直接内置进拆书研究页，消除跨控制台跳转。',
    ],
  },
  {
    version: 'v0.3',
    date: '2026-12-07',
    tag: '交互体验',
    title: '灵感立项持久化多会话与通用 <choices> 决策协议',
    why: '刷新页面会丢失灵感讨论上下文，且纯文本来回追问效率低；同时需要在写章时借鉴参考书文风而不污染正史。',
    changes: [
      '新增 writing_ideation_sessions 持久化多会话管理，支持切换、删除与自动同步右侧立项卡。',
      '解耦通用 <choices> 结构化决策协议与 <ChoicePrompt /> 组件，支持键盘数字键一键拍板。',
      '打通只读参考书库借鉴：仅在起草阶段注入检索到的文风/场景片段，独立审稿阶段严格剥离防串台。',
    ],
  },
  {
    version: 'v0.2',
    date: '2026-12-06',
    tag: '核心运行时',
    title: '自研长篇小说创作 Harness（三阶段写作流 + 硬时间隔离）',
    why: '直接用通用聊天框或开放式 Agent Loop 写长篇极易“吃书”、人设漂移、改前章导致后章静默崩塌。',
    changes: [
      '落地「灵感立项 → 设定与大纲 → 分章生成与审稿」确定性三阶段流水线（src/writing/*）。',
      '实现 chapter < N 硬时间点上下文装配、隔离上下文的独立连续性审稿（Review JSON）、作者显式 Commit 提交边界。',
      '实现回改旧章自动推进 dirty_from_chapter 脏水位线，显式标记受影响的后续章节。',
    ],
  },
  {
    version: 'v0.1',
    date: '2026-12-06',
    tag: '存储与检索优化',
    title: '对象存储剥离大文本与 int8 向量量化（库体积 -61%）',
    why: '百万字参考小说原文与 float32 向量全部塞在数据库里导致单库膨胀至 476.9 MB，冷启动与备份成本过高。',
    changes: [
      '抽象 S3 兼容对象存储层（src/blob-store.js），支持 Cloudflare R2、阿里云 OSS 与本地目录降级。',
      '剥离 raw_text 原文至对象存储，并将 64,655 条小说切片向量量化为 int8，数据库体积从 476.9 MB 降至 186.5 MB（压缩 61%）。',
    ],
  },
];
