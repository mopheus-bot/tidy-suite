/**
 * Tidy bidding engine — pure calculator.
 *
 * v1 (week 4): rule-based. Takes a price profile + a list of areas → produces
 * an itemized bid (line items, hours, costs, total). No AI. No LLM. Just math.
 *
 * The calculator is a PURE FUNCTION. No DB, no network, no side effects.
 * This makes it trivially testable and lets us swap implementations later
 * (rule-based → AI-augmented in v2) without touching the API surface.
 *
 * Money: all amounts in CENTS (integer). No floats. No exceptions.
 * Hours: stored as integer * 100 on bid_line_items.hours_x100 (so 2.40h = 240).
 *
 * Inputs:
 *   profile:    { wagePerHourCents, overheadPct, profitPct, productivity, consumablesPerSqftCents }
 *   areas:      [{ name, sqft, task? }]
 *   visitsPerMonth: number (default 1 — single visit, e.g. residential or one-time deep clean)
 *   defaultTask: optional fallback task for areas without one (e.g. 'general')
 *
 * Output:
 *   {
 *     lineItems:    [{ description, task, sqft, hoursX100, rateCentsPerHour, totalCents, sortOrder }]
 *     subtotals:    { laborCents, consumablesCents, overheadCents, profitCents, perVisitCents, monthlyCents }
 *     perArea:      [{ areaName, sqft, hours, totalCents }]
 *     warnings:     string[]  — e.g. unknown task falls back to default
 *   }
 *
 * Formula (per visit):
 *   for each area:
 *     hours = sqft / productivity[task]  (or defaultTask rate)
 *     laborCents = hours * wagePerHourCents
 *     consumablesCents = sqft * consumablesPerSqftCents
 *   subtotalCents = sum(labor) + sum(consumables)
 *   overheadCents = subtotalCents * overheadPct / 100  (integer math, rounded)
 *   profitCents   = (subtotalCents + overheadCents) * profitPct / 100  (integer math, rounded)
 *   perVisitCents = subtotalCents + overheadCents + profitCents
 *   monthlyCents  = perVisitCents * visitsPerMonth
 *
 * The hourly "rate" on a line item is the profile's wagePerHourCents. We store
 * hours * 100 as integer to keep cents-money math clean.
 */

export interface PriceProfileInput {
  /** Cents per labor-hour. e.g. 2250 = $22.50/hr. */
  wagePerHourCents: number;
  /** Overhead % applied to subtotal (labor + consumables). 0–100. */
  overheadPct: number;
  /** Profit % applied to (subtotal + overhead). 0–100. */
  profitPct: number;
  /** Square feet per hour by task. e.g. { office: 2500, restroom: 800 } */
  productivity: Record<string, number>;
  /** Cents per square foot of consumables (toilet paper, soap, etc). */
  consumablesPerSqftCents: number;
}

export interface AreaInput {
  name: string;
  /** Square feet of this area. Optional — if 0 or missing, hours = 0. */
  sqft?: number;
  /** Task to perform in this area. e.g. "office", "restroom", "lobby". */
  task?: string;
  /**
   * If true, this area is included in the bid even at 0 sqft. Default true.
   * (Useful for fixed-fee add-ons like "supply restock".)
   */
  includeEvenEmpty?: boolean;
}

export interface CalculateInput {
  profile: PriceProfileInput;
  areas: AreaInput[];
  /** Visits per month. 1 = one-time / per-visit quote. 22 = nightly M–F. 4 = weekly. */
  visitsPerMonth?: number;
  /**
   * Fallback task for areas without one. Defaults to "general".
   * If a task isn't in profile.productivity, this fallback is used.
   */
  defaultTask?: string;
  /**
   * Minimum hours per visit. If the calculated total hours is below this,
   * bump it up. Default 0 (no minimum). Useful for short-notice jobs.
   */
  minHoursPerVisit?: number;
}

export interface LineItem {
  description: string;
  task: string;
  sqft: number;
  /** Hours * 100. e.g. 1.5h = 150. */
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
  sortOrder: number;
}

export interface BidSubtotals {
  laborCents: number;
  consumablesCents: number;
  overheadCents: number;
  profitCents: number;
  perVisitCents: number;
  monthlyCents: number;
}

export interface PerAreaResult {
  areaName: string;
  task: string;
  sqft: number;
  hours: number;
  laborCents: number;
  consumablesCents: number;
  totalCents: number;
}

export interface CalculationResult {
  lineItems: LineItem[];
  subtotals: BidSubtotals;
  perArea: PerAreaResult[];
  warnings: string[];
  /** The hours multiplier used (visitsPerMonth * hours-per-visit if monthly). */
  visitsPerMonth: number;
  /** Total hours per visit (sum of all area hours). */
  totalHoursPerVisit: number;
}

/**
 * Round to nearest integer, banking-style (half-up). Inputs are assumed
 * non-negative integers (cents). Returns integer.
 */
function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5);
}

/**
 * Multiply then round-to-int. Used for percentage-based additions
 * (overhead, profit) where we want exact cent-accuracy.
 *
 * Why this instead of Math.round(): Math.round() in JS rounds half-to-even
 * (banker's rounding) for some implementations, which can produce surprising
 * off-by-one cent errors in pricing. roundHalfUp is what accounting systems
 * generally expect.
 */
function mulRound(aCents: number, pct: number): number {
  // aCents * pct / 100, rounded half-up
  return roundHalfUp((aCents * pct) / 100);
}

/**
 * The actual calculator. Pure function — no I/O.
 */
export function calculateBid(input: CalculateInput): CalculationResult {
  const profile = input.profile;
  const visitsPerMonth = input.visitsPerMonth ?? 1;
  const defaultTask = input.defaultTask ?? 'general';
  const minHoursPerVisit = input.minHoursPerVisit ?? 0;

  // Validate
  const warnings: string[] = [];
  if (!profile) {
    throw new Error('calculateBid: profile is required');
  }
  if (!Array.isArray(input.areas)) {
    throw new Error('calculateBid: areas must be an array');
  }
  if (visitsPerMonth < 1) {
    throw new Error('calculateBid: visitsPerMonth must be >= 1');
  }
  if (profile.overheadPct < 0 || profile.profitPct < 0) {
    throw new Error('calculateBid: overheadPct and profitPct must be >= 0');
  }
  if (profile.wagePerHourCents < 0) {
    throw new Error('calculateBid: wagePerHourCents must be >= 0');
  }

  // Determine fallback productivity rate.
  // If "general" isn't in the profile, we use 1500 sqft/hr as a reasonable
  // default (typical "general office cleaning" productivity).
  const fallbackProductivity = profile.productivity[defaultTask] ?? 1500;

  // Per-area pass
  const perArea: PerAreaResult[] = [];
  let totalLaborCents = 0;
  let totalConsumablesCents = 0;
  let totalHours = 0;

  for (const area of input.areas) {
    const sqft = Math.max(0, Math.floor(area.sqft ?? 0));

    // Skip zero-sqft areas unless explicitly included (e.g. supply add-ons).
    if (sqft === 0 && !area.includeEvenEmpty) {
      continue;
    }

    let task = area.task?.trim() || defaultTask;
    let productivity = profile.productivity[task];

    if (productivity == null || productivity <= 0) {
      // Fall back to default task rate
      productivity = fallbackProductivity;
      warnings.push(
        `Task "${task}" not in profile for area "${area.name}" — using default rate (${fallbackProductivity} sqft/hr)`
      );
      task = `${area.task ?? defaultTask} (defaulted)`;
    }

    // hours = sqft / productivity. Store as integer * 100.
    const hoursExact = sqft / productivity;
    const hoursX100 = roundHalfUp(hoursExact * 100);
    const hours = hoursX100 / 100;

    const laborCents = roundHalfUp(hours * profile.wagePerHourCents);
    const consumablesCents = roundHalfUp(sqft * profile.consumablesPerSqftCents);
    const totalCents = laborCents + consumablesCents;

    perArea.push({
      areaName: area.name,
      task,
      sqft,
      hours,
      laborCents,
      consumablesCents,
      totalCents,
    });

    totalLaborCents += laborCents;
    totalConsumablesCents += consumablesCents;
    totalHours += hours;
  }

  // Apply min hours per visit (bump labor up if needed, don't touch consumables).
  let adjustedLaborCents = totalLaborCents;
  if (totalHours < minHoursPerVisit && minHoursPerVisit > 0) {
    adjustedLaborCents = roundHalfUp(minHoursPerVisit * profile.wagePerHourCents);
    const bumpCents = adjustedLaborCents - totalLaborCents;
    warnings.push(
      `Calculated hours (${totalHours.toFixed(2)}) below min (${minHoursPerVisit}); bumping labor by ${bumpCents} cents.`
    );
    totalHours = minHoursPerVisit;
  }

  // Subtotals
  const subtotalLabor = adjustedLaborCents;
  const subtotalConsumables = totalConsumablesCents;
  const subtotalCents = subtotalLabor + subtotalConsumables;
  const overheadCents = mulRound(subtotalCents, profile.overheadPct);
  const profitCents = mulRound(subtotalCents + overheadCents, profile.profitPct);
  const perVisitCents = subtotalCents + overheadCents + profitCents;
  const monthlyCents = perVisitCents * visitsPerMonth;

  // Build line items — one per area (preserves the area breakdown in the bid).
  const lineItems: LineItem[] = perArea.map((a, idx) => {
    const hoursX100 = roundHalfUp(a.hours * 100);
    // The line item total = labor + consumables for this area.
    // Overhead + profit are kept on the bid header in v1 (not per-line).
    return {
      description: `${a.areaName} — ${a.task}`,
      task: a.task,
      sqft: a.sqft,
      hoursX100,
      rateCentsPerHour: profile.wagePerHourCents,
      totalCents: a.totalCents,
      sortOrder: idx,
    };
  });

  return {
    lineItems,
    subtotals: {
      laborCents: subtotalLabor,
      consumablesCents: subtotalConsumables,
      overheadCents,
      profitCents,
      perVisitCents,
      monthlyCents,
    },
    perArea,
    warnings,
    visitsPerMonth,
    totalHoursPerVisit: totalHours,
  };
}

/**
 * Format cents as a human-readable dollar string. e.g. 12345 → "$123.45".
 * US locale for now; v2 can be locale-aware.
 */
export function formatCents(cents: number, _currency = 'USD'): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const remainder = abs - dollars * 100;
  return `${sign}$${dollars.toLocaleString('en-US')}.${remainder.toString().padStart(2, '0')}`;
}

/**
 * Format hoursX100 as a human-readable hours string. e.g. 240 → "2.4h".
 */
export function formatHoursX100(hoursX100: number): string {
  return `${(hoursX100 / 100).toFixed(2)}h`;
}
