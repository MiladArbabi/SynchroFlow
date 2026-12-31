# LaSyncro Design Tokens

> **Source of truth:** `apps/frontend/src/themes/tokens.ts`.
> `themes/index.tsx` emits these as CSS custom properties scoped to
> `[data-color-scheme]`, and `themes/palette.ts` builds the MUI palette from the
> same values, so `var(--*)` and `theme.palette.*` always agree. This page
> mirrors that file; if they ever differ, the code wins and this page is the bug.

## Core palette

| Token | Light | Dark | Use |
|---|---|---|---|
| `--accent` | `#FF6B2B` | `#FF6B2B` | Tier 1 CTA fill, ghost-pill border, focus ring. Never re-tint per mode. |
| `--accent-hover` | `#FF8C5A` | `#FF8C5A` | Hover on accent fills (lighten, never darken). |
| `--accent-ghost` | `#FFF0E8` | `rgba(255,107,43,0.12)` | Tint for selected/accent areas. |
| `--accent-border` | `#FFDCCA` | `rgba(255,107,43,0.25)` | Border for accent-tinted areas. |
| `--accent-ink` | `#10151E` | `#10151E` | Text **on** an accent fill (6.44:1; white fails at 2.84:1). |
| `--accent-text` | `#B93D0A` | `#FF6B2B` | Accent-coloured **text** on bg/surface (≥ 5.2:1). |
| `--bg` | `#FAFAF8` | `#151D29` | Page background. |
| `--bg-2` | `#F3F2EF` | `#18202F` | Hover zones and panels against `--bg`. |
| `--bg-3` | `#E8E6E0` | `#243050` | Frames distinct from `--surface` (tabs, modal header/footer). |
| `--surface` | `#FFFFFF` | `#1C2740` | Cards, panels, inputs, modals. |
| `--ink` | `#0F0E0D` | `#F0EEE8` | Primary text. |
| `--ink-2` | `#3A3835` | `#C8C4BB` | Secondary text. |
| `--ink-3` | `#545A66` | `#A8ACB5` | Captions, metadata, row labels. |
| `--ink-4` | `#656B78` | `#979CA7` | Hints, placeholders, counts. |
| `--rule` | `#E8E6E0` | `rgba(255,255,255,0.08)` | Default border / hairline. |
| `--rule-2` | `#D1CFC8` | `rgba(255,255,255,0.14)` | Stronger separator. |
| `--space-1…4` | `#151D29` `#1C2740` `#243050` `#2E3D62` | same | Dark sections, identical in both modes. |
| `--space-azure` | `#0B84D8` | `#1FA8FF` | Spatial / live-map highlight: work in progress. At least 3:1 on the map floor and shelves in both themes (P6-9). |

All `--ink*` values hold ≥ 4.5:1 on `--bg`, `--bg-2` and `--surface` in both modes.

## Severity and state

| Token | Light | Dark | Use |
|---|---|---|---|
| `--critical-ink` | `#E5484D` | `#E5484D` | Critical dots, bars, fills. |
| `--critical-text` | `#C4262B` | `#FF7A7E` | Critical **text** (≥ 4.5:1). |
| `--warning-ink` | `#EAB308` | `#EAB308` | Warning dots, bars, fills. |
| `--warning-text` | `#8A5A00` | `#EAB308` | Warning **text** (≥ 4.5:1). |
| `--good-ink` | `#2E7D32` | `#4CAF7A` | Good — dots, bars and text. |
| `--*-ghost` / `--*-border` | | | Band and banner fills/borders for critical, warning, good. |
| `--confirm-ink/-ghost/-border` | | | Confirmed/persisted state ONLY — never an actionable CTA. |

## Warehouse map structures

Floor, shelves, uprights and shadows of the shared warehouse map (MAP-VISUAL-01, V08). Defined in `MAP_SURFACES` in `tokens.ts`. Each value mixes
`--zone-storage` into a core token, in the share shown. They carry no meaning: the colour of work (on the ground around a rack, on the shelf of an exact level, or on
a station: `--warning-ink`, `--space-azure`, `--critical-ink`) and destination colours are the only colour signals on the map. Stock is a shape, never a colour (VISUAL-SEMANTICS-01).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--map-top` | 7% in `--surface` | 58% in `--bg-2` | Top surface of a structure. |
| `--map-deck` | 17% in `--surface` | 40% in `--bg-2` | Shelf deck. |
| `--map-recess` / `--map-recess-2` | 26% / 34% in `--bg-2` | 20% / 12% in `--bg` | Inside of an open container or cage, its two back faces. Racks have none (VC09).. |
| `--map-edge` | 54% in `--bg-2` | 92% in `--ink` | Front edge of a shelf or bench. |
| `--map-edge-2` | 68% in `--bg-2` | 80% in `--bg-2` | Side edge of a shelf or bench. |
| `--map-post` | 86% in `--bg-2` | 66% in `--ink` | Uprights, legs and cage posts. |
| `--map-side` / `--map-side-2` | 26% / 36% in `--bg-2` | 44% / 32% in `--bg-2` | The two faces of a solid bin or dock. |
| `--map-floor` / `--map-floor-edge` | 5% / 18% in `--bg-2` | 13% / 26% in `--bg-2` | Floor and its edge. |
| `--map-line` | 24% in `--bg-2` | 40% in `--bg-2` | Floor lines. |
| `--map-screen` | 12% in `--surface` | 16% in `--bg` | Screen on the packing table. |
| `--map-tag` | `--surface` | `--ink-2` | Blank level tag on a shelf edge. |
| `--map-parcel` / `--map-parcel-2` / `--map-parcel-top` / `--map-parcel-in` | `#B48A60` / `#94694A` / `#CBA57C` / `#80593D` | the same | Cardboard: front, side, top or inner back, and inside floor of cartons and picking bins (VC14, P6-8). One brown in both themes; it carries no meaning. |
| `--map-parcel-tape` | `#694830` | the same | Rim of a picking bin, edges of cartons. |
| `--map-shadow` | `rgba(0,0,0,0.08)` | `rgba(0,0,0,0.24)` | Contact shadow. |

The 2D plan of the layout editor (MAP-02 Package 4) builds on the same surfaces:

| Token | Light | Dark | Use |
|---|---|---|---|
| `--plan-line` | `--map-edge-2` | `--ink-3` | Outline of a location, at least 3:1 on the floor and on its own fill. |
| `--plan-area` | `--map-edge-2` | `--map-edge` | Aisle lines and the edge of the floor. |
| `--plan-mark` | 74% structure mix (softer than `--map-post`) | 45% `--ink-2` in `--ink-3` | Uprights, wheels, screens and arrows. |
| `--plan-top` | `--map-top` | `--map-deck` | Fill of a location, before its type colour. |
| `--plan-tint` | 11% | 16% | Share of the type colour (`--zone-*`) in that fill. |
| `--plan-grid` | 60% `--map-line` in `--map-floor` | 70% `--map-side` in `--map-floor` | One line per metre. |

## MUI palette mapping

| MUI key | Token |
|---|---|
| `primary.main` / `contrastText` | `--accent` / `--accent-ink` |
| `secondary.main` | `--ink-2` (neutral — never a second brand colour) |
| `success` / `warning` / `error` `.main` | `--good-ink` / `--warning-text` / `--critical-text` |
| `background.default` / `.paper` | `--bg` / `--surface` |
| `text.primary` / `.secondary` / `.disabled` | `--ink` / `--ink-3` / `--ink-4` |
| `divider` | `--rule` |

FT2 variables (`--ft2-page-bg`, `--ft2-surface-bg`, `--ft2-infoblock-*`) are
aliases of the core tokens — see `FT2_ALIASES` in `tokens.ts`.

## Rules

- Components use `var(--token)` or `theme.palette.*` — never hex.
- Coloured text uses the `*-text` token; dots, bars and fills use `*-ink`.
- `--bg-2` and `--surface` must stay distinct in both modes.
- Typography: Plus Jakarta Sans everywhere, inherited from the theme. There is
  no `--serif` / `--sans`; do not set `fontFamily` in components (monospace only
  for machine identifiers — SKUs, barcodes, bin codes).
