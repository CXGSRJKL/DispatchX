# DispatchX design system

Status: Stage 1 (map shell). Tokens here are the contract for `styles.css` and
`ui/map.js`. Change tokens here first, then in CSS; never hard-code a one-off
value in a panel.

## Chosen system: Microsoft Fluent 2 (tokens only)

Why this one, for this product:

- **Windows-first product.** DispatchX runs from a local bridge on the sim
  pilot's Windows PC, often on a second screen at night. Fluent 2 is
  Microsoft's system for Windows and web apps, with documented component
  states (hover, focus, pressed, disabled) and a 4px spacing ramp.
- **No framework, no build step.** Fluent 2 is used here as *tokens and
  rules in plain CSS*, not as a component library. That fits the stack:
  plain HTML/CSS/JS modules served by `bridge/server.mjs`. Carbon and
  Material ship primarily as React/component packages, which this app
  must not adopt.
- **Dense data is the gap, so one deliberate borrow.** Fluent's layout
  guidance is aimed at general productivity apps. For the wide,
  scan-heavy tables (Roster, Logbook, Fleet) we borrow IBM Carbon's
  dense-data spacing principle: tight, token-based cell padding inside
  the table, generous space *between* groups. Nothing else is borrowed
  from Carbon.
- **The rail + supporting pane** layout is specified by the redesign
  brief itself (map fills the window, one panel at a time). It is
  implemented from that brief, not copied from any product. Volanta
  (`https://volanta.app`, loaded 2026-12-26) was used only as the brief's
  layout reference: idea only, no branding, text or assets. Stage 2
  removed the Stage 1 phone layout (bottom bar/bottom sheet): supported
  devices are a desktop browser and Safari on iPad, narrowest width
  744px.

Sources actually read (2026-12-26):

- Fluent 2 Layout — loaded and read: 4px global spacing ramp
  (2/4/6/8/10/12/16/20/24/32/40/48/56), spacing-as-grouping, grid =
  columns + gutters + margins, breakpoints small <480, medium <640,
  large <1024, x-large >1024, xx-large >1366, xxx-large ≥1920, minimum
  touch targets 44×44 (iOS/web) / 48×48 (Android), responsive moves:
  reposition, resize, reflow, show/hide, re-architect.
- IBM Carbon Spacing — loaded and read: 2/4/8-based spacing scale,
  tokens for inside vs between components, stacking, white space as
  hierarchy. Used only for the dense-table borrow above.
- Apple HIG Layout (`developer.apple.com/design/human-interface-guidelines/layout`)
  — **did not load content** (only the page title returned). Not used;
  nothing here is described from it.
- Material Design 3 canonical layouts (`m3.material.io/foundations/layout/canonical-layouts`)
  — **did not load content** (only the page title returned). Not used;
  nothing here is described from it.

Map data terms: OpenFreeMap Terms of Service
(`https://openfreemap.org/tos/`, read 2026-12-26) permit integrating the
public tile service into a website/application by an adult user, for
legal use, with no automated collection beyond the stated offline
download limits. It does not prohibit this local, non-commercial use.
Styles used: `https://tiles.openfreemap.org/styles/positron` (light) and
`https://tiles.openfreemap.org/styles/dark` (dark), with attribution
kept visible. Map data is the only web traffic the map makes; the
provider sees the user's IP address and the map areas/tiles requested,
never a callsign, username or flight data (see README).

## Principles

1. The map is background, never the message. Panels, header and rail are
   opaque surfaces with a shadow, so text over the map always sits on a
   known background and meets WCAG AA.
2. Status before decoration. ACARS state, warnings and ops badge stay in
   the header, visible with the panel closed. Nothing warning-shaped is
   ever hidden to make a screen cleaner.
3. One panel at a time. The rail opens exactly one sidebar panel. The
   panel can close to reveal the whole map. Wide-table panels widen
   instead of losing columns.
4. Never draw a guess as fact. No aircraft marker without real telemetry
   (`lat`/`lon`/`hdgDeg`); a stale position is labelled with its age.
   Airport markers only for airports with known coordinates in the
   active profile.
5. Motion only where it informs: aircraft marker rotation/position and
   panel open/close. Respect `prefers-reduced-motion`.

## Tokens

Spacing (Fluent 2 ramp, px): `--space-0:0; --space-20:2; --space-40:4;
--space-60:6; --space-80:8; --space-100:10; --space-120:12;
--space-160:16; --space-200:20; --space-240:24; --space-280:28;
--space-320:32; --space-400:40; --space-480:48; --space-560:56`.

Type: system stack (`-apple-system, BlinkMacSystemFont, "Inter",
"Segoe UI", Roboto, Helvetica, Arial, sans-serif`); mono stack
(`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
"Liberation Mono", monospace`) for data/clock/codes. Sizes: 11 (micro
labels), 12 (muted/meta), 13 (controls/table), 14 (body), 15 (card
title), 16 (brand), 20 (KPI value). Line-height 1.5 body, 1.25 headings.
No webfont is loaded (map-only network rule).

Colour (light / dark) — existing DispatchX jade+gold identity, kept:

| Token | Light | Dark |
|---|---|---|
| `--bg` | `#f4f6f5` | `#0e1414` |
| `--surface` | `#ffffff` | `#151e1e` |
| `--surface-alt` | `#eef2f0` | `#1b2625` |
| `--surface-raised` (panels over map) | `#ffffff` | `#151e1e` |
| `--border` | `#d5deda` | `#263533` |
| `--border-strong` | `#b6c4be` | `#374b49` |
| `--text` | `#111c1b` | `#e9f0ef` |
| `--muted` | `#526360` | `#98aba8` |
| `--jade` | `#006564` | `#0a7371` |
| `--jade-hover` | `#005150` | `#0d8380` |
| `--jade-soft` | `#e6f2f1` | `#142b2a` |
| `--jade-text` | `#005352` | `#65cfcd` |
| `--gold` | `#86681d` | `#cca768` |
| `--gold-soft` | `#f7f2e8` | `#282217` |
| `--success` / `--success-soft` | `#16794c` / `#e7f6ee` | `#3fb97e` / `#132c20` |
| `--warn` / `--warn-soft` | `#97560a` / `#fdf3e3` | `#e59a38` / `#2e2212` |
| `--danger` / `--danger-soft` | `#b42318` / `#feeceb` | `#f0655a` / `#311716` |
| `--header-bg` | `rgba(255,255,255,.96)` | `rgba(21,30,30,.96)` |
| `--map-chip-bg` | `#ffffff` | `#151e1e` |
| `--map-line` (Stage 2 route) | `#006564` | `#4fd1c5` |
| `--map-line-planned` (Stage 2) | `#005352` | `#65cfcd` |

Contrast (WCAG AA, ≥4.5:1 for normal text) must hold for every text token
on its surface token, in both themes, and for map chips/markers on either
map style — chips therefore always combine `--map-chip-bg` with
`--text`/`--jade-text` and a `--border-strong` outline, never bare text
on map tiles. Verify with a contrast checker before changing a hex.

Radii: `--radius:10px` cards/panels, `8px` tiles/inputs/buttons,
`6px` chips, `999px` pills, `12px` modal corners.
Shadows: `--shadow-sm` (cards), `--shadow-md` (panels over map, toast),
`--shadow-map-chip: 0 1px 4px rgba(0,0,0,.35)` for map markers/chips.

Component sizes & states:

- Header chips (`status-chip`): min-height 28px desktop, padding
  4px 8px, 12px text; button states hover/focus-visible/disabled from
  Fluent: visible 2px `--jade` focus outline, 1px press offset.
- Buttons (`.btn`): padding 8px 14px, `.btn-sm` 5px 10px; on touch
  devices (`@media (pointer: coarse)`) every button/control hit area is
  at least 44px tall (rail buttons are 56px). Nothing may require hover:
  every hover-only affordance also works on click/tap.
- Inputs/selects: 8px 10px padding, 13px, `--border-strong`, focus
  outline 2px `--jade` offset 1px.
- One-off layout values are token utilities (`.u-*`) at the end of
  `styles.css`, not inline `style` attributes (Stage 3). Dynamic values
  that cannot be classes (progress-bar widths, a conditional opacity)
  stay inline.
- Data tables (Carbon dense borrow): `th` 8px 10px 12px muted uppercase
  normal; `td` 9px 10px; row separation by `--border` only; horizontal
  scroll inside `.table-wrap`, never page-level sideways scroll.
- Rail buttons: 76px wide on every supported device, icon over 11px
  label, min height 56px, active = `--jade-soft` background +
  `--jade-text` label + 3px leading indicator.

Layout grid & panel widths:

- Rail: `--rail-width:76px` on desktop and iPad (portrait and landscape).
- Sidebar panel: `--panel-width:440px`; wide panels (Roster, Network,
  Logbook, Real Flights, Fleet — the ones with wide tables/forms):
  `--panel-width-wide:920px`. Both capped at
  `calc(100vw - var(--rail-width) - var(--space-240))` (desktop) so a
  panel never covers the rail or runs off-screen; on tablet the cap is
  `calc(100vw - var(--rail-width) - var(--space-160))`.
- Panel chrome: 12px gap from rail/header edges, `--radius` corners,
  `--shadow-md`, own vertical scroll (`overflow-y:auto` on the panel
  body); the page itself never scrolls.
- Header: overlays the map from the rail to the right edge; its height
  is measured into `--topbar-h` by `ui/map.js` so the panel always
  starts below it. ACARS pill, ops badge and schedule pill are never
  removed or hidden by the shell.

Responsive breakpoints (checked at 744×1133, 820×1180, 1180×820,
1366×1024, 1440×900, 1920×1080, light and dark, Chromium and WebKit):

- `>1024px` (x-large, Fluent): rail left, panel left overlay; header is
  two rows at 1440px (brand beside a wrapping pilot bar).
- `744–1024px` (large, iPad portrait): rail left, panel width capped as
  above; wide panels fill nearly all width beside the rail; header
  reflows to a brand row plus wrapped chips/selects, nothing removed.
- Below 744px is not supported (no phone layout). In-panel grids keep
  their current collapse rules — Stage 3 restyles panels on these
  tokens; each stage guarantees no page-level horizontal overflow and
  no clipped controls at the supported sizes.
- Safari/iPad: the shell is `100dvw × 100dvh`; rail, header, panel,
  toolbar, status chip and attribution add `env(safe-area-inset-*)` so
  Safari bars cover nothing. The map pans/pinches (`touch-action`
  handled by MapLibre) without fighting the panel's own scrolling: the
  page never scrolls, only the panel body does. Touch targets ≥44px via
  `@media (pointer: coarse)`; nothing needs hover.

Map markers & lines:

- Airport marker: square box (never a pill), `--map-chip-bg`
  background, 1px `--border-strong` outline, `--shadow-map-chip`, 12px
  mono text `IATA/ICAO · ROLE` (role: DEP/ARR/ALTN/HUB), with a
  pinpoint dot directly below the box sitting exactly on the airport —
  where the route line ends. Colour is never the only signal — the role
  text is always present. Popup shows code, name, city if known, and
  role in plain words. Roster-only line ends carry the same highlighted
  dot (filled when it touches the next leg); leg numbers are square
  boxes at each leg midpoint.
- Aircraft marker: 28px plane glyph, `--jade` fill with white keyline
  on light / dark keyline on dark, rotated exactly by `hdgDeg`.
  Position only from live telemetry with finite, non-zero `lat`/`lon`.
  Stale (>10s since `timestampMs`, or no timestamp): grey fill
  (`--muted`), dashed ring, and `LAST KNOWN` in the popup and map status
  chip with age. No telemetry: no marker, status chip says so.
- Attribution: MapLibre attribution control, compact form allowed, but
  it must remain visible and unobscured at every size (never under the
  rail or panel). Required credits name OpenFreeMap /
  © OpenMapTiles / OpenStreetMap contributors as supplied by the style.
- Lines: planned route `--map-line-planned` 3px solid through every OFP
  waypoint in order, including SID/STAR points; direct fallback
  `--map-line` dashed and labelled "direct, not the planned route".
  A route is drawn only when the OFP departure/arrival match the
  Dispatch Release flight; on mismatch nothing is drawn and the status
  chip says so. Longitudes are unwrapped (`ui/route-geometry.js`) so
  antimeridian crossings never wrap around the world.
- Waypoint markers: filled circles (larger, `--gold` token, for
  SID/STAR points). Names are a symbol layer from zoom 7 with collision
  detection, airway names along their segments from zoom 8 — labels
  hide by zoom and never pile up. Tap/click a point for its name,
  airway and planned altitude popup.
- Roster route: every leg of the current roster as a curved line
  (outbound/return legs bulge opposite sides so both numbers read),
  numbered at the leg midpoint. Next leg (first not yet logged) is
  thickest/strongest with a `NEXT` label; logged legs fade with a `✓`;
  later legs stay quiet — never colour alone. A leg different from the
  Dispatch Release flight gets a dashed ring plus a `DISPATCH` label.
  Shown while the Roster panel is open, or everywhere when the map
  toolbar's roster switch is on. Clicking a leg selects its pairing in
  the panel (selection only — never arms, dispatches or logs).

## Acceptance checks (every stage)

Render at 744×1133, 820×1180, 1180×820, 1366×1024, 1440×900, 1920×1080,
light and dark, in Chromium and WebKit; fix misalignment, poor
whitespace, unclear hierarchy, overflow, clipped text, page-level
sideways scrolling, small touch targets, and controls covering map
attribution. Re-render until none remain. Screenshots must show no
usernames or API keys (fresh browser profile; demo/default pilot only).
