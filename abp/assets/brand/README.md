# Agent Bridge Protocol

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./abp-mark-dark.svg">
  <img src="./abp-lockup.svg" alt="Agent Bridge Protocol" height="64">
</picture>

## Design

The mark is built from two identical panels rotated 180°. The open channel between them changes level without breaking. It represents a native agent session that stays intact as the protocol translates it for different clients.

## Color and size

| Surface | First panel | Second panel | Asset |
| --- | --- | --- | --- |
| Light | Graphite `#1B1F1D` | Signal `#E9A10B` | `abp-mark.svg` |
| Dark | Chalk `#EEF0EA` | Signal light `#F2B33D` | `abp-mark-dark.svg` |
| Single color | `currentColor` | `currentColor` | `abp-mark-mono.svg` |

Two more colors complete the palette. Instrument `#E9ECE6` is the page background, and Signal deep `#8F5B00` is for emphasized text on light backgrounds. Signal marks a single point of focus and is never used for body text.

Use the standalone mark at **16 px** or larger and the light-background lockup at **200 px** wide or larger. Keep clear space of at least one sixth of the mark's visible width on each side. The standalone SVGs already include that space as an 8-unit margin in the 64-unit viewBox.

The 512 px and 128 px PNGs are transparent exports of the light-background mark. `favicon-32.png` uses the same geometry in a single fill of `#AA7608`, a darker Signal with the same hue, which keeps at least 3:1 contrast on both white and near-black browser tabs. To theme the mono version with CSS, inline the SVG and set `color` on it or its container. An SVG loaded as an `<img>` does not inherit the surrounding text color.

## Typeface

The wordmark is set in IBM Plex Sans Condensed SemiBold and converted to outlines, so `abp-lockup.svg` does not depend on any installed font. Its cap height is half the mark's visible height, and the capitals are centered on the mark. IBM Plex is licensed under the [SIL Open Font License 1.1](https://openfontlicense.org).

## In a README

Reference the lockup from the repository root on a light background.

```markdown
![Agent Bridge Protocol](assets/brand/abp-lockup.svg)
```

Use this markup when the surrounding theme can change.

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/brand/abp-mark-dark.svg">
  <img src="assets/brand/abp-mark.svg" alt="Agent Bridge Protocol" width="48" height="48">
</picture>
```
