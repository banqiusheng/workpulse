# Interface Design System — Calm Paper Workbench (`d:/meeting/work-report`)

- **Direction & Feel**: Calm Paper Workbench (`Operate`). Matte stone canvas (`#f5f6f8`, zero dot-grid noise), unified light sidebar rail (`#eff1f5` with `1px` soft hairline divider, zero dark/light glare split), single-layer white surfaces (`#ffffff`, `16px` radius), and hairline-divided collapsible accordion rows (`#fafbfc` expanded state).
- **Information Architecture**:
  - **日常工作**: `今日日报` (Default Homepage: submitted/missing stats strip + auto-collapsible submitted report accordion) · `写日报 · 周报` (with live `已写`/`待写` status pill) · `项目甘特图` · `会议转待办`
  - **团队与设置**: `团队与画像` (merges all-hands growth portraits + admin roster/responsibilities tab) · `系统设置` (admin only)
- **Typography**: System sans stack · `14.5px` body at `1.65–1.72` line-height · `tabular-nums` on all counters, dates, timestamps, and percentages.
- **Anti-Fatigue & Anti-Slop Rules**:
  - Zero nested cards-inside-cards; flatten inner groupings with `1px` subtle hairlines.
  - Progressive disclosure: auto-collapse daily report rows when submitted count > 3, collapse missing roster > 8, collapse historical meetings and raw report drawers.
  - Strict 1-to-3 action hierarchy, zero raw emojis (`lucide-react` single-weight SVGs), `prefers-reduced-motion` honored, `impeccable.cmd detect` 0 violations.
