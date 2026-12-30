/**
 * PDF変換ツール。
 *
 * HTML または Markdown を、裁判文書向けレイアウトの PDF に変換します。
 * HTML 内に `<pre>` がある場合は、事前に Markdown レンダリングを行ってから PDF 化します。
 *
 * 入力:
 * - `.html`
 * - `.md`
 * - 引数なしの場合はクリップボード内容
 *
 * 出力:
 * - 入力ファイルがある場合は、原則として入力ファイルと同じ場所に `.pdf` を作成します。
 * - テンプレートやクリップボード入力時は `output/` を使用します。
 * - 変換の途中で使う `.html` は一時フォルダに作り、変換後に消します（入力と同じフォルダの同名の `.html` には触りません）。
 * - 入力が見つからない・拡張子が違う・変換に失敗したものが1つでもあれば、終了コード 1 で終わります（残りの入力は処理します）。
 *
 * 補足:
 * - 既定では、変換後に PDF を開きません。`--open` を付けると、生成した PDF を既定アプリまたはブラウザで開きます（GUI は `--open` を付けて呼び出します）。
 * - CSS やテンプレートは `src/base/` を基準に参照します。
 * - PDF 生成エンジンは Copper PDF または Chrome を選択できます（既定は Chrome）。Chrome は手元のパソコンの中で組みますが、
 *   Copper PDF（`--copper`）は接続先が既定の公開サーバー（ctip://cti.li/）のままだと、書類の HTML をそのサーバーへ送って組みます（ログにも出します）。
 * - 提出前チェック（Web 版の PDF 画面と同じ）で見つかった問題を、行番号つきで標準エラーに警告します。変換は続けます。
 *   見るのは、【要確認】と〇〇の残り、証拠説明書の作成年月日の西暦（`2024年3月1日`、`2026-09-22` など）、
 *   号証番号の飛び・重複、当事者欄（`### --左`）と差出人欄（`### --右`）の名前の食い違いです。
 *
 * 使い方:
 *   node dist/src/convert_to_pdf.js [--pdf-engine=copper|chrome] [--open] <入力ファイルパス(.html または .md)>
 *   node dist/src/convert_to_pdf.js --chrome <入力ファイルパス>
 *   node dist/src/convert_to_pdf.js --copper <入力ファイルパス>
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const clipboardy = require('clipboardy');
const { PDF_ENGINE_CHROME, convertHtmlToPdf, resolvePdfEngine } = require('./lib/pdf_converter');
const { renderPreTags } = require('./lib/markdown_renderer');

// 設定
const BASE_DIR = __dirname;
const PROJECT_ROOT = path.dirname(BASE_DIR);

// デフォルト値
const DEFAULT_TEMPLATE_DIR = path.join(BASE_DIR, 'base');
const DEFAULT_OUTPUT_DIR = path.join(PROJECT_ROOT, 'output');
const DEFAULT_MAIN_HTML = 'base.html';

// 字の大きさはここで指定しない。body * に 12pt を指定すると、ルビ（rt の 50%）・小さい字のブロック（### --小）・
// 送付書の 10.5pt（style.css と court_markdown.ts）より強く、全部 12pt になる。頁番号だけ 12pt に留める
const CHROME_PAGE_NUMBER_STYLE = `<style data-houhi-page-number-style="chrome">
html[data-houhi-pdf-engine="chrome"],
html[data-houhi-pdf-engine="chrome"] body,
html[data-houhi-pdf-engine="chrome"] body * {
    font-family: "NotoSerifJP-Regular", "MS Mincho", "Hiragino Mincho ProN", serif;
}

html[data-houhi-pdf-engine="chrome"] .pagedjs_margin-content,
html[data-houhi-pdf-engine="chrome"] .pagedjs_margin-content * {
    font-size: 12pt;
}

body::before {
    content: none !important;
    display: none !important;
}

@media print {
    html[data-houhi-pdf-engine="chrome"] body::before {
        content: none !important;
        display: none !important;
    }
}

@page {
    size: A4;
    counter-increment: page 1;
}
</style>`;

function getPdfEngineHeadMarkup(engine) {
    if (engine === PDF_ENGINE_CHROME) {
        return `\n    ${CHROME_PAGE_NUMBER_STYLE.replace(/\n/g, '\n    ')}`;
    }
    return '';
}

function applyPdfEngineHtml(htmlContent, engine) {
    const attrs = `data-houhi-pdf-engine="${engine}"`;
    let nextContent = htmlContent;

    if (/<html\b[^>]*>/i.test(nextContent)) {
        nextContent = nextContent.replace(/<html\b([^>]*)>/i, (match, attrText) => {
            if (/\bdata-houhi-pdf-engine\s*=/.test(attrText)) {
                return match.replace(/\bdata-houhi-pdf-engine\s*=\s*(["']).*?\1/i, attrs);
            }
            return `<html${attrText} ${attrs}>`;
        });
    } else {
        nextContent = `<html lang="ja" ${attrs}>${nextContent}</html>`;
    }

    if (engine !== PDF_ENGINE_CHROME || nextContent.includes('data-houhi-page-number-style="chrome"')) {
        return nextContent;
    }

    if (/<\/head>/i.test(nextContent)) {
        return nextContent.replace(/<\/head>/i, `${getPdfEngineHeadMarkup(engine)}\n</head>`);
    }

    return nextContent.replace(/<html\b[^>]*>/i, match => `${match}\n<head>${getPdfEngineHeadMarkup(engine)}\n</head>`);
}


function wrapMarkdownInHtml(markdownContent, title = "裁判文書", engine = "copper") {
    return `<!DOCTYPE html>
<html lang="ja" data-houhi-pdf-engine="${engine}">
<head>
    <meta charset="UTF-8">
    <title>${title}</title>
    <link rel="stylesheet" href="style.css">
    ${getPdfEngineHeadMarkup(engine)}
</head>
<body>

<pre>
${markdownContent}
</pre>

</body>
</html>`;
}

function printUsage() {
    console.log('使い方: node dist/src/convert_to_pdf.js [--pdf-engine=copper|chrome] [--open] <入力ファイルパス(.html または .md)>');
    console.log('       node dist/src/convert_to_pdf.js --chrome <入力ファイルパス>');
    console.log('       node dist/src/convert_to_pdf.js --copper <入力ファイルパス>');
}

function parseArgs(args) {
    const files = [];
    const pdfOptions: Record<string, string> = {};
    let openOutput = false;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--help' || arg === '-h') {
            return { files, pdfOptions, openOutput, help: true };
        }
        if (arg === '--open') {
            openOutput = true;
            continue;
        }
        if (arg === '--no-open') {
            openOutput = false;
            continue;
        }
        if (arg === '--chrome') {
            pdfOptions.engine = 'chrome';
            continue;
        }
        if (arg === '--copper') {
            pdfOptions.engine = 'copper';
            continue;
        }
        if (arg === '--pdf-engine' || arg === '--engine') {
            const value = args[++i];
            if (!value) {
                throw new Error(`${arg} には copper または chrome を指定してください。`);
            }
            pdfOptions.engine = value;
            continue;
        }
        if (arg.startsWith('--pdf-engine=')) {
            pdfOptions.engine = arg.slice('--pdf-engine='.length);
            continue;
        }
        if (arg.startsWith('--engine=')) {
            pdfOptions.engine = arg.slice('--engine='.length);
            continue;
        }
        if (arg.startsWith('--chrome-path=')) {
            pdfOptions.chromePath = arg.slice('--chrome-path='.length);
            continue;
        }
        if (arg === '--chrome-path') {
            const value = args[++i];
            if (!value) {
                throw new Error('--chrome-path には Chrome/Chromium の実行ファイルパスを指定してください。');
            }
            pdfOptions.chromePath = value;
            continue;
        }
        files.push(arg);
    }

    return { files, pdfOptions, openOutput, help: false };
}

async function processFile(inputPath, inputText, isHtmlInput, isMarkdownInput, pdfOptions = {}, openOutput = false) {
    // 出力ディレクトリの準備
    if (!fs.existsSync(DEFAULT_OUTPUT_DIR)) {
        fs.mkdirSync(DEFAULT_OUTPUT_DIR, { recursive: true });
    }

    let htmlToConvert = "";
    let resourceDir = DEFAULT_TEMPLATE_DIR;
    let outputPdfPath = "";
    const pdfEngine = resolvePdfEngine(pdfOptions);
    // 途中で使う HTML は一時フォルダに作り、変換の成否にかかわらずフォルダごと消す。
    // 以前は入力と同じフォルダに「入力名.html」で作って消していたので、そこにあった同じ名前の HTML が消え、
    // 変換に失敗すると作りかけの HTML が残った
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-pdf-work-'));

    try {
        if (isHtmlInput) {
            // 出力の名前と場所、リソースの基準は、元の入力ファイルで決める（途中の HTML の名前にしない）
            const baseName = path.basename(inputPath, path.extname(inputPath));
            const outputDir = (path.dirname(inputPath) === DEFAULT_TEMPLATE_DIR) ? DEFAULT_OUTPUT_DIR : path.dirname(inputPath);
            outputPdfPath = path.join(outputDir, `${baseName}.pdf`);
            resourceDir = path.dirname(inputPath);
            htmlToConvert = inputPath;

            const sourceHtml = fs.readFileSync(inputPath, 'utf-8');
            let htmlContent = sourceHtml;
            if (htmlContent.includes('<pre')) {
                const rendered = renderPreTags(htmlContent, path.dirname(inputPath));
                if (rendered !== htmlContent) {
                    htmlContent = rendered;
                    console.log("Markdown (pre) を検出したため、事前レンダリングを行いました。");
                }
            }
            htmlContent = applyPdfEngineHtml(htmlContent, pdfEngine);
            if (htmlContent !== sourceHtml) {
                htmlToConvert = path.join(workDir, `${baseName}.html`);
                fs.writeFileSync(htmlToConvert, htmlContent, 'utf-8');
            }
        } else if (isMarkdownInput) {
            const titleMatch = inputText.match(/^#\s+(.*)$/m);
            const title = titleMatch ? titleMatch[1].trim() : "裁判文書";
            let htmlContent = wrapMarkdownInHtml(inputText, title, pdfEngine);

            const safeTitle = title.replace(/[\\/*?:"<>|]/g, "");
            const now = new Date();
            const dateStr = now.toISOString().split('T')[0];
            const baseFilename = inputPath ? path.basename(inputPath, '.md') : `${dateStr}-${safeTitle}`;
            const outputDir = inputPath ? path.dirname(inputPath) : DEFAULT_OUTPUT_DIR;

            htmlToConvert = path.join(workDir, `${baseFilename}.html`);
            const baseDirForResources = inputPath ? path.dirname(inputPath) : DEFAULT_TEMPLATE_DIR;
            htmlContent = renderPreTags(htmlContent, baseDirForResources);

            fs.writeFileSync(htmlToConvert, htmlContent, 'utf-8');
            outputPdfPath = path.join(outputDir, `${baseFilename}.pdf`);
            resourceDir = outputDir;
        }

        // PDF変換
        await convertHtmlToPdf(htmlToConvert, outputPdfPath, resourceDir, DEFAULT_TEMPLATE_DIR, pdfOptions);
    } finally {
        try {
            fs.rmSync(workDir, { recursive: true, force: true });
        } catch (err) {
            console.error(`一時ファイル削除エラー: ${err}`);
        }
    }

    // PDFを開く（--open のときだけ）
    if (fs.existsSync(outputPdfPath)) {
        console.log(`PDFを作成しました: ${outputPdfPath}`);
        if (!openOutput) {
            return;
        }
        const platform = process.platform;
        let command = platform === 'win32' ? `start msedge "${outputPdfPath}"` : (platform === 'darwin' ? `open "${outputPdfPath}"` : `xdg-open "${outputPdfPath}"`);
        exec(command, (err) => {
            if (err) console.error(`PDFを開けませんでした: ${err}`);
        });
    }
}

async function main() {
    let parsed;
    try {
        parsed = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`エラー: ${err instanceof Error ? err.message : err}`);
        printUsage();
        process.exitCode = 1;
        return;
    }

    if (parsed.help) {
        printUsage();
        return;
    }

    const args = parsed.files;
    const pdfOptions = parsed.pdfOptions;
    const openOutput = parsed.openOutput;

    if (args.length > 0) {
        // 処理できなかった入力の数。1つでもあれば終了コード 1 にして、呼び出し側（GUI・AI エージェント）に知らせる。
        // 残りの入力は続けて処理する
        let failedCount = 0;
        for (const arg of args) {
            const inputPath = path.resolve(arg);
            if (!fs.existsSync(inputPath)) {
                console.error(`エラー: 入力ファイル ${inputPath} が見つかりません。`);
                failedCount++;
                continue;
            }

            if (fs.statSync(inputPath).isDirectory()) {
                console.error(`エラー: ディレクトリが指定されています。ファイルを指定してください: ${inputPath}`);
                failedCount++;
                continue;
            }
            
            const ext = path.extname(inputPath).toLowerCase();
            try {
                if (ext === '.html') {
                    await processFile(inputPath, "", true, false, pdfOptions, openOutput);
                } else if (ext === '.md') {
                    const inputText = fs.readFileSync(inputPath, 'utf-8');
                    await processFile(inputPath, inputText, false, true, pdfOptions, openOutput);
                } else {
                    console.error(`エラー: .html または .md ファイルを指定してください: ${inputPath}`);
                    failedCount++;
                }
            } catch (err) {
                console.error(`エラー: PDF を作成できませんでした: ${inputPath}`);
                console.error(err instanceof Error ? (err.stack || err.message) : err);
                failedCount++;
            }
        }
        if (failedCount > 0) {
            console.error(`\n${failedCount} 件の入力を処理できませんでした。`);
            process.exitCode = 1;
            return;
        }
    } else {
        // 引数がない場合、クリップボードからHTMLまたはMarkdownを試行
        console.log("-------------------------------------------------------");
        console.log(" ファイルが指定されていません。");
        console.log(" クリップボードからHTMLまたはMarkdownを取得します。");
        console.log("-------------------------------------------------------");
        
        try {
            const clipboardContent = clipboardy.readSync();
            if (clipboardContent) {
                const trimmed = clipboardContent.trim().toLowerCase();
                if (trimmed.startsWith("<!doctype html") || trimmed.includes("<html")) {
                    console.log("クリップボードからHTMLを検出しました。");
                    if (!fs.existsSync(DEFAULT_OUTPUT_DIR)) {
                        fs.mkdirSync(DEFAULT_OUTPUT_DIR, { recursive: true });
                    }
                    const tempHtmlPath = path.join(DEFAULT_OUTPUT_DIR, "temp_clipboard_input.html");
                    fs.writeFileSync(tempHtmlPath, clipboardContent, 'utf-8');
                    await processFile(tempHtmlPath, "", true, false, pdfOptions, openOutput);
                } else {
                    console.log("クリップボードの内容をMarkdownとして処理します。");
                    await processFile("", clipboardContent, false, true, pdfOptions, openOutput);
                }
            } else {
                const defaultHtmlPath = path.join(DEFAULT_TEMPLATE_DIR, DEFAULT_MAIN_HTML);
                console.log("クリップボードが空です。デフォルトテンプレートを使用します。");
                await processFile(defaultHtmlPath, "", true, false, pdfOptions, openOutput);
            }
        } catch (err) {
            console.error(`クリップボード取得エラー: ${err}`);
            const defaultHtmlPath = path.join(DEFAULT_TEMPLATE_DIR, DEFAULT_MAIN_HTML);
            await processFile(defaultHtmlPath, "", true, false, pdfOptions, openOutput);
        }
    }
    console.log("\nすべての処理が完了しました。");
}

if (require.main === module) {
    main().catch(err => {
        console.error(err instanceof Error ? (err.stack || err.message) : err);
        process.exitCode = 1;
    });
}

module.exports = {
    main,
    parseArgs,
    processFile,
    wrapMarkdownInHtml
};
