'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/app-context';
import { CHANGELOG } from './changelog-data';

const ARCHITECTURE_COMPARE = [
  {
    dim: '核心定位',
    dsh: '重型通用插件化 Agent 平台（强调模块热插拔、多租户插件隔离、全量事件溯源）',
    pi: '轻量级编码 / 工具执行内核（统一模型适配、流式消息、Tool-Use Loop）',
    xiaomo: '长篇小说创作领域 Harness（作品事实控制面、确定性上下文与版本状态机）',
  },
  {
    dim: '执行模式',
    dsh: '通用事件总线驱动的开放式编排，抽象层厚、接入与运维成本高',
    pi: '开放式 ReAct / Tool-Use Loop，由模型自主决定调用哪些工具、循环几轮',
    xiaomo: '确定性三阶段流水线（立项 → 设定大纲 → 分章起草/独立审稿/提交），有界可控',
  },
  {
    dim: '状态与一致性',
    dsh: '依赖通用插件各自维护状态，缺少长篇叙事的时序与正史语义',
    pi: '以线性对话 Session 为中心，跨几十章极易上下文膨胀、吃书与设定漂移',
    xiaomo: '代码强制 chapter < N 硬时间隔离、作者显式提交边界与 dirty_from_chapter 脏水位线',
  },
  {
    dim: '审稿与防串台',
    dsh: '无内置创作审稿机制，需自行开发插件编排',
    pi: '同一会话内自查易受生成惯性影响，参考资料与正史易混杂串台',
    xiaomo: '起草与审稿双上下文隔离；百万字拆书库仅作为只读文风通道，审稿阶段严格剥离',
  },
  {
    dim: '在「小墨」中的角色',
    dsh: '刻意不引入——避免过度抽象与平台复杂度压垮垂直业务迭代',
    pi: '精准复用——承担开放式「拆书研究问答」的 Tool-Use Loop 与多模型统一适配层',
    xiaomo: '核心自研——承担长篇创作主链路，把确定性工程护栏从模型概率猜测中彻底抽离',
  },
];

const METRICS = [
  { value: '-61%', label: '向量库存储压缩', detail: '476.9 MB → 186.5 MB（S3 原文剥离 + int8 量化）' },
  { value: '~239 MiB', label: '2核 2G 五容器常态内存', detail: 'Nginx + App + Worker + PG(pgvector) + Redis' },
  { value: '41 / 41', label: 'CI 自动化测试门禁', detail: '覆盖鉴权、隔离、写作状态机、SSE 与存储' },
  { value: '0 行', label: '生产内联样式（严格 CSP）', detail: '全站零 inline style，完整支持 nonce CSP' },
];

export default function AboutPage() {
  const [tab, setTab] = useState('arch');
  const [health, setHealth] = useState(null);

  const { appState } = useApp();
  useEffect(() => {
    if (!appState?.account) return;
    fetch('/api/health')
      .then(res => res.json())
      .then(setHealth)
      .catch(() => setHealth(null));
  }, [appState?.account?.username]);

  return (
    <div className="wb-page wb-about-page">
      <div className="wb-page-header">
        <div>
          <h1>小墨 · 架构设计与更新日志</h1>
          <p className="muted">
            专为长篇小说打造的结构化 AI 创作工作台——记录每一次有目的的工程演进与核心架构取舍。
          </p>
        </div>
        <div className="wb-row-wrap">
          <Link href="/novel/ideation" className="button primary">
            进入创作工作台 →
          </Link>
        </div>
      </div>

      {appState?.account && health && (
        <section className="card wb-health-bar wb-mb-20">
          <div className="wb-row-between wb-row-wrap">
            <div className="wb-row-wrap">
              <span className="chip wb-chip-ok">
                ● 服务在线 ({health.service})
              </span>
              <span className="chip">
                PostgreSQL + pgvector：{health.postgres?.enabled ? `${health.postgres.status} (${health.postgres.latencyMs ?? '-'}ms)` : '本地模式'}
              </span>
              <span className="chip">
                Redis + BullMQ：{health.redis?.enabled ? `${health.redis.status} (${health.redis.latencyMs ?? '-'}ms)` : '本地模式'}
              </span>
              {health.embedding && (
                <span className="chip">
                  Embedding：{health.embedding.provider} · {health.embedding.model}
                </span>
              )}
            </div>
            <span className="muted wb-text-xs">实时探活 /api/health</span>
          </div>
        </section>
      )}

      <div className="wb-about-tabs wb-mb-20" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'arch'}
          className={`wb-pill${tab === 'arch' ? ' active' : ''}`}
          onClick={() => setTab('arch')}
        >
          📘 系统说明
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'changelog'}
          className={`wb-pill${tab === 'changelog' ? ' active' : ''}`}
          onClick={() => setTab('changelog')}
        >
          📝 更新日志（{CHANGELOG.length}）
        </button>
      </div>

      {tab === 'arch' ? (
        <div className="wb-stack-md">
          <section className="card">
            <h2 className="wb-section-h2">一、为什么做「小墨」：大模型是发动机，Harness 是底盘与刹车</h2>
            <p className="wb-about-lead">
              直接用通用聊天框（如 DeepSeek 对话框）或通用 Agent 写长篇小说，本质上是把几十万字的创作状态塞进一段不断膨胀的线性聊天记录里，靠模型的概率注意力赌它不要忘设定。写到十几章后，必然面临<strong>上下文失焦、人物吃书、改前章引发后章静默崩塌、参考书文风串台</strong>四个工程死结。
            </p>
            <p className="wb-about-lead wb-mt-8">
              「小墨」的核心设计原则非常克制：<strong>开放探索用成熟 SDK（Pi SDK 负责拆书问答的多轮 Tool-Use Loop），确定性长程生产自研领域 Harness</strong>——把不该交给模型概率猜测的状态管理、时序隔离、质量门禁与版本水位线全部下沉到确定性的代码与数据库层。
            </p>
          </section>

          <section className="wb-metric-grid">
            {METRICS.map(m => (
              <article key={m.label} className="card wb-metric-card">
                <div className="wb-metric-val">{m.value}</div>
                <div className="wb-metric-label">{m.label}</div>
                <p className="muted wb-text-xs wb-mt-4">{m.detail}</p>
              </article>
            ))}
          </section>

          <section className="card">
            <h2 className="wb-section-h2">二、架构选型对比：DSH vs Pi SDK vs 小墨领域 Harness</h2>
            <p className="muted wb-text-sm wb-mb-12">
              不盲目堆砌重型框架，也不把领域状态塞进通用黑盒循环——清晰界定三者的职责边界：
            </p>
            <div className="wb-table-wrap">
              <table className="wb-compare-table">
                <thead>
                  <tr>
                    <th>对比维度</th>
                    <th>DSH（通用插件运行时）</th>
                    <th>Pi SDK（通用 Agent 内核）</th>
                    <th className="wb-col-highlight">小墨领域 Harness（自研）</th>
                  </tr>
                </thead>
                <tbody>
                  {ARCHITECTURE_COMPARE.map(row => (
                    <tr key={row.dim}>
                      <td className="wb-td-dim">{row.dim}</td>
                      <td>{row.dsh}</td>
                      <td>{row.pi}</td>
                      <td className="wb-col-highlight">{row.xiaomo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <h2 className="wb-section-h2">三、全栈运行与数据流架构图</h2>
            <p className="muted wb-text-sm wb-mb-12">
              运行在阿里云北京 2核 2GiB ECS 的 5 容器生产架构：Web 请求层、异步 Worker 与存储层完全解耦。
            </p>
            <div className="wb-diagram-box">
              <svg viewBox="0 0 920 380" className="wb-svg-diagram" role="img" aria-label="小墨全栈运行与数据流架构图">
                <defs>
                  <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#244b3a" />
                  </marker>
                </defs>

                {/* Row 1: Client & Nginx */}
                <rect x="20" y="24" width="165" height="64" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="102" y="51" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">浏览器工作台</text>
                <text x="102" y="71" textAnchor="middle" fontSize="11" fill="#616b5e">Next.js 16 / React 19</text>

                <line x1="185" y1="56" x2="232" y2="56" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />

                <rect x="236" y="24" width="185" height="64" rx="10" fill="#edf1e7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="328" y="51" textAnchor="middle" fontSize="13" fontWeight="700" fill="#244b3a">Nginx 1.27 网关</text>
                <text x="328" y="71" textAnchor="middle" fontSize="11" fill="#616b5e">SSE 无缓冲 · 动态 DNS</text>

                <line x1="421" y1="56" x2="468" y2="56" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />

                <rect x="472" y="24" width="210" height="64" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="577" y="51" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">Express 5 API 服务</text>
                <text x="577" y="71" textAnchor="middle" fontSize="11" fill="#616b5e">鉴权 · 限流 · AES-GCM 凭证库</text>

                <line x1="682" y1="56" x2="729" y2="56" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />

                <rect x="733" y="24" width="167" height="64" rx="10" fill="#fcfcf7" stroke="#8aa191" strokeWidth="1.5" strokeDasharray="4 3" />
                <text x="816" y="51" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">多模型与向量 API</text>
                <text x="816" y="71" textAnchor="middle" fontSize="11" fill="#616b5e">DeepSeek · 百炼 · 硅基流动</text>

                {/* Row 2: Dual Execution Engines */}
                <line x1="530" y1="88" x2="310" y2="142" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />
                <line x1="620" y1="88" x2="670" y2="142" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />

                <rect x="40" y="146" width="430" height="92" rx="12" fill="#edf1e7" stroke="#244b3a" strokeWidth="2" />
                <text x="255" y="172" textAnchor="middle" fontSize="14" fontWeight="700" fill="#244b3a">小墨长篇创作 Harness（自研确定性控制面）</text>
                <text x="255" y="196" textAnchor="middle" fontSize="11.5" fill="#202820">① 灵感立项 &lt;choices&gt;/&lt;pitch&gt; → ② 设定大纲 → ③ 分章起草/审稿</text>
                <text x="255" y="218" textAnchor="middle" fontSize="11" fill="#616b5e">chapter &lt; N 硬时间隔离 · 独立审稿人 · 作者提交边界 · 脏水位线</text>

                <rect x="505" y="146" width="395" height="92" rx="12" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="702" y="172" textAnchor="middle" fontSize="13.5" fontWeight="700" fill="#202820">拆书研究问答（复用 Pi SDK Tool-Use Loop）</text>
                <text x="702" y="196" textAnchor="middle" fontSize="11.5" fill="#202820">多轮自主检索规划 → novel_search / read_chapter</text>
                <text x="702" y="218" textAnchor="middle" fontSize="11" fill="#616b5e">只读参考书通道：仅注入文风片段，绝不污染原创正史</text>

                {/* Row 3: Data & Async Infrastructure */}
                <line x1="150" y1="238" x2="130" y2="286" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />
                <line x1="360" y1="238" x2="365" y2="286" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />
                <line x1="650" y1="238" x2="600" y2="286" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />
                <line x1="780" y1="238" x2="800" y2="286" stroke="#244b3a" strokeWidth="1.5" markerEnd="url(#arrow)" />

                <rect x="20" y="290" width="215" height="68" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="127" y="317" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">PostgreSQL 16 + pgvector</text>
                <text x="127" y="338" textAnchor="middle" fontSize="11" fill="#616b5e">作品/版本/正史 + HNSW 向量索引</text>

                <rect x="255" y="290" width="215" height="68" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="362" y="317" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">Redis 7 + BullMQ</text>
                <text x="362" y="338" textAnchor="middle" fontSize="11" fill="#616b5e">限流缓存 · 异步队列持久化</text>

                <rect x="490" y="290" width="200" height="68" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="590" y="317" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">独立 Worker 容器</text>
                <text x="590" y="338" textAnchor="middle" fontSize="11" fill="#616b5e">百万字索引 · 正史异步抽取</text>

                <rect x="710" y="290" width="190" height="68" rx="10" fill="#fcfcf7" stroke="#244b3a" strokeWidth="1.5" />
                <text x="805" y="317" textAnchor="middle" fontSize="13" fontWeight="700" fill="#202820">S3 / R2 / 阿里云 OSS</text>
                <text x="805" y="338" textAnchor="middle" fontSize="11" fill="#616b5e">大文本原文剥离 · 预签名直链</text>
              </svg>
            </div>
          </section>

          <section className="card">
            <h2 className="wb-section-h2">四、企业级全自动 CI/CD 发布流水线</h2>
            <p className="muted wb-text-sm wb-mb-12">
              代码推入 main 分支后全程零人工介入：质量门禁拦截 → 不可变 SHA 镜像 → VPC 内网秒拉 → 探活失败自动回滚。
            </p>
            <div className="wb-pipeline-flow">
              <div className="wb-pipe-node">
                <div className="wb-pipe-step">1. Git Push</div>
                <div className="muted wb-text-xs">推送 main 分支触发 GitHub Actions</div>
              </div>
              <span className="wb-pipe-arrow">→</span>
              <div className="wb-pipe-node">
                <div className="wb-pipe-step">2. 测试门禁</div>
                <div className="muted wb-text-xs">41 项集成单测全过才允许打包</div>
              </div>
              <span className="wb-pipe-arrow">→</span>
              <div className="wb-pipe-node">
                <div className="wb-pipe-step">3. 镜像构建</div>
                <div className="muted wb-text-xs">多阶段 amd64 镜像推阿里云 ACR</div>
              </div>
              <span className="wb-pipe-arrow">→</span>
              <div className="wb-pipe-node">
                <div className="wb-pipe-step">4. VPC 滚动部署</div>
                <div className="muted wb-text-xs">ECS 内网秒拉 + Nginx 动态切换</div>
              </div>
              <span className="wb-pipe-arrow">→</span>
              <div className="wb-pipe-node wb-pipe-node-ok">
                <div className="wb-pipe-step">5. 探活与回滚</div>
                <div className="muted wb-text-xs">/api/health 失败自动回滚旧 SHA</div>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <section className="wb-timeline">
          {CHANGELOG.map(item => (
            <article key={item.version} className="card wb-timeline-item">
              <div className="wb-row-between wb-row-wrap wb-mb-8">
                <div className="wb-row">
                  <span className="wb-ver-badge">{item.version}</span>
                  <h3 className="wb-timeline-title">{item.title}</h3>
                </div>
                <div className="wb-row">
                  <span className="chip">{item.tag}</span>
                  <span className="muted wb-text-xs">{item.date}</span>
                </div>
              </div>
              <div className="wb-why-box wb-mb-12">
                <strong>为什么改：</strong>{item.why}
              </div>
              <ul className="wb-change-list">
                {item.changes.map((c, idx) => (
                  <li key={idx}>{c}</li>
                ))}
              </ul>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
