/**
 * Tests for the LLM wrapper (app/src/lib/llm.ts).
 *
 * The wrapper is pure logic that delegates the actual network call
 * via an injected `fetch` (per the dependency-injection pattern in
 * `app/src/lib/stripe.ts` and `app/src/lib/hubspot.ts`). These tests
 * stub the fetch with a controlled Response so we can exercise
 * every code path without hitting the live mmx API.
 */
import { describe, it, expect } from 'vitest';
import { draftBidAreas, LlmError } from '../llm';

const PROFILE = {
  name: 'Daytime commercial',
  productivity: { lobby: 2000, office: 1500, restroom: 800, kitchen: 500, general: 1200 },
  defaultTask: 'general',
};

function okFetch(text: string, inputTokens = 200, outputTokens = 200): typeof fetch {
  return (async () => new Response(JSON.stringify({
    choices: [
      {
        finish_reason: 'stop',
        index: 0,
        message: { role: 'assistant', content: text, reasoning_content: 'reasoning...' },
      },
    ],
    usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens },
    base_resp: { status_code: 0, status_msg: '' },
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
}

function errFetch(status: number, body: string): typeof fetch {
  return (async () => new Response(body, { status })) as unknown as typeof fetch;
}

function baseRespErrorFetch(code: number, msg: string): typeof fetch {
  return (async () => new Response(JSON.stringify({
    choices: [],
    usage: { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100 },
    base_resp: { status_code: code, status_msg: msg },
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
}

describe('draftBidAreas', () => {
  it('returns parsed areas on a successful first attempt', async () => {
    const f = okFetch('{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"},{"name":"Open office","sqft":12500,"task":"office"}]}');
    const result = await draftBidAreas(
      { description: 'Tower B is a 25k sqft office, 5 floors, nightly M-F.', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.attempts).toBe(1);
    expect(result.areas).toEqual([
      { name: 'Lobby', sqft: 3000, task: 'lobby' },
      { name: 'Open office', sqft: 12500, task: 'office' },
    ]);
    expect(result.usage.inputTokens).toBe(200);
    expect(result.model).toBe('MiniMax-M2.7');
  });

  it('retries on parse failure and succeeds on second attempt', async () => {
    let call = 0;
    const f: typeof fetch = (async () => {
      call++;
      if (call === 1) {
        // First call: invalid JSON
        return new Response(JSON.stringify({
          choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: 'I cannot comply with that request.' } }],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          base_resp: { status_code: 0, status_msg: '' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      // Second call: valid JSON
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: '{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"}]}' } }],
        usage: { prompt_tokens: 150, completion_tokens: 80, total_tokens: 230 },
        base_resp: { status_code: 0, status_msg: '' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const result = await draftBidAreas(
      { description: 'Tower B is an office.', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.attempts).toBe(2);
    expect(result.areas).toEqual([{ name: 'Lobby', sqft: 3000, task: 'lobby' }]);
    // Usage is summed across the two attempts.
    expect(result.usage.inputTokens).toBe(100 + 150);
    expect(result.usage.outputTokens).toBe(50 + 80);
  });

  it('throws LlmError("parse_failed") when both attempts fail', async () => {
    const f = okFetch('Sorry, I cannot help with that.');
    await expect(draftBidAreas(
      { description: 'tower b', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toThrowError(LlmError);
    await expect(draftBidAreas(
      { description: 'tower b', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toMatchObject({ code: 'parse_failed' });
  });

  it('strips markdown code fences from the response', async () => {
    const f = okFetch('```json\n{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"}]}\n```');
    const result = await draftBidAreas(
      { description: 'office tower', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.areas).toEqual([{ name: 'Lobby', sqft: 3000, task: 'lobby' }]);
  });

  it('deduplicates duplicate area names by appending a number', async () => {
    const f = okFetch('{"areas":[{"name":"Office","sqft":5000,"task":"office"},{"name":"Office","sqft":6000,"task":"office"}]}');
    const result = await draftBidAreas(
      { description: 'two offices', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.areas).toEqual([
      { name: 'Office', sqft: 5000, task: 'office' },
      { name: 'Office (2)', sqft: 6000, task: 'office' },
    ]);
  });

  it('falls back to the default task when the LLM returns an empty task', async () => {
    const f = okFetch('{"areas":[{"name":"Closet","sqft":50,"task":""}]}');
    const result = await draftBidAreas(
      { description: 'small closet', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.areas).toEqual([{ name: 'Closet', sqft: 50, task: 'general' }]);
  });

  it('rejects non-positive sqft', async () => {
    const f = okFetch('{"areas":[{"name":"Lobby","sqft":0,"task":"lobby"}]}');
    await expect(draftBidAreas(
      { description: 'tiny', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toThrowError(LlmError);
  });

  it('rejects empty areas array', async () => {
    const f = okFetch('{"areas":[]}');
    await expect(draftBidAreas(
      { description: 'tiny', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toThrowError(LlmError);
  });

  it('rejects an array of more than 50 areas', async () => {
    const many = Array.from({ length: 51 }, (_, i) => `{"name":"A${i}","sqft":100,"task":"lobby"}`).join(',');
    const f = okFetch('{"areas":[' + many + ']}');
    await expect(draftBidAreas(
      { description: 'many rooms', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toThrowError(LlmError);
  });

  it('throws LlmError("empty_description") on empty input', async () => {
    await expect(draftBidAreas(
      { description: '', profile: PROFILE },
      { apiKey: 'test-key', fetch: okFetch('') },
    )).rejects.toMatchObject({ code: 'empty_description' });
    await expect(draftBidAreas(
      { description: '   ', profile: PROFILE },
      { apiKey: 'test-key', fetch: okFetch('') },
    )).rejects.toMatchObject({ code: 'empty_description' });
  });

  it('throws LlmError("description_too_long") on >4000 char input', async () => {
    await expect(draftBidAreas(
      { description: 'x'.repeat(4001), profile: PROFILE },
      { apiKey: 'test-key', fetch: okFetch('') },
    )).rejects.toMatchObject({ code: 'description_too_long' });
  });

  it('throws LlmError("missing_api_key") when key is empty', async () => {
    await expect(draftBidAreas(
      { description: 'office', profile: PROFILE },
      { apiKey: '', fetch: okFetch('') },
    )).rejects.toMatchObject({ code: 'missing_api_key' });
  });

  it('throws LlmError("api_error") on non-2xx response', async () => {
    const f = errFetch(401, 'unauthorized');
    await expect(draftBidAreas(
      { description: 'office', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toMatchObject({ code: 'api_error' });
  });

  it('throws LlmError("api_error") on mmx base_resp error code', async () => {
    const f = baseRespErrorFetch(1004, 'login fail');
    await expect(draftBidAreas(
      { description: 'office', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    )).rejects.toMatchObject({ code: 'api_error' });
  });

  it('includes building context in the prompt when provided', async () => {
    let capturedBody: any = null;
    const f: typeof fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: '{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"}]}' } }],
        usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
        base_resp: { status_code: 0, status_msg: '' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    await draftBidAreas(
      {
        description: '25k sqft office, 5 floors, nightly',
        profile: PROFILE,
        building: { name: 'Tower B', sqft: 25000 },
      },
      { apiKey: 'test-key', fetch: f },
    );
    // The system + user prompts end up in the messages array.
    const allText = JSON.stringify(capturedBody.messages);
    expect(allText).toContain('Tower B');
    expect(allText).toContain('25,000');
    expect(allText).toContain('25k sqft office');
  });

  it('passes a custom model through to the API', async () => {
    let capturedBody: any = null;
    const f: typeof fetch = (async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: '{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"}]}' } }],
        usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
        base_resp: { status_code: 0, status_msg: '' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    await draftBidAreas(
      { description: 'office', profile: PROFILE },
      { apiKey: 'test-key', fetch: f, model: 'MiniMax-M2.7-highspeed' },
    );
    expect(capturedBody.model).toBe('MiniMax-M2.7-highspeed');
  });

  it('skips thinking content blocks and concatenates only text blocks', async () => {
    const f: typeof fetch = (async () => new Response(JSON.stringify({
      // The OpenAI-compatible API puts the response in
      // choices[0].message.content, with reasoning_content alongside.
      // We assert that we ignore reasoning_content and read content.
      choices: [{
        finish_reason: 'stop',
        index: 0,
        message: {
          role: 'assistant',
          content: '{"areas":[{"name":"Lobby","sqft":3000,"task":"lobby"}]}',
          reasoning_content: 'lots of reasoning here that should be ignored',
        },
      }],
      usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
      base_resp: { status_code: 0, status_msg: '' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const result = await draftBidAreas(
      { description: 'office', profile: PROFILE },
      { apiKey: 'test-key', fetch: f },
    );
    expect(result.areas).toEqual([{ name: 'Lobby', sqft: 3000, task: 'lobby' }]);
  });
});
