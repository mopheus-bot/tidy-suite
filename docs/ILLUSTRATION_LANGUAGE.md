# Tidy illustration language

**Locked-in by user 2026-08-09.** The two visual languages for `/app` dashboard
card illustrations. **Use these. Don't freelance.**

The "good" original cards (bids, pipeline, prospects) used a vintage brass +
leather + magnifying-glass language. The user rejected that direction in
favour of these two modern languages, established by the customers (paper) and
import (glass) re-generations.

---

## 1. Glassmorphic (modern UI)

**When to use:** anything that maps to a *digital UI / interactive surface* —
uploads, dashboards, settings, integrations, payment screens, anything the
operator clicks.

**Approved example:** `app/public/imgs/illus-import-2k.png` (the file-upload card)
and the invoice option A (`_import-options/invoice-opt-A.png`) if we ever need a
sibling.

**Look:**
- Sleek translucent material, frosted-glass feel, **subtle purple tint**
- Single rectangular card floating in mid-air
- **Soft purple backlight halo** behind the subject on pure black
- Single small **gold accent dot** in one corner (NOT a full border — just a
  dot, like a notification pip)
- Clean modern sans-serif or geometric typography rendered in 3D
- The "thing" being represented is a UI element — file icon, progress arc,
  pay button, etc.
- **No vintage elements.** No brass, no leather, no twine, no wax seals.

**Palette:**
- Translucent frosted glass (subtle purple tint)
- Lavender purple accents
- Gold accent (one dot only)
- Black background with soft purple backlight halo

**Prompt skeleton (for future generations):**
```
Photoreal 3D render, a single modern glassmorphic [OBJECT] floating in
mid-air against pure black background with a soft purple glow halo behind
it. The [object] is a sleek translucent material with a subtle purple tint,
[ONE or TWO subtle details like a pay button / progress arc / file icon],
and a tiny gold accent dot in the corner. The card looks like a premium
Apple/Stripe-style UI element rendered as 3D glass. Soft cinematic lighting
from above and slightly behind, subtle reflections on the surface. Color
palette: translucent frosted glass with purple tint, lavender purple, gold
accent, soft purple backlight halo. Centered subject, 16:9 composition,
shallow depth of field, single object only, modern premium aesthetic, no
vintage elements.
```

---

## 2. Paper / customer cards (premium document)

**When to use:** anything that maps to a *physical artifact / human-readable
document* — proposals, invoices, customer cards, profiles, anything you'd
print or hand to someone.

**Approved example:** `app/public/imgs/illus-customers-2k.png` (the fanned
cream customer cards) and the invoice option B (`_import-options/invoice-opt-B.png`)
— both use this language and are the canonical reference.

**Look:**
- **Cream / paper** material with subtle paper texture
- Warm, premium "this is a real document" feel
- Clean modern minimalist typography (sans-serif or modern serif, NOT ornate)
- A small **lavender purple accent** (e.g. upload glyph, QR code, button, header line)
- A tiny **gold foil** detail — could be a thin line along an edge, a small
  seal, or a small accent on the document. Not a full border.
- Slight tilt / rotation of the document in 3D space
- **Soft purple backlight halo** behind the subject on pure black
- Could be a single document, a fanned stack, or an open spread

**Palette:**
- Warm cream / paper
- Lavender purple accents
- Gold foil (thin line or small detail, not heavy)
- Black background with soft purple backlight halo

**Prompt skeleton (for future generations):**
```
Photoreal 3D render, a single cream-colored [DOCUMENT TYPE: invoice / card /
profile / form] [floating in mid-air / fanned out / open at an angle]
against pure black background with a soft purple glow halo behind it. The
document has a subtle paper texture, clean modern minimalist [details —
line items, names, total, etc.], a small lavender purple [accent — QR code /
button / seal / line], and a tiny gold foil [detail — edge line / seal /
accent]. The document looks like a premium SaaS [artifact] rendered in 3D.
Soft cinematic lighting from above and slightly behind. Color palette: warm
cream paper, lavender purple, gold foil, soft purple backlight halo.
Centered subject, 16:9 composition, shallow depth of field, single object
only, modern premium aesthetic similar to Stripe, Linear, or Apple keynote
renders.
```

---

## Specs every card must hit

- **Dimensions:** 2752×1536 (2K, 16:9) — matches the existing dashboard grid
- **Format:** JPEG-encoded at high quality (the `.png` filename is intentional
  to match the existing "good" cards' naming convention; the bytes are JPEG)
- **File size target:** 1.5–2.5 MB (the existing "good" cards all sit in this
  band; the original "bad" customers/import/team PNGs were 4.8–5.7 MB)
- **Background:** pure black with soft purple backlight halo
- **Composition:** centered subject, shallow depth of field, single object or
  a tight, intentional arrangement
- **Lighting:** cinematic, top + slightly behind, no harsh shadows

---

## What NOT to do (rejected directions)

The user explicitly rejected these in 2026-08-09. **Don't re-generate in
this style:**

- ❌ **Vintage brass + leather + magnifying glass** — the original "good" cards
  (bids, pipeline, prospects) and the first attempts at import (parcel/crate)
  and team (badges/directory). Felt antique, not modern.
- ❌ **Cartoon / flat silhouette figures** — the original bad customers image
  had three white silhouette people. Looked stock, didn't match the moody
  premium 3D render feel.
- ❌ **Cargo / shipping crate / parcel** for the import card — visually evokes
  logistics, not "data import." User said "you're getting off track here, it's
  import, like importing documents."
- ❌ **Brown paper / twine / wax seal as the primary metaphor** — was tried
  for import; reads as "shipping" not "document."
- ❌ **Vintage floppy disk / punch card** — too dated, breaks the modern
  premium feel even though it could read as "computer file."

---

## Card-to-language map (current state)

| Card | Language | Image |
|---|---|---|
| bids | (legacy — vintage; left for now) | `app/public/imgs/illus-bids-2k.png` |
| pipeline | (legacy — vintage; left for now) | `app/public/imgs/illus-pipeline-2k.png` |
| prospects | (legacy — vintage; left for now) | `app/public/imgs/illus-prospects-2k.png` |
| **customers** | **paper** | `app/public/imgs/illus-customers-2k.png` |
| **invoices** | **paper** | `app/public/imgs/illus-invoices-2k.png` |
| buildings | (legacy) | `app/public/imgs/illus-buildings-2k.png` |
| profiles | (legacy) | `app/public/imgs/illus-profiles-2k.png` |
| **import** | **glass** | `app/public/imgs/illus-import-2k.png` |
| team | (TBD — modern language, generation pending) | `app/public/imgs/illus-team-2k.png` |
| **lost** | **premium** (Plan D, picked 2026-08-09) | `app/public/imgs/illus-lost-2k.png` |

**Note on the legacy "vintage" cards:** bids/pipeline/prospects/buildings/profiles
all use the older vintage language. The user initially said they liked the
first three (bids, pipeline, prospects) but later said to **drop the vintage
direction entirely** and base everything off the new modern languages. The
remaining legacy cards are still on the to-do list for re-generation when
the user gets to them. **Don't re-generate them in vintage** — when we get to
them, use the **paper** language (they're all document-style entities).

---

## Why this doc exists

The user explicitly said: *"we need to LOCK THESE IN — the glassmorphic
language and the paper/customer cards language. these are perfect. like
literally write them down somewhere so we can reference them. we need to
preserve this big time."* (2026-08-09)

This file is the preservation. Read it before generating any new dashboard
card image. When in doubt, ask which language fits the card before
generating options.

---

## Generation convention (locked 2026-08-09)

**For every card, four options exist — Plan A, Plan B, Plan C, and Plan D. Always.**

- **Plan A = Glassmorphic** language. The sleek, modern UI-element version
  (translucent purple-tinted glass, single small gold accent dot, soft purple
  backlight halo). The "active / digital / interactive" feel.
- **Plan B = Cards** language. The **customer Cards style** — fanned stack of
  cream cards with elegant minimal sans-serif typography, lavender purple
  accents, small gold foil edge details. The "people / records / artifacts"
  feel. Canonical reference: the original `illus-customers-2k.png` (fanned
  cream customer cards, shipped 2026-08-09).
- **Plan C = Paper** language. A more **document-style** paper — a single
  cream document with a more literal/direct depiction of the card's subject
  (e.g. an actual invoice with line items + QR code + "Pay Now" button;
  a bid with title + amount + status). More "this is a literal document"
  than the cards fan. Canonical reference: the original `illus-invoices-2k.png`
  (the cream paper invoice with QR code, shipped 2026-08-09).
- **Plan D = Premium** language. A **single premium card floating in mid-air,
  facing the viewer directly** (no perspective tilt). Cream/ivory paper
  texture, soft rounded corners, thin **gold foil edge**, soft purple
  backlight halo. The card is rich in content and **descriptive of the
  service's functionality** — it shows the actual UI/content of the
  service in a single card frame (e.g. a bid form, a kanban pipeline, a
  customer profile). Like a Stripe/Linear/Notion-style product hero card.

  **Consistency is the whole point.** Every Plan D image uses the same:
  - **Background:** pure black `#000000` with a soft purple glow halo
    (lavender purple `#a78bfa` at ~40% opacity, soft blur) centered behind
    the card
  - **Card style:** cream/ivory `#f5efe1` paper texture, soft rounded
    corners, gold foil edge `#d4af37` **at the outer edge of the card
    only** (NOT a cream→gold→cream sandwich on the face — the gold must
    be literally at the edge, like a foil-stamped border on luxury
    stationery), soft cinematic lighting from above
  - **Composition:** the card is the only object in the scene, centered,
    facing the viewer straight-on (no perspective tilt, no angle — even
    the smallest rightward or leftward tilt breaks the look)
  - **Accent palette:** lavender purple `#a78bfa`, gold `#d4af37`, cream
    `#f5efe1`, dark ink `#1c2530` for typography

  Only the **content of the card** changes per service — everything else
  (background, card style, lighting, composition) is identical across all
  9 cards. The user said on 2026-08-09: *"background needs to be
  completely consistent too. like literally the same. use a hex code if
  you need to. consistency in the details is key. ... the gold border is
  literally right at the edge of the card, not cream -> gold -> cream on
  the face of the card."*

The user said (2026-08-09):
> *"i REALLY LOVE the current customer Cards image. THAT's what i want to
> capture as a quick-swap option B accross the board. so every other one
> needs a locked-in plan B based on that. and we need a complete
> glassmorphic set as plan A."*

And then (later same session):
> *"so the current invoices (paper) image is a great one to lock in for
> plan C images where it is applicable: bids and invoices jump out to me.
> then once the current invoices image is saved as option c, we need to
> generate a glassmorphic image for invoices. so plan A is Glassmorphic,
> plan B is Cards, plan C is Paper."*

And then (still later):
> *"the pipeline image .. THIS IMAGE NEEDS A NEW CLASS. LOCK THIS IN!
> Plan d: Premium. that's perfect! that is so cool!"*

So the workflow for any new card is:
1. Generate **Plan A** (glassmorphic), **Plan B** (cards), **Plan C** (paper),
   and **Plan D** (premium) for every card.
2. Show all options. The user picks one as the deployed image; the others
   stay in the `_*-options/` folder as quick-swap candidates.
3. Lock the pick, deploy, update the card-to-language map below.

**All four plans apply to every card.** No exceptions.

**Don't regenerate in the legacy vintage language.** That direction is dead
as of 2026-08-09 — user explicitly said to drop it. The existing legacy
cards (bids, pipeline, prospects, buildings, profiles) are still on production
in the old language; when we get to them, re-generate using the convention
above, NOT vintage.

**Don't ask "modern or legacy?"** The only four options are A / B / C / D.
Legacy is off the table.

**File naming convention (in `_*-options/` folders):**
- `<card>-plan-A-glass.png`
- `<card>-plan-B-cards.png`
- `<card>-plan-C-paper.png`
- `<card>-plan-D-premium.png`
