# DESIGN.md — Studio Pulse Bento Workbench

## Visual World & Aesthetic Direction
- **Mode**: `Operate` + `Align`（高频极简录入工作台 + 结构化项目进展驾驶舱）。
- **Core Palette (WCAG AA >= 5.2:1)**:
  - `--canvas: #f2f3f5`（低眩光工作室浅石底）
  - `--surface: #ffffff`（纯白主任务舱，圆角 `20px`，同心内槽 `--sand: #eceef2` 圆角 `12px`）
  - `--charcoal: #18130e`（深暖炭黑导航舱与关键状态锚点，搭配奶油浅字 `#f6ead8` 与暖琥珀 `#f2b25c`）
  - `--terra: #be4312`（唯一主行动按钮强调色，悬停 `#a3370c`）
  - **Semantic Alignment Signals**:
    - 符合预期 (`aligned` / `on_track`): `#166534` on `#dcfce7`
    - 存在偏离 (`drifting` / `at_risk`): `#9a3412` on `#ffedd5`
    - 风险滞后 (`delayed`): `#991b1b` on `#fee2e2`
    - 信息过简 / 待补充 (`low_info`): `#374151` on `#e5e7eb`
- **Typography**: 中文系统无衬线栈 + 几何数字字体，所有日期、百分比、版本号、统计数字强制开启 `font-variant-numeric: tabular-nums`。

## Guardrails
- 严格执行 **1-to-3 动作法则**：每个任务舱至多 1 个主行动按钮 + 3 个次级操作。
- 零裸 Emoji 图标（统一使用 `lucide-react` 1.75px 线宽矢量图标）、零紫色渐变、零单侧 `border-left` 色条、零标题上方大写 Eyebrow。
