/**
 * HubSpot CRM wrapper (Layer 1 — operational, TidySuite's sales pipeline).
 *
 * Per docs/DESIGN.md §8.1, the TidySuite team uses HubSpot to manage
 * Tidy's own sales pipeline. On every Tidy signup, we create a HubSpot
 * Contact + Deal in the "Trial" stage. Usage milestones bump the Deal
 * stage. The TidySuite team sees the whole trial pipeline in HubSpot.
 *
 * Auth: the legacy `hapikey` query param works (we have a Personal
 * Access Key in `hubspot-and-apollo-key.txt`). When TidySuite regenerates
 * as a Private App Token, switch the wrapper to `Authorization: Bearer`
 * — no other code change.
 *
 * Free-tier awareness: HubSpot free CRM is up to 1M contacts and 5
 * users. We have ~7 free-tier Tidy users in beta. TidySuite's own team
 * is 1 user. Plenty of headroom.
 */
import type { Env } from './env';

const HUBSPOT_API_BASE = 'https://api.hubapi.com';

export type HubspotEnv = Pick<Env, 'HUBSPOT_API_KEY' | 'HUBSPOT_PORTAL_ID'>;

/**
 * Fetch helper. Throws on non-2xx with a useful error message.
 * Returns the parsed JSON body, or null for 204 No Content responses.
 */
async function hsFetch<T = unknown>(
  env: HubspotEnv,
  path: string,
  init: RequestInit = {}
): Promise<T | null> {
  const apiKey = env.HUBSPOT_API_KEY;
  if (!apiKey) {
    throw new Error('hubspot: HUBSPOT_API_KEY not configured');
  }
  const sep = path.includes('?') ? '&' : '?';
  const url = `${HUBSPOT_API_BASE}${path}${sep}hapikey=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`hubspot: ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  // 204 No Content (e.g. PATCH/DELETE) has no body.
  const text = await res.text();
  return text ? (JSON.parse(text) as T) : null;
}

export type ContactCreateInput = {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  /** Tidy orgId, stored on the contact as a custom property. */
  tidyOrgId?: string;
};

export type Contact = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
};

/** Create a HubSpot Contact. Returns the new contact (with id). */
export async function createContact(
  env: HubspotEnv,
  input: ContactCreateInput
): Promise<Contact> {
  const properties: Record<string, string> = {
    email: input.email,
  };
  if (input.firstName) properties.firstname = input.firstName;
  if (input.lastName) properties.lastname = input.lastName;
  if (input.company) properties.company = input.company;
  if (input.tidyOrgId) properties.tidy_org_id = input.tidyOrgId;

  const res = await hsFetch<{ id: string; properties: Record<string, string> }>(
    env,
    '/crm/v3/objects/contacts',
    {
      method: 'POST',
      body: JSON.stringify({ properties }),
    }
  );
  if (!res) throw new Error('hubspot: empty response creating contact');
  return {
    id: res.id,
    email: res.properties.email ?? input.email,
    firstName: res.properties.firstname ?? input.firstName ?? null,
    lastName: res.properties.lastname ?? input.lastName ?? null,
  };
}

export type DealStage =
  | 'appointmentscheduled' // HubSpot default — repurposed as "Trial"
  | 'qualifiedtobuy' // "Engaged" (health ≥ 30)
  | 'presentationscheduled' // "Active" (health ≥ 50)
  | 'decisionmakerboughtin' // "Convert-Ready" (health ≥ 70)
  | 'contractsent' // "Closed-Won — Pending Payment"
  | 'closedwon' // "Closed-Won"
  | 'closedlost'; // "At Risk" / "Expired"

export type DealCreateInput = {
  /** HubSpot Contact id to associate this deal with. */
  contactId: string;
  /** Deal name shown in HubSpot. e.g. "Tidy trial — Acme Cleaning Co". */
  name: string;
  /** Trial ends at this ms-since-epoch; stored as the close date. */
  trialEndsAtMs: number;
  /** Tidy orgId, stored as a custom property. */
  tidyOrgId: string;
  /** Initial deal stage. Defaults to "Trial" (appointmentscheduled). */
  stage?: DealStage;
  /** Tidy health score, 0–100. Stored as a custom property. */
  healthScore?: number;
};

export type Deal = {
  id: string;
  name: string;
  stage: DealStage;
};

/** Create a HubSpot Deal in the "Trial" pipeline stage. */
export async function createDeal(env: HubspotEnv, input: DealCreateInput): Promise<Deal> {
  const properties: Record<string, string> = {
    dealname: input.name,
    // The Tidy default pipeline. Created on first deal; subsequent
    // deals auto-use it.
    pipeline: 'default',
    dealstage: input.stage ?? 'appointmentscheduled',
    closedate: String(input.trialEndsAtMs),
    tidy_org_id: input.tidyOrgId,
  };
  if (typeof input.healthScore === 'number') {
    properties.tidy_health_score = String(input.healthScore);
  }

  const deal = await hsFetch<{ id: string; properties: Record<string, string> }>(
    env,
    '/crm/v3/objects/deals',
    {
      method: 'POST',
      body: JSON.stringify({ properties }),
    }
  );
  if (!deal) throw new Error('hubspot: empty response creating deal');

  // Associate the deal with the contact via the standard association
  // endpoint. HubSpot's default Deal↔Contact association is type 3.
  await hsFetch(env, `/crm/v3/objects/deals/${deal.id}/associations/contacts/${input.contactId}/3`, {
    method: 'PUT',
  });

  return {
    id: deal.id,
    name: deal.properties.dealname ?? input.name,
    stage: (deal.properties.dealstage as DealStage) ?? input.stage ?? 'appointmentscheduled',
  };
}

/** Update an existing deal's stage. */
export async function updateDealStage(
  env: HubspotEnv,
  dealId: string,
  stage: DealStage
): Promise<void> {
  await hsFetch(env, `/crm/v3/objects/deals/${dealId}`, {
    method: 'PATCH',
    body: JSON.stringify({ properties: { dealstage: stage } }),
  });
}

/** Update an existing deal's health-score custom property. */
export async function updateDealHealthScore(
  env: HubspotEnv,
  dealId: string,
  healthScore: number
): Promise<void> {
  await hsFetch(env, `/crm/v3/objects/deals/${dealId}`, {
    method: 'PATCH',
    body: JSON.stringify({ properties: { tidy_health_score: String(healthScore) } }),
  });
}

/** Add a note (engagement) to a contact. Used for concierge tickets. */
export async function addContactNote(
  env: HubspotEnv,
  contactId: string,
  note: { subject: string; body: string }
): Promise<void> {
  await hsFetch(env, '/crm/v3/objects/notes', {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        hs_note_body: `**${note.subject}**\n\n${note.body}`,
        hs_timestamp: String(Date.now()),
      },
      associations: [
        {
          to: { id: contactId },
          types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }],
        },
      ],
    }),
  });
}

/** Health score → HubSpot deal stage. Pure function for testability. */
export function healthScoreToStage(
  score: number,
  isConverted: boolean
): DealStage {
  if (isConverted) return 'closedwon';
  if (score >= 70) return 'decisionmakerboughtin';
  if (score >= 50) return 'presentationscheduled';
  if (score >= 30) return 'qualifiedtobuy';
  return 'appointmentscheduled';
}

/**
 * Best-effort HubSpot sync. Logs and swallows errors so the user's
 * request is never blocked by a HubSpot outage. The instrumentation
 * events are the source of truth; HubSpot is the read-only sidecar.
 */
export async function syncTrialStage(
  env: Env,
  orgId: string,
  hubspotContactId: string | null | undefined,
  hubspotDealId: string | null | undefined,
  healthScore: number,
  isConverted: boolean
): Promise<void> {
  if (!env.HUBSPOT_API_KEY) return; // not configured
  if (!hubspotDealId) return; // no deal yet (signup hook should create it)
  try {
    const stage = healthScoreToStage(healthScore, isConverted);
    await updateDealStage(env, hubspotDealId, stage);
    await updateDealHealthScore(env, hubspotDealId, healthScore);
  } catch (err) {
    console.error('hubspot: failed to sync trial stage', { orgId, err });
  }
}
