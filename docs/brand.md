# Brand

How Olanva looks and sounds. Read it before you add or change anything a person
sees: a page, an email, a demo, a picture or a sentence.

**Soft and premium, for marketers.** Think of a good perfume counter. Powdery
colour, warm dark lettering, quiet shapes, nothing shouting. When two options
both work, take the calmer one.

## In a sentence

> Know which marketing made the sale. Even weeks later.

Olanva is open source marketing attribution that also feeds your ad tools. Never
call it a CDP or a customer data platform where a marketer reads (D41). Who it is
for, and what to say in which order, is in `.agents/product-marketing.md`.

## The name

- Olanva, with a capital O, in every sentence. Never OLANVA or OlanVa.
- Say it oh-LAN-va. It is a made-up word and stands for nothing.
- In code it is `olanva`, packages are `@olanva/*`, settings are `OLANVA_*`.
  Cookies and other short names start with `ol_`.

## The mark

A round O that opens in a V, as a coat does at the collar, with a pearl where
the face would be. One customer, seen clearly.

| Use                   | From                                                      |
| --------------------- | --------------------------------------------------------- |
| In the console        | `Mark` and `Wordmark` in `apps/console/src/app/brand.tsx` |
| On a light page       | `docs/images/logo.svg`                                    |
| On a dark page        | `docs/images/logo-dark.svg`                               |
| Browser tab, app icon | `apps/console/src/icon.svg`                               |

- The body is damson with the pearl. On damson or cocoa the body is white and
  the pearl is blush. In one colour, both parts take it.
- Leave a pearl's width of space around it. Smallest size is 16 px.
- Never redraw, tilt, outline or shade it, or set the pearl anywhere else.
- The pearl drops into place once, on the sign-in page. Nowhere else.

## Colour

All of it lives in `apps/console/src/index.css`. Use the token, never the hex.

| Name   | Token                   | Hex       | For                                                       |
| ------ | ----------------------- | --------- | --------------------------------------------------------- |
| Powder | `background`            | `#eef3f8` | The ground of every page, and the menu                    |
| White  | `card`                  | `#ffffff` | What sits on it: cards, fields, where you are in the menu |
| Mist   | `secondary`             | `#e1e9f2` | Tracks, quiet buttons                                     |
| Cocoa  | `foreground`, `primary` | `#2f2428` | Words, and the one main button                            |
| Quiet  | `muted-foreground`      | `#6a5e64` | Second lines, captions                                    |
| Lagoon | `flow`                  | `#1c7570` | Data, and what went well                                  |
| Damson | `draft`                 | `#7d3150` | What isn't published yet, and the mark                    |
| Blush  | `blush`                 | `#f2b8b5` | The pearl, on damson or cocoa                             |
| Pearl  | `pearl`                 | `#e79a9a` | The pearl on a light ground, where blush fades            |
| Amber  | `caution`               | `#935d08` | Worth a look                                              |
| Red    | `fault`                 | `#b32e3f` | Broken, or can't be undone                                |

- One main button in view. The rest are outlined.
- Damson means unpublished. Don't use it for decoration, or it stops meaning that.
- A notice sits on `caution-soft`, `flow-soft` or `fault-soft`. Amber at 10%
  over powder turns to mud.
- Colour never says something alone. Pair it with a word or an icon.
- Charts are lagoon, with the time before in grey. A second series is a lighter
  lagoon. Another tool's own logo keeps its own colours.
- No gradients, no glows, no pure black.
- Words need a contrast of 4.5 to 1. Every pair above has it on powder and
  white, and on their night colours, except blush and pearl, which are never words.

### At night

The two change places: powder letters on cocoa. Each token holds both colours in
`light-dark()`, so a page that uses tokens needs nothing more. Four are there so it
stays that way:

| Token                                 | For                                                                                                                                |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `damson`                              | A deep ground under light words: the unpublished bar, the sign-in page. `draft` is for words and lines, and turns to rose at night |
| `flow-foreground`, `fault-foreground` | Words and ticks on lagoon or red. Never `text-white`                                                                               |
| `panel`                               | A panel that stands out from the cards, such as the next step on Home                                                              |
| `mark`                                | The mark beside a word, damson by day and white at night                                                                           |

- A tool's own logo sits on white at night too, as most are drawn for it.
- Change one colour of a token and check the other. Look at both.

## Type

| Face           | Token          | For                                                |
| -------------- | -------------- | -------------------------------------------------- |
| Ysabeau Office | `font-display` | Titles, and the one or two numbers a page is about |
| Hanken Grotesk | `font-sans`    | Everything else                                    |
| JetBrains Mono | `font-mono`    | Code, ids and tags someone copies                  |

- `h1`, `h2` and `h3` take the display face by themselves. Give a big number
  `font-display`.
- Never the display face under 18 px, in a table, on a button or for a sentence.
- Weights are 400, 500 and 600. Sentence case everywhere, never all capitals.
- One size step between a title and its text is enough.

## Shape and space

- Corners: fields and buttons `rounded-md` (12), small cards `rounded-lg` (16),
  page cards `rounded-xl` (22). A thing inside another has the smaller corner.
- Cards are white with one thin line. No shadow, except on what floats above
  the page, such as a dialog.
- Don't put a card in a card. A line between rows does it.
- Let things breathe. If a page feels full, take something away first.

## Motion

It answers what someone did, in under 300 ms, and stops. Nothing moves by
itself, except live data and the pearl. Opened by a key, it doesn't move at all.
Reduced motion is honoured in `index.css`.

## Voice

Plain, warm and short. The reader runs campaigns, not servers.

- Say what it does for them. "See what your ads gave back", not "ROAS module".
- Their words: people, tools, sales, tag. Not profiles, destinations API,
  payload, schema or webhook, unless they have to type or copy it.
- A button says what happens, and the message after it says the same word.
  Publish, then Published.
- What went wrong, then how to fix it. No sorry, no oops.
- Numbers with a sentence that says what they mean.
- No exclamation marks, no emoji, no "simply", "just" or "powerful".

## Others' brands

`components/logo.tsx` shows a tool's own mark, or its initials when its owner
asks not to be carried. Don't add one from anywhere else without checking its
terms. The demo sites are other companies and look like it. Only their side
panel is Olanva's.

## Check yourself

From the repo's root. The first two print nothing. The third prints two lines,
for marks too light for a white tile.

```sh
git grep -il fluxwren -- ':!docs/brand.md'
git grep -nE 'bg-(caution|flow|fault)/(5|8|10)"' -- apps/console/src
git grep -nE '#[0-9a-f]{6}' -- 'apps/console/src/components/*.tsx'
```

Then look at it, at 1280 and at 390 wide, light and dark. Ask what you could take away.
