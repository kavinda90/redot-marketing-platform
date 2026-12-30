# Design

How every screen looks. The owner chose this look, "Workbench", on 2026-12-27. The designer keeps this file; the builder follows it.

## Layout

- A dark menu on the left with the white Redot logo, the screens and the signed-in person. The work is on white to its right.
- Pages with something to do have two columns: the record on the left, what needs doing on the right. The first thing on the right is what is missing, with a progress bar and a count such as "11 of 14 answered".
- From 760 to 1000 px the menu stays, but the page is one column in the phone order.
- Below 760 px there is one column: a dark top bar with the logo and a Menu button, then the title and buttons, then what needs doing, then the record.
- The menu lists only screens that exist and that the person's role may open.

## Colours

| Use | Colour |
|---|---|
| Text, dark menu, section rules, progress | `#1f1f1f` |
| Quieter text | `#555555` |
| Main button, one per page | `#d3141c` with white text |
| Missing or wrong, as text | `#b3141b` |
| Panel for what needs doing | `#fdecec`, rules `#efc4c6` |
| Page and cards | `#ffffff` |
| Card border, row rule, quote ground | `#cfcfcf`, `#e2e2e2`, `#f3f3f3` |
| Border of fields and second-choice buttons, progress bar border | `#767676` |
| Quieter text on the dark menu | `#cfcfcf` |
| Current screen in the menu | white text on `#3a3a3a` |
| Focus outline | `#1f6feb`, 3 px |

Red means "act here" or "something is wrong", so use it for nothing else. The logo's own red, `#ec1f27`, is too light for white text. Never show a state by colour alone: always say it in words.

## Type

Poppins 600 for headings, Inter for the rest, both served by the app itself. Title 32 px (28 on a phone), section heading 18 px, text 15 px (16 on a phone), nothing under 13 px.

## Parts

- **Buttons and fields**: at least 44 px high, 8 px corners. Buttons say what happens: "Edit brief", not "OK". Second-choice buttons are white with a grey border; on the dark menu they are clear with a white border and white text.
- **Menu**: 220 px wide. Links are white and at least 44 px high. The current one also has a white bar on its left.
- **Links in the page**: text colour, underlined.
- **Progress**: the count in words, then a bar 8 px high, dark on white. The panel is pink only while something is missing or a saved answer is not accepted, then a white card.
- **Fields**: a visible label above, help or the error below, in words that say how to fix it. Fields keep what was typed.
- **Field error**: under the field and its help, in the red for wrong text, with a 2 px border of the same red on the input. It says how to fix it.
- **Notice**: a message about the whole page or form, with 12 px corners. Wrong: the pink ground and rules, with the message in the red for wrong text. Neutral, such as "Saved.": white with a card border. After a refused save it sits above the save button and links to each field.
- **Pages without a menu** (sign-in, not found, error, refusals): the dark logo, then the title, one or two sentences and the button, in one column up to 420 px wide. Refusals are written by the route in `src/app/refusal.ts`: they use the device's own font and repeat a few values from `globals.css`, so change both together.
- **Records**: question on the left, answer on the right in medium weight, its source after it in small grey text.
- **Cards**: 12 px corners, no shadow. Use one only to set something apart.
- **Tables**: scroll in their own box on a phone, or become a list.

## Every screen has

- One `h1`, and headings in order.
- A designed empty state that says what to do next, and a clear state for loading, failure and "you may not do this".
- Text contrast of at least 4.5 to 1, a visible focus outline, and full use by keyboard.
- No sideways scrolling at 360 px.
- Plain words. No emoji, slogans or decoration that means nothing.
