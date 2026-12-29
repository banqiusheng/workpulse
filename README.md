# WorkPulse 脉搏工坊 (`v3.0-open-toolkit`)

> **面向 5–50 人敏捷团队的 AI 每日梳理、人物甘特看板、全员成长画像与会议决议追责工具包**
> 零外部服务器依赖 · 一键部署于 Cloudflare Workers + D1 · 后台可视化接入 **飞书 / 企业微信 / 钉钉** 表单卡片与 **腾讯会议 / 钉钉会议 / 飞书妙记**

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](./LICENSE)
[![Runtime: Cloudflare Workers + D1](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020)](https://developers.cloudflare.com/workers/)
[![Stack: React 19 + Hono + TypeScript](https://img.shields.io/badge/Stack-React%2019%20%2B%20Hono%20%2B%20Zod-0f172a)](./package.json)

---

## 为什么做 WorkPulse？

大厂 OA（飞书汇报、钉钉日志、重型项目管理工具）对小微与成长型团队往往存在三个痛点：
1. **填报体验割裂**：每天要在多个项目表单之间切换勾选，员工沦为“填表机器”，却得不到任何对自身成长有价值的梳理和反馈。
2. **项目管理与日报脱节**：甘特图画完就死在文档里，员工每天写的日报需要管理者人肉阅读再去改项目进度表。
3. **开会拍板后无人盯防**：腾讯会议、飞书妙记、钉钉闪记转出了几万字纪要，但**“谁负责、哪天交、怎么在项目看板上追踪、没推进怎么提醒”**缺乏硬闭环。

**WorkPulse 脉搏工坊**用一套极简全栈架构把这三件事拧成一个自动运转的闭环：
- **对员工（每日成长教练）**：一个输入框随手写下今日做的所有事（或直接在飞书卡片 / 企微 / 钉钉群对话提交），AI 自动帮你结构化提炼产出、温和指出当前动作是否偏离负责重点、给出下一步成长建议，并沉淀为**全员可见的五维阶段性成长画像**。
- **对项目（人物 × 工作内容甘特看板）**：AI 根据 `项目目标 × 成员双层职责（公司常态职责 + 项目专项分工）` 后台异步拆解出排期基线；每日汇报自动更新甘特进度条（**AI 最高封顶 `90% 待验收`，`100%` 须人工确认防虚高**）。
- **对会议（四步落实到人硬闭环）**：会议转写自动识别待办，经过**实名/语音别名匹配 → 三要素核验一键派单上甘特图 → 甘特条原话与录制溯源 → 临期未提日报提交前主动追问盯防**，确保会上定的事件件有着落。

---

## 会议决议落实到人 & 跨平台协同架构

```mermaid
flowchart LR
  subgraph IM["三大办公平台填报入口（后台可配置）"]
    F1["飞书原生输入框卡片 / 免登"]
    W1["企业微信静默免登 / 对话"]
    D1["钉钉加签互动卡片 / @机器人"]
    Q1["工位二维码扫码 /checkin"]
  end

  subgraph MTG["三大会议系统自动接入"]
    M1["腾讯会议 Webhook / CLI 推送"]
    M2["飞书妙记 / 飞书会议事件"]
    M3["钉钉闪记 / 钉钉会议推送"]
  end

  subgraph CORE["WorkPulse 核心闭环引擎 (Cloudflare Workers + D1)"]
    A1["1. 实名 + 手机号 + 语音别名映射"]
    A2["2. 三要素待拍板池 (项目 + 唯一责任人 + 截止日)"]
    A3["3. 人物 × 工作内容甘特图 ([会议决议] 徽标 & 原话溯源)"]
    A4["4. 日报提交前反向盯防 + 双视角成长教练评估"]
    A5["5. 全员五维阶段成长画像 & 周报自动汇总"]
  end

  IM --> A4
  MTG --> A1 --> A2 -->|"一键派单入项"| A3
  A3 <-->|"临期未提自动追问 / 进度联动"| A4 --> A5
```

---

## 核心特性一览

| 模块 | 关键设计亮点 |
| :--- | :--- |
| **双层职责与异步 AI 拆解** | 区分「公司级常态职责」与「项目内专项职责」；AI 拆解基于 `ctx.waitUntil` 后台异步运行，离开页面绝不中断，实时显示读秒状态横幅。 |
| **人物 × 工作内容甘特看板** | 按负责人分泳道展示具体交付项时间轴、今日红线、预期偏差预警；点击任意甘特条可查看近期日报归集流水、**会议拍板原话与原始录制链接**，并支持管理员拖动滑块人工校准锚点。 |
| **一框写日报 & 反向追责守卫** | 跨项目工作与日常运维杂事一框输入；若手头有**剩余 ≤ 2 天或已逾期的 `[会议决议]` 交付项**在日报中只字未提，提交前自动触发 `【会议交办跟进】` 温和追问；支持近 7 天补交、当日幂等修改重评、一键请假免交；大模型故障时原文 100% 落库不丢失。 |
| **双视角评估 & 全员成长画像** | **员工视角**输出「产出结构化梳理 + 动作纠偏 + 下一步成长建议」；**管理视角（严格权限隔离）**输出风险信号灯与主线精力占比；支持生成阶段性五维能力雷达（主线聚焦度/交付兑现力/攻坚解难力/跨项协同度/成长进化率）与跨期对比。 |
| **后台可视化三平台集成中心** | 无需改代码重新打包：管理员在 `系统配置` 即可自由填写并热切换 **飞书、企业微信、钉钉** 的 App 凭证、机器人 Webhook、加签密钥、腾讯会议 Webhook 及系统品牌名称（默认「脉搏工坊」，可自定义为团队专属名称）。 |
| **极速加载架构 (`Server-Timing`)** | 零外部字体阻塞、HTML 内联首屏骨架、`<link rel="preload" href="/api/bootstrap">` 并发预取、D1 `batch()` 单次往返查询、本地 `0ms` SWR 缓存水合与路由级代码分包。 |

---

## 5 分钟本地启动与一键部署到 Cloudflare

### 1. 克隆仓库与本地开发

> 环境要求：Node.js `>= 22`（测试套件使用 Node 原生 `node:sqlite`）。

```bash
git clone https://github.com/banqiusheng/workpulse.git
cd workpulse

# 1. 安装依赖
npm install

# 2. 复制配置文件与本地开发环境变量
cp wrangler.example.jsonc wrangler.jsonc
cp .dev.vars.example .dev.vars

# 3. 初始化本地 SQLite D1 数据库表结构（自动执行 0001 ~ 0003 迁移）
npm run db:migrate:local

# 4. 启动前后端一体化热更新服务
npm run dev
```

浏览器访问终端打印的本地地址（默认 `http://localhost:5173`），首次打开将引导创建**主管理员账号**；进入 `系统配置 -> AI 模型网关` 填入您的 Gemini API Key（或任意兼容 OpenAI `chat/completions` 协议的模型网关地址与 Key）即可开箱使用。

### 2. 部署到您自己的 Cloudflare 账号（免费额度即可承载小微团队）

```bash
# 1. 登录 Cloudflare CLI
npx wrangler login

# 2. 创建线上 D1 数据库（建议选择离团队最近的区域，例如 APAC 的 apac）
npx wrangler d1 create workpulse-db --location=apac
```

将终端返回的 `database_id` 填入 `wrangler.jsonc` 的 `d1_databases[0].database_id`，随后执行：

```bash
# 3. 将数据库迁移应用到线上 D1
npm run db:migrate:remote

# 4. （可选）通过 Cloudflare Secret 注入默认大模型密钥，也可部署后直接在网页后台配置
npx wrangler secret put LLM_API_KEY

# 5. 构建前端资源并一键发布 Worker + 静态站点 + 定时催交 Cron
npm run deploy
```

> **关于定时任务时区**：`wrangler.jsonc` 默认配置的 `0 10 * * 1-5`（UTC 10:00 = 北京时间工作日 **18:00** 自动向已启用的飞书/企微/钉钉群推送填报卡片及未交提醒）和 `30 13 * * 1-5`（北京时间工作日 **21:30** 推送全员进度摘要），可按团队作息自由调整。

---

## 飞书 / 企业微信 / 钉钉 / 会议系统后台接入指南

部署完成后，使用管理员账号进入左侧 **`系统配置 -> 飞书 / 企微 / 钉钉与多平台会议接入`**，系统会自动根据当前域名生成所有回调地址，支持按需启用任意一个或多个平台：

### 1. 人员实名与会议语音别名映射（`人员与职责`）
在编辑成员时可维护：
- **手机号 & 会议语音识别别名**：例如填 `张总,老张,研发张工`。会议纪要转写出现别名时，AI 拆单器会自动精准映射到该员工真名账号。
- **三方平台账号自动补绑**：员工首次通过飞书/企微免登点击进入，或通过手机号/实名在机器人对话提交一次日报后，系统会自动将其 `feishu_open_id` / `wecom_user_id` / `dingtalk_user_id` 回写绑定到人员档案，后续永久 `O(1)` 秒级直连。

### 2. 飞书（Feishu）配置
- **群内直接填表卡片**：填入飞书群自定义机器人 Webhook URL 并开启开关，系统即可定时或手动一键向飞书群发送 **Schema 2.0 原生多行输入框卡片**。
- **卡片直填与机器人私聊写日报**：在飞书开放平台创建企业自建应用，填入 `App ID`、`App Secret`、`Verification Token`，并将：
  - **卡片回传交互回调地址**设为：`https://<你的域名>/api/integrations/feishu/card-action`
  - **事件订阅请求地址**设为：`https://<你的域名>/api/integrations/feishu/events`（订阅 `im.message.receive_v1` 及妙记/会议事件）
  - **网页免登入口**：`https://<你的域名>/api/integrations/feishu/oauth`

### 3. 企业微信 & 腾讯会议配置
- **企业微信静默免登与机器人推送**：填入 `CorpID`、`AgentId`、`Secret` 及企微群机器人 Webhook URL；在企微自建应用配置可信域名后，群卡片将自动推送免登链接 `https://<你的域名>/api/integrations/wecom/oauth`；应用消息接收 URL 可设为 `/api/integrations/wecom/callback`。
- **腾讯会议自动归并**：支持企业版 Webhook 直连 `/api/integrations/tencent-meeting/webhook`（自动处理 GET `check_str` URL 校验与云录制转写推送）。

### 4. 钉钉（DingTalk）配置
- **加签互动卡片推送**：填入钉钉群机器人 Webhook URL 与 `SEC...` 加签密钥（系统内置 Web Crypto `HMAC-SHA256` 动态签名）。
- **群内 @机器人 写日报 & 钉钉闪记同步**：将钉钉机器人消息接收地址设为 `https://<你的域名>/api/integrations/dingtalk/callback`；钉钉闪记/会议 Webhook 推送至 `/api/integrations/dingtalk/meeting`。

### 5. 通用会议知识库 CLI 同步脚本
如果您使用本地录音转写脚本或知识库归档流水线，可直接调用内置脚本将任意 `.txt` / `.md` / `.json` 会议逐字稿同步进系统：

```bash
node scripts/sync-from-meeting-kb.mjs \
  --endpoint https://<你的域名> \
  --token <在「会议识别归并」页面获取的 mtg_ 密钥> \
  --platform wechat_tencent \
  --title "产品迭代周评审会" \
  --url "https://meeting.tencent.com/..." \
  --file ./transcript.txt
```

---

## 质量门禁与自动化测试

仓库内置基于 Vitest + Node 原生内存 SQLite (`node:sqlite`) 的全链路回归测试套件，覆盖：**零配置初始化、RBAC 项目可见性隔离、员工/管理双视角隐私字段物理裁剪、日报同日重交幂等性、AI 90% 封顶与人工回调锚点、大模型 503 故障原文落库重评、三平台卡片/机器人回调及「会议三要素上甘特图 + 日报提交前反向盯防」全闭环**。

```bash
npm run typecheck   # 前后端全量 TypeScript 严格类型检查
npm test            # 运行 Vitest 全链路集成回归测试
npm run build       # 构建生产级 Client + Cloudflare Worker 产物
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源，欢迎自由修改、私有化部署及二次封装。
