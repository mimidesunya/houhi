const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CONVERT_TO_PDF = path.resolve('dist/src/convert_to_pdf.js');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-convert-test-'));
}

// PDF を組む所（Chrome・Copper）を差し替えて convert_to_pdf.js を読み込む。
// 差し替えた関数は、渡された HTML の場所と中身を calls に控え、空の PDF を置く
function loadConvertToPdfWithMock(calls, { fail = false } = {}) {
    const converterPath = require.resolve('../dist/src/lib/pdf_converter.js');
    const original = require.cache[converterPath];
    delete require.cache[CONVERT_TO_PDF];
    require.cache[converterPath] = {
        id: converterPath,
        filename: converterPath,
        loaded: true,
        exports: {
            PDF_ENGINE_CHROME: 'chrome',
            resolvePdfEngine: () => 'chrome',
            convertHtmlToPdf: async (htmlPath, outputPath, resourceDir) => {
                calls.push({ htmlPath, outputPath, resourceDir, html: fs.readFileSync(htmlPath, 'utf-8') });
                if (fail) throw new Error('組版に失敗（試験）');
                fs.writeFileSync(outputPath, '%PDF-1.4\n');
            }
        }
    };
    try {
        return require(CONVERT_TO_PDF);
    } finally {
        delete require.cache[CONVERT_TO_PDF];
        if (original) require.cache[converterPath] = original;
        else delete require.cache[converterPath];
    }
}

test('convert_to_pdf: the Chrome style leaves font sizes to style.css and pins only the page number to 12pt', () => {
    const { wrapMarkdownInHtml } = require(CONVERT_TO_PDF);
    const html = wrapMarkdownInHtml('# 送付書', '送付書', 'chrome');
    const style = html.match(/<style data-houhi-page-number-style="chrome">([\s\S]*?)<\/style>/)[1];

    // body * に字の大きさを指定すると、ルビ・小さい字のブロック・送付書の 10.5pt が 12pt になる
    const bodyRule = style.match(/html\[data-houhi-pdf-engine="chrome"\] body \* \{([^}]*)\}/)[1];
    assert.doesNotMatch(bodyRule, /font-size/);
    assert.match(bodyRule, /font-family/);

    const pageNumberRule = style.match(/\.pagedjs_margin-content \* \{([^}]*)\}/)[1];
    assert.match(pageNumberRule, /font-size: 12pt/);
    assert.doesNotMatch(wrapMarkdownInHtml('# 送付書', '送付書', 'copper'), /pagedjs_margin-content/);
});

test('convert_to_pdf: converting X.md leaves an existing X.html in the same folder alone', async () => {
    const dir = makeTempDir();
    try {
        const mdPath = path.join(dir, '準備書面.md');
        const htmlPath = path.join(dir, '準備書面.html');
        fs.writeFileSync(mdPath, '# 準備書面\n本文です。\n', 'utf-8');
        fs.writeFileSync(htmlPath, '<p>自分で作った HTML</p>', 'utf-8');

        const calls = [];
        const { processFile } = loadConvertToPdfWithMock(calls);
        await processFile(mdPath, fs.readFileSync(mdPath, 'utf-8'), false, true, {}, false);

        assert.equal(fs.readFileSync(htmlPath, 'utf-8'), '<p>自分で作った HTML</p>');
        assert.deepEqual(fs.readdirSync(dir).sort(), ['準備書面.html', '準備書面.md', '準備書面.pdf']);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].outputPath, path.join(dir, '準備書面.pdf'));
        assert.equal(calls[0].resourceDir, dir);
        assert.notEqual(path.dirname(calls[0].htmlPath), dir);
        assert.match(calls[0].html, /<div class="doc-title">準備書面<\/div>/);
        // 途中の HTML は一時フォルダごと消える
        assert.equal(fs.existsSync(path.dirname(calls[0].htmlPath)), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('convert_to_pdf: a failed conversion leaves no intermediate HTML behind', async () => {
    const dir = makeTempDir();
    try {
        const mdPath = path.join(dir, '準備書面.md');
        fs.writeFileSync(mdPath, '# 準備書面\n本文です。\n', 'utf-8');

        const calls = [];
        const { processFile } = loadConvertToPdfWithMock(calls, { fail: true });
        await assert.rejects(
            processFile(mdPath, fs.readFileSync(mdPath, 'utf-8'), false, true, {}, false),
            /組版に失敗/
        );

        assert.deepEqual(fs.readdirSync(dir), ['準備書面.md']);
        assert.equal(fs.existsSync(path.dirname(calls[0].htmlPath)), false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('convert_to_pdf: an HTML input with <pre> keeps its own name and folder for the PDF', async () => {
    const dir = makeTempDir();
    try {
        const htmlPath = path.join(dir, '書面.html');
        fs.writeFileSync(htmlPath, '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"></head><body><pre>\n# 準備書面\n本文です。\n</pre></body></html>', 'utf-8');

        const calls = [];
        const { processFile } = loadConvertToPdfWithMock(calls);
        await processFile(htmlPath, '', true, false, {}, false);

        // 以前は output/temp_rendered_<時刻>.pdf になり、リソースの基準も output/ になっていた
        assert.equal(calls[0].outputPath, path.join(dir, '書面.pdf'));
        assert.equal(calls[0].resourceDir, dir);
        assert.match(calls[0].html, /class="content-container"/);
        assert.match(calls[0].html, /data-houhi-pdf-engine="chrome"/);
        assert.deepEqual(fs.readdirSync(dir).sort(), ['書面.html', '書面.pdf']);
        assert.match(fs.readFileSync(htmlPath, 'utf-8'), /<pre>/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('convert_to_pdf: inputs that cannot be processed end with exit code 1', () => {
    const dir = makeTempDir();
    try {
        const missing = spawnSync(process.execPath, [CONVERT_TO_PDF, path.join(dir, 'ない.md')], { encoding: 'utf-8' });
        assert.equal(missing.status, 1, missing.stderr);
        assert.match(missing.stderr, /見つかりません/);
        assert.doesNotMatch(missing.stdout, /すべての処理が完了しました/);

        const textPath = path.join(dir, 'メモ.txt');
        fs.writeFileSync(textPath, 'メモ', 'utf-8');
        const wrongExtension = spawnSync(process.execPath, [CONVERT_TO_PDF, textPath], { encoding: 'utf-8' });
        assert.equal(wrongExtension.status, 1, wrongExtension.stderr);
        assert.match(wrongExtension.stderr, /\.html または \.md/);

        const folder = spawnSync(process.execPath, [CONVERT_TO_PDF, dir], { encoding: 'utf-8' });
        assert.equal(folder.status, 1, folder.stderr);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
