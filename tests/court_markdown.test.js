const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { convertMarkdownToCourtHtml } = require('../dist/src/base/court_markdown.js');

// ─── 基本的な変換 ──────────────────────────────────────────

test('convertMarkdownToCourtHtml: converts heading to HTML', () => {
    const result = convertMarkdownToCourtHtml('# テスト見出し');
    assert.ok(result.includes('テスト見出し'));
});

test('convertMarkdownToCourtHtml: converts paragraph text', () => {
    const result = convertMarkdownToCourtHtml('これは本文のテストです。');
    assert.ok(result.includes('これは本文のテストです。'));
});

test('convertMarkdownToCourtHtml: renders the administrative communication without unsupported alignment text', () => {
    const markdown = fs.readFileSync(path.resolve('src/templates/訴訟.事務連絡.md'), 'utf-8');
    const result = convertMarkdownToCourtHtml(markdown);

    assert.match(result, /<div class="doc-title">事務連絡<\/div>/);
    assert.match(result, /class="right"/);
    assert.match(result, /class="left"/);
    assert.match(result, /事件番号/);
    assert.match(result, /上記事件について/);
    assert.doesNotMatch(result, /中央|--中央|AI NOTE/);
});

test('convertMarkdownToCourtHtml: converts underline inline syntax', () => {
    const result = convertMarkdownToCourtHtml('これは++重要な部分++です。');
    assert.ok(result.includes('<p>これは<span class="underline">重要な部分</span>です。</p>'));
});

test('convertMarkdownToCourtHtml: escapes text inside underline inline syntax', () => {
    const result = convertMarkdownToCourtHtml('++<重要>&確認++');
    assert.ok(result.includes('<span class="underline">&lt;重要&gt;&amp;確認</span>'));
});

test('convertMarkdownToCourtHtml: converts underline syntax in table cells', () => {
    const md = '| 項目 | 内容 |\n|:---|:---|\n| 争点 | ++投稿者の同一性++ |';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<td>争点</td>'));
    assert.ok(result.includes('<td><span class="underline">投稿者の同一性</span></td>'));
});

test('convertMarkdownToCourtHtml: keeps escaped underline delimiter literal', () => {
    const result = convertMarkdownToCourtHtml('これは\\++下線にしない\\++です。');
    assert.ok(result.includes('<p>これは++下線にしない++です。</p>'));
});

test('convertMarkdownToCourtHtml: converts aozora ruby inline syntax', () => {
    const result = convertMarkdownToCourtHtml('本件｜投稿《とうこう》は問題である。');
    assert.ok(result.includes('<p>本件<ruby>投稿<rt>とうこう</rt></ruby>は問題である。</p>'));
});

test('convertMarkdownToCourtHtml: escapes text inside ruby inline syntax', () => {
    const result = convertMarkdownToCourtHtml('｜<親文字>&《<ルビ>&》');
    assert.ok(result.includes('<ruby>&lt;親文字&gt;&amp;<rt>&lt;ルビ&gt;&amp;</rt></ruby>'));
});

test('convertMarkdownToCourtHtml: converts ruby syntax in table cells', () => {
    const md = '| 項目 | 内容 |\n|:---|:---|\n| 用語 | ｜売買契約《ばいばいけいやく》 |';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<td><ruby>売買契約<rt>ばいばいけいやく</rt></ruby></td>'));
});

test('convertMarkdownToCourtHtml: keeps escaped ruby marker literal', () => {
    const result = convertMarkdownToCourtHtml('これは\\｜投稿《とうこう》です。');
    assert.ok(result.includes('<p>これは｜投稿《とうこう》です。</p>'));
});

test('convertMarkdownToCourtHtml: converts br tags to inline line breaks', () => {
    const result = convertMarkdownToCourtHtml('1行目<br>2行目<br/>3行目<br />4行目');
    assert.ok(result.includes('<p>1行目<br>2行目<br>3行目<br>4行目</p>'));
});

test('convertMarkdownToCourtHtml: keeps HTML other than plain br tags escaped', () => {
    const result = convertMarkdownToCourtHtml('本文<br class="unsafe"><script>危険</script>');
    assert.ok(result.includes('本文&lt;br class="unsafe"&gt;&lt;script&gt;危険&lt;/script&gt;'));
});

test('convertMarkdownToCourtHtml: handles empty input', () => {
    const result = convertMarkdownToCourtHtml('');
    assert.ok(typeof result === 'string');
});

test('convertMarkdownToCourtHtml: strips HTML comments as non-printing notes', () => {
    const md = [
        '# 上告理由書',
        '',
        '<!--',
        'AI NOTE:',
        '上告受理申立て理由書とは別に作成する。',
        '-->',
        '',
        '本文です。'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('上告理由書'));
    assert.ok(result.includes('本文です。'));
    assert.ok(!result.includes('AI NOTE'));
    assert.ok(!result.includes('上告受理申立て理由書とは別に作成する'));
    assert.ok(!result.includes('&lt;!--'));
});

test('convertMarkdownToCourtHtml: handles newlines only', () => {
    const result = convertMarkdownToCourtHtml('\n\n\n');
    assert.ok(typeof result === 'string');
});

// ─── ブロック構造 ──────────────────────────────────────────

test('convertMarkdownToCourtHtml: handles ### --右 block', () => {
    const md = '### --右\n差出人名\n### --';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(typeof result === 'string');
    assert.ok(result.length > 0);
});

test('convertMarkdownToCourtHtml: handles ### --左 block', () => {
    const md = '### --左\n宛先名\n### --';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(typeof result === 'string');
    assert.ok(result.length > 0);
});

// ─── テーブル変換 ──────────────────────────────────────────

test('convertMarkdownToCourtHtml: converts table syntax', () => {
    const md = '| 列1 | 列2 |\n|:---|:---|\n| データ1 | データ2 |';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('データ1'));
    assert.ok(result.includes('データ2'));
});

// ─── リストテーブル変換 ────────────────────────────────────

test('convertMarkdownToCourtHtml: converts list-style table', () => {
    const md = '- 項目名：値';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('項目名'));
    assert.ok(result.includes('値'));
    assert.ok(result.includes('<table'));
    assert.ok(!result.includes('<ul>'));
});

test('convertMarkdownToCourtHtml: accepts asterisks and hyphens for bullet lists', () => {
    const md = '* アスタリスクの項目\n- ハイフンの項目';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<ul>'));
    assert.ok(result.includes('<li>アスタリスクの項目</li>'));
    assert.ok(result.includes('<li>ハイフンの項目</li>'));
    assert.equal((result.match(/<ul>/g) || []).length, 1);
});

test('convertMarkdownToCourtHtml: converts numbered colon rows as attachment-style list rows', () => {
    const md = [
        '# 送付書',
        '',
        '令和7年（ワ）第36723号 損害賠償等請求事件について、下記のとおり送付します。',
        '',
        '記',
        '',
        '1 乙B1号証の1ないし4写し（クリーンコピー）:各1通',
        '',
        '以上'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<table class="att">'));
    assert.ok(result.includes('<td class="col-1">乙B1号証の1ないし4写し（クリーンコピー）</td>'));
    assert.ok(result.includes('<td class="col-2">各1通</td>'));
    assert.ok(!result.includes('<h2>1　乙B1号証の1ないし4写し（クリーンコピー）:各1通</h2>'));
    assert.ok(!result.includes('</ol>\n</li>'));
});

// ─── 改ページ ──────────────────────────────────────────────

test('convertMarkdownToCourtHtml: handles page break marker', () => {
    const md = '### ---\nテキスト';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(typeof result === 'string');
});

test('convertMarkdownToCourtHtml: converts blank-space marker', () => {
    const result = convertMarkdownToCourtHtml('本文\n### -\n続き');
    assert.ok(result.includes('<div class="blank-line"></div>'));
});

test('convertMarkdownToCourtHtml: does not support legacy blank-space marker', () => {
    const result = convertMarkdownToCourtHtml('本文\n### ...\n続き');
    assert.ok(!result.includes('<div class="blank-line"></div>'));
});

test('convertMarkdownToCourtHtml: converts image syntax to centered image block', () => {
    const md = '![本件記事の表示例](images/article.png)';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<div class="image-block"><img src="images/article.png" alt="本件記事の表示例" /></div>'));
});

test('convertMarkdownToCourtHtml: escapes image attributes', () => {
    const md = '!["引用" & 説明](images/a&b.png)';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('alt="&quot;引用&quot; &amp; 説明"'));
    assert.ok(result.includes('src="images/a&amp;b.png"'));
});

test('convertMarkdownToCourtHtml: preserves list hierarchy around images', () => {
    const md = [
        '## 第1 見出し',
        '',
        '1 小見出し',
        '',
        '(1) 画像の前。',
        '',
        '![説明](images/test.jpg)',
        '',
        '(2) 画像の後。'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    const imageIndex = result.indexOf('<div class="image-block">');
    const secondItemIndex = result.indexOf('<p><span class="num">(2) </span>画像の後。</p>');
    const closeLevelThreeIndex = result.indexOf('</ol>', imageIndex);
    assert.ok(imageIndex > -1);
    assert.ok(secondItemIndex > imageIndex);
    assert.ok(closeLevelThreeIndex > secondItemIndex);
});

test('convertMarkdownToCourtHtml: converts table of contents marker', () => {
    const md = [
        '### --目次',
        '',
        '## 第1 はじめに',
        '',
        '1 概要',
        '',
        '## (1) 詳細'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<div class="toc-title">目次</div>'));
    assert.ok(result.includes('<cssj:make-toc'));
    assert.ok(result.includes('<li class="heading-item">'));
    assert.ok(result.includes('<h1>第1　はじめに</h1>'));
    assert.ok(result.includes('<h2>1　概要</h2>'));
    assert.ok(result.includes('<h3>(1)　詳細</h3>'));
});

test('convertMarkdownToCourtHtml: does not support legacy table of contents marker', () => {
    const result = convertMarkdownToCourtHtml('### 目次\n\n## 第1 はじめに');
    assert.ok(!result.includes('<cssj:make-toc'));
    assert.ok(!result.includes('<div class="toc-title">目次</div>'));
});

test('convertMarkdownToCourtHtml: converts first two marker levels to headings for toc', () => {
    const md = [
        '## 第1 本書面の要旨',
        '',
        '1 原告らは代表者ではない。',
        '',
        '2 任意的訴訟担当',
        '',
        '3 本文として扱われる番号行である。',
        '',
        '(1) これは本文階層である。'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('<h1>第1　本書面の要旨</h1>'));
    assert.ok(!result.includes('<h2>1　原告らは代表者ではない。</h2>'));
    assert.ok(result.includes('<p><span class="num">1　</span>原告らは代表者ではない。</p>'));
    assert.ok(result.includes('<h2>2　任意的訴訟担当</h2>'));
    assert.ok(!result.includes('<h2>3　本文として扱われる番号行である。</h2>'));
    assert.ok(result.includes('<p><span class="num">3　</span>本文として扱われる番号行である。</p>'));
    assert.ok(!result.includes('<h3>(1)　これは本文階層である。</h3>'));
    assert.ok(result.includes('<p><span class="num">(1) </span>これは本文階層である。</p>'));
});

// ─── 複合文書 ──────────────────────────────────────────────

test('convertMarkdownToCourtHtml: handles court document structure', () => {
    const md = [
        '# 準備書面',
        '',
        '### --右',
        '令和7年3月31日',
        '### --',
        '',
        '## 第1 はじめに',
        '',
        '## 1 概要',
        '',
        '原告は以下の通り主張する。',
        '',
        '## (1) 詳細',
        '',
        'テスト本文。'
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(result.includes('準備書面'));
    assert.ok(result.includes('原告は以下の通り主張する'));
});

// ─── 特殊文字 ──────────────────────────────────────────────

test('convertMarkdownToCourtHtml: handles special markdown chars', () => {
    const md = '**太字テスト**と*斜体テスト*';
    const result = convertMarkdownToCourtHtml(md);
    assert.ok(typeof result === 'string');
});

// ─── 表と当事者欄の組み方 ──────────────────────────────────

test('convertMarkdownToCourtHtml: header pipe table uses its own fixed layout, not the shared info widths', () => {
    const md = [
        '| 甲号証 | 題名（見出し） | 執筆者等 |',
        '| :--- | :--- | :--- |',
        '| 甲1 | 長い題名の記事がここに入ります。長い題名の記事がここに入ります。 | 取材班 |',
        '| 甲2 | 短い題名 | 取材班 |',
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.match(result, /<table class="has-header fixed">/);
    assert.match(result, /<colgroup>(<col style="width:[0-9.]+%">){3}<\/colgroup>/);
    assert.doesNotMatch(result, /info default-info has-header/);
    // 共有の info 表の列幅（em 固定）が見出し付きの表から計算されていないこと
    assert.doesNotMatch(result, /table\.default-info td\.col-2/);
    // 長い題名の列が最も広く配分されること
    const widths = [...result.matchAll(/<col style="width:([0-9.]+)%">/g)].map(m => Number(m[1]));
    assert.ok(widths[1] > widths[0] && widths[1] > widths[2], widths.join(','));
});

test('convertMarkdownToCourtHtml: name column in a right block has no trailing slack', () => {
    const md = '### --右\n〒100-0001\n東京都千代田区千代田1丁目1番1号\n- 上告人:甲野　太郎\n### --';
    const result = convertMarkdownToCourtHtml(md);
    assert.match(result, /table\.right-info td\.col-2 \{ width: 5em; white-space: nowrap; \}/);
});

test('convertMarkdownToCourtHtml: phone and fax in a party block become separate lines', () => {
    const md = '### --右\n〒100-0001\n- 上告人兼上告受理申立人:甲野　太郎\n- 電話:000-0000-0000\n- FAX:000-0000-0001\n### --';
    const result = convertMarkdownToCourtHtml(md);
    assert.match(result, /<p class="contact">電話 000-0000-0000<\/p>/);
    assert.match(result, /<p class="contact">FAX 000-0000-0001<\/p>/);
    assert.doesNotMatch(result, /<td class="col-1">電話<\/td>/);
    // 氏名の列幅が電話番号に引きずられないこと
    assert.match(result, /table\.right-info td\.col-2 \{ width: 5em; white-space: nowrap; \}/);
});

test('convertMarkdownToCourtHtml: several names separated by 、 in a party block stay a party row', () => {
    // 以前は読点のせいで地の文とみなされ、「• 原告:…」の箇条書きになり、続く被告の行も字下げされた
    const left = convertMarkdownToCourtHtml('### --左\n令和〇年（ワ）第〇〇号　〇〇請求事件\n- 原告:甲野　太郎、乙野　花子\n- 被告:丙野　三郎\n### --');
    assert.doesNotMatch(left, /<ul>|<li>/);
    assert.match(left, /<td class="col-1">原告<\/td>\s*<td class="col-2">甲野　太郎、乙野　花子<\/td>/);
    assert.match(left, /<td class="col-1">被告<\/td>\s*<td class="col-2">丙野　三郎<\/td>/);
    assert.equal((left.match(/<table/g) || []).length, 1, 'both rows are in one table');
    // 名前の列の幅は、並べた名前の長さで測る
    assert.match(left, /table\.left-info td\.col-2 \{ width: 12em; \}/);

    const right = convertMarkdownToCourtHtml('### --右\n〒100-0001\n東京都千代田区千代田1丁目1番1号\n- 原告:甲野　太郎、乙野　花子\n### --');
    assert.doesNotMatch(right, /<ul>|<li>/);
    assert.match(right, /<td class="col-1">原告<\/td>\s*<td class="col-2">甲野　太郎、乙野　花子<\/td>/);
});

test('convertMarkdownToCourtHtml: contact lines sit right under the party table and the gap comes after them', () => {
    // 報告（2026-12-20）: 電話・FAX で終わる左寄せの欄に、次の左寄せの欄がくっついた。空行を入れても変わらなかった
    const md = [
        '### --左',
        '- 住所:〒100-0001　東京都千代田区千代田1丁目1番1号',
        '- 送達場所:〒100-0003　東京都千代田区一ツ橋1丁目1番1号（就業場所）',
        '- 電話:03-0000-0000（直通）',
        '- FAX:03-0000-0001',
        '### --',
        '',
        '',
        '### --左',
        '- 原審債務者:株式会社〇〇',
        '- 代表者代表取締役:乙野　次郎',
        '### --',
    ].join('\n');
    const html = convertMarkdownToCourtHtml(md);
    // 連絡先が続く表は下の間を取らない
    assert.match(html, /<table class="info left-info with-contact">/);
    // 欄の最後の連絡先の行に印が付き、そこで欄の後ろの間を取る
    assert.match(html, /<p class="contact">電話 03-0000-0000（直通）<\/p>\s*<p class="contact contact-end">FAX 03-0000-0001<\/p>\s*<\/div>/);
    // 次の欄の表には連絡先がないので印は付かない
    assert.match(html, /<table class="info left-info">\s*<tr>\s*<td class="col-1">原審債務者<\/td>/);

    const css = fs.readFileSync(path.join(__dirname, '../src/base/style.css'), 'utf8');
    assert.match(css, /table\.info\.with-contact \{\s*margin-bottom: 0;/);
    assert.match(css, /\.left p\.contact-end \{\s*padding-bottom: 1\.618em;/);
    assert.match(css, /\.right p\.contact-end \{\s*margin-bottom: 1\.618em;/);
});

test('convertMarkdownToCourtHtml: a party after contact lines in the same block gets the gap; a right block ending with contacts does not', () => {
    const left = convertMarkdownToCourtHtml('### --左\n- 抗告人:甲野　太郎\n- 電話:03-0000-0000\n- 相手方:株式会社〇〇\n### --');
    assert.match(left, /<p class="contact contact-end">電話 03-0000-0000<\/p>\s*<table class="info left-info">/);

    const right = convertMarkdownToCourtHtml('### --右\n〒100-0001\n- 抗告人:甲野　太郎\n- 電話:03-0000-0000\n- FAX:03-0000-0001\n〒100-0004\n- 相手方:株式会社〇〇\n- 電話:03-0000-0002\n### --');
    assert.match(right, /<p class="contact contact-end">FAX 03-0000-0001<\/p>\s*<p>〒100-0004<\/p>/);
    // 右寄せの欄は欄の下に間があるので、欄の終わりの連絡先には印を付けない
    assert.match(right, /<p class="contact">電話 03-0000-0002<\/p>\s*<\/div>/);
});

test('convertMarkdownToCourtHtml: a party table wider than the text block lets the value column wrap, not the label', () => {
    // Copper PDF は版面より広い表で nowrap の項目名まで縮め、「代表者代表取締／役」と折り返した
    const html = convertMarkdownToCourtHtml('### --左\n- 代表者代表取締役:乙野　次郎\n- 送達場所:〒100-0003　東京都千代田区一ツ橋1丁目1番1号　一ツ橋ビル5階（就業場所）\n### --');
    assert.match(html, /table\.left-info td\.col-1 \{ width: 9em; \}/);
    assert.match(html, /table\.left-info td\.col-2 \{ width: auto; white-space: normal; \}/);

    const narrow = convertMarkdownToCourtHtml('### --左\n- 原告:甲野　太郎\n- 被告:乙野　次郎\n### --');
    assert.match(narrow, /table\.left-info td\.col-2 \{ width: 6em; \}/);
});

test('convertMarkdownToCourtHtml: colon lines with 、 or 。 outside party blocks, and sentences inside them, stay prose', () => {
    const body = convertMarkdownToCourtHtml('- 注意：書面は、期日の1週間前までに出す');
    assert.match(body, /<li>注意：書面は、期日の1週間前までに出す<\/li>/);
    assert.doesNotMatch(body, /<table/);

    const sentence = convertMarkdownToCourtHtml('### --左\n- 備考:この欄は空けておく。\n### --');
    assert.match(sentence, /<li>備考:この欄は空けておく。<\/li>/);
    assert.doesNotMatch(sentence, /<table/);
});

// ─── 小さい字のブロック（### --小） ─────────────────────────

test('convertMarkdownToCourtHtml: ### --小 wraps the range in div.small and closes it at ### --', () => {
    const md = [
        '本文の段落です。',
        '',
        '### --小',
        '',
        '- 注の1つ目',
        '- 注の2つ目',
        '',
        '| 号証 | 表示 |',
        '| :--- | :--- |',
        '| 甲1 | 長い表示の文言がここに入ります。長い表示の文言がここに入ります。 |',
        '',
        '### --',
        '',
        '後ろの段落です。',
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    const open = result.indexOf('<div class="small">');
    const close = result.indexOf('</div>', open);
    assert.ok(open >= 0 && close > open, result);
    const inside = result.slice(open, close);
    // 注の箇条書きと表はブロックの中、前後の段落は外
    assert.match(inside, /<ul>[\s\S]*注の2つ目[\s\S]*<\/ul>/);
    assert.match(inside, /<table class="has-header fixed">[\s\S]*<\/table>/);
    assert.ok(result.indexOf('本文の段落です。') < open);
    assert.ok(result.indexOf('後ろの段落です。') > close);
    // マーカーが見出しや本文として残らないこと
    assert.doesNotMatch(result, /--小/);
});

test('convertMarkdownToCourtHtml: a table inside ### --小 gets more room for the long column', () => {
    const table = [
        '| 号証 | 掲載日 | 表示 | 法益 |',
        '| :--- | :--- | :--- | :--- |',
        '| 甲1 | 10月11日 | ' + '長い表示の文言がここに入ります。'.repeat(6) + ' | ①②③④ |',
    ];
    const widthsOf = (html) => [...html.matchAll(/<col style="width:([0-9.]+)%">/g)].map(m => Number(m[1]));
    const normal = widthsOf(convertMarkdownToCourtHtml(table.join('\n')));
    const small = widthsOf(convertMarkdownToCourtHtml(['### --小', '', ...table, '', '### --'].join('\n')));
    assert.equal(normal.length, 4);
    assert.equal(small.length, 4);
    // 短い列は字数で決まる幅のままなので、小さい字では割合が下がり、長い列の割合が上がる
    assert.ok(small[0] < normal[0], `${small[0]} < ${normal[0]}`);
    assert.ok(small[2] > normal[2], `${small[2]} > ${normal[2]}`);
});

test('convertMarkdownToCourtHtml: ### --小 left open is closed before ### --縦 and at the end', () => {
    const md = [
        '### --横',
        '',
        '# 別紙1　目録',
        '',
        '### --小',
        '',
        '| 号証 | 表示 |',
        '| :--- | :--- |',
        '| 甲1 | 表示の文言 |',
        '',
        '### --縦',
        '',
        '# 別紙2',
    ].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    const land = result.indexOf('<div class="landscape">');
    const small = result.indexOf('<div class="small">');
    const tableEnd = result.indexOf('</table>');
    const firstClose = result.indexOf('</div>', tableEnd);
    const secondClose = result.indexOf('</div>', firstClose + 1);
    assert.ok(land >= 0 && small > land && tableEnd > small, result);
    // 小さい字のブロック、横置きの順に閉じ、別紙2はその後
    assert.ok(firstClose > tableEnd && secondClose > firstClose, result);
    assert.ok(result.indexOf('別紙2') > secondClose, result);

    const open = convertMarkdownToCourtHtml(['### --小', '', '注だけの段落です。'].join('\n'));
    assert.equal((open.match(/<div class="small">/g) || []).length, 1);
    assert.equal((open.match(/<\/div>/g) || []).length, 1);
});

// ─── 表・階層・ブロックの閉じ方 ──────────────────────────────

// <ol> と </ol> の数、<li> と </li> の数、<div> と </div> の数がそれぞれ合っているか
function assertBalanced(html) {
    for (const tag of ['ol', 'li', 'ul', 'div', 'table']) {
        const opened = (html.match(new RegExp(`<${tag}[ >]`, 'g')) || []).length;
        const closed = (html.match(new RegExp(`</${tag}>`, 'g')) || []).length;
        assert.equal(closed, opened, `<${tag}> の開きと閉じの数が合わない\n${html}`);
    }
}

test('convertMarkdownToCourtHtml: a document that starts at a deeper level closes only the lists it opened', () => {
    // 「1 …」で始まる文書は <ol> を1つしか開かない。以前は階層の数（2回）閉じていた
    const fromLevel2 = convertMarkdownToCourtHtml(['1 請求の趣旨', '本文です。', '以上'].join('\n'));
    assertBalanced(fromLevel2);
    assert.equal((fromLevel2.match(/<\/ol>/g) || []).length, 1, fromLevel2);

    const fromLevel3 = convertMarkdownToCourtHtml(['(1) 括弧の番号で始める。', '(2) 次の項目。', '# 別紙'].join('\n'));
    assertBalanced(fromLevel3);
});

test('convertMarkdownToCourtHtml: going up past the level the document started at opens that list', () => {
    // 以前は </li><li> だけが出て、「第1」が <ol> の外の <li> になっていた
    const result = convertMarkdownToCourtHtml(['(1) 括弧の番号で始める。', '第1 見出しに上がる', '1 本文の項目。'].join('\n'));
    assertBalanced(result);
    const lvl3Close = result.indexOf('</ol>');
    const lvl1Open = result.indexOf('<ol class="lvl1">');
    assert.ok(lvl3Close >= 0 && lvl1Open > lvl3Close, result);
    assert.ok(result.indexOf('<h1>第1　見出しに上がる</h1>') > lvl1Open, result);
});

test('convertMarkdownToCourtHtml: every template renders with balanced list, table and block tags', () => {
    const dir = path.resolve('src/templates');
    for (const name of fs.readdirSync(dir).filter(file => file.endsWith('.md'))) {
        const html = convertMarkdownToCourtHtml(fs.readFileSync(path.join(dir, name), 'utf-8'));
        try {
            assertBalanced(html);
        } catch (err) {
            throw new Error(`${name}: ${err.message.split('\n')[0]}`);
        }
    }
});

test('convertMarkdownToCourtHtml: a block marker closes an open evidence table in place', () => {
    const evidence = ['|号証|標目|立証趣旨|', '|:---|:---|:---|', '|甲1|契約書|契約の成立|'];
    // 以前は ### --右 が証拠説明書の表を閉じず、表が右寄せの欄の後ろへ出た
    const beforeRight = convertMarkdownToCourtHtml(['# 証拠説明書', ...evidence, '### --右', '- 原告: 甲野　太郎', '### --', '以上'].join('\n'));
    assertBalanced(beforeRight);
    assert.ok(beforeRight.indexOf('</table>') < beforeRight.indexOf('<div class="right">'), beforeRight);

    // 小さい字のブロックと横置きの頁の中の表は、ブロックの中で閉じる
    const inSmall = convertMarkdownToCourtHtml(['### --小', ...evidence, '### --', '本文'].join('\n'));
    assert.ok(inSmall.indexOf('<table class="evidence">') < inSmall.indexOf('</div>'), inSmall);
    assert.ok(inSmall.indexOf('</table>') < inSmall.indexOf('</div>'), inSmall);
    const inLandscape = convertMarkdownToCourtHtml(['### --横', ...evidence, '### --縦', '本文'].join('\n'));
    assert.ok(inLandscape.indexOf('</table>') < inLandscape.indexOf('</div>'), inLandscape);
});

test('convertMarkdownToCourtHtml: an item table and an evidence table next to each other keep their order', () => {
    const evidence = ['|号証|標目|立証趣旨|', '|:---|:---|:---|', '|甲1|契約書|契約の成立|'];
    // 以前は項目表が「見出し付きの表」になり、証拠説明書の表が次の段落の後ろへ出た
    const infoFirst = convertMarkdownToCourtHtml(['- 事件番号：令和8年(ワ)第1号', ...evidence, '本文1', '本文2'].join('\n'));
    assert.match(infoFirst, /<table class="info default-info">/);
    assert.doesNotMatch(infoFirst, /has-header/);
    assert.ok(infoFirst.indexOf('<table class="evidence">') < infoFirst.indexOf('<p>本文1</p>'), infoFirst);

    const evidenceFirst = convertMarkdownToCourtHtml([...evidence, '- 附属書類：1通', '本文'].join('\n'));
    assert.ok(evidenceFirst.indexOf('<table class="evidence">') < evidenceFirst.indexOf('<table class="info default-info">'), evidenceFirst);
});

test('convertMarkdownToCourtHtml: a party block left open is closed at the end', () => {
    const right = convertMarkdownToCourtHtml(['# 準備書面', '### --右', '- 原告: 甲野　太郎'].join('\n'));
    assertBalanced(right);
    assert.ok(right.trimEnd().endsWith('</div>'), right);

    // 左寄せの欄が連絡先で終わるときは、### -- で閉じたときと同じ印を付ける
    const left = convertMarkdownToCourtHtml(['### --左', '- 原告: 甲野　太郎', '- 電話: 03-0000-0000'].join('\n'));
    assertBalanced(left);
    assert.match(left, /<p class="contact contact-end">電話 03-0000-0000<\/p>\n<\/div>/);
});

test('convertMarkdownToCourtHtml: a numbered attachment heading gives its table the attachment widths', () => {
    // 「## 5 添付書類」の下の表は att で組む。以前は列幅だけが項目表（default-info）のほうへ入っていた
    const md = ['## 5 添付書類', '', '- 開示（不開示）通知書写し:1通', '- 開示申出書写し:1通', '', '以上'].join('\n');
    const result = convertMarkdownToCourtHtml(md);
    assert.match(result, /<table class="att">/);
    assert.match(result, /table\.att td\.col-1 \{ width: [\d.]+em; \}/);
    assert.match(result, /table\.att td\.col-2 \{ width: [\d.]+em; \}/);
    assert.doesNotMatch(result, /table\.default-info/);

    // 番号のない見出し（# 附属書類）と同じ列幅になる
    const plain = convertMarkdownToCourtHtml(md.replace('## 5 添付書類', '# 添付書類'));
    const widths = html => (html.match(/table\.att td\.col-\d \{[^}]*\}/g) || []).join('\n');
    assert.equal(widths(result), widths(plain));
});
