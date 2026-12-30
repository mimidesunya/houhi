const test = require('node:test');
const assert = require('node:assert/strict');
const { splitApiKeys, rankLabel, moveApiKey, putApiKeys, keyTail } = require('../dist/src/gui/api_key_list.js');

test('設定のキーは、文字列でも配列でも重複のない1つの並びになる', () => {
    assert.deepEqual(splitApiKeys('a', ['b', 'c']), ['a', 'b', 'c']);
    assert.deepEqual(splitApiKeys('a, b;c\nd', ['b', ' e ']), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(splitApiKeys(undefined, null, '', []), []);
});

test('▲▼ で優先順位を入れ替え、端では動かない', () => {
    const keys = ['a', 'b', 'c'];
    assert.deepEqual(moveApiKey(keys, 2, -1), ['a', 'c', 'b']);
    assert.deepEqual(moveApiKey(keys, 0, 1), ['b', 'a', 'c']);
    assert.deepEqual(moveApiKey(keys, 0, -1), keys);
    assert.deepEqual(moveApiKey(keys, 2, 1), keys);
    assert.deepEqual(keys, ['a', 'b', 'c'], '元の並びは書き換えない');
});

test('貼り付けは、その行だけを置き換え、複数なら行を分け、ほかの行にあるキーは入れない', () => {
    assert.deepEqual(putApiKeys(['a', ''], 1, 'b\n'), { values: ['a', 'b'], count: 1 });
    assert.deepEqual(putApiKeys(['a', 'x', 'z'], 1, 'b, c'), { values: ['a', 'b', 'c', 'z'], count: 2 });
    assert.deepEqual(putApiKeys(['a', ''], 1, 'a'), { values: ['a', ''], count: 0 });
    assert.deepEqual(putApiKeys(['a', 'x'], 1, 'a, b'), { values: ['a', 'b'], count: 1 });
    assert.deepEqual(putApiKeys(['a'], 0, '  '), { values: ['a'], count: 0 });
});

test('行の見出しと、見分けるための末尾の4字', () => {
    assert.deepEqual([0, 1, 2].map(rankLabel), ['最初に使う', '予備1', '予備2']);
    assert.equal(keyTail('sk-ant-0123456789wxyz'), '…wxyz');
    assert.equal(keyTail('short'), '', '短い文字列は末尾を出さない');
});
