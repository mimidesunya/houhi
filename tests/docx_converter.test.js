const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { xml2js } = require('xml-js');

const {
    parseCourtInline,
    parseCourtMarkdown
} = require('../dist/src/lib/court_document_model.js');
const {
    buildCourtDocxBuffer,
    convertCourtMarkdownToDocx
} = require('../dist/src/lib/docx_converter.js');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-docx-'));
}

function unzipBuffer(buffer) {
    return new AdmZip(buffer);
}

function assertValidXmlParts(zip) {
    for (const entry of zip.getEntries()) {
        if (!entry.entryName.endsWith('.xml') && !entry.entryName.endsWith('.rels')) continue;
        assert.doesNotThrow(
            () => xml2js(zip.readAsText(entry), { compact: false }),
            `invalid XML: ${entry.entryName}`
        );
    }
}

function readAllXmlParts(zip) {
    return zip.getEntries()
        .filter(entry => entry.entryName.endsWith('.xml') || entry.entryName.endsWith('.rels'))
        .map(entry => zip.readAsText(entry))
        .join('\n');
}

test('parseCourtInline: preserves underline, ruby, line breaks, and escaped markers', () => {
    const runs = parseCourtInline('本文++重要++｜投稿《とうこう》<br>次行\\++字面\\++');
    assert.deepEqual(runs, [
        { type: 'text', text: '本文' },
        { type: 'text', text: '重要', underline: true },
        { type: 'text', text: '投稿', rubyText: 'とうこう' },
        { type: 'break' },
        { type: 'text', text: '次行++字面++' }
    ]);
});

test('parseCourtMarkdown: maps HOUHI structures to editable document blocks', () => {
    const markdown = [
        '# 準備書面',
        '### --右',
        '令和8年8月5日',
        '原告　甲野太郎',
        '### --',
        '### --目次',
        '## 第1　請求原因',
        '1　概要',
        '(1) 詳細。',
        '* 箇条書き',
        '| 項目 | 内容 |',
        '|:---|:---|',
        '| 争点 | ++重要++ |',
        '### --別紙--',
        '以上'
    ].join('\n');
    const model = parseCourtMarkdown(markdown);

    assert.equal(model.title, '準備書面');
    assert.ok(model.blocks.some(block => block.type === 'toc'));
    assert.ok(model.blocks.some(block => block.type === 'paragraph' && block.kind === 'date' && block.alignment === 'right'));
    assert.ok(model.blocks.some(block => block.type === 'paragraph' && block.kind === 'heading' && block.headingLevel === 1));
    assert.ok(model.blocks.some(block => block.type === 'paragraph' && block.kind === 'bullet'));
    assert.ok(model.blocks.some(block => block.type === 'table' && block.headerRow));
    assert.ok(model.blocks.some(block => block.type === 'paragraph' && block.pageBreakBefore));
    assert.ok(model.blocks.some(block => block.type === 'paragraph' && block.kind === 'end' && block.alignment === 'right'));
});

test('buildCourtDocxBuffer: creates valid A4 WordprocessingML without open-time field updates or external references', async () => {
    const markdown = [
        '# 準備書面',
        '### --目次',
        '## 第1　争点',
        '1　概要',
        '本文++重要++です。',
        '* 確認事項',
        '| 項目 | 内容 |',
        '|:---|:---|',
        '| 争点 | 説明 |',
        '### --別紙--',
        '以上'
    ].join('\n');
    const model = parseCourtMarkdown(markdown);
    const result = await buildCourtDocxBuffer(model, process.cwd());
    const zip = unzipBuffer(result.buffer);
    const entries = new Set(zip.getEntries().map(entry => entry.entryName));

    for (const required of [
        '[Content_Types].xml',
        '_rels/.rels',
        'word/document.xml',
        'word/styles.xml',
        'word/settings.xml',
        'word/numbering.xml',
        'word/footer1.xml',
        'word/_rels/document.xml.rels'
    ]) {
        assert.ok(entries.has(required), required);
    }
    assertValidXmlParts(zip);

    const documentXml = zip.readAsText('word/document.xml');
    const stylesXml = zip.readAsText('word/styles.xml');
    const settingsXml = zip.readAsText('word/settings.xml');
    const footerXml = zip.readAsText('word/footer1.xml');
    const allXml = readAllXmlParts(zip);

    assert.match(documentXml, /w:pgSz w:w="11906" w:h="16838"/);
    assert.match(documentXml, /w:pgMar w:top="1984" w:right="1134" w:bottom="1531" w:left="1701"/);
    assert.match(documentXml, /w:instrText[^>]*>TOC/);
    assert.match(documentXml, /w:pageBreakBefore/);
    assert.match(documentXml, /w:tblW w:type="dxa" w:w="9071"/);
    assert.match(documentXml, /w:numPr/);
    assert.match(stylesXml, /MS Mincho/);
    assert.match(stylesXml, /w:sz w:val="24"/);
    assert.equal(/<w:updateFields\b/.test(settingsXml), false);
    assert.match(footerXml, /PAGE/);
    assert.equal(/TargetMode="External"/.test(allXml), false);
    assert.equal(/vbaProject|attachedTemplate/i.test([...entries].join('\n') + allXml), false);
    assert.equal(/<w:instrText[^>]*>\s*(?:INCLUDETEXT|INCLUDEPICTURE|LINK|DDE(?:AUTO)?|DATABASE|RD)\b/i.test(allXml), false);
});

test('buildCourtDocxBuffer: keeps PAGE without requesting field updates when there is no TOC', async () => {
    const result = await buildCourtDocxBuffer(parseCourtMarkdown('# 準備書面\n\n本文です。'), process.cwd());
    const zip = unzipBuffer(result.buffer);

    assert.equal(/<w:updateFields\b/.test(zip.readAsText('word/settings.xml')), false);
    assert.equal(/>TOC\b/.test(zip.readAsText('word/document.xml')), false);
    assert.match(zip.readAsText('word/footer1.xml'), /<w:instrText[^>]*>PAGE<\/w:instrText>/);
});

test('buildCourtDocxBuffer: embeds only local in-folder images and records safe warnings', async (t) => {
    const tempRoot = makeTempDir();
    t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(path.join(tempRoot, 'inside.png'), png);
    const outsidePath = `${tempRoot}-outside.png`;
    fs.writeFileSync(outsidePath, png);
    t.after(() => fs.rmSync(outsidePath, { force: true }));

    const model = parseCourtMarkdown([
        '# 画像確認',
        '![内部](inside.png)',
        '![外部URL](https://example.com/image.png)',
        `![外側](../${path.basename(outsidePath)})`
    ].join('\n'));
    const result = await buildCourtDocxBuffer(model, tempRoot);
    const zip = unzipBuffer(result.buffer);
    const entries = zip.getEntries().map(entry => entry.entryName);
    const rels = zip.readAsText('word/_rels/document.xml.rels');

    assert.equal(entries.filter(name => /^word\/media\/[^/]+$/.test(name)).length, 1);
    assert.deepEqual(result.warnings.map(warning => warning.code), ['unsafe-image-path', 'unsafe-image-path']);
    assert.equal(rels.includes('https://example.com'), false);
    assert.equal(rels.includes('outside.png'), false);
    assert.equal(rels.includes('TargetMode="External"'), false);
});

test('buildCourtDocxBuffer: represents evidence cell continuations as vertical merges', async () => {
    const model = parseCourtMarkdown([
        '# 証拠説明書',
        '| 号証 | 標目 | 原本・写し | 作成年月日 | 作成者 | 立証趣旨 |',
        '|:---|:---|:---|:---|:---|:---|',
        '| 甲1 | 契約書 | 写し | 令和8年1月1日 | 原告 | 契約成立 |',
        '|  | 追補 |  |  |  | 補足 |'
    ].join('\n'));
    const result = await buildCourtDocxBuffer(model, process.cwd());
    const documentXml = unzipBuffer(result.buffer).readAsText('word/document.xml');

    assert.match(documentXml, /w:vMerge w:val="restart"/);
    assert.match(documentXml, /w:vMerge w:val="continue"/);
});

test('convertCourtMarkdownToDocx: writes atomically and never overwrites an existing Word file', async (t) => {
    const tempRoot = makeTempDir();
    t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
    const markdownPath = path.join(tempRoot, '準備書面.md');
    const markdown = '# 準備書面\n\n本文です。';
    fs.writeFileSync(markdownPath, markdown, 'utf-8');
    const desiredPath = path.join(tempRoot, '準備書面.docx');

    const first = await convertCourtMarkdownToDocx(markdown, desiredPath, tempRoot, '準備書面');
    const second = await convertCourtMarkdownToDocx(markdown, desiredPath, tempRoot, '準備書面');

    assert.equal(first.outputPath, desiredPath);
    assert.equal(second.outputPath, path.join(tempRoot, '準備書面_2.docx'));
    assert.ok(fs.statSync(first.outputPath).size > 1000);
    assert.ok(fs.statSync(second.outputPath).size > 1000);
    assert.equal(fs.readFileSync(markdownPath, 'utf-8'), markdown);
    assert.equal(fs.readdirSync(tempRoot).some(name => name.endsWith('.tmp')), false);
});

// ─── HTML 側（court_markdown.ts）と同じ見分け方 ──────────────

const textOf = block => (block.runs || []).map(run => run.text || '').join('');

test('parseCourtMarkdown: ### --横・### --縦・### --小 are block markers, not the title', () => {
    const model = parseCourtMarkdown([
        '# 準備書面',
        '本文です。',
        '### --小',
        '注の段落です。',
        '### --',
        '### --横',
        '別紙の本文です。',
        '### --縦',
        '続きの本文です。',
    ].join('\n'));

    // 以前は印がそのまま題名になり、題が「--縦」になっていた
    assert.equal(model.title, '準備書面');
    assert.equal(model.blocks.filter(block => block.kind === 'title').length, 1);
    assert.equal(model.blocks.some(block => /--/.test(textOf(block))), false);
    // 横置きの範囲は、前後で改頁する
    const kinds = model.blocks.map(block => block.kind);
    assert.deepEqual(kinds, ['title', 'body', 'body', 'break', 'body', 'break', 'body']);
    assert.equal(model.blocks[3].pageBreakBefore, true);
    assert.equal(textOf(model.blocks[4]), '別紙の本文です。');
});

test('parseCourtMarkdown: a sentence with a colon is not an item table', () => {
    const model = parseCourtMarkdown([
        '- 原告は、次のとおり主張する：被告の主張は失当である。',
        '- 事件番号：令和○年（ワ）第○号',
        '### --左',
        '- 原告：甲野　太郎、乙野　花子',
        '### --',
    ].join('\n'));

    // 読点・句点のある行は地の文（箇条書き）。当事者欄では、値に読点で名前を並べても表のまま
    assert.equal(model.blocks[0].type, 'paragraph');
    assert.equal(model.blocks[0].kind, 'bullet');
    assert.equal(model.blocks[1].type, 'table');
    assert.equal(model.blocks[1].rows.length, 1);
    assert.equal(model.blocks[2].type, 'table');
    assert.equal(textOf(model.blocks[2].rows[0][1]), '甲野　太郎、乙野　花子');
});

test('parseCourtMarkdown: evidence tables, attachment headings and level markers follow the HTML side', () => {
    const general = parseCourtMarkdown(['| 甲号証 | 枚数 |', '| :--- | :--- |', '| 甲1 | 3 |'].join('\n'));
    assert.equal(general.blocks[0].evidence, false);
    const evidence = parseCourtMarkdown(['| 号証 | 標目 | 立証趣旨 |', '| :--- | :--- | :--- |', '| 甲1 | 契約書 | 契約の成立 |'].join('\n'));
    assert.equal(evidence.blocks[0].evidence, true);

    for (const heading of ['附属書類', '証拠書類', '添付書類', '添付資料']) {
        const model = parseCourtMarkdown([`## 5 ${heading}`, '- 委任状：1通'].join('\n'));
        assert.equal(model.blocks[1].type, 'table');
        assert.equal(model.blocks[1].attachment, true, heading);
    }
    assert.equal(parseCourtMarkdown(['## 5 当事者', '- 原告：甲野'].join('\n')).blocks[1].attachment, false);

    // 大文字で始まる文は、a・b の階層（小文字だけ）にしない。以前は「X」が番号になり、5段下げられていた
    const prose = parseCourtMarkdown('X 社の代表者は被告である。').blocks[0];
    assert.equal(textOf(prose), 'X 社の代表者は被告である。');
    assert.equal(prose.indentLevel, 0);
    const lower = parseCourtMarkdown('a 小文字の階層です。').blocks[0];
    assert.equal(textOf(lower), 'a　小文字の階層です。');
    assert.equal(lower.indentLevel, 5);
});
