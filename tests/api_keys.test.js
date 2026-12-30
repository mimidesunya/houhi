const test = require('node:test');
const assert = require('node:assert/strict');

const {
    parseApiKeys,
    firstConfiguredApiKeys,
    describeApiKeyFailure,
    ApiKeyChain,
    withApiKeyFallback,
    httpError,
    maskApiKeys,
} = require('../dist/src/lib/api_keys.js');

function silenceWarnings(t) {
    const original = console.warn;
    const lines = [];
    console.warn = (...args) => { lines.push(args.join(' ')); };
    t.after(() => { console.warn = original; });
    return lines;
}

test('API keys: one key, several keys in one string, and arrays are all accepted', () => {
    assert.deepEqual(parseApiKeys('key-a'), ['key-a']);
    assert.deepEqual(parseApiKeys(' key-a, key-b ;key-c\nkey-d '), ['key-a', 'key-b', 'key-c', 'key-d']);
    assert.deepEqual(parseApiKeys(['key-a', ' key-b '], 'key-a,key-c'), ['key-a', 'key-b', 'key-c']);
    assert.deepEqual(parseApiKeys('', null, undefined, []), []);
});

test('API keys: the first place that holds a key wins, as before', () => {
    // 設定ファイルにキーがあれば、環境変数は見ない
    assert.deepEqual(firstConfiguredApiKeys('cfg-a cfg-b', 'env-a'), ['cfg-a', 'cfg-b']);
    assert.deepEqual(firstConfiguredApiKeys('', undefined, 'env-a,env-b', 'env-c'), ['env-a', 'env-b']);
    assert.deepEqual(firstConfiguredApiKeys('', null), []);
});

test('API keys: credit and key failures switch keys, short rate limits and server errors do not', () => {
    assert.ok(describeApiKeyFailure(httpError('OpenAI API error 401: {"error":{"code":"invalid_api_key"}}', 401)));
    assert.ok(describeApiKeyFailure(httpError('You exceeded your current quota {"type":"insufficient_quota"}', 429)));
    assert.ok(describeApiKeyFailure(new Error('{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}')));
    assert.ok(describeApiKeyFailure(new Error('{"error":{"code":429,"message":"Quota exceeded for quota metric GenerateRequestsPerDayPerProjectPerModel","status":"RESOURCE_EXHAUSTED"}}')));
    assert.ok(describeApiKeyFailure(httpError('Too Many Requests', 429)));

    assert.equal(describeApiKeyFailure(httpError('Rate limit reached for requests per min (RPM)', 429)), '');
    assert.equal(describeApiKeyFailure(new Error('{"error":{"code":429,"message":"Quota exceeded: GenerateContentInputTokensPerModelPerMinute"}}')), '');
    assert.equal(describeApiKeyFailure(httpError('server error', 500)), '');
    assert.equal(describeApiKeyFailure(new Error('fetch failed')), '');
    assert.equal(describeApiKeyFailure(httpError('bad request', 400)), '');
});

test('API keys: a failed key is replaced by the spare and the run stays on the spare', async (t) => {
    const warnings = silenceWarnings(t);
    const chain = new ApiKeyChain('openai', 'sk-first-secret, sk-second-secret');
    const used = [];
    const request = async (apiKey) => {
        used.push(apiKey);
        if (apiKey === 'sk-first-secret') throw httpError('insufficient_quota', 429);
        return `ok:${apiKey}`;
    };

    assert.equal(chain.size, 2);
    assert.equal(chain.ordinal, 1);
    assert.equal(await withApiKeyFallback(chain, request), 'ok:sk-second-secret');
    assert.equal(await withApiKeyFallback(chain, request), 'ok:sk-second-secret');
    // 前のキーへは戻らない
    assert.deepEqual(used, ['sk-first-secret', 'sk-second-secret', 'sk-second-secret']);
    assert.equal(chain.current, 'sk-second-secret');
    assert.equal(chain.ordinal, 2);
    // ログにはキーの番号だけを出し、キーの値は出さない
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /OpenAI の 1 番目.*2 番目/);
    assert.doesNotMatch(warnings.join('\n'), /sk-first-secret|sk-second-secret/);
});

test('API keys: concurrent failures on the same key move forward by one key only', async (t) => {
    silenceWarnings(t);
    const chain = new ApiKeyChain('gemini', ['key-1', 'key-2', 'key-3']);
    const request = async (apiKey) => {
        await new Promise(resolve => setTimeout(resolve, 5));
        if (apiKey === 'key-1') throw httpError('API key expired', 400);
        return apiKey;
    };
    const results = await Promise.all([1, 2, 3, 4].map(() => withApiKeyFallback(chain, request)));
    assert.deepEqual(results, ['key-2', 'key-2', 'key-2', 'key-2']);
    assert.equal(chain.current, 'key-2');
});

test('API keys: errors unrelated to the key, and failures after the last spare, are thrown as they are', async (t) => {
    const warnings = silenceWarnings(t);
    const chain = new ApiKeyChain('gemini', ['key-1', 'key-2']);
    await assert.rejects(withApiKeyFallback(chain, async () => { throw httpError('overloaded', 503); }), /overloaded/);
    assert.equal(chain.current, 'key-1');

    await assert.rejects(withApiKeyFallback(chain, async () => { throw httpError('API key not valid', 400); }), /API key not valid/);
    assert.equal(chain.current, 'key-2');
    assert.ok(warnings.some(line => /2 本とも使えません/.test(line)));

    const single = new ApiKeyChain('openai', ['only-key']);
    await assert.rejects(withApiKeyFallback(single, async () => { throw httpError('invalid_api_key', 401); }), /invalid_api_key/);
});

test('API keys: keys echoed in an error body are masked', () => {
    assert.equal(maskApiKeys('bad key sk-abc-123 here', ['sk-abc-123']), 'bad key （APIキー） here');
    const openaiBody = '{"error":{"message":"Incorrect API key provided: sk-proj-ab*****wxyz. You can find your API key at https://platform.openai.com/account/api-keys.","code":"invalid_api_key"}}';
    const masked = maskApiKeys(openaiBody, ['sk-proj-abcdefwxyz']);
    assert.doesNotMatch(masked, /sk-proj/);
    assert.match(masked, /invalid_api_key/);
});
