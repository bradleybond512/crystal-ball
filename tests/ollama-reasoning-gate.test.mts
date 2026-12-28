import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  getProviderCredentials,
  ollamaAcceptsReasoningNone,
  ollamaVersionAcceptsReasoningNone,
  resetOllamaProbeCache,
} from '../server/crystalball/news/v1/_shared.ts';
import { summarizeArticle } from '../server/crystalball/news/v1/summarize-article.ts';

type VersionReply = { status: number; body?: unknown } | 'drop' | 'malformed' | 'stall';

async function fakeBackend(versionReplies: VersionReply[]) {
  const chatBodies: Record<string, unknown>[] = [];
  const probeAuth: (string | undefined)[] = [];
  const probeHeaderNames: string[][] = [];
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/api/version') {
        const reply = versionReplies[Math.min(probeAuth.length, versionReplies.length - 1)]!;
        probeAuth.push(req.headers.authorization);
        probeHeaderNames.push(Object.keys(req.headers));
        if (reply === 'drop') { req.socket.destroy(); return; }
        if (reply === 'malformed') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"version":'); return; }
        if (reply === 'stall') { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"version":"0.4'); return; }
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        chatBodies.push(JSON.parse(Buffer.concat(chunks).toString()));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Shelling resumed near the border as ceasefire talks stalled.' } }],
          usage: { total_tokens: 40 },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    chatBodies,
    probeAuth,
    probeHeaderNames,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

const ollama = (version: string): VersionReply => ({ status: 200, body: { version } });
const savedEnv = { ...process.env };

afterEach(() => {
  resetOllamaProbeCache();
  for (const k of ['OLLAMA_API_URL', 'OLLAMA_MODEL', 'OLLAMA_API_KEY', 'OLLAMA_MAX_TOKENS']) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

describe('ollamaVersionAcceptsReasoningNone', () => {
  it('accepts Ollama 0.12.4 and newer', () => {
    for (const v of ['0.12.4', '0.12.10', '0.13.0', '1.0.0', 'v0.40.25', '0.13.0-rc1', ' 0.12.5 ']) {
      assert.equal(ollamaVersionAcceptsReasoningNone(v), true, v);
    }
  });
  it('rejects older versions and prereleases of 0.12.4', () => {
    for (const v of ['0.12.3', '0.12.0', '0.11.99', '0.0.0', '0.12.4-rc1', '0.12.4-rc5']) {
      assert.equal(ollamaVersionAcceptsReasoningNone(v), false, v);
    }
  });
  it('treats malformed versions as inconclusive', () => {
    for (const v of ['0.12.4junk', '0.13.0+meta', '0.12', 'dev', '', '0.12.4-']) {
      assert.equal(ollamaVersionAcceptsReasoningNone(v), null, v);
    }
  });
});

describe('ollamaAcceptsReasoningNone', () => {
  it('is false for Ollama older than 0.12.4', async () => {
    const b = await fakeBackend([ollama('0.12.0')]);
    try { assert.equal(await ollamaAcceptsReasoningNone(`${b.base}/v1/chat/completions`), false); } finally { await b.close(); }
  });

  it('caches a definitive non-Ollama 404', async () => {
    const b = await fakeBackend([{ status: 404 }, ollama('0.40.25')]);
    try {
      assert.equal(await ollamaAcceptsReasoningNone(b.base), false);
      assert.equal(await ollamaAcceptsReasoningNone(b.base), false);
      assert.equal(b.probeAuth.length, 1);
    } finally { await b.close(); }
  });

  for (const [label, failure] of [
    ['503', { status: 503 }],
    ['401', { status: 401 }],
    ['a dropped connection', 'drop'],
    ['a malformed 200 body', 'malformed'],
    ['a 200 without a version', { status: 200, body: { ok: true } }],
    ['a malformed version string', { status: 200, body: { version: '0.12.4junk' } }],
    ['a body that stalls past the timeout', 'stall'],
  ] as const) {
    it(`retries after ${label} and recovers`, async () => {
      const b = await fakeBackend([failure, ollama('0.40.25')]);
      try {
        assert.equal(await ollamaAcceptsReasoningNone(b.base), false);
        assert.equal(await ollamaAcceptsReasoningNone(b.base), true);
        assert.equal(b.probeAuth.length, 2);
      } finally { await b.close(); }
    });
  }

  it('forwards only the Authorization header to the probe', async () => {
    const b = await fakeBackend([ollama('0.40.25')]);
    try {
      assert.equal(await ollamaAcceptsReasoningNone(b.base, { 'Content-Type': 'application/json', Authorization: 'Bearer k' }), true);
      assert.deepEqual(b.probeAuth, ['Bearer k']);
      assert.equal(b.probeHeaderNames[0]!.includes('content-type'), false);
    } finally { await b.close(); }
  });

  it('caches 0.12.4-rc1 as unsupported until the TTL expires', async () => {
    const b = await fakeBackend([ollama('0.12.4-rc1'), ollama('0.12.4')]);
    const realNow = Date.now;
    try {
      assert.equal(await ollamaAcceptsReasoningNone(b.base), false);
      assert.equal(await ollamaAcceptsReasoningNone(b.base), false);
      assert.equal(b.probeAuth.length, 1);
      const later = realNow() + 5 * 60_000 + 1;
      Date.now = () => later;
      assert.equal(await ollamaAcceptsReasoningNone(b.base), true);
      assert.equal(b.probeAuth.length, 2);
    } finally { Date.now = realNow; await b.close(); }
  });
});

describe('summarizeArticle ollama request body', () => {
  async function summarizeAgainst(versionReplies: VersionReply[]) {
    const b = await fakeBackend(versionReplies);
    process.env.OLLAMA_API_URL = b.base;
    process.env.OLLAMA_MODEL = 'gemma4:12b';
    try {
      const res = await summarizeArticle({} as never, {
        provider: 'ollama',
        headlines: [`Ceasefire talks stall ${Math.random()}`],
        mode: 'brief',
        geoContext: '',
        variant: 'full',
        lang: 'en',
      } as never);
      assert.equal(res.error, '');
      assert.equal(b.chatBodies.length, 1);
      return b.chatBodies[0]!;
    } finally { await b.close(); }
  }

  it('provider extraBody no longer carries think', () => {
    process.env.OLLAMA_API_URL = 'http://127.0.0.1:11434';
    assert.deepEqual(getProviderCredentials('ollama')?.extraBody, { max_tokens: 300 });
  });

  it('adds reasoning_effort none for a supporting Ollama', async () => {
    const body = await summarizeAgainst([ollama('0.40.25')]);
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'reasoning_effort', 'temperature', 'top_p']);
    assert.equal(body.reasoning_effort, 'none');
  });

  it('sends a generic body to a non-Ollama OpenAI-compatible backend', async () => {
    const body = await summarizeAgainst([{ status: 404 }]);
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'temperature', 'top_p']);
  });

  it('sends a generic body to Ollama older than 0.12.4', async () => {
    const body = await summarizeAgainst([ollama('0.12.0')]);
    assert.equal('reasoning_effort' in body, false);
    assert.equal('think' in body, false);
  });
});
