---
name: dataviz
description: Guidance for charts, graphs, dashboards and data visualizations. Use before writing chart code or choosing colors/layout for any visualization.
---

# Data visualization

Design the chart as part of one coherent system.

- Choose the form from the data relationship: comparison (bar), trend over time (line/area), distribution (histogram/box), correlation (scatter), part-to-whole (stacked bar or pie only for a few categories).
- Prefer direct labels over legends; keep axes, units and scale explicit. Truncate baselines only when clearly marked.
- Use a limited, brand-neutral palette with sufficient contrast in light and dark themes; never use color alone to encode critical meaning (add shape/label/pattern).
- Keep grids and decorations quiet; annotate outliers or thresholds that matter to the story.
- Make charts accessible: keyboard-focusable details, text/table alternative for key values, and hit areas large enough.
- Validate the rendering in a real browser when the output is HTML/SVG UI.
