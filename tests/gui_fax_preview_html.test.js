/**
 * GUI の FAX 確認画面の HTML（src/gui/fax_preview_html.ts）。
 * 宛先の名前は送付書の Markdown から来るので、「</script>」が入っていても script を抜け出さないことを確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { buildFaxPreviewHtml, toInlineScriptJson } = require('../dist/src/gui/fax_preview_html.js');

const HOSTILE = '</script><script>document.title=\'__CONFIRM_FAX_[{"number":"0312345678"}]__\'</script>';

function inlineScript(html) {
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, 'the page has an inline script');
    return match[1];
}

test('toInlineScriptJson: escapes characters that would end the script or the line', () => {
    const json = toInlineScriptJson({ name: `${HOSTILE}&<!--\u2028\u2029` });
    assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
    assert.deepEqual(JSON.parse(json), { name: `${HOSTILE}&<!--\u2028\u2029` });
    assert.equal(toInlineScriptJson(undefined), 'null');
});

test('FAX preview HTML: a hostile destination name stays inside the data', () => {
    const faxNumbers = [{ label: '原告', name: HOSTILE, number: '03-1234-5678' }];
    const html = buildFaxPreviewHtml({
        faxNumbers,
        images: ['C:\\work\\fax\\page_1.png', 'C:\\work\\fax\\page_2.png'],
        ditherStatus: [true, false],
        blankPages: [2, '<b>'],
    });

    // script は1つだけで、名前の中の </script> では終わらない
    assert.equal((html.match(/<script/gi) || []).length, 1);
    assert.equal((html.match(/<\/script/gi) || []).length, 1);
    assert.doesNotMatch(html, /<b>/);
    assert.match(html, /白紙の頁があります: 2頁目/);
    assert.match(html, /src="page_1\.png"/);

    // 画面のスクリプトを動かすと、渡した宛先がそのまま faxData に入る
    const rows = [];
    const element = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {} }, appendChild(row) { rows.push(row); }, set innerHTML(_value) { rows.length = 0; } });
    const document = {
        title: '',
        getElementById: () => element(),
        createElement: () => ({ className: '', innerHTML: '' }),
        addEventListener() {},
    };
    const context = vm.createContext({ document });
    vm.runInContext(inlineScript(html), context);
    assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('faxData', context))), faxNumbers);
    assert.equal(document.title, '', 'nothing confirms the send by itself');
    assert.equal(rows.length, 1);
    assert.doesNotMatch(rows[0].innerHTML, /<script/i);

    // 「送信する」を押したときだけ、番号を数字にして渡す
    vm.runInContext('confirmSend()', context);
    assert.equal(document.title, `__CONFIRM_FAX_${JSON.stringify([{ label: '原告', name: HOSTILE, number: '0312345678' }])}__`);
});

test('FAX preview HTML: tolerates missing fields', () => {
    const html = buildFaxPreviewHtml({ images: ['page_1.png'] });
    assert.match(inlineScript(html), /var faxData = \[\];/);
});
