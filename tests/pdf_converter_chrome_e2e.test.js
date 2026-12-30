const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { applyManualPageNumbers } = require('../dist/src/lib/paged_toc.js');
const { injectPagedJsForChrome, warnIfLandscapeForChrome } = require('../dist/src/lib/pdf_converter_chrome.js');
const { wrapMarkdownInHtml } = require('../dist/src/convert_to_pdf.js');
const { loadPdfJs } = require('../dist/src/lib/pdfjs_loader.js');

const TEMPLATE_DIR = path.resolve(__dirname, '../dist/src/base');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-chrome-e2e-'));
}

/**
 * Markdown を Chrome エンジンで PDF にする。Chrome が無ければ null（試験は飛ばす）。
 * 変換が作った一時プロファイルの場所を profileDirs に控える。
 */
async function convertWithChrome(t, markdown, profileDirs = []) {
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const htmlPath = path.join(dir, 'doc.html');
    const pdfPath = path.join(dir, 'doc.pdf');
    fs.writeFileSync(htmlPath, wrapMarkdownInHtml(markdown, '試験', 'chrome'), 'utf-8');

    const originalMkdtemp = fs.mkdtempSync;
    fs.mkdtempSync = (...args) => {
        const created = originalMkdtemp.apply(fs, args);
        if (path.basename(created).startsWith('houhi-chrome-profile-')) profileDirs.push(created);
        return created;
    };
    const { convertHtmlToPdf } = require('../dist/src/lib/pdf_converter.js');
    try {
        await convertHtmlToPdf(htmlPath, pdfPath, dir, TEMPLATE_DIR, { engine: 'chrome', timeoutMs: 120000 });
    } catch (err) {
        if (/Chrome\/Chromium が見つかりません/.test(String(err && err.message))) {
            t.skip('Chrome/Chromium が無いので飛ばす');
            return null;
        }
        throw err;
    } finally {
        fs.mkdtempSync = originalMkdtemp;
    }
    return pdfPath;
}

/**
 * 頁ごとに、字とその大きさ（pt）を取り出す
 */
async function readPageItems(pdfPath) {
    const pdfjsLib = await loadPdfJs();
    const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const doc = await pdfjsLib.getDocument({
        data: new Uint8Array(fs.readFileSync(pdfPath)),
        standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + path.sep,
        cMapUrl: path.join(pdfjsDir, 'cmaps') + path.sep,
        cMapPacked: true,
        useSystemFonts: false,
        disableFontFace: true,
        useWorkerFetch: false,
        isEvalSupported: false,
    }).promise;
    try {
        const pages = [];
        for (let i = 1; i <= doc.numPages; i++) {
            const page = await doc.getPage(i);
            const viewport = page.getViewport({ scale: 1 });
            const content = await page.getTextContent();
            const items = content.items
                .map(item => ({
                    // Chrome の PDF からは一部の字が康熙部首で取れるので NFKC でそろえる
                    text: item.str.normalize('NFKC').replace(/\s+/g, ''),
                    size: Math.hypot(item.transform[0], item.transform[1]),
                }))
                .filter(item => item.text);
            pages.push({ width: viewport.width, height: viewport.height, items, text: items.map(item => item.text).join('') });
        }
        return pages;
    } finally {
        await doc.destroy();
    }
}

/**
 * text にかかる字の大きさ。一部の字だけ別のフォントで出る環境では1つの文が何片かに分かれて取れるので、
 * つないだ文から探し、かかる片の大きさがそろっていることも確かめる。
 */
function sizeOf(page, text) {
    const start = page.text.indexOf(text);
    assert.ok(start >= 0, `「${text}」が頁にある: ${page.text}`);
    const end = start + text.length;
    let position = 0;
    const sizes = [];
    for (const item of page.items) {
        const itemStart = position;
        position += item.text.length;
        if (itemStart < end && position > start) sizes.push(item.size);
    }
    for (const size of sizes) assertNear(size, sizes[0], `「${text}」の中で大きさがそろう`);
    return sizes[0];
}

function assertNear(actual, expected, label) {
    assert.ok(Math.abs(actual - expected) < 0.3, `${label}: ${actual.toFixed(2)}pt（期待 ${expected}pt）`);
}

function captureWarnings(t) {
    const original = console.warn;
    const lines = [];
    console.warn = (...args) => { lines.push(args.join(' ')); };
    t.after(() => { console.warn = original; });
    return lines;
}

// ─── Chrome を使わない確かめ ─────────────────────────────

test('applyManualPageNumbers: 横向きの頁の下には番号を書かず、番号は頁の順のまま', () => {
    const makePage = (classes) => {
        const footer = { textContent: '', parentElement: { classList: { added: [], add(name) { this.added.push(name); } } } };
        return {
            footer,
            classList: { contains: name => classes.includes(name) },
            querySelector: () => footer,
        };
    };
    const pages = [makePage(['pagedjs_page']), makePage(['pagedjs_page', 'pagedjs_named_page', 'pagedjs_yoko_page']), makePage(['pagedjs_page'])];
    const styles = [];
    const root = {
        createElement: () => ({ setAttribute() {}, textContent: '' }),
        head: { appendChild: style => styles.push(style) },
        querySelectorAll: () => pages,
    };

    applyManualPageNumbers(root);

    assert.equal(styles.length, 1);
    assert.deepEqual(pages.map(page => page.footer.textContent), ['- 1 -', '', '- 3 -']);
    assert.deepEqual(pages[1].footer.parentElement.classList.added, []);
});

test('Chrome 用の HTML: 頁番号は共通の applyManualPageNumbers で付け、使われない待ち合わせは入れない', () => {
    const html = injectPagedJsForChrome('<html><head></head><body><p>本文</p></body></html>');
    assert.match(html, /applyManualPageNumbers\(\);/);
    assert.match(html, /pagedjs_yoko_page/);
    assert.match(html, /pageSizeStyle\.textContent = '@page \{ size: A4; \}'/);
    assert.equal(html.includes('__houhiMarkdownPromise'), false);
    // 頁番号を書く処理の写しが、頁の中に2つ無い
    assert.equal(html.split("'- ' + (index + 1) + ' -'").length - 1 + html.split('`- ${index + 1} -`').length - 1, 1);
});

test('warnIfLandscapeForChrome: 横向きの頁があるときだけ、Copper を使うよう知らせる', (t) => {
    const warnings = captureWarnings(t);
    const dir = makeTempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const plain = path.join(dir, 'plain.html');
    const yoko = path.join(dir, 'yoko.html');
    fs.writeFileSync(plain, '<html><body><p>landscape という語が本文にあるだけ</p><div class="small">小</div></body></html>');
    fs.writeFileSync(yoko, '<html><body><div class="landscape"><p>横</p></div></body></html>');

    assert.equal(warnIfLandscapeForChrome(plain), false);
    assert.equal(warnings.length, 0);
    assert.equal(warnIfLandscapeForChrome(yoko), true);
    assert.match(warnings.join('\n'), /横向きの頁（### --横）があります。Chrome エンジンは横向きの頁を正しく組めません/);
    assert.match(warnings.join('\n'), /Copper PDF で作ってください/);
    assert.equal(warnIfLandscapeForChrome(path.join(dir, 'nothere.html')), false);
});

// ─── Chrome で実際に組む ────────────────────────────────

test('Chrome: ルビと小さい字は 12pt にそろえられず、頁番号は 12pt', async (t) => {
    const pdfPath = await convertWithChrome(t, [
        '# 準備書面',
        '本文｜漢字《かんじ》です。',
        '### --小',
        '小さい字の段落です。',
        '### --',
        '大きい字に戻った段落です。',
    ].join('\n'));
    if (!pdfPath) return;

    const [page] = await readPageItems(pdfPath);
    assertNear(sizeOf(page, '大きい字に戻った段落です。'), 12, '本文');
    assertNear(sizeOf(page, '小さい字の段落です。'), 10.5, '### --小 の段落');
    assertNear(sizeOf(page, 'かんじ'), 6, 'ルビ');
    assertNear(sizeOf(page, '-1-'), 12, '頁番号');
});

test('Chrome: 送付書は本文が 10.5pt のままで、頁番号は 12pt', async (t) => {
    const pdfPath = await convertWithChrome(t, ['# 送付書', '下記の書類を送付します。'].join('\n'));
    if (!pdfPath) return;

    const [page] = await readPageItems(pdfPath);
    assertNear(sizeOf(page, '下記の書類を送付します。'), 10.5, '送付書の本文');
    assertNear(sizeOf(page, '-1-'), 12, '頁番号');
});

test('Chrome: 横向きの頁は番号が1つだけで、警告が出る。一時プロファイルは残さない', async (t) => {
    const warnings = captureWarnings(t);
    const profileDirs = [];
    const pdfPath = await convertWithChrome(t, [
        '# 準備書面',
        '縦置きの本文です。',
        '### --横',
        '横置きの頁の本文です。',
        '### --縦',
        '縦に戻った本文です。',
    ].join('\n'), profileDirs);
    if (!pdfPath) return;

    const pages = await readPageItems(pdfPath);
    assert.equal(pages.length, 3);
    assert.match(pages[1].text, /横置きの頁の本文です。/);
    // 以前は、頁の左（回した番号）と下の2か所に「- 2 -」が出ていた
    assert.equal(pages[1].text.split('-2-').length - 1, 1, pages[1].text);
    assert.equal(pages[0].text.split('-1-').length - 1, 1);
    assert.equal(pages[2].text.split('-3-').length - 1, 1);
    assert.match(warnings.join('\n'), /Chrome エンジンは横向きの頁を正しく組めません/);

    // Chrome が終わるのを待ってから消すので、%TEMP% にプロファイルが残らない
    assert.equal(profileDirs.length, 1);
    assert.equal(fs.existsSync(profileDirs[0]), false, profileDirs[0]);
});
