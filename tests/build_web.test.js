/**
 * Web 版のビルド（scripts/build_web.js）は、元が同じなら同じ出力になる。
 * web/ はそのまま GitHub Pages に出すので、作り直すたびに日時や改行で変わると、変更のない差分が増える。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GENERATED_FILES = [
    'app.js', 'drafting.js', 'drafting-data.js', 'archive.js', 'archive-data.js', 'stamp.js', 'fax.js', 'court.css',
    'vendor/paged.polyfill.min.js', 'downloads/houhi-claude-skill.zip', 'downloads/houhi-chatgpt-kit.zip',
];

function build(outDir) {
    execFileSync(process.execPath, [path.resolve('scripts/build_web.js')], {
        env: { ...process.env, HOUHI_WEB_OUT_DIR: outDir },
        stdio: 'pipe',
    });
}

test('web build: two builds from the same sources are byte-identical and carry no timestamp or CR', { timeout: 120000 }, (t) => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-web-build-'));
    t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
    const first = path.join(tempRoot, 'first');
    const second = path.join(tempRoot, 'second');
    build(first);
    build(second);

    for (const name of GENERATED_FILES) {
        const a = fs.readFileSync(path.join(first, name));
        const b = fs.readFileSync(path.join(second, name));
        assert.ok(a.length > 0, `${name} is built`);
        assert.ok(a.equals(b), `${name} is the same in both builds`);
        if (/\.(js|css)$/.test(name)) {
            assert.equal(a.includes(0x0d), false, `${name} has no CR`);
        }
    }

    for (const name of ['drafting-data.js', 'archive-data.js']) {
        const text = fs.readFileSync(path.join(first, name), 'utf-8');
        assert.doesNotMatch(text, /generatedAt/, `${name} has no build time`);
        // 元のファイルが CRLF でも、埋め込む文字列の改行は LF
        assert.doesNotMatch(text, /\\r/, `${name} has no \\r inside the strings`);
    }

    // 作り直しても変わらないこと（同じフォルダへもう一度作り、どのファイルも書き直されない）
    const before = GENERATED_FILES.map(name => fs.statSync(path.join(first, name)).mtimeMs);
    build(first);
    const after = GENERATED_FILES.map(name => fs.statSync(path.join(first, name)).mtimeMs);
    assert.deepEqual(after, before);

    // web/ が今の元と合っているか（合っていなければ知らせるだけ。直すには npm run build:web）
    const stale = GENERATED_FILES.filter(name => {
        const committed = path.resolve('web', name);
        if (!fs.existsSync(committed)) return true;
        const built = fs.readFileSync(path.join(first, name));
        const current = fs.readFileSync(committed);
        return /\.zip$/.test(name)
            ? !built.equals(current)
            : built.toString('utf-8') !== current.toString('utf-8').replace(/\r\n/g, '\n');
    });
    if (stale.length > 0) {
        t.diagnostic(`web/ が元と合っていません（npm run build:web で作り直す）: ${stale.join(', ')}`);
    }
});
