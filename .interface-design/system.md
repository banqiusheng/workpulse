# Interface Design System — Studio Pulse Bento (`d:/meeting/work-report`)

- **Direction & Feel**: Studio Light Bento (`Operate` + `Align`). Low-glare stone canvas (`#f2f3f5`), crisp `22px` white Bento cards (`#ffffff`), borderless concentric sand wells (`#eceef2`, `14px` radius), and high-contrast Warm Espresso-Charcoal navigation dock (`#18130e`) accented with amber (`#f2b25c`) and burnt terracotta (`#be4312`).
- **Typography**: `Figtree` + `"PingFang SC", "Microsoft YaHei", sans-serif` · `tabular-nums` enforced on all dates, percentages, versions, and KPI counters.
- **Action & Density Rules**:
  - Strict 1-to-3 action hierarchy per task card (`btn-primary` terracotta `#be4312` + up to 2 secondary pill actions).
  - Single page-level filter/date bar (`AdminDashboard`), 7-column single-row attendance chip strip (`TodayWorkspace`).
  - Dual-device responsive shell: `256px` sticky charcoal dock on desktop, compact top header + thumb-zone bottom tab bar on mobile (`<= 960px`).
- **Anti-Slop Floor**: Zero raw emojis (`lucide-react` single-weight SVGs only), zero `border-left` accent stripes, zero uppercase tracked-out eyebrow labels, zero purple gradients, `prefers-reduced-motion` honored, `impeccable.cmd detect` 0 violations.
