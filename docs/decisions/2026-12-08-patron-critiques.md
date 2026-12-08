# A patron's three critiques (8 Dec 2026)

A regular who builds websites said: the home page has no place in the phone's bottom navigation, the navigation does not show clearly enough where you are, and some elements look machine made. Harry agreed with all three.

## What changed

- **Home in the dock.** Six places, home first, drawn as the roundel's R with the word under it. Instagram stays. Under 22.4rem six words do not fit, so Instagram steps aside there (the footer and the photos still link to it).
- **Where you are.** `nav_here` in `src/render.ts` says which place a page belongs to (a drink page belongs to the menu). That link carries `aria-current` in the header and the dock. It is told by shape: its roundel is filled where the others are drawn in line, plus a short piece of the checked band (the whole link is never filled: a filled capsule is a ticket button). On the home page the roundel and wordmark carry the strip, and `site.js` moves the dock's look to "Find us" while that section is on screen; `aria-current` stays on home.
- **The dock is a bar**, flush with the bottom edge under one light line, not a floating box.
- **Less machine made.** The three blocks that were rows of identical rounded boxes are now printed matter: events as a programme between hairlines with a door stamp for today, "Which one are you?" as a list like a menu card, "Find us" as three columns of one sheet. Corners are near square (`radius.sm` 2px, `radius.md` 4px). Arrow glyphs on links and the glow on hovered cards are gone. A fact is no capsule any more: the open state is a dot and words, "Just come by" is brass capitals. The way on at the end of a section ("All photos") is bold underlined words (`.more`); capsules are kept for tickets, the map and Instagram in "Find us".

## The rule that came out of it

Round is for pressing, square is for reading. It is written into `docs/design-direction.md`.

## Not done

- The header on a wide screen has no "Home" link: the roundel and wordmark are the way home there and carry the mark on the home page.
- An independent design read (8 Dec) also asked for these, left for Harry: Instagram out of the dock for five even columns; another sign for the theme switch, whose filled cocktail looks like the current Menu mark; the checked band on the footer only; one crop for all photo cards; a wider layout for a season with one drink; one name for "Moments" and "Photos".
