/**
 * /app/pipeline/bids/generator — Bid Generator landing page.
 *
 * The chooser for the new bid creation flow. Three entry points (per
 * docs/BID-GENERATOR.md and the user spec 2026-08-12):
 *   v1 — Build manually (all tiers)         → /app/pipeline/bids/workspace
 *   v2 — Build with AI (Pro + Corporate)    → /app/pipeline/bids/ai-draft
 *   v3 — Build with chat (Paid tiers,       → /app/pipeline/bids/chat
 *        programmatic; LLM mode is PR 4)
 *
 * The "Bids" item in the Pipeline tab-subnav was renamed to
 * "Bid Generator" and now lands on this chooser. The "All Bids"
 * button on the Pipeline page is the only way to access the bids
 * list (the tab-subnav no longer points at /app/pipeline/bids).
 *
 * Tier gates (per docs/BID-GENERATOR.md §6):
 *   v1 → all tiers
 *   v2 → Pro + Corporate only (gated to others; upsell)
 *   v3 → Solo+ (gated to Free; upsell)
 *
 * The chooser reads the active org's tier via getTrialState and
 * gates each card. Gated cards stay visible (so the user can see
 * what they're missing) but flip the CTA to an "Upgrade to <tier>"
 * link pointing at /app/billing?from=bid-generator&option=vN.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, TIER_DISPLAY_NAME, PIPELINE_SUBNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appBidGenerator = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidGenerator.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type GeneratorOption = {
  version: 'v1' | 'v2' | 'v3';
  title: string;
  /** One sentence. ≤ 16 words. Operator-centric per BRAND-VOICE.md. */
  description: string;
  href: string;
  minTier: Tier;
  /** Plain-English tier label rendered as a small mono pill. */
  tierLabel: string;
  /** CTA label for an allowed user. One of add/send/build/try/start/open/get. */
  ctaLabel: string;
  /** Upgrade CTA label for a gated user. Pre-built with the tier name. */
  upsellTemplate: string;
  /** Hero illustration for the card. Path under /imgs/. */
  imageSrc: string;
  /** Alt text for the hero image — operator-facing. */
  imageAlt: string;
};

const OPTIONS: GeneratorOption[] = [
  {
    version: 'v1',
    title: 'Build manually',
    description: 'Open the workspace. Every field is yours; the PDF updates as you type.',
    href: '/app/pipeline/bids/workspace',
    minTier: 'free',
    tierLabel: 'All tiers',
    ctaLabel: 'Open the workspace',
    upsellTemplate: 'Upgrade to {tier}',
    imageSrc: '/imgs/illus-bid-generator-v1.png',
    imageAlt: 'A bid proposal on paper, being filled in by hand.',
  },
  {
    version: 'v2',
    title: 'Build with AI',
    description: 'Paste a quote request. You start with a draft, refine from there.',
    href: '/app/pipeline/bids/ai-draft',
    minTier: 'pro',
    tierLabel: 'Pro + Corporate',
    ctaLabel: 'Open the draft',
    upsellTemplate: 'Upgrade to {tier}',
    imageSrc: '/imgs/illus-bid-generator-v2.png',
    imageAlt: 'A bid drafted by AI, with the line items pre-filled.',
  },
  {
    version: 'v3',
    title: 'Build with chat',
    description: 'Answer 11 questions, one at a time. The bid fills in as you go.',
    href: '/app/pipeline/bids/chat',
    minTier: 'solo',
    tierLabel: 'Solo +',
    ctaLabel: 'Start the chat',
    upsellTemplate: 'Upgrade to {tier}',
    imageSrc: '/imgs/illus-bid-generator-v3.png',
    imageAlt: 'A Q&A chat log on a cream document, with Tidy asking and the operator answering.',
  },
];

function renderOptionCard(opt: GeneratorOption, currentTier: Tier): string {
  const isGated = !hasTierAtLeast(currentTier, opt.minTier);
  const tierName = TIER_DISPLAY_NAME[opt.minTier] ?? opt.minTier;

  // The CTA flips from "open the destination" (allowed) to
  // "Upgrade to <tier>" (gated). Both are full-width buttons at
  // the bottom of the card; the gated one is a purple pill instead
  // of the amber primary button so it reads as "upsell," not "go."
  const cta = isGated
    ? `<a class="btn bg-card-cta bg-card-cta--gated" href="/app/billing?from=bid-generator&option=${escape(opt.version)}">
         ${escape(opt.upsellTemplate.replace('{tier}', tierName))} →
       </a>`
    : `<a class="btn btn-cta bg-card-cta" href="${escape(opt.href)}">
         ${escape(opt.ctaLabel)} →
       </a>`;

  return `<div class="bg-card${isGated ? ' bg-card--gated' : ''}" data-option="${escape(opt.version)}">
    <div class="bg-card-image-wrap">
      <img class="bg-card-image" src="${escape(opt.imageSrc)}" alt="${escape(opt.imageAlt)}" loading="lazy" />
    </div>
    <div class="bg-card-head">
      <span class="bg-card-version">${escape(opt.version.toUpperCase())}</span>
      <span class="bg-card-tier">${escape(opt.tierLabel)}</span>
    </div>
    <h2 class="bg-card-title">${escape(opt.title)}</h2>
    <p class="bg-card-desc">${escape(opt.description)}</p>
    <div class="bg-card-foot">${cta}</div>
  </div>`;
}

appBidGenerator.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Read the active org's tier. getTrialState returns the tier from
  // organizations.tier (defaults to 'free' for new orgs). Used for
  // gating the AI-draft and chat cards.
  const trial = await getTrialState(c, orgId);
  const currentTier: Tier = trial.tier;

  const cardsHtml = OPTIONS.map((opt) => renderOptionCard(opt, currentTier)).join('');

  const body = `
    <div class="shell bid-generator-shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Bid Generator</span>
          <h1>Start a new bid</h1>
          <p class="page-sub">Three paths. Same destination — a bid ready to send.</p>
        </div>
      </div>

      ${PIPELINE_SUBNAV(c.req.path)}

      <div class="cream-section bid-generator-cream">
        <div class="bid-generator-grid">
          ${cardsHtml}
        </div>
        <p class="bid-generator-foot">
          Mid-flight? <a href="/app/pipeline/bids">Find it on All Bids</a>.
        </p>
      </div>
    </div>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  return c.html(
    renderShell({
      title: 'Bid Generator · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidGenerator;
