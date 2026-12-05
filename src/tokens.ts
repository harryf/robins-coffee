// Design tokens (site/data/tokens.json) to CSS custom properties, plus the contrast
// maths the tests use. Browser-safe, like the renderer.
/** A look: one pair of night and day colours to choose between. It names the colours it changes (a stored look in docs/looks.json names them all); the rest are those of `color`. `band` is its height of the checked band, the token band.check (0rem for none). */
export type Look = { name: string; note: string; band: string; night: Record<string, string>; day: Record<string, string> };
export type Tokens = { color: Record<"night" | "day", Record<string, string>>; contrast_pairs: [string, string][]; looks?: Record<string, Look>; [group: string]: any };

/** The full colours of one look, night and day. */
export const lookColors = (t: Tokens, slug: string) => ({ night: { ...t.color.night, ...t.looks?.[slug]?.night }, day: { ...t.color.day, ...t.looks?.[slug]?.day } });

/** Three colours that stand for a look in the chooser: ground, button, label. */
const swatch = (c: Record<string, string>) => vars("sw-", { bg: c.bg!, accent: c.neon!, label: c.amber! });

/** The looks to choose between (none in normal times; a review branch copies some in from docs/looks.json): each as `data-look` on the root, plus its swatch for the chooser. Every look must be dark by day, like `color.day`. */
function looksCss(t: Tokens): string {
  return Object.entries(t.looks ?? {}).map(([slug, look]) => {
    const c = lookColors(t, slug);
    return `:root[data-look="${slug}"] {
${vars("c-", c.night)}
  --band-check: ${look.band};
}
:root[data-look="${slug}"][data-theme="day"] {
${vars("c-", c.day)}
}
[data-swatch="${slug}"] {
${swatch(c.night)}
}
:root[data-theme="day"] [data-swatch="${slug}"] {
${swatch(c.day)}
}`;
  }).join("\n");
}

/** Every group that becomes custom properties (--<group>-<name>). Colour is per theme and per look; breakpoints cannot be variables in a media query. */
export const SCALES = ["font", "size", "weight", "leading", "tracking", "space", "radius", "border", "band", "shadow", "motion", "z", "target", "measure", "layout"];

const vars = (prefix: string, o: Record<string, string>) => Object.entries(o).map(([k, v]) => `  --${prefix}${k}: ${v};`).join("\n");

/** A theme is dark when its background is: then white logos and night-coloured overlays need no special case. */
export const isDark = (theme: Record<string, string>) => luminance(theme.bg!) < 0.2;

export function tokensCss(t: Tokens): string {
  const dayDark = isDark(t.color.day);
  const scales = SCALES.map((g) => vars(`${g}-`, t[g])).join("\n");
  return `/* GENERATED from site/data/tokens.json by src/tokens.ts. Edit the JSON, not this. */
@font-face { font-family: "Alfa Slab One"; src: url("fonts/alfa-slab-one.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "DM Sans Variable"; src: url("fonts/dm-sans.woff2") format("woff2"); font-weight: 100 1000; font-display: swap; }
:root {
${vars("c-", t.color.night)}
${scales}
  color-scheme: dark;
}
:root[data-theme="day"] {
${vars("c-", t.color.day)}
  color-scheme: ${dayDark ? "dark" : "light"};
}
/* Anything that sits on a dark photo must be light on dark. Both themes are dark today, so it
   takes the theme's own colours; a light day theme gets the night colours there, and its
   white brand images are inverted everywhere else. */
.on-photo { color: var(--c-text); }
${dayDark ? "" : `:root[data-theme="day"] .on-photo {
${vars("c-", t.color.night)}
  color-scheme: dark;
}
:root[data-theme="day"] .theme-invert { filter: invert(1); }
:root[data-theme="day"] .on-photo .theme-invert { filter: none; }
`}${looksCss(t)}
`;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
