# A patron's three critiques (8 Dec 2026)

A regular who builds websites said: the home page has no place in the phone's bottom navigation, the navigation does not show clearly enough where you are, and some elements look machine made. Harry agreed with all three.

## What changed

- **Home in the dock.** Six places, home first, drawn as the roundel's R with the word under it. Instagram stays. Under 22.4rem six words do not fit, so Instagram steps aside there (the footer and the photos still link to it).
- **Where you are.** `nav_here` in `src/render.ts` says which place a page belongs to (a drink page belongs to the menu). That link carries `aria-current` in the header and the dock. It is told by shape: filled where the others are outlined, plus a short piece of the checked band. On the home page `site.js` moves the dock's mark to "Find us" while that section is on screen.
- **Less machine made.** The three blocks that were rows of identical rounded boxes are now printed matter: events as a programme between hairlines with a door stamp for today, "Which one are you?" as a list like a menu card, "Find us" as three columns of one sheet. Corners are near square (`radius.sm` 2px, `radius.md` 4px). Arrow glyphs on links and the glow on hovered cards are gone.

## The rule that came out of it

Round is for pressing, square is for reading. It is written into `docs/design-direction.md`.

## Not done

- The header on a wide screen has no "Home" link: the roundel and wordmark are the way home there and carry the mark on the home page.
- The pills (open state, header links, buttons) stay.
