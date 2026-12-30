/**
 * Web 版の画面（web/pdf.html・web/fax.html）を Chromium で動かして、操作のつながりを確かめる。
 *
 * - 印刷: 入力を変えたあと「更新」を押さずに印刷しても、今の入力で組み直してから刷る。
 *   Web フォントを取れなくても（オフライン）、端末の明朝体で組める。
 * - FAX用PDF: PDF.js に CMap の場所を渡す（フォントを埋め込んでいない日本語の PDF）、開いた PDF を worker ごと破棄する、
 *   同じファイルを選び直せる、黄色のマーカーを黒くしない、保存が始まる。
 *
 * 外へは出ない。Google Fonts は止め、unpkg の PDF.js・pdf-lib は node_modules の物を返す
 * （PDF.js は Web が読む版と違うが、ここで見るのは渡す設定と後始末）。
 * Playwright のブラウザが入っていなければ skip する（npx playwright install chromium）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { PDFDocument, rgb } = require('pdf-lib');

let playwright = null;
try {
    playwright = require('playwright');
} catch (_err) {
    playwright = null;
}

const PDFJS_DIR = path.dirname(require.resolve('pdfjs-dist/package.json'));
const PDF_LIB_MIN = path.join(path.dirname(require.resolve('pdf-lib/package.json')), 'dist', 'pdf-lib.min.js');
const CONTENT_TYPES = {
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.bcmap': 'application/octet-stream',
    '.ttf': 'font/ttf',
    '.pfb': 'application/octet-stream',
    '.wasm': 'application/wasm',
};

function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
}

async function startServer() {
    const port = await freePort();
    const child = spawn(process.execPath, [path.resolve('scripts/serve_web.js'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('serve_web.js did not start')), 15000);
        child.stdout.on('data', chunk => {
            if (String(chunk).includes('HOUHI web preview')) {
                clearTimeout(timer);
                resolve();
            }
        });
        child.once('exit', code => reject(new Error(`serve_web.js exited (${code})`)));
    });
    return { url: `http://127.0.0.1:${port}`, stop: () => child.kill() };
}

async function launchChromium(t) {
    if (!playwright) {
        t.skip('playwright が入っていません（npm ci）');
        return null;
    }
    try {
        return await playwright.chromium.launch();
    } catch (err) {
        t.skip(`chromium を起動できません（npx playwright install chromium）: ${err.message.split('\n')[0]}`);
        return null;
    }
}

/**
 * 黒・赤（朱肉）・黄色（マーカー）・薄い灰色の四角を置いた A4 の PDF。位置は pt、左下が原点
 */
const COLOR_BOXES = {
    black: { x: 60, y: 700, color: rgb(0, 0, 0) },
    red: { x: 200, y: 700, color: rgb(0.89, 0.26, 0.2) },
    yellow: { x: 340, y: 700, color: rgb(1, 1, 0) },
};
const BOX_SIZE = 80;
const PAGE_HEIGHT = 841.89;

async function makeColorPdf() {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, PAGE_HEIGHT]);
    for (const box of Object.values(COLOR_BOXES)) {
        page.drawRectangle({ x: box.x, y: box.y, width: BOX_SIZE, height: BOX_SIZE, color: box.color });
    }
    return Buffer.from(await doc.save());
}

/**
 * フォントを埋め込まず、定義済みの CMap（90ms-RKSJ-H）で「日本」と書いた PDF。
 * PDF.js は CMap のファイルを読まないと、この字を引けない。
 */
function makeCjkPdf() {
    const content = 'BT /F1 48 Tf 72 700 Td <93FA967B> Tj ET';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type0 /BaseFont /MS-Mincho /Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
        '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /MS-Mincho /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
        '<< /Type /FontDescriptor /FontName /MS-Mincho /Flags 6 /FontBBox [0 -137 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -137 /CapHeight 769 /StemV 78 >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) {
        pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
}

test('web PDF page: printing after an edit renders the current text first', { timeout: 180000 }, async t => {
    const browser = await launchChromium(t);
    if (!browser) return;
    const server = await startServer();
    try {
        const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
        // Web フォントは読まない（端末の明朝体で組む）
        await context.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
        // 印刷のダイアログの代わりに、刷られる内容を控える（プレビューの iframe の中でも動く）
        await context.addInitScript(() => {
            window.print = () => {
                const top = window.top;
                top.__houhiPrinted = top.__houhiPrinted || [];
                top.__houhiPrinted.push({
                    text: document.body ? document.body.innerText : '',
                    status: top.document.getElementById('previewStatus')?.textContent || '',
                });
            };
        });
        const page = await context.newPage();
        page.on('dialog', dialog => dialog.accept());
        await page.goto(`${server.url}/pdf.html`);
        await page.waitForFunction(
            () => /^プレビュー更新済み|エラー|タイムアウト|できませんでした/.test(document.getElementById('previewStatus').textContent || ''), null, { timeout: 60000 });
        assert.equal(await page.textContent('#previewStatus'), 'プレビュー更新済み（Webフォントを読み込めず、端末の明朝体で組みました）');

        const marker = '印刷前組み直し確認';
        await page.evaluate(text => {
            const editor = document.getElementById('markdownInput');
            editor.value = `# 準備書面\n\n${text}\n`;
            editor.dispatchEvent(new Event('input'));
        }, marker);
        assert.equal(await page.textContent('#previewStatus'), '未更新');
        assert.doesNotMatch(await page.evaluate(() => document.getElementById('previewFrame').contentDocument.body.innerText), new RegExp(marker));

        await page.click('#printButton');
        await page.waitForFunction(() => (window.__houhiPrinted || []).length === 1, null, { timeout: 60000 });
        let printed = await page.evaluate(() => window.__houhiPrinted);
        assert.match(printed[0].text, new RegExp(marker), 'the printed preview has the edited text');
        assert.ok(printed[0].status.startsWith('プレビュー更新済み'), printed[0].status);

        // 入力が変わっていなければ、組み直さずにそのまま刷る
        await page.evaluate(() => document.getElementById('previewFrame').contentDocument.documentElement.setAttribute('data-test-kept', '1'));
        await page.click('#printButton');
        await page.waitForFunction(() => (window.__houhiPrinted || []).length === 2, null, { timeout: 60000 });
        printed = await page.evaluate(() => window.__houhiPrinted);
        assert.match(printed[1].text, new RegExp(marker));
        assert.equal(await page.evaluate(() => document.getElementById('previewFrame').contentDocument.documentElement.getAttribute('data-test-kept')), '1');
    } finally {
        server.stop();
        await browser.close();
    }
});

test('web FAX page: PDF.js gets the CMap location, documents are destroyed, yellow stays white', { timeout: 180000 }, async t => {
    const browser = await launchChromium(t);
    if (!browser) return;
    const server = await startServer();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-web-fax-'));
    try {
        const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
        const requested = [];
        // unpkg の代わりに node_modules の物を返す
        await context.route('https://unpkg.com/**', route => {
            const url = new URL(route.request().url());
            const pdfjsMatch = url.pathname.match(/^\/pdfjs-dist@[^/]+\/(.+)$/);
            const filePath = pdfjsMatch
                ? path.join(PDFJS_DIR, ...pdfjsMatch[1].split('/'))
                : (/^\/pdf-lib@[^/]+\/dist\/pdf-lib\.min\.js$/.test(url.pathname) ? PDF_LIB_MIN : null);
            requested.push(url.pathname);
            if (!filePath || !filePath.startsWith(path.dirname(PDFJS_DIR)) || !fs.existsSync(filePath)) {
                return route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } });
            }
            return route.fulfill({
                status: 200,
                body: fs.readFileSync(filePath),
                headers: {
                    'content-type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
                    'access-control-allow-origin': '*',
                },
            });
        });
        // 作られた worker と、止められた worker を数える
        await context.addInitScript(() => {
            const NativeWorker = window.Worker;
            window.__houhiWorkers = { created: 0, terminated: 0 };
            window.Worker = class extends NativeWorker {
                constructor(...args) {
                    super(...args);
                    window.__houhiWorkers.created++;
                }
                terminate() {
                    window.__houhiWorkers.terminated++;
                    return super.terminate();
                }
            };
        });
        const page = await context.newPage();
        const consoleErrors = [];
        page.on('console', message => {
            if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(message.text());
        });
        await page.goto(`${server.url}/fax.html`);
        await page.waitForFunction(() => Boolean(window.pdfjsLib && window.PDFLib && window.HOUHI_PDFJS_BASE), null, { timeout: 30000 });
        const waitStatus = text => page.waitForFunction(
            expected => document.getElementById('faxStatus').textContent === expected, text, { timeout: 60000 });
        const workers = () => page.evaluate(() => ({ ...window.__houhiWorkers }));

        // 1. 色の付いた PDF。黒と赤（印影）は黒、黄色（マーカー）は白になる
        const colorPdf = { name: 'color.pdf', mimeType: 'application/pdf', buffer: await makeColorPdf() };
        await page.setInputFiles('#faxFileInput', colorPdf);
        await waitStatus('作成できます');
        await page.waitForFunction(() => /color\.pdf/.test(document.getElementById('faxPreviewMeta').textContent), null, { timeout: 60000 });
        // 選んだあとは空に戻り、同じファイルを選び直せる
        assert.equal(await page.evaluate(() => document.getElementById('faxFileInput').value), '');
        const pixels = await page.evaluate(({ boxes, size, pageHeight }) => {
            const canvas = document.getElementById('faxPreviewCanvas');
            const context2d = canvas.getContext('2d');
            const scale = canvas.height / pageHeight;
            const read = (x, y) => context2d.getImageData(Math.round(x * scale), Math.round((pageHeight - y) * scale), 1, 1).data[0];
            const result = { background: read(30, 400) };
            for (const [name, box] of Object.entries(boxes)) {
                result[name] = read(box.x + size / 2, box.y + size / 2);
            }
            return result;
        }, { boxes: COLOR_BOXES, size: BOX_SIZE, pageHeight: PAGE_HEIGHT });
        assert.deepEqual(pixels, { background: 255, black: 0, red: 0, yellow: 255 });

        let counts = await workers();
        assert.ok(counts.created >= 1, 'PDF.js used a worker');
        assert.equal(counts.terminated, counts.created, 'the worker of the preview is destroyed');

        // 2. フォントを埋め込んでいない日本語の PDF。CMap を PDF.js の置き場所から読む
        await page.setInputFiles('#faxFileInput', { name: 'cjk.pdf', mimeType: 'application/pdf', buffer: makeCjkPdf() });
        await page.waitForFunction(() => /cjk\.pdf/.test(document.getElementById('faxPreviewMeta').textContent), null, { timeout: 60000 });
        await waitStatus('作成できます');
        assert.ok(requested.some(pathname => /\/cmaps\/90ms-RKSJ-H\.bcmap$/.test(pathname)), `CMap was requested: ${requested.join(', ')}`);
        assert.deepEqual(consoleErrors.filter(text => /cMapUrl|CMap/.test(text)), []);
        const cjkInk = await page.evaluate(() => {
            const canvas = document.getElementById('faxPreviewCanvas');
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            let black = 0;
            for (let index = 0; index < data.length; index += 4) {
                if (data[index] === 0) black++;
            }
            return black;
        });
        assert.ok(cjkInk > 0, 'the Japanese text is drawn');

        // 3. 2つのファイルから作る。ファイルごとに1回だけ開き、どれも破棄する
        await page.setInputFiles('#faxFileInput', [colorPdf, { name: 'cjk.pdf', mimeType: 'application/pdf', buffer: makeCjkPdf() }]);
        await waitStatus('作成できます');
        await page.waitForFunction(() => /color\.pdf/.test(document.getElementById('faxPreviewMeta').textContent), null, { timeout: 60000 });
        await page.waitForFunction(() => window.__houhiWorkers.created === window.__houhiWorkers.terminated, null, { timeout: 60000 });
        const beforeBuild = await workers();
        const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 120000 }),
            page.click('#buildFaxButton'),
        ]);
        assert.equal(download.suggestedFilename(), 'fax_送信用.pdf');
        const savedPath = path.join(tempRoot, 'fax.pdf');
        await download.saveAs(savedPath);
        const output = await PDFDocument.load(fs.readFileSync(savedPath));
        assert.equal(output.getPageCount(), 2);
        await waitStatus('作成しました。');
        assert.equal(await page.textContent('#faxProgressText'), '100%');
        await page.waitForFunction(() => window.__houhiWorkers.created === window.__houhiWorkers.terminated, null, { timeout: 60000 });
        counts = await workers();
        assert.equal(counts.created - beforeBuild.created, 2, 'each file is opened once');
    } finally {
        server.stop();
        await browser.close();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});
