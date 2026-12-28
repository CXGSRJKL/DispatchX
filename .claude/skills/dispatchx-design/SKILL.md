---
name: dispatchx-design
description: Design and restyle DispatchX pages on the map-shell layout. Use before creating or changing any page, panel, dialog or map visual in DispatchX. Requires reading DESIGN.md first, then design, change, render, screenshot, review, fix, verify again.
---

# DispatchX design workflow

1. **Read `DESIGN.md` first.** Before any page is created or changed, read
   `DESIGN.md` at the repository root in full. Use its tokens (fonts,
   colours light/dark, spacing, grid, radii, shadows, component sizes and
   states, panel widths, map markers/lines, breakpoints). If `DESIGN.md`
   has no token for what you need, add the token there first, then use it.
   Never hard-code a one-off colour, spacing or size in a panel.
2. **Design.** State, in one or two lines, which panel/screen, its single
   primary job, and what must stay visible. Preserve: every element ID,
   every `data-` attribute, every event handler, and every warning/status
   (ACARS, ops badge, "for simulation only" notes). Those are behaviour,
   not decoration. The map is background: panels/header/rail are opaque
   surfaces so text over the map meets WCAG AA.
3. **Change.** Smallest edit that satisfies the design. Plain HTML/CSS/JS
   only — no framework, no build step, no CDN. Map library stays a local
   copy in `ui/vendor/` with its licence; map tiles are the only web load.
   Never draw a guess as fact (no aircraft without telemetry; stale
   positions labelled). Replace hard-coded values, including inline
   `style` attributes, with the token/classes when you touch them —
   do not do a big-bang rewrite of untouched code.
4. **Render.** Run *your own copy only* with demo data:
   PowerShell `$env:PORT=3211; npm run demo`. Port 3210 is the user's
   running DispatchX: never stop, restart or send it anything. Do not
   touch the simulator. Do not open or copy `career-save.json` from any
   other folder, and show no usernames or API keys in screenshots
   (fresh browser profile; demo/default data only).
5. **Screenshot.** Capture the changed screen in a real browser at
   744×1133, 820×1180, 1180×820, 1366×1024, 1440×900 and 1920×1080, in
   light and dark (supported devices: desktop browser and iPad Safari;
   narrowest width 744px, no phone layout). Test in WebKit as well as
   Chromium where you can; if you cannot, say so — do not claim iPad is
   tested. Use "Run 30s Demo Flight" to check the moving aircraft where
   relevant. On touch devices keep targets ≥44px, never require hover,
   and leave room for Safari bars with `dvh` + safe-area insets.
6. **Review.** Look at every screenshot yourself (if you cannot view
   images, say so and do not claim a visual review). Check for:
   misalignment, poor whitespace, unclear hierarchy, overflow, clipped
   text, sideways page scrolling, small touch targets (<44px on phones),
   controls covering the map attribution, and any warning/status that
   became hidden or weaker.
7. **Fix, then verify again.** Fix what the review found, re-render and
   re-screenshot the affected sizes/themes until none remain. Run
   `npm test` — all tests must pass without a network connection.
8. **Report.** Design system and why, before/after screenshots, what was
   fixed, and honestly what was *not* checked. Commit only on your own
   branch; never push, open a PR, or merge without the user's approval.
   Stop at the stage gate and show screenshots when the brief says to —
   do not continue to the next stage unapproved.

Outside the page files, changes in `bridge/`, `engine/`, `data/` or
`profiles/` are allowed only where the task brief explicitly permits
(e.g. Stage 2 route waypoints in `normalizeSimBriefPayload`).
