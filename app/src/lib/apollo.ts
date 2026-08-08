/**
 * Apollo.io API wrapper.
 *
 * Per docs/DESIGN.md §9, Apollo finds leads, HubSpot tracks them, Tidy
 * converts them. This module provides the search + enrich primitives
 * used by the lead-list builder CLI (scripts/build-lead-list.ts).
 *
 * Auth: `APOLLO_API_KEY` (wrangler secret) sent in the `X-Api-Key`
 * header — NOT URL params (deprecation notice received 2026-08-07).
 *
 * Free-tier awareness: 10K credits/month, 50 credits per search. One
 * lead-list build = 1 search. That's 200 builds per month, well above
 * what the TidySuite team needs in beta.
 */
import type { Env } from './env';

const APOLLO_API_BASE = 'https://api.apollo.io';

export type ApolloEnv = Pick<Env, 'APOLLO_API_KEY'>;

export type PersonLocation = {
  city?: string;
  state?: string;
  country?: string;
};

export type SearchPeopleInput = {
  /** Job titles to match. e.g. ["Owner", "President", "CEO"]. */
  personTitles: string[];
  /** Locations to scope to. */
  personLocations?: PersonLocation[];
  /** Industries (free-text tag names). e.g. ["janitorial", "commercial cleaning"]. */
  industries?: string[];
  /** Employee count range. */
  employeeMin?: number;
  employeeMax?: number;
  /** Max results per page. Default 100, max 100. */
  perPage?: number;
  /** Page number (1-indexed). */
  page?: number;
};

export type ApolloPerson = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  title: string | null;
  email: string | null;
  // Apollo returns "Seniority" levels like "owner", "c_suite", etc.
  seniority: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  organizationId: string | null;
  organizationName: string | null;
  organizationIndustry: string | null;
  organizationEmployeeCount: number | null;
  organizationRevenue: string | null;
};

export type SearchPeopleResult = {
  people: ApolloPerson[];
  total: number;
  page: number;
  perPage: number;
};

/**
 * Search Apollo for people matching the given filters. Paginates
 * automatically up to `maxPages` (default 5, so 500 results max).
 */
export async function searchPeople(
  env: ApolloEnv,
  input: SearchPeopleInput,
  maxPages: number = 5
): Promise<ApolloPerson[]> {
  const apiKey = env.APOLLO_API_KEY;
  if (!apiKey) throw new Error('apollo: APOLLO_API_KEY not configured');

  const all: ApolloPerson[] = [];
  const perPage = input.perPage ?? 100;
  for (let page = 1; page <= maxPages; page++) {
    const body: Record<string, unknown> = {
      person_titles: input.personTitles,
      per_page: perPage,
      page,
    };
    if (input.personLocations && input.personLocations.length > 0) {
      body.person_locations = input.personLocations;
    }
    if (input.industries && input.industries.length > 0) {
      body.q_organization_keyword_tags = input.industries;
    }
    if (input.employeeMin !== undefined) {
      body.organization_num_employees_ranges = [`${input.employeeMin},${input.employeeMax ?? 1000}`];
    } else if (input.employeeMax !== undefined) {
      body.organization_num_employees_ranges = [`1,${input.employeeMax}`];
    }

    const res = await fetch(`${APOLLO_API_BASE}/v1/mixed_people/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // CRITICAL: Apollo deprecates URL-param auth. Use the header.
        'X-Api-Key': apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`apollo: ${res.status} ${res.statusText} — ${errText.slice(0, 500)}`);
    }
    const data = (await res.json()) as {
      people?: ApolloPerson[];
      pagination?: { total_entries: number; page: number; per_page: number };
    };

    const people = data.people ?? [];
    all.push(...people);
    // Stop if we got fewer than a full page.
    if (people.length < perPage) break;
  }
  return all;
}

/**
 * Enrich a person by email. Returns null if Apollo can't find them
 * (free tier has limited enrichment coverage).
 */
export async function enrichPerson(
  env: ApolloEnv,
  email: string
): Promise<ApolloPerson | null> {
  const apiKey = env.APOLLO_API_KEY;
  if (!apiKey) throw new Error('apollo: APOLLO_API_KEY not configured');

  const res = await fetch(`${APOLLO_API_BASE}/v1/people/match`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey,
    },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    if (res.status === 404) return null;
    const errText = await res.text().catch(() => '');
    throw new Error(`apollo: ${res.status} ${res.statusText} — ${errText.slice(0, 500)}`);
  }
  const data = (await res.json()) as { person: ApolloPerson | null };
  return data.person;
}

/** Apollo's role classification for a person. Used for ICP scoring. */
export type PersonBucket = 'owner' | 'c_suite' | 'vp' | 'director' | 'manager' | 'non_manager' | 'unknown';

export function bucketFromSeniority(seniority: string | null | undefined): PersonBucket {
  if (!seniority) return 'unknown';
  const s = seniority.toLowerCase();
  if (s === 'owner') return 'owner';
  if (s === 'c_suite' || s === 'c-suite') return 'c_suite';
  if (s === 'vp') return 'vp';
  if (s === 'director') return 'director';
  if (s === 'manager') return 'manager';
  if (s === 'non_manager' || s === 'non-manager' || s === 'individual_contributor') return 'non_manager';
  return 'unknown';
}
