/** Drive the CLI through the generated client with a scripted Runtime. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { EXIT } from '@/cli/errors';
import { run } from '@/cli/run';
import { CONTRACT_VERSION, type PblStudy } from '@/runtime/contract/generated/sdk';
import { closeLoopbackServers, startLoopback } from '../helpers/loopback-servers';

const id = randomUUID();
const environment = randomUUID();
const key = randomUUID();
const hash = 'a'.repeat(64);
const root = '/v1/pbl-studies';
const study = `${root}/${id}`;
const revision = ['--revision', '7'];
const work = [...revision, '--environment', environment, '--epoch', '3'];
const snapshot: PblStudy = {
  seq: 7,
  view: {
    id,
    revision: 7,
    title: 'Greeting',
    actions: ['decide'],
    busy: false,
    reportAvailable: false,
    state: {
      status: 'learning',
      collected: {
        intro: { tests: { id: key, status: 'failed', publicFeedback: 'Missing a name' } },
      },
      position: { milestoneIndex: 0, stageIndex: 1, milestoneId: 'intro' },
    },
    stage: { kind: 'decide' },
    role: 'planner',
    files: ['main.py'],
    environmentId: environment,
    environment: { state: 'running', ready: true },
    evaluation: null,
    messages: [{ role: 'planner', text: 'Choose\u001b[31m an option.' }],
    decisions: [{ id: 'language', prompt: 'Language?', options: [{ id: 'py', label: 'Python' }] }],
    questions: [],
    conversationHistory: [{ sessionId: 'role', through: 12, role: 'planner' }],
  },
};

let file: string;
beforeEach(() => {
  file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'openmaic-cli-studies-')),
    'connection.json',
  );
});
afterEach(async () => {
  await closeLoopbackServers();
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

interface Request {
  path: string;
  method?: string;
  key?: string | string[];
  body?: unknown;
}

async function runtime(
  answer?: (res: ServerResponse, request: Request, count: number) => void,
  features = ['pbl-studies'],
) {
  const seen: Request[] = [];
  const { origin } = await startLoopback((req, res, bytes) => {
    if (req.url === '/v1/capabilities')
      return res.end(JSON.stringify({ contractVersion: CONTRACT_VERSION, features }));
    const request = {
      path: req.url!,
      method: req.method,
      key: req.headers['idempotency-key'],
      body: bytes.length ? (JSON.parse(bytes.toString()) as unknown) : undefined,
    };
    seen.push(request);
    if (answer) return answer(res, request, seen.length);
    res.writeHead(202, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        seq: 8,
        resource: { type: 'pbl_study', id },
        idempotencyKey: request.key,
        duplicate: false,
      }),
    );
  });
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      url: origin,
      token: 'local',
      pid: 1,
      contractVersion: CONTRACT_VERSION,
    }),
    { mode: 0o600 },
  );
  return seen;
}

async function studies(argv: string[], interruptOn?: string) {
  const interrupt = new AbortController();
  let stdout = '',
    stderr = '';
  const code = await run(['studies', ...argv], {
    stdout: {
      write(text) {
        stdout += text;
        if (interruptOn && stdout.includes(interruptOn)) interrupt.abort();
      },
    },
    stderr: {
      write(text) {
        stderr += text;
      },
    },
    env: { OPENMAIC_RUNTIME_CONNECTION_FILE: file },
    signal: interrupt.signal,
    timings: { requestTimeoutMs: 2000, firstDelayMs: 5, maxDelayMs: 20, giveUpAfterMs: 600 },
  });
  return { code, stdout, stderr };
}

it('reads a study without advancing it, and shows the choices and history cursor', async () => {
  const seen = await runtime((res) => res.end(JSON.stringify(snapshot)));
  const { code, stdout } = await studies(['show', id]);
  expect(code).toBe(EXIT.ok);
  expect(stdout).toContain('revision 7');
  expect(stdout).toContain('py  Python');
  expect(stdout).toContain('role --through 12');
  expect(stdout).toContain('Missing a name');
  expect(stdout).not.toContain('\u001b');
  expect(JSON.parse((await studies(['show', id, '--json'])).stdout)).toEqual(snapshot);
  expect(seen.map((r) => r.method)).toEqual(['GET', 'GET']);
});

it('sends only the chosen learning action with the supplied preconditions', async () => {
  const seen = await runtime();
  const commands: [string[], string, object][] = [
    [
      ['sample', '--project', 'sample', '--version', '1'],
      '/samples',
      { id: `pbl-${key}`, project: { id: 'sample', version: '1' } },
    ],
    [['open', 'course', 'scene'], '', { courseId: 'course', sceneId: 'scene' }],
    [['prepare', id, ...revision], `/${id}/prepare`, { revision: 7 }],
    [['begin', id, ...revision, '--resume'], `/${id}/begin`, { revision: 7, resumeOpening: true }],
    [
      ['chat', id, 'Help', ...revision, '--session', 'teacher', '--input', '25'],
      `/${id}/chat`,
      { revision: 7, text: 'Help', expectedTurn: { sessionId: 'teacher', inputSeq: 25 } },
    ],
    [
      ['decide', id, 'language', 'py', ...revision, '--rationale', 'Concise'],
      `/${id}/decide`,
      { revision: 7, decisionId: 'language', chosen: 'py', rationale: 'Concise' },
    ],
    [
      ['save', id, 'main.py', 'print(1)\n', ...revision, '--hash', hash],
      `/${id}/save`,
      { revision: 7, path: 'main.py', text: 'print(1)\n', expectedHash: hash },
    ],
    [['quiz', id, '2,0,1', ...revision], `/${id}/quiz`, { revision: 7, answers: [2, 0, 1] }],
    [['next', id, ...revision, '--hash', hash], `/${id}/next`, { revision: 7, expectedHash: hash }],
    [['analyze', id], `/${id}/report`, {}],
  ];
  for (const [args, suffix, body] of commands) {
    const requestKey = args[0] === 'sample' ? key : randomUUID();
    expect((await studies([...args, '--key', requestKey])).code).toBe(EXIT.ok);
    expect(seen.at(-1)).toEqual({ method: 'POST', path: root + suffix, key: requestKey, body });
  }
  expect(seen).toHaveLength(commands.length);
});

it('keeps the original key and revision when a test response is lost', async () => {
  const seen = await runtime((res, request, count) => {
    if (count === 1) return res.destroy();
    res.end(
      JSON.stringify({
        seq: 8,
        resource: { type: 'pbl_study', id },
        idempotencyKey: request.key,
        duplicate: true,
      }),
    );
  });
  const result = await studies(['evaluate', id, ...revision, '--key', key, '--json']);
  expect(result.code).toBe(EXIT.ok);
  expect(JSON.parse(result.stdout)).toMatchObject({ idempotencyKey: key, duplicate: true });
  expect(seen).toEqual(
    Array(2).fill({ path: study + '/evaluate', method: 'POST', key, body: { revision: 7 } }),
  );
});

it('displays a replacement at the same revision after reconnecting and never sends cancel', async () => {
  const seen = await runtime((res, _, count) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = {
      ...snapshot,
      type: 'snapshot',
      view: { ...snapshot.view, title: count === 1 ? 'First' : 'Updated' },
    };
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
    if (count === 1) res.end();
  });
  const result = await studies(['follow', id, '--after', '6', '--json'], 'Updated');
  expect(result.code).toBe(EXIT.interrupted);
  expect(result.stdout).toContain('First');
  expect(seen.map((r) => r.method + ' ' + r.path)).toEqual([
    `GET ${study}/events?afterSeq=6`,
    `GET ${study}/events?afterSeq=7`,
  ]);
});

it('uses the supplied workspace epoch, file hash and application source sequence', async () => {
  const seen = await runtime();
  await studies(['rename', id, 'old', 'new', ...work, '--hash', hash]);
  await studies(['app-renew', id, key, ...work, '--source', '9007199254740993']);
  const target = { revision: 7, environmentId: environment, epoch: 3 };
  expect(seen).toMatchObject([
    {
      path: study + '/workspace/rename',
      body: { ...target, path: 'old', destination: 'new', expectedHash: hash },
    },
    {
      path: study + '/application/renew',
      body: { ...target, runId: key, sourceSequence: '9007199254740993' },
    },
  ]);
});

it('decodes split terminal bytes and never reconnects or repeats terminal input', async () => {
  const seen = await runtime((res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const bytes = Buffer.from('✓\u001b[32m');
    for (const part of [bytes.subarray(0, 1), bytes.subarray(1)])
      res.write(`data: ${JSON.stringify({ type: 'output', base64: part.toString('base64') })}\n\n`);
    res.end('data: {"type":"disconnected"}\n\n');
  });
  const result = await studies(['output', id, key, '--environment', environment]);
  expect(result.code).toBe(EXIT.unfinished);
  expect(result.stdout).toContain('✓');
  expect(result.stdout).not.toContain('\u001b');
  expect(seen).toHaveLength(1);
});

it('rejects unavailable features, missing guards and unsupported actions before sending', async () => {
  const seen = await runtime(undefined, ['courses']);
  expect((await studies(['show', id])).code).toBe(EXIT.connection);
  for (const args of [
    ['evaluate', id],
    ['save', id, 'file', 'text', ...revision],
    ['reset', id],
    ['delete', id, 'file', ...work, '--hash', hash],
    ['next', id, ...revision, '--key', 'bad'],
    ['quiz', id, '0,,1', ...revision],
    ['collect', id],
    ['action', id, '{}'],
  ])
    expect((await studies(args)).code).toBe(EXIT.usage);
  expect(seen).toEqual([]);
});
