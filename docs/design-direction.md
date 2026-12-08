# Design direction: black and white squares over wood

Where the look comes from, what is fixed, and what is still open. Tokens are in `site/data/tokens.json`; the live reference is `/styleguide/`.

## What the photos say

Seven photos from the bar's group (October and November 2026) and the two logo files were the brief.

| Seen in the room | Used as |
|---|---|
| Black and white checked tiles, chess boards on the tables | Soft black `bg` and bone white `text` at night; the main button is bone white (`neon`); a checked band (`band.check`) along the top of the footer and of the tinted sections |
| Pink and violet light on everything at night | Not used since 5 Dec 2026: a designer who knows the bar found it wrong for the room |
| Warm backlit bottle shelves, the brass rail | `amber` (brass at night), for small labels and focus rings |
| Dark wood | `surface`, `raised` and the whole day theme |
| White wall with hand-drawn chalk lettering | Bone white `text` at night; no cream ground any more, the day is dark too |
| Green cabinets behind the bar | `green`, used for the "open" dot only |
| Heavy slab-serif "R" and wordmark | Alfa Slab One for every heading |
| Patterned roundel, matching the espresso cups | The roundel in the header and beside the About text |
| Daylight coffee photos of the 2022 site (cobblestones, patterned cups) | The photo strip under the About text: the "coffee by day" half |
| A neon sign on the wall | The second sentence of the headline glows and flickers once on load, now in bone white like a bulb |

## Fixed

- Since 5 Dec 2026 the look is Checkmate: dark, cosy, earthy. The accent (the token is still called `neon`) is bone white at night and cream by day. It is light, not paint: headline, main button, ticker, link colour. Never a large flat background behind text other than the ticker.
- The squares are a hint, not a chessboard: one thin checked band along the sections, and a short piece of it as the mark of the place the visitor is in (header link, phone dock). Nowhere else.
- Round is for pressing, square is for reading (8 Dec 2026, after a patron found parts of the page looked machine made). Buttons, the header's links and the roundel icons are round, like the logo; a fact (the open state, "Just come by") is plain words, never a capsule. What is read has near square corners (`radius.sm`, `radius.md`) or no box at all: the events are a printed programme between hairlines, "Which one are you?" is a list like a menu card, "Find us" is three columns of one sheet. A box is kept only for a thing with a picture (a drink, a photo). No arrow glyphs on links, no glow on a card.
- The place the visitor is in is never told by colour alone: its roundel is filled where the others are drawn in line, and the checked strip sits against it. The dock is a bar flush with the bottom edge and has six places, home first, drawn as the roundel's R. On the home page the dock's mark moves to "Find us" while that section is on screen.
- "Today" and "Tomorrow" on an event are door stamps: a frame, capitals, a few degrees askew.
- The hero is always dark, in both themes, because the photo is. It and the header above it carry `on-photo`, so everything on them is light on dark.
- Since 16 Nov 2026 the day theme is "coffee": espresso brown, with the latte art photo as its hero. Harry found the first day theme (cream) ugly. Night is "cocktails": soft black, bone white and brass, with Elias at the taps as its hero. By day the button is cream on the espresso brown. A switch in the header (coffee cup, cocktail glass) shows either for the rest of the visit.
- Nothing moves for ever without a pause: the whole ticker is its own pause button (a tap or Enter), the "open" dot pulses three times, the headline flickers once. (WCAG 2.2.2; the roundel no longer turns.)
- The hero photo is never repeated as the first card of the feed.
- Two font families. No third "handwriting" font; the wall lettering stays in the photos.
- Motion is slow and small, and all of it stops under `prefers-reduced-motion`, except the ticker (Harry's decision, 16 Nov 2026).
- Photos keep their own shape in the feed (rows of cards, no forced crops). The feed is a grid, not CSS columns: Safari paints a hovered card's lift into the next column (seen 7 Dec 2026).

## Open

- The night hero photo shows Elias in pink and violet light, which pulls against the new colours. Another night photo may suit better.
- The white glow was softened on 5 Dec 2026 (a faint halo on the headline; buttons glow on hover only). Say if it should go further.
- The token names `neon` and `violet` no longer say what they hold. A rename touches the stylesheet, the tests and the review page; not done.
- The five looks not chosen (Neon, Ember, Negroni, Menu card, Green room) are stored in `docs/looks.json`, see `docs/decisions/2026-12-05-looks.md`.
- The roundel (173 px) and wordmark (512 px) are small bitmaps. Vector originals would let the roundel pattern become a section divider and a favicon set.
- Whether the day theme should start with the bar's weekend opening (10:00) rather than 06:00.
- Critique of 15 Nov 2026: all twelve findings applied except two left open: the first three feed cards are still the same evening (needs more photos, not CSS), and the hero photo is soft on large phones (needs the original file; the group copy is 1500 px wide).
