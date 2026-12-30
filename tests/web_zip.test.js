const test = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');

const { buildStoredZip, makeUniqueZipPaths } = require('../dist/src/web/zip.js');

test('buildStoredZip: creates a readable UTF-8 zip archive', () => {
    const encoder = new TextEncoder();
    const bytes = buildStoredZip([
        {
            path: 'case/訴状.md',
            data: encoder.encode('# 訴状\n本文'),
        },
        {
            path: 'START_HERE.md',
            data: encoder.encode('まず読む'),
        },
    ]);

    const zip = new AdmZip(Buffer.from(bytes));
    const entryNames = zip.getEntries().map(entry => entry.entryName);

    assert.deepEqual(entryNames, ['case/訴状.md', 'START_HERE.md']);
    assert.equal(zip.readAsText('case/訴状.md'), '# 訴状\n本文');
    assert.equal(zip.readAsText('START_HERE.md'), 'まず読む');
});

test('makeUniqueZipPaths: numbers the second and later entries of the same name', () => {
    assert.deepEqual(
        makeUniqueZipPaths(['mints/甲001_契約書.pdf', 'mints/甲001_契約書.pdf', 'mints/甲002_写真.pdf', 'mints/甲001_契約書.pdf']),
        ['mints/甲001_契約書.pdf', 'mints/甲001_契約書-2.pdf', 'mints/甲002_写真.pdf', 'mints/甲001_契約書-3.pdf'],
    );
    // 大文字と小文字だけが違う名前も重なりとして扱い、すでにある「-2」は飛ばす
    assert.deepEqual(
        makeUniqueZipPaths(['a/Memo.PDF', 'a/memo.pdf', 'a/memo-2.pdf']),
        ['a/Memo.PDF', 'a/memo-3.pdf', 'a/memo-2.pdf'],
    );
    // 拡張子のない名前、フォルダ名に点がある名前
    assert.deepEqual(makeUniqueZipPaths(['v1.0/README', 'v1.0/README']), ['v1.0/README', 'v1.0/README-2']);
    assert.deepEqual(makeUniqueZipPaths(['a.pdf', 'b.pdf']), ['a.pdf', 'b.pdf']);
});
