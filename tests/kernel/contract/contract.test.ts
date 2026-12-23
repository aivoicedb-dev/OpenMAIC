import { Value } from 'typebox/value';
import { describe, expect, it, vi } from 'vitest';

import { buildOpenApi } from '@/runtime/contract/codegen';
import openapi from '@/runtime/contract/generated/openapi.json';
import { createRuntimeClient, RuntimeApiError } from '@/runtime/contract/generated/sdk';
import { operations, type OperationDefinition } from '@/runtime/contract/routes';
import {
  GenerationInput,
  GenerationSnapshot,
  StartGenerationBody,
} from '@/runtime/contract/schema/generations';
import { parseRunInput } from '@/lib/server/generation/run/input';
import type { GenerationRunSnapshot } from '@/lib/server/generation/run/types';

const entries = Object.entries(operations) as [string, OperationDefinition][];

describe('runtime contract', () => {
  it('separates classroom chat playback from control and event delivery', () => {
    const start = { courseId: 'course', question: 'Why?' };
    expect(Value.Check(operations.startClassroomChat.body, start)).toBe(true);
    for (const extra of [{ question: ' ' }, { history: [] }, { controllerId: 'client' }]) {
      expect(Value.Check(operations.startClassroomChat.body, { ...start, ...extra })).toBe(false);
    }
    const control = { turnSeq: 1, controlSeq: 2 };
    const position = { seq: 3, event: 0, offset: 1 };
    expect(Value.Check(operations.resumeClassroomChat.body, control)).toBe(true);
    expect(Value.Check(operations.resumeClassroomChat.body, { ...control, position })).toBe(false);
    expect(Value.Check(operations.stopClassroomChat.body, { ...control, position: null })).toBe(
      true,
    );
    const ask = { ...control, position, question: 'And then?' };
    expect(Value.Check(operations.askClassroomChat.body, ask)).toBe(true);
    expect(
      Value.Check(operations.askClassroomChat.body, {
        ...ask,
        position: { ...position, offset: -1 },
      }),
    ).toBe(false);
    const frame = {
      ...control,
      type: 'turn',
      id: 'chat',
      seq: 3,
      status: 'running',
      phase: 'live',
      position: null,
      fragments: [
        { seq: 3, event: 0, messageId: 'm', text: 'a' },
        { seq: 3, event: 2, messageId: 'm', text: 'b' },
      ],
    };
    expect(Value.Check(operations.streamClassroomChatEvents.response.frame, frame)).toBe(true);
    expect(
      Value.Check(operations.streamClassroomChatEvents.response.frame, {
        ...frame,
        executionId: 'private',
      }),
    ).toBe(false);
  });

  it('requires a question and the previous display cutoff when opening a turn', () => {
    const stream = operations.streamClassroomChatEvents.response.frame;
    const first = {
      type: 'turn_started',
      phase: 'backlog',
      id: 'chat',
      seq: 1,
      turnSeq: 1,
      controlSeq: 1,
      question: 'Why?',
      previousPosition: null,
    };
    const next = {
      ...first,
      phase: 'live',
      seq: 5,
      turnSeq: 5,
      controlSeq: 5,
      question: 'How?',
      previousPosition: { seq: 3, event: 2, offset: 1 },
    };
    expect(Value.Check(stream, first)).toBe(true);
    expect(Value.Check(stream, next)).toBe(true);
    for (const field of ['question', 'previousPosition', 'seq', 'controlSeq', 'turnSeq'] as const) {
      expect(
        Value.Check(stream, {
          ...next,
          [field]: field === 'question' || field === 'previousPosition' ? undefined : 0,
        }),
      ).toBe(false);
    }
    expect(
      Value.Check(stream, { ...next, previousPosition: { ...next.previousPosition, seq: 0 } }),
    ).toBe(false);
    expect(Value.Check(stream, { ...next, position: next.previousPosition })).toBe(false);
  });

  it('documents owner contention on all four classroom chat commands', () => {
    const commands = entries.filter(([, op]) => op.tag === 'classroom-chats' && op.command);
    expect(commands).toHaveLength(4);
    for (const [, op] of commands) expect(op.errors).toContain(503);
  });

  it('commits the OpenAPI document the schemas generate', () => {
    // The exact bytes (formatting included) are checked by `pnpm check:runtime-contract`.
    expect(openapi).toEqual(buildOpenApi());
  });

  it('declares exactly the path parameters each path names', () => {
    for (const [, operation] of entries) {
      const placeholders = [...operation.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      expect(Object.keys(operation.params?.properties ?? {})).toEqual(placeholders);
    }
  });

  it('gives every command an Idempotency-Key and the shared receipt', () => {
    const doc = buildOpenApi() as {
      paths: Record<string, Record<string, { parameters?: { name: string; in: string }[] }>>;
    };
    for (const [, operation] of entries) {
      const parameters = doc.paths[operation.path]![operation.method.toLowerCase()]!.parameters;
      const hasKey = !!parameters?.some((p) => p.in === 'header' && p.name === 'Idempotency-Key');
      expect(hasKey).toBe(operation.method === 'POST');
      expect(!!operation.command).toBe(operation.method === 'POST');
      if (operation.command) {
        expect(operation.response).toMatchObject({ kind: 'json', status: 202 });
      }
    }
  });

  it('resolves every reference in the OpenAPI document', () => {
    const schemas = (openapi as { components: { schemas: Record<string, unknown> } }).components
      .schemas;
    const refs = JSON.stringify(openapi).match(/#\/components\/schemas\/\w+/g) ?? [];
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(schemas).toHaveProperty(ref.split('/').pop()!);
  });

  it('accepts what the existing start route accepts, and stores it as GenerationInput', () => {
    const body = {
      requirement: 'Photosynthesis',
      materialIds: [],
      agents: { mode: 'preset', agentIds: ['default-1'] },
      outlineReview: 'countdown',
      voice: { providerId: 'openai', voiceId: 'alloy', speed: 1.2 },
    };
    expect(Value.Check(StartGenerationBody, body)).toBe(true);
    const parsed = parseRunInput(body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(Value.Check(GenerationInput, parsed.value)).toBe(true);
    expect(Value.Check(StartGenerationBody, { requirement: '' })).toBe(false);
  });

  it('expresses a stored run snapshot as it is', () => {
    const run: GenerationRunSnapshot = {
      id: 'run-AAAAAAAAAAAAAAAA',
      state: 'awaiting_outline_confirmation',
      step: null,
      seq: 7,
      input: {
        requirement: 'r',
        materialIds: [],
        interactive: false,
        taskEngine: false,
        agents: { mode: 'auto' },
        outlineReview: 'wait',
      },
      outline: {
        outlines: [
          {
            id: 'scene-1',
            type: 'slide',
            title: 'Intro',
            description: 'd',
            keyPoints: ['a'],
            order: 1,
            design: 'kept as it is',
          },
        ],
        languageDirective: 'English',
        taskEngineMode: false,
        revision: 1,
      },
      agents: null,
      stageId: null,
      progress: { scenesTotal: 1, scenesCompleted: 0 },
      error: null,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:01.000Z',
    };
    expect(Value.Check(GenerationSnapshot, { ...run, media: {} })).toBe(true);
  });
});

describe('runtime SDK client', () => {
  it('sends the token, the idempotency key and the body, and answers the receipt', async () => {
    const receipt = {
      idempotencyKey: 'k-1',
      duplicate: false,
      resource: { type: 'generation', id: 'run-AAAAAAAAAAAAAAAA' },
      seq: 3,
    };
    const fetch = vi.fn(async () => Response.json(receipt, { status: 202 }));
    const client = createRuntimeClient({
      baseUrl: 'http://127.0.0.1:9/prefix/',
      token: 't',
      fetch,
    });
    await expect(
      client.confirmGenerationOutline({
        id: 'run-AAAAAAAAAAAAAAAA',
        idempotencyKey: 'k-1',
        body: { outlineRevision: 2 },
      }),
    ).resolves.toEqual(receipt);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(
      'http://127.0.0.1:9/prefix/v1/generations/run-AAAAAAAAAAAAAAAA/confirm-outline',
    );
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      authorization: 'Bearer t',
      'idempotency-key': 'k-1',
      'content-type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({ outlineRevision: 2 });
  });

  it('puts the cursor in the query and answers the open stream', async () => {
    const stream = new Response('event: caught_up\ndata: {}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
    const fetch = vi.fn(async () => stream);
    const client = createRuntimeClient({ baseUrl: 'http://127.0.0.1:9', token: 't', fetch });
    await expect(client.streamNotifications({ afterSeq: 4 })).resolves.toBe(stream);
    const [url] = fetch.mock.calls[0] as unknown as [URL];
    expect(String(url)).toBe('http://127.0.0.1:9/v1/notifications?afterSeq=4');
  });

  it('sends the principal header with the service key', async () => {
    const fetch = vi.fn(async () => Response.json({}));
    const principal = {
      ownerId: 'user-1',
      kind: 'user' as const,
      roles: ['course:publish'],
      assurance: 'verified' as const,
    };
    const client = createRuntimeClient({
      baseUrl: 'http://127.0.0.1:9',
      token: 'service',
      principal,
      fetch,
    });
    await client.getCapabilities();
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    const header = (init.headers as Record<string, string>)['x-openmaic-principal']!;
    expect(JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))).toEqual(principal);
  });

  it('throws the error code and status of a refusal', async () => {
    const fetch = vi.fn(async () =>
      Response.json({ error: { code: 'UNAUTHENTICATED', message: 'No' } }, { status: 401 }),
    );
    const client = createRuntimeClient({ baseUrl: 'http://127.0.0.1:9', token: 'bad', fetch });
    const error = await client.getCapabilities().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RuntimeApiError);
    expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });
});
