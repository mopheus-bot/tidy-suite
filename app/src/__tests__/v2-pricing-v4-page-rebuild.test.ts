/**
 * v4.1 PR-C followup: PUBLIC PRICING PAGE REBUILD (locked 2026-08-21).
 *
 * The PR-C shipping commit (e14cb10) shipped the lib modules
 * (pricing-calculator, pricing-carousel, upgrade-prompt-modal) +
 * the Worker integration (api-migration-request, upgrade-checkout).
 * The static /pricing + / pages were NOT rebuilt — they still
 * showed the v3 numbers ($19/$39/$69/$119, 25 bids/mo, $1.50/user
 * over 100, "two categories, five tiers" framing).
 *
 * This test file pins the v4 page rebuild:
 *   1. Hero copy + H1 reflect the v4 framing (per-seat pricing,
 *      not "two categories, five tiers").
 *   2. Tier cards show v4 prices ($19 / $49 / $99 / $149) + v4
 *      user caps (1 / 1 / 5 / 12 / 30) + the new Solo=1 framing.
 *   3. Volume caps are GONE on every paid tier (Free keeps 10 bids
 *      + 15 customers; Solo/Pro/Business/Corporate have no bid or
 *      customer or contract cap listed).
 *   4. The calculator slider is wired — pulls TIER_CATALOG from an
 *      inline JS object and renders per-team-size pricing live.
 *   5. The migration carousel mounts on the pricing page with all
 *      7 competitor logos (BookingKoala / Service Autopilot / Maid
 *      Central / Housecall Pro / Jobber / Maidly / Google Calendar)
 *      + the POST /api/migration-request form.
 *   6. The per-team-size matrix shows the ZenMaid undercut (75-90%
 *      under per-seat at every team size).
 *   7. The feature compare table reflects v4 features (AI drafting
 *      + Schedule Lite + Customer Portal Lite + autopay move UP to
 *      Pro; M3.5 field-ops layer stays Business).
 *   8. The FAQ has new entries for the per-seat overage + the Solo
 *      = 1 user framing + the "no volume caps on paid tiers" change.
 *   9. The index.html teaser (meta description + og:description +
 *      JSON-LD offers) also reflects v4 numbers.
 *  10. The meta description + og:description on pricing.html say
 *      "per-seat" not "two categories" and call out the 75-90%
 *      ZenMaid undercut headline.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PRICING_HTML = readFileSync(
  join(import.meta.dirname, '..', '..', 'public', 'pricing.html'),
  'utf-8'
);

const INDEX_HTML = readFileSync(
  join(import.meta.dirname, '..', '..', 'public', 'index.html'),
  'utf-8'
);

// =============================================================================
// §1 — Hero + meta description
// =============================================================================

describe('v4.1 public pricing page — hero + meta', () => {
  it('meta description calls out the per-seat $1.99 model (not "two categories")', () => {
    const m = PRICING_HTML.match(/<meta name="description" content="([^"]+)"/);
    expect(m).not.toBeNull();
    const desc = m![1];
    expect(desc).toMatch(/per[- ]seat/i);
    expect(desc).toMatch(/\$1\.99/);
    expect(desc).not.toMatch(/two categories/i);
  });

  it('og:description also reflects the v4 framing', () => {
    const m = PRICING_HTML.match(/<meta property="og:description" content="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/per[- ]seat|per seat/i);
  });

  it('the H1 names the v4 framing (per-seat pricing, not "two categories")', () => {
    const h1 = PRICING_HTML.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    expect(h1).not.toBeNull();
    expect(h1![1]).not.toMatch(/one for you[\s\S]*one for your team/i);
    // The H1 is "Pay for your <em>users</em>. Not for your volume." — the
    // v4 framing keyword is "users" (per-seat) + "pay for" (per-seat).
    expect(h1![1]).toMatch(/(pay for.*users|per[- ]seat|per seat)/i);
  });

  it('the hero copy mentions $1.99 per seat + the ZenMaid undercut', () => {
    // The hero copy lives in <p class="v4-hero-sub">. The body section
    // lede is in <p class="lede">. Either counts as "hero copy" for v4.
    expect(PRICING_HTML).toMatch(/<p class="v4-hero-sub">[\s\S]*?\$1\.99 per extra seat[\s\S]*?<\/p>/);
    expect(PRICING_HTML).toMatch(/75-90% under ZenMaid/);
  });
});

// =============================================================================
// §2 — Tier cards (v4 numbers)
// =============================================================================

describe('v4.1 public pricing page — tier cards', () => {
  // The v4 tier cards use class="tier-card-v4" / "tier-name-v4".
  // Each card has <span class="tier-name-v4">NAME</span> + a price +
  // a cap + a features list, all within the .tier-card-v4 wrapper.

  function findCard(name: string): string {
    // Anchor on the unique tier-name-v4 span to avoid regex drift
    // across card boundaries.
    const re = new RegExp(
      '<div class="tier-card-v4(?: is-popular)?">\\s*<span class="tier-name-v4">' +
        name +
        '<\\/span>[\\s\\S]*?<\\/div>\\s*<\\/div>'
    );
    const m = PRICING_HTML.match(re);
    if (!m) throw new Error(`No tier card found for ${name}`);
    return m[0];
  }

  it('Free tier shows $0/mo with 10 bids/mo + 15 customers (the conversion lever)', () => {
    const freeCard = findCard('Free');
    expect(freeCard).toMatch(/\$0/);
    expect(freeCard).toMatch(/10 bids \/ month/);
    expect(freeCard).toMatch(/15 customers/);
  });

  it('Solo tier shows $19/mo with 1 user (strict, NOT "up to 2")', () => {
    const soloCard = findCard('Solo');
    expect(soloCard).toMatch(/\$19/);
    expect(soloCard).toMatch(/1 user/);
    expect(soloCard).not.toMatch(/up to 2/i);
  });

  it('Pro tier shows $49/mo with 5 users', () => {
    const proCard = findCard('Pro');
    expect(proCard).toMatch(/\$49/);
    expect(proCard).toMatch(/5 users/);
  });

  it('Business tier shows $99/mo with 12 users', () => {
    const bizCard = findCard('Business');
    expect(bizCard).toMatch(/\$99/);
    expect(bizCard).toMatch(/12 users/);
  });

  it('Corporate tier shows $149/mo with 30 users', () => {
    const corpCard = findCard('Corporate');
    expect(corpCard).toMatch(/\$149/);
    expect(corpCard).toMatch(/30 users/);
  });

  it('no v3 prices leak ($39 / $69 / $119) on the tier cards', () => {
    // Anchor each card on its "Start on X" CTA — the CTA is the last
    // interactive element in the card, so the regex stops at the right
    // closing div.
    const tierNames = ['Free', 'Solo', 'Pro', 'Business', 'Corporate'];
    const tierCards = tierNames.map((name) => {
      const re = new RegExp(
        '<div class="tier-card-v4(?: is-popular)?">[\\s\\S]*?Start on ' + name + '[\\s\\S]*?<\\/a>[\\s\\S]*?<\\/div>'
      );
      const m = PRICING_HTML.match(re);
      if (!m) throw new Error(`No tier card CTA found for ${name}`);
      return m[0];
    });
    expect(tierCards.length).toBe(5);
    for (const card of tierCards) {
      expect(card).not.toMatch(/\$39\b/);
      expect(card).not.toMatch(/\$69\b/);
      expect(card).not.toMatch(/\$119\b/);
    }
  });
});

// =============================================================================
// §3 — Volume caps removed from paid tiers
// =============================================================================

describe('v4.1 public pricing page — volume caps', () => {
  it('Solo, Pro, Business, Corporate tier cards have NO bids/mo or customers cap', () => {
    // Match each card by its tier-name-v4 span — that's the unique
    // anchor inside the card, before the volume-cap lines.
    const paidNames = ['Solo', 'Pro', 'Business', 'Corporate'];
    const paidCards = paidNames.map((name) => {
      const re = new RegExp(
        '<div class="tier-card-v4(?: is-popular)?">\\s*<span class="tier-name-v4">' +
          name +
          '<\\/span>[\\s\\S]*?<\\/div>\\s*<\\/div>'
      );
      const m = PRICING_HTML.match(re);
      if (!m) throw new Error(`No tier card found for ${name}`);
      return m[0];
    });
    expect(paidCards.length).toBe(4);
    for (const card of paidCards) {
      expect(card).not.toMatch(/\d+ bids \/ month/);
      expect(card).not.toMatch(/\d+ customers\b/);
      expect(card).not.toMatch(/\d+ recurring contracts/);
    }
  });

  it('the overage rate is $1.99/seat (not $1.50)', () => {
    // The "Per-seat overage" line on the calculator + the overage
    // matrix section should both show $1.99.
    expect(PRICING_HTML).toMatch(/\$1\.99/);
    expect(PRICING_HTML).not.toMatch(/\$1\.50 per user/i);
    expect(PRICING_HTML).not.toMatch(/\$1\.50\/user/i);
  });
});

// =============================================================================
// §4 — Calculator slider is wired
// =============================================================================

describe('v4.1 public pricing page — calculator slider', () => {
  it('the page embeds an inline TIER_CATALOG JS object with v4 numbers', () => {
    // The calculator needs the same shape as lib/pricing-calculator.ts::
    // TIER_CATALOG. We assert the inline JS has the v4 caps.
    expect(PRICING_HTML).toMatch(/const TIER_CATALOG\s*=/);
    // 4 paid tiers + free, all with v4 baseCents
    expect(PRICING_HTML).toMatch(/baseCents:\s*1900/);  // Solo
    expect(PRICING_HTML).toMatch(/baseCents:\s*4900/);  // Pro
    expect(PRICING_HTML).toMatch(/baseCents:\s*9900/);  // Business
    expect(PRICING_HTML).toMatch(/baseCents:\s*14900/); // Corporate
  });

  it('the inline JS has v4 includedUsers (1, 1, 5, 12, 30)', () => {
    expect(PRICING_HTML).toMatch(/includedUsers:\s*1/);
    expect(PRICING_HTML).toMatch(/includedUsers:\s*5/);
    expect(PRICING_HTML).toMatch(/includedUsers:\s*12/);
    expect(PRICING_HTML).toMatch(/includedUsers:\s*30/);
  });

  it('PER_SEAT_CENTS = 199 is inlined (matches lib/stripe-metered)', () => {
    expect(PRICING_HTML).toMatch(/PER_SEAT_CENTS\s*=\s*199/);
    expect(PRICING_HTML).not.toMatch(/PER_SEAT_CENTS\s*=\s*150/);
  });

  it('the page has a calculator slider input (range or number) + a team-size label', () => {
    expect(PRICING_HTML).toMatch(/<input[^>]*id="team-size"[^>]*type="range"[^>]*>/i);
    expect(PRICING_HTML).toMatch(/id="team-size-value"|data-team-size-value/i);
    expect(PRICING_HTML).toMatch(/data-price-total|data-monthly-total/i);
  });

  it('a pure-function calculatePrice({tier, teamSize}) is defined inline', () => {
    expect(PRICING_HTML).toMatch(/function calculatePrice\s*\(\s*input\s*\)\s*\{/);
    // Formula: totalCents = baseCents + overageCents; overageCents derived from teamSize.
    expect(PRICING_HTML).toMatch(/overageSeats\s*=\s*Math\.max\(0,\s*teamSize\s*-\s*[a-zA-Z_]+\.includedUsers\)/);
    expect(PRICING_HTML).toMatch(/overageCents|totalCents/);
  });

  it('the calculator renders the 4 paid tiers as toggleable buttons', () => {
    expect(PRICING_HTML).toMatch(/data-tier="solo"/);
    expect(PRICING_HTML).toMatch(/data-tier="pro"/);
    expect(PRICING_HTML).toMatch(/data-tier="business"/);
    expect(PRICING_HTML).toMatch(/data-tier="corporate"/);
  });
});

// =============================================================================
// §5 — Migration carousel
// =============================================================================

describe('v4.1 public pricing page — migration carousel', () => {
  it('the migration carousel section is present', () => {
    expect(PRICING_HTML).toMatch(/pricing-carousel[\s\S]*?migration-request/i);
    expect(PRICING_HTML).toMatch(/data-migration-request-form/);
  });

  it('all 7 named competitor logos are inlined as SVG', () => {
    expect(PRICING_HTML).toMatch(/data-carousel-logo="bookingkoala"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="service-autopilot"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="maid-central"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="housecall-pro"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="jobber"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="maidly"/);
    expect(PRICING_HTML).toMatch(/data-carousel-logo="google-calendar"/);
  });

  it('the carousel JS rotates logos on a 3000ms interval (ZenMaid cadence)', () => {
    expect(PRICING_HTML).toMatch(/setInterval\(rotate,\s*3000\)/);
  });

  it('the carousel form posts to /api/migration-request', () => {
    expect(PRICING_HTML).toMatch(/fetch\(['"`]\/api\/migration-request['"`]/);
  });
});

// =============================================================================
// §6 — ZenMaid undercut matrix
// =============================================================================

describe('v4.1 public pricing page — ZenMaid undercut matrix', () => {
  it('a "vs ZenMaid" or "cheaper than ZenMaid" comparison section exists', () => {
    expect(PRICING_HTML).toMatch(/vs\s+ZenMaid/i);
  });

  it('the matrix cites the 75-90% undercut headline', () => {
    expect(PRICING_HTML).toMatch(/(75-90|75 – 90|under)/i);
    expect(PRICING_HTML).toMatch(/ZenMaid/i);
  });

  it('the per-team-size pricing table is on the page (at least 4 rows)', () => {
    // The per-team-size matrix needs at least 4 rows showing Tidy
    // monthly at different team sizes. We don't pin exact numbers
    // (the lib computes them) but we pin the row count + the
    // "users" header.
    const teamSizeSection = PRICING_HTML.match(/<table[\s\S]*?Team size[\s\S]*?<\/table>/i);
    expect(teamSizeSection).not.toBeNull();
    const trs = teamSizeSection![0].match(/<tr/g) || [];
    expect(trs.length).toBeGreaterThanOrEqual(5); // header + 4+ data rows
  });
});

// =============================================================================
// §7 — Feature compare table (v4 allocations)
// =============================================================================

describe('v4.1 public pricing page — feature compare table', () => {
  it('the column headers reflect the v4 prices ($0 / $19 / $49 / $99 / $149)', () => {
    // Match any <table> whose class list includes "compare" — the
    // limits table is `class="compare compare-table-v4"`, the feature
    // table is the same, the DocuSign table is `class="compare"`.
    // We want the FIRST one (the limits table) which has the v4 prices.
    const compareHead = PRICING_HTML.match(
      /<table\s[^>]*class="[^"]*\bcompare\b[^"]*"[^>]*>[\s\S]*?<\/thead>/
    );
    expect(compareHead).not.toBeNull();
    expect(compareHead![0]).toMatch(/col-price">\$0\/mo/);
    expect(compareHead![0]).toMatch(/col-price">\$19\/mo/);
    expect(compareHead![0]).toMatch(/col-price">\$49\/mo/);
    expect(compareHead![0]).toMatch(/col-price">\$99\/mo/);
    expect(compareHead![0]).toMatch(/col-price">\$149/);
  });

  it('the user-cap row says 1 / 1 / 5 / 12 / 30 (not v3 1 / 2 / 5 / 20 / 100)', () => {
    // Find the "Users" row in the limits compare table.
    const usersRow = PRICING_HTML.match(/<tr>\s*<td>Users<\/td>[\s\S]*?<\/tr>/);
    expect(usersRow).not.toBeNull();
    expect(usersRow![0]).toMatch(/<td class="cell-num">1<\/td>/);
    expect(usersRow![0]).not.toMatch(/Up to 2/);
    expect(usersRow![0]).not.toMatch(/Up to 20/);
    expect(usersRow![0]).not.toMatch(/100\+/);
  });

  it('AI drafting is CHECKED on Pro, Business, Corporate (was v3 Business+, now Pro+)', () => {
    // The AI drafting row uses `cell-yes">Every bid` for the
    // paid tiers. Count occurrences of `cell-yes">Every bid` —
    // should be at least 3 (Pro + Business + Corporate).
    const aiRow = PRICING_HTML.match(/<tr>\s*<td>AI drafting[\s\S]*?<\/tr>/);
    expect(aiRow).not.toBeNull();
    const everyBids = aiRow![0].match(/cell-yes">Every bid/g) || [];
    expect(everyBids.length).toBeGreaterThanOrEqual(3);
  });
});

// =============================================================================
// §8 — FAQ entries (v4 additions)
// =============================================================================

describe('v4.1 public pricing page — FAQ', () => {
  it('FAQ has a "what does the per-seat overage cost" entry that cites $1.99', () => {
    expect(PRICING_HTML).toMatch(/How does the per-seat overage work[\s\S]*?\$1\.99/);
  });

  it('FAQ has a "why is Solo strictly one user" entry (the strict-solo framing)', () => {
    // The summary text is "Why is Solo strictly one user?" in the v4 page.
    expect(PRICING_HTML).toMatch(/<summary[^>]*>Why is Solo strictly one user\?[\s\S]*?<\/summary>/i);
  });

  it('FAQ has a "why are there no volume caps on paid tiers" entry', () => {
    expect(PRICING_HTML).toMatch(/<summary[^>]*>Why are there no volume caps on paid tiers\?[\s\S]*?<\/summary>/i);
  });

  it('FAQ does NOT cite v3 numbers ($1.50/user, 25 bids/mo, etc.)', () => {
    // FAQ answers are a common drift spot.
    const faq = PRICING_HTML.match(/<div class="faq"[\s\S]*?<\/div>\s*<\/section>/);
    expect(faq).not.toBeNull();
    expect(faq![0]).not.toMatch(/\$1\.50\/user/);
    expect(faq![0]).not.toMatch(/\$1\.50 per user/);
    expect(faq![0]).not.toMatch(/25 bids \/ month/);
    expect(faq![0]).not.toMatch(/75 bids \/ month/);
    expect(faq![0]).not.toMatch(/\+\$1\.50\/user/);
  });
});

// =============================================================================
// §9 — index.html teaser (v4 numbers)
// =============================================================================

describe('v4.1 index.html — teaser copy reflects v4', () => {
  it('the meta description names the v4 price ladder ($19/$49/$99/$149, not v3)', () => {
    const m = INDEX_HTML.match(/<meta name="description" content="([^"]+)"/);
    expect(m).not.toBeNull();
    const desc = m![1];
    // The description should mention v4 prices OR the per-seat model.
    expect(desc).toMatch(/(\$19[^0-9]+\$49[^0-9]+\$99[^0-9]+\$149|\$\d+\s*per seat|per-seat)/i);
    // And NOT cite the v3 ladder
    expect(desc).not.toMatch(/\$39/);
    expect(desc).not.toMatch(/\$69/);
    expect(desc).not.toMatch(/\$119[^0-9]/);
  });

  it('the JSON-LD offers array has v4 prices (4900, 9900, 14900) and v4 caps', () => {
    const jsonLd = INDEX_HTML.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(jsonLd).not.toBeNull();
    const offers = jsonLd![1];
    expect(offers).toMatch(/"name":\s*"Pro"[\s\S]*?"price":\s*"49"/);
    expect(offers).toMatch(/"name":\s*"Business"[\s\S]*?"price":\s*"99"/);
    expect(offers).toMatch(/"name":\s*"Corporate"[\s\S]*?"price":\s*"149"/);
    // Solo is 1 user (not up to 2)
    expect(offers).toMatch(/"name":\s*"Solo"[\s\S]*?1 user/);
    expect(offers).not.toMatch(/Up to 2 users/);
  });

  it('the hero price card on index.html shows the v4 price ($49 Pro or v4 ladder)', () => {
    // TidySuite's own price ladder shows $19/$49/$99/$149. Competitor
    // comparison cells may cite ZenMaid's $39 Starter tier as a
    // competitor reference — that's intentional and NOT v3 drift.
    // Scope: the hero stats + the 4 landing-page price cards
    // (Free / Solo / Pro / Business). The "Why Tidy" comparison table
    // is excluded.
    // The hero block ends at the first </section> after <section class="hero">.
    const heroBlock = INDEX_HTML.match(
      /<section class="hero"[\s\S]*?<\/section>/
    );
    expect(heroBlock).not.toBeNull();
    // The pricing cards block: from "Pricing" eyebrow through </section> BEFORE why-tidy.
    const cardsBlock = INDEX_HTML.match(
      /<span class="eyebrow">Pricing<\/span>[\s\S]*?<\/section>\s*<!--\s*=+\s*WHY TIDY/
    );
    expect(cardsBlock).not.toBeNull();
    const block = heroBlock![0] + cardsBlock![0];
    expect(block).toMatch(/\$19|\$49|\$99|\$149/);
    expect(block).not.toMatch(/\$39\b/);
    expect(block).not.toMatch(/\$69\b/);
    expect(block).not.toMatch(/\$119\b/);
  });
});

// =============================================================================
// §10 — CTA buttons
// =============================================================================

describe('v4.1 public pricing page — CTA buttons', () => {
  it('every tier card CTA posts to /app?mode=signup&tier=<name>', () => {
    expect(PRICING_HTML).toMatch(/href="\/app\?mode=signup&amp;tier=free"/);
    expect(PRICING_HTML).toMatch(/href="\/app\?mode=signup&amp;tier=solo"/);
    expect(PRICING_HTML).toMatch(/href="\/app\?mode=signup&amp;tier=pro"/);
    expect(PRICING_HTML).toMatch(/href="\/app\?mode=signup&amp;tier=business"/);
    expect(PRICING_HTML).toMatch(/href="\/app\?mode=signup&amp;tier=corporate"/);
  });

  it('a calculator CTA on the calculator panel triggers /app?mode=signup&tier=X', () => {
    expect(PRICING_HTML).toMatch(/data-calculator-cta|data-cta-tier|data-tier-cta/);
  });
});
