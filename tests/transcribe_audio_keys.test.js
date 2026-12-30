const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 本物の config.json は読まず、外へも送らない。設定の読み込みを差し替えてから transcribe_audio.js を読み込む
let fakeConfig = {};
const configLoaderPath = require.resolve('../dist/src/lib/config_loader.js');
require.cache[configLoaderPath] = {
    id: configLoaderPath,
    filename: configLoaderPath,
    loaded: true,
    exports: { loadConfig: () => fakeConfig },
};
const { main } = require('../dist/src/transcribe_audio.js');

const KEY_ENV_NAMES = ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

/**
 * fetch・console・環境変数のキーを試験用に差し替え、音声ファイルを置いたフォルダを作る
 */
function setup(t, respond) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-transcribe-test-'));
    const audio = name => {
        const filePath = path.join(dir, name);
        fs.writeFileSync(filePath, Buffer.from([0x49, 0x44, 0x33]));
        return filePath;
    };

    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const call = { url: String(url), headers: init.headers || {} };
        calls.push(call);
        const { status = 200, body = '' } = respond(call);
        return {
            ok: status >= 200 && status < 300,
            status,
            text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
            headers: { get: () => null },
        };
    };

    const lines = [];
    const originals = { log: console.log, warn: console.warn, error: console.error };
    for (const name of Object.keys(originals)) {
        console[name] = (...args) => { lines.push(args.join(' ')); };
    }

    const savedEnv = {};
    for (const name of KEY_ENV_NAMES) {
        savedEnv[name] = process.env[name];
        delete process.env[name];
    }

    t.after(() => {
        globalThis.fetch = originalFetch;
        Object.assign(console, originals);
        for (const name of KEY_ENV_NAMES) {
            if (savedEnv[name] === undefined) delete process.env[name];
            else process.env[name] = savedEnv[name];
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    return { dir, audio, calls, lines };
}

const markdownFiles = dir => fs.readdirSync(dir).filter(name => name.endsWith('.md'));

test('transcribe_audio: OpenAI falls back to the spare key and keeps it for the next file', async (t) => {
    fakeConfig = { transcription: { provider: 'openai', openaiApiKey: 'sk-first-secret, sk-second-secret' } };
    const env = setup(t, (call) => {
        if (call.headers.Authorization === 'Bearer sk-first-secret') {
            return { status: 429, body: { error: { message: 'You exceeded your current quota', type: 'insufficient_quota' } } };
        }
        return { body: { segments: [{ speaker: 'A', start: 3, text: '先日の請求書について確認します。' }] } };
    });

    const failed = await main([env.audio('a.mp3'), env.audio('b.mp3')]);

    assert.equal(failed, 0);
    assert.equal(markdownFiles(env.dir).length, 2);
    // 1本目が使えないと分かったあとは、2本目だけを使う
    assert.deepEqual(env.calls.map(call => call.headers.Authorization), [
        'Bearer sk-first-secret', 'Bearer sk-second-secret', 'Bearer sk-second-secret',
    ]);
    const output = env.lines.join('\n');
    assert.match(output, /APIキー: 2 本/);
    assert.match(output, /OpenAI の 1 番目のキーが使えません.*予備の 2 番目/);
    assert.doesNotMatch(output, /sk-first-secret|sk-second-secret/);
});

test('transcribe_audio: Gemini sends the key in the x-goog-api-key header, not in the URL', async (t) => {
    fakeConfig = { transcription: { provider: 'gemini', geminiApiKey: ['gm-first-secret', 'gm-second-secret'] } };
    const reply = { overview: { date: '2026-01-02' }, items: [{ speaker: '山田', time: '00:01', text: '先日の請求書について確認します。' }] };
    const env = setup(t, (call) => {
        if (call.headers['x-goog-api-key'] === 'gm-first-secret') {
            return { status: 400, body: { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } } };
        }
        return { body: { candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] } };
    });

    const failed = await main(['--provider=gemini', env.audio('a.m4a')]);

    assert.equal(failed, 0);
    assert.deepEqual(markdownFiles(env.dir), ['2026-01-02_反訳書_先日の請求書について確認します.md']);
    assert.deepEqual(env.calls.map(call => call.headers['x-goog-api-key']), ['gm-first-secret', 'gm-second-secret']);
    for (const call of env.calls) {
        assert.doesNotMatch(call.url, /[?&]key=|gm-first-secret|gm-second-secret/);
    }
    assert.doesNotMatch(env.lines.join('\n'), /gm-first-secret|gm-second-secret/);
});

test('transcribe_audio: when every key fails the run stops, reports the failures and hides the key', async (t) => {
    fakeConfig = { transcription: { provider: 'openai', openaiApiKey: 'sk-first-secret sk-second-secret' } };
    const env = setup(t, (call) => {
        const key = call.headers.Authorization.replace('Bearer ', '');
        return { status: 401, body: { error: { message: `Incorrect API key provided: ${key.slice(0, 8)}*****cret. Sent: ${key}`, code: 'invalid_api_key' } } };
    });

    const failed = await main([env.audio('a.mp3'), env.audio('b.mp3'), env.audio('c.mp3')]);

    // 1件目で予備まで使い切ったら、残りの2件は送らずに失敗として数える
    assert.equal(failed, 3);
    assert.equal(env.calls.length, 2);
    assert.deepEqual(markdownFiles(env.dir), []);
    const output = env.lines.join('\n');
    assert.match(output, /2 本とも使えません/);
    assert.match(output, /3 件の入力を処理できませんでした/);
    assert.doesNotMatch(output, /sk-first|sk-second/);
});

test('transcribe_audio: missing files, unsupported files and a missing key count as failures', async (t) => {
    fakeConfig = { transcription: { provider: 'openai', openaiApiKey: '' } };
    const env = setup(t, () => ({ status: 500, body: 'unused' }));
    const text = path.join(env.dir, 'memo.txt');
    fs.writeFileSync(text, 'memo');

    assert.equal(await main([path.join(env.dir, 'nothere.mp3'), text]), 2);
    // キーが無ければ、外へ送らずに止める
    assert.equal(await main([env.audio('a.mp3'), env.audio('b.mp3')]), 2);
    assert.equal(env.calls.length, 0);
    assert.match(env.lines.join('\n'), /OpenAI APIキーがありません/);

    // 1件が失敗しても、キーのせいでなければ残りは続ける
    fakeConfig = { transcription: { provider: 'openai', openaiApiKey: 'sk-only-secret' } };
    let count = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
        count++;
        const ok = count > 1;
        const body = ok ? { segments: [{ speaker: 'A', start: 0, text: '先日の請求書について確認します。' }] } : 'server error';
        return { ok, status: ok ? 200 : 500, text: async () => (ok ? JSON.stringify(body) : body), headers: { get: () => null } };
    };
    try {
        assert.equal(await main([env.audio('c.mp3'), env.audio('d.mp3')]), 1);
    } finally {
        globalThis.fetch = originalFetch;
    }
    assert.equal(count, 2);
    assert.equal(markdownFiles(env.dir).length, 1);
});
