/**
 * メールFAX送信ツール（mfax／秒速FAX）
 *
 * 送付書 Markdown と添付 PDF をもとに、FAX 送信用 PDF を生成し、
 * メールFAXサービス宛のメールとして送信します。
 * 送信後は IMAP 上の送信済みフォルダへ保存します。
 *
 * 入力:
 * - `送付書.md + 添付PDF...`
 * - または `添付PDF...` のみ（FAX番号は手入力）
 *
 * 出力:
 * - 送付書 PDF、結合 PDF、二値化 PDF を一時ディレクトリに作成して送信に使用します。
 * - 一時ファイルは処理終了時に削除します。
 *
 * 必要設定:
 * - `config.json` の `mail`
 * - `config.json` の `fax.provider`（`mfax` または `byosoku`。省略時は `mfax`）
 * - mfax: `config.json` の `mfax`
 * - 秒速FAX: `config.json` の `byosokuFax`（`sendAddress` は秒速FAXが発行した送信アドレス。
 *   送信元アドレスは秒速FAXの「送受信アドレス設定」に登録したものでなければならない）
 *
 * 使い方:
 *   node dist/src/fax_send.js <YYYY-MM-DD-送付書.md> <添付PDF...>
 *   node dist/src/fax_send.js <添付PDF...>              ← 送付書なし（FAX番号を手入力）
 *   node dist/src/fax_send.js --provider=byosoku <...>  ← 設定によらず秒速FAXで送る
 *
 * 動作:
 *   1. 送付書.mdをPDF化（送付書がある場合）。設定の PDF エンジン（`pdf.engine`）で組むので、Copper PDF にしていて
 *      接続先が既定の公開サーバー（ctip://cti.li/）なら、送付書の HTML をそのサーバーへ送る（ログにも出る）
 *   2. 送付書PDF + 添付PDF全件を結合（送付書がある場合）
 *   3. 送付書.mdからFAX番号を抽出 (FAX XXXXXXXXXX)、または手入力
 *   4. メール送信（本文空、PDFを添付）
 *      - mfax: {FAX番号}@mfax.jp 宛、件名は送信パスワード
 *      - 秒速FAX: 送信アドレス宛、件名はFAX番号（ハイフンなし）。1通あたり10頁・1MBの上限があるので、
 *        二値化後のPDFを上限内の束に分け、束ごとに1通ずつ送る（受信側には束の数だけFAXが届く）
 *   5. 送信済みメールをIMAPの送信済みフォルダへ保存（保存に失敗しても、警告を出して残りの宛先へ送る）
 *
 * 補足:
 * - 送信前に確認プロンプトを表示します。
 * - GUI実行時は確認・入力要求を標準出力マーカ経由でダイアログ化します。
 * - 秒速FAXは正常終了の通知がなく、送れなかったときだけエラーメールが届きます。
 * - 秒速FAXは白一色の頁を全面黒にして届けるので、白紙頁があれば送信前に止めます
 *   （mfax では注意の表示だけ）。フォントが埋め込まれていないPDFは文字が描けず白紙になります。
 * - 設定の不足（雛形の `YOUR_…` のままの値を含む）、送る PDF がない、FAX番号がない、送信の失敗は、終了コード 1 で終わります。
 *   送信前の確認で取りやめたときは 0 です。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const nodemailer = require('nodemailer');
const { ImapFlow } = require('imapflow');
const { PDFDocument } = require('pdf-lib');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const { loadPdfJs } = require('./lib/pdfjs_loader');
const { loadConfig, findConfigPath } = require('./lib/config_loader');
const { convertHtmlToPdf } = require('./lib/pdf_converter');
const { renderPreTags } = require('./lib/markdown_renderer');

const BASE_DIR = __dirname;
const DEFAULT_TEMPLATE_DIR = path.join(BASE_DIR, 'base');

// ─── MD→PDF 変換 ─────────────────────────────────────────────

function wrapMarkdownInHtml(markdownContent, title = '裁判文書') {
    return `<!DOCTYPE html>
<html lang="ja">
<head>
    <meta charset="UTF-8">
    <title>${title}</title>
    <link rel="stylesheet" href="style.css">
</head>
<body>
<pre>
${markdownContent}
</pre>
</body>
</html>`;
}

async function convertMdToPdf(mdPath, outputPdfPath) {
    const inputText = fs.readFileSync(mdPath, 'utf-8');
    const titleMatch = inputText.match(/^#\s+(.*)$/m);
    const title = titleMatch ? titleMatch[1].trim() : path.basename(mdPath, '.md');

    let htmlContent = wrapMarkdownInHtml(inputText, title);
    htmlContent = renderPreTags(htmlContent, DEFAULT_TEMPLATE_DIR);

    const htmlPath = outputPdfPath.replace(/\.pdf$/i, '_tmp.html');
    fs.writeFileSync(htmlPath, htmlContent, 'utf-8');
    try {
        await convertHtmlToPdf(htmlPath, outputPdfPath, DEFAULT_TEMPLATE_DIR, DEFAULT_TEMPLATE_DIR);
    } finally {
        try { fs.unlinkSync(htmlPath); } catch (_e) {}
    }
}

function formatFaxDestination(entry) {
    const parts: string[] = [];
    if (entry?.label) parts.push(`[${entry.label}]`);
    if (entry?.name) parts.push(entry.name);
    return parts.length > 0 ? parts.join(' ') : '(手入力)';
}

function getErrorMessage(error) {
    if (!error) return '';
    if (typeof error === 'string') return error;
    if (error.message) return error.message;
    return String(error);
}

function isExpiredCertificateError(error) {
    const code = error?.code || error?.cause?.code;
    const message = getErrorMessage(error);
    return code === 'CERT_HAS_EXPIRED'
        || /certificate (?:has )?expired/i.test(message)
        || /certificate was expired/i.test(message)
        || /証明書.*期限/i.test(message);
}

function describeMailServerError(error, { protocol, action, settingPath, host, port, secure }) {
    const originalMessage = getErrorMessage(error);
    if (!isExpiredCertificateError(error)) {
        return originalMessage;
    }

    const endpoint = host ? `${host}${port ? `:${port}` : ''}` : '(未設定)';
    const secureText = typeof secure === 'boolean' ? `, secure=${secure}` : '';
    return [
        `[${protocol}/TLS] ${action}に失敗しました。`,
        `config.json の ${settingPath}.host (${endpoint}${secureText}) のSSL/TLSサーバー証明書が期限切れです。`,
        'これはFAX番号・mfax送信パスワード・メールアカウントの認証ではなく、メールサーバーとの暗号化接続で行う証明書確認です。',
        `メールサーバー側の証明書更新、または config.json の ${settingPath}.host / port / secure を確認してください。`,
        `元のエラー: ${originalMessage}`,
    ].join('\n');
}

function toMailServerError(error, context) {
    const message = describeMailServerError(error, context);
    if (message === getErrorMessage(error) && error instanceof Error) {
        return error;
    }
    return new Error(message);
}

// ─── PDF結合 ──────────────────────────────────────────────────

async function mergePdfs(pdfPaths, outputPath) {
    const merged = await PDFDocument.create();
    for (const pdfPath of pdfPaths) {
        const bytes = fs.readFileSync(pdfPath);
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const copied = await merged.copyPages(src, src.getPageIndices());
        copied.forEach(p => merged.addPage(p));
    }
    const mergedBytes = await merged.save();
    fs.writeFileSync(outputPath, mergedBytes);
}

function createFaxAttachmentFilename(pdfPaths) {
    if (pdfPaths.length === 1) {
        return path.basename(pdfPaths[0]);
    }

    const firstBase = path.basename(pdfPaths[0], path.extname(pdfPaths[0]));
    return `${firstBase}_ほか${pdfPaths.length - 1}件.pdf`;
}

function classifyFaxInputFiles(fileArgs) {
    let mdFile = null;
    const attachPdfs = [];

    for (const arg of fileArgs) {
        const abs = path.resolve(arg);
        if (!fs.existsSync(abs)) {
            throw new Error(`ファイルが見つかりません: ${abs}`);
        }

        const ext = path.extname(abs).toLowerCase();
        if (ext === '.md') {
            mdFile = abs;
        } else if (ext === '.pdf') {
            attachPdfs.push(abs);
        }
    }

    return { mdFile, attachPdfs };
}

function findPagedMarkdownForPdfs(pdfPaths) {
    for (const pdfPath of pdfPaths) {
        const candidate = pdfPath.replace(/\.pdf$/i, '') + '_paged.md';
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

function getConfigSearchStartDirs() {
    return [...new Set([process.cwd(), __dirname, path.dirname(process.execPath)].filter(Boolean).map(p => path.resolve(p)))];
}

const FAX_PROVIDERS = {
    mfax: 'mfax',
    byosoku: '秒速FAX',
};

// 秒速FAXのメールFAX送信の上限（https://fax.toones.jp/send/system/fax-mail.html）
const BYOSOKU_DEFAULT_MAX_PAGES = 10;
const BYOSOKU_DEFAULT_MAX_BYTES = 1000000;

function normalizeFaxProvider(value) {
    const v = String(value || '').trim().toLowerCase();
    if (!v || v === 'mfax') return 'mfax';
    if (v === 'byosoku' || v === 'byosokufax' || v === '秒速fax') return 'byosoku';
    throw new Error(`FAX送信サービスの指定が不正です: ${value}（mfax または byosoku）`);
}

function isUnsetValue(value) {
    const s = String(value ?? '').trim();
    return s === '' || s.startsWith('YOUR_');
}

/**
 * 秒速FAXの送信元アドレスの条件（半角英数記号・50文字以内、「!」「+」「*」は不可）を確かめる。
 * 条件に合わなければ理由を返し、合えば null を返す。
 */
function checkByosokuFromAddress(address) {
    const s = String(address || '');
    if (!/^[^@\s]+@[^@\s]+$/.test(s)) return 'メールアドレスの形式ではありません';
    if (s.length > 50) return '50文字を超えています';
    if (/[!+*]/.test(s)) return '「!」「+」「*」は使えません';
    if (!/^[\x21-\x7e]+$/.test(s)) return '半角英数記号以外の文字が含まれています';
    return null;
}

function getFaxSendConfiguration(config, { configPath = null, searchStartDirs = getConfigSearchStartDirs(), provider: providerOverride = null } = {}) {
    const mailConfig = config?.mail;
    const provider = normalizeFaxProvider(providerOverride || config?.fax?.provider);
    // 空と、雛形（config.template.json）の「YOUR_…」のままの値は、どちらも未設定として扱う。
    // 以前は雛形の値が通り、二値化と送信前の確認まで進んでから SMTP で失敗していた
    const missing = [];
    if (isUnsetValue(mailConfig?.user)) missing.push('mail.user');
    if (isUnsetValue(mailConfig?.password)) missing.push('mail.password');
    if (isUnsetValue(mailConfig?.smtp?.host)) missing.push('mail.smtp.host');

    const mfaxConfig = config?.mfax;
    const byosokuConfig = config?.byosokuFax;
    if (provider === 'mfax') {
        if (isUnsetValue(mfaxConfig?.sendPassword)) missing.push('mfax.sendPassword');
    } else if (isUnsetValue(byosokuConfig?.sendAddress)) {
        missing.push('byosokuFax.sendAddress');
    }

    if (missing.length > 0) {
        const searchText = searchStartDirs.length > 0
            ? searchStartDirs.join(' / ')
            : '(探索起点を取得できませんでした)';
        throw new Error([
            'FAX送信設定が不足しています。PDFファイルの読込・結合・二値化は開始していません。',
            `送信サービス: ${FAX_PROVIDERS[provider]}`,
            `設定ファイル: ${configPath || 'config.json は見つかりませんでした'}`,
            `config.json の探索起点（各親フォルダも確認）: ${searchText}`,
            `不足項目: ${missing.join(', ')}`,
            '対処: HOUHIの「設定」を開いて不足項目を保存し、同じPDFをもう一度開いてください。',
        ].join('\n'));
    }

    if (provider === 'mfax') {
        return {
            provider,
            mailConfig,
            fromAddress: isUnsetValue(mfaxConfig.fromAddress) ? mailConfig.user : mfaxConfig.fromAddress,
            sendPassword: mfaxConfig.sendPassword,
        };
    }

    const fromAddress = isUnsetValue(byosokuConfig.fromAddress) ? mailConfig.user : byosokuConfig.fromAddress;
    const fromProblem = checkByosokuFromAddress(fromAddress);
    if (fromProblem) {
        throw new Error([
            `秒速FAXの送信元アドレス ${fromAddress} は使えません（${fromProblem}）。PDFファイルの処理は開始していません。`,
            '対処: 秒速FAXの「送受信アドレス設定」に登録したアドレスを byosokuFax.fromAddress に設定してください。',
        ].join('\n'));
    }
    return {
        provider,
        mailConfig,
        fromAddress,
        sendAddress: String(byosokuConfig.sendAddress).trim(),
        maxPagesPerMail: Number(byosokuConfig.maxPagesPerMail) || BYOSOKU_DEFAULT_MAX_PAGES,
        maxBytesPerMail: Number(byosokuConfig.maxBytesPerMail) || BYOSOKU_DEFAULT_MAX_BYTES,
    };
}

/**
 * 頁ごとの推定バイト数から、1通あたりの頁数・容量の上限に収まる束（頁番号の配列の配列）を作る。
 * 頁の順序は保つ。1頁だけで上限を超える場合はエラーにする。
 */
function planFaxChunks(pageBytes, { maxPages, maxBytes, baseOverhead = 1024, pageOverhead = 512 }) {
    const chunks = [];
    let current = [];
    let currentBytes = baseOverhead;
    pageBytes.forEach((bytes, index) => {
        const pageCost = bytes + pageOverhead;
        if (baseOverhead + pageCost > maxBytes) {
            throw new Error(`${index + 1}頁目だけで1通あたりの容量上限（${maxBytes}バイト）を超えます（推定 ${baseOverhead + pageCost} バイト）。この頁をディザリングなしにするか、元の頁を軽くしてください。`);
        }
        if (current.length >= maxPages || currentBytes + pageCost > maxBytes) {
            chunks.push(current);
            current = [];
            currentBytes = baseOverhead;
        }
        current.push(index);
        currentBytes += pageCost;
    });
    if (current.length > 0) chunks.push(current);
    return chunks;
}

/**
 * 送信サービスごとのメール（宛先・件名）を組み立てる。本文は空にする（秒速FAXでは本文も1頁として送られるため）。
 */
function buildFaxMailOptions(sendConfiguration, { faxNumber, filename, content }) {
    const { provider, fromAddress } = sendConfiguration;
    const base = {
        from: fromAddress,
        text: '',
        attachments: [{ filename, content, contentType: 'application/pdf' }],
    };
    if (provider === 'byosoku') {
        return { ...base, to: sendConfiguration.sendAddress, subject: faxNumber };
    }
    return { ...base, to: `${faxNumber}@mfax.jp`, subject: sendConfiguration.sendPassword };
}

function chunkAttachmentFilename(filename, chunkIndex, chunkCount) {
    if (chunkCount <= 1) return filename;
    const ext = path.extname(filename) || '.pdf';
    return `${path.basename(filename, ext)}_${chunkIndex + 1}of${chunkCount}${ext}`;
}

// ─── FAX二値化 ───────────────────────────────────────────────

const FAX_DPI = 200;
const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const { toFaxBinaryAuto, toFaxBinary, otsuThreshold, computeLuminanceData } = require('./fax_prepare_pdf');

const JAPANESE_FONT_CANDIDATES = [
    { path: 'C:/Windows/Fonts/msgothic.ttc', family: 'MS Gothic' },
    { path: 'C:/Windows/Fonts/meiryo.ttc',   family: 'Meiryo' },
    { path: 'C:/Windows/Fonts/YuGothM.ttc',  family: 'Yu Gothic' },
];

function registerJapaneseFonts() {
    for (const c of JAPANESE_FONT_CANDIDATES) {
        try { if (fs.existsSync(c.path)) GlobalFonts.registerFromPath(c.path, c.family); } catch (_) {}
    }
}

function getA4Placement(width, height) {
    const [pageW, pageH] = width > height ? [A4_HEIGHT, A4_WIDTH] : [A4_WIDTH, A4_HEIGHT];
    const scale = Math.min(pageW / width, pageH / height, 1);
    const drawW = width * scale;
    const drawH = height * scale;
    return {
        pageW,
        pageH,
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
    };
}

class SafeCanvasFactory {
    create(w, h) {
        const canvas = createCanvas(Math.ceil(w), Math.ceil(h));
        return { canvas, context: canvas.getContext('2d') };
    }
    reset(cc, w, h) { if (cc?.canvas) { cc.canvas.width = Math.ceil(w); cc.canvas.height = Math.ceil(h); } }
    destroy(cc) { if (cc) { cc.canvas = null; cc.context = null; } }
}

async function binarizePdfForFax(inputPath, previewDir, noDither = false) {
    const pdfjsLib = await loadPdfJs();
    const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const previewPaths = [];
    const rawPaths = [];
    const ditherStatus = [];
    const pageDims = [];
    const pdfBytes = fs.readFileSync(inputPath);
    const src = await pdfjsLib.getDocument({
        data: new Uint8Array(pdfBytes),
        standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + path.sep,
        cMapUrl: path.join(pdfjsDir, 'cmaps') + path.sep,
        cMapPacked: true,
        CanvasFactory: SafeCanvasFactory,
        useSystemFonts: false,
        disableFontFace: true,
        useWorkerFetch: false,
        isEvalSupported: false,
    }).promise;

    const scale = FAX_DPI / 72;

    for (let n = 1; n <= src.numPages; n++) {
        const page = await src.getPage(n);
        const vpOrig = page.getViewport({ scale: 1 });
        const vpRender = page.getViewport({ scale });
        pageDims.push(getA4Placement(vpOrig.width, vpOrig.height));
        const canvas = createCanvas(Math.ceil(vpRender.width), Math.ceil(vpRender.height));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vpRender,
            canvasFactory: new SafeCanvasFactory(), background: 'rgb(255,255,255)' }).promise;

        // 原画像を保存（ページ単位の再生成用）
        const rawPath = path.join(previewDir, `raw_${n}.png`);
        fs.writeFileSync(rawPath, canvas.toBuffer('image/png'));
        rawPaths.push(rawPath);

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (noDither) {
            const { histogram, totalPixels } = computeLuminanceData(imgData, canvas.width, canvas.height);
            const thresh = otsuThreshold(histogram, totalPixels);
            toFaxBinary(imgData, thresh);
            ditherStatus.push(false);
            console.log(`  [自動閾値] 閾値=${thresh} (ディザリングOFF)`);
        } else {
            const binResult = toFaxBinaryAuto(imgData, canvas.width, canvas.height);
            ditherStatus.push(binResult.hasPhoto);
            console.log(`  [自動調整] 閾値=${binResult.threshold}, 写真=${binResult.hasPhoto ? 'あり→ディザリング' : 'なし'} (中間調=${(binResult.midToneRatio * 100).toFixed(1)}%)`);
        }
        ctx.putImageData(imgData, 0, 0);
        const pp = path.join(previewDir, `preview_${n}.png`);
        fs.writeFileSync(pp, canvas.toBuffer('image/png'));
        previewPaths.push(pp);
        console.log(`[二値化] ${n}/${src.numPages} ページ`);
        if (typeof page.cleanup === 'function') page.cleanup();
    }
    if (typeof src.cleanup === 'function') src.cleanup();

    return { previewPaths, rawPaths, ditherStatus, pageDims };
}

async function regeneratePage(rawPngPath, previewPngPath, useDither) {
    const img = await loadImage(rawPngPath);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    if (useDither) {
        toFaxBinaryAuto(imgData, canvas.width, canvas.height);
    } else {
        const { histogram, totalPixels } = computeLuminanceData(imgData, canvas.width, canvas.height);
        const thresh = otsuThreshold(histogram, totalPixels);
        toFaxBinary(imgData, thresh);
    }
    ctx.putImageData(imgData, 0, 0);
    fs.writeFileSync(previewPngPath, canvas.toBuffer('image/png'));
}

async function buildFaxPdf(previewPaths, pageDims, outputPath) {
    const out = await PDFDocument.create();
    for (let i = 0; i < previewPaths.length; i++) {
        const pngBuf = fs.readFileSync(previewPaths[i]);
        const img = await out.embedPng(pngBuf);
        const dims = pageDims[i];
        const p = out.addPage([dims.pageW, dims.pageH]);
        p.drawImage(img, { x: dims.x, y: dims.y, width: dims.width, height: dims.height });
    }
    fs.writeFileSync(outputPath, await out.save({ useObjectStreams: false }));
}

/**
 * 二値化済みの頁が白一色かを調べる。
 * 秒速FAXは白一色の頁を全面黒にして届ける（2026-10-01 の試験送信で確認）。
 * フォントが埋め込まれていないPDFは文字が描けず白紙になるので、その発見にも使う。
 */
async function isBlankFaxPage(pngPath) {
    const img = await loadImage(pngPath);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 128 || data[i + 1] < 128 || data[i + 2] < 128) return false;
    }
    return true;
}

async function findBlankFaxPages(previewPaths) {
    const blank = [];
    for (let i = 0; i < previewPaths.length; i++) {
        if (await isBlankFaxPage(previewPaths[i])) blank.push(i + 1);
    }
    return blank;
}

/**
 * 白紙の頁（黒い画素のない頁）の注意文。プレビューの前に出す（TECH-20260925-002）。
 * 白紙の頁がなければ空文字を返す。
 */
function formatBlankPagesWarning(blankPages) {
    if (!blankPages || blankPages.length === 0) return '';
    const pagesText = blankPages.map(n => `${n}頁目`).join('、');
    return `[注意] ${pagesText}が白紙です（黒い画素がありません）。プレビューで確かめてください。`
        + 'フォントが埋め込まれていないPDFは文字が描けず白紙になります。';
}

/**
 * 二値化済みの頁を、1通あたりの頁数・容量の上限に収まる束のPDFに分ける（秒速FAX用）。
 * 頁ごとのPNGの大きさで束を見積もり、実際に作ったPDFが上限を超えた束はさらに半分に分ける。
 */
async function buildFaxPdfParts(previewPaths, pageDims, workDir, { maxPages, maxBytes }) {
    const pageBytes = previewPaths.map(p => fs.statSync(p).size);
    const planned = planFaxChunks(pageBytes, { maxPages, maxBytes });
    const parts = [];
    let serial = 0;

    async function build(pages) {
        const outPath = path.join(workDir, `fax_part_${++serial}.pdf`);
        await buildFaxPdf(pages.map(i => previewPaths[i]), pages.map(i => pageDims[i]), outPath);
        const bytes = fs.readFileSync(outPath);
        if (bytes.length <= maxBytes) {
            parts.push({ pages, bytes });
            return;
        }
        if (pages.length === 1) {
            throw new Error(`${pages[0] + 1}頁目だけで1通あたりの容量上限（${maxBytes}バイト）を超えます（${bytes.length} バイト）。この頁をディザリングなしにするか、元の頁を軽くしてください。`);
        }
        const half = Math.ceil(pages.length / 2);
        await build(pages.slice(0, half));
        await build(pages.slice(half));
    }

    for (const pages of planned) {
        await build(pages);
    }
    return parts;
}

// ─── FAX番号抽出 ──────────────────────────────────────────────

/**
 * 送付書MDから送信先FAX番号を抽出する。
 *
 * fromReceipt=false（送付書.md）:
 *   1. 相手方: 受領書見出しより前の全「### --左」ブロック内の (FAX ...) を収集
 *   2. 裁判所: 受領書見出し以降の最初の「### --左」ブロック内の最初の (FAX ...)
 *
 * fromReceipt=true（_paged.md = 受領した文書）:
 *   受領書セクション内のすべての (FAX ...) を送信先として抽出
 */
function extractFaxNumbers(mdContent, { fromReceipt = false } = {}) {
    const lines = mdContent.split('\n').map(l => l.trim());
    const results = [];
    const seen = new Set();

    // ブロック内のすべてのFAX番号を取得するヘルパー
    // FAX番号と同一行の前半テキスト（御中, 宛 等）も名前として取得
    function allFaxInBlock(startIdx) {
        const found = [];
        let lastLabel = '';
        for (let i = startIdx; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('### --')) break;
            const m = line.match(/[\(（]FAX\s+([\d\-\(\)\s]+)[\)）]/);
            if (m) {
                const num = m[1].replace(/[^\d]/g, '');
                const prefix = line.substring(0, m.index).trim();
                const name = prefix || lastLabel;
                if (num) found.push({ name, number: num });
            } else if (line !== '') {
                lastLabel = line;
            }
        }
        return found;
    }

    // 受領書見出しの行番号を特定（「# ...受領書」にマッチ）
    let receiptLine = -1;
    for (let i = 0; i < lines.length; i++) {
        if (/^#\s+.*受領書/.test(lines[i])) {
            receiptLine = i;
            break;
        }
    }

    if (fromReceipt) {
        // _paged.md モード: 受領書セクション内のすべてのFAX番号を抽出
        if (receiptLine < 0) return results;
        for (let i = receiptLine; i < lines.length; i++) {
            if (lines[i] === '### --左' || lines[i] === '### --右') {
                for (const hit of allFaxInBlock(i + 1)) {
                    if (!seen.has(hit.number)) {
                        seen.add(hit.number);
                        const label = hit.name.includes('裁判所') ? '裁判所' : '相手方';
                        results.push({ label, ...hit });
                    }
                }
            }
        }
        return results;
    }

    // 送付書.md モード
    const boundary = receiptLine >= 0 ? receiptLine : lines.length;

    // 1. 相手方: 受領書より前のすべての「### --左」ブロックからFAX番号を収集
    for (let i = 0; i < boundary; i++) {
        if (lines[i] === '### --左') {
            for (const hit of allFaxInBlock(i + 1)) {
                if (!seen.has(hit.number)) {
                    seen.add(hit.number);
                    results.push({ label: '相手方', ...hit });
                }
            }
        }
    }

    // 2. 裁判所: 受領書以降の最初の「### --左」ブロックから最初のFAX番号（重複除外）
    if (receiptLine >= 0) {
        for (let i = receiptLine; i < lines.length; i++) {
            if (lines[i] === '### --左') {
                for (const hit of allFaxInBlock(i + 1)) {
                    if (!seen.has(hit.number)) {
                        seen.add(hit.number);
                        results.push({ label: '裁判所', ...hit });
                    }
                    break;
                }
                break;
            }
        }
    }

    return results;
}

// ─── 確認プロンプト ────────────────────────────────────────────

function askConfirm(question) {
    if (process.stdin.isTTY) {
        // CLIモード: readlineで標準入力
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        return new Promise(resolve => {
            rl.question(question + '\n[y/N]: ', answer => {
                rl.close();
                resolve(answer.trim().toLowerCase() === 'y');
            });
        });
    } else {
        // GUIモード: [CONFIRM] マーカをstdoutに出してstdin応答待ち
        // 改行はエスケープして1行で送る
        const encoded = question.replace(/\n/g, '\\n');
        process.stdout.write(`[CONFIRM] ${encoded}\n`);
        return new Promise(resolve => {
            let buf = '';
            const onData = (chunk) => {
                buf += chunk.toString();
                if (buf.includes('\n')) {
                    process.stdin.removeListener('data', onData);
                    process.stdin.pause();
                    resolve(buf.trim().toLowerCase() === 'y');
                }
            };
            process.stdin.resume();
            process.stdin.setEncoding('utf-8');
            process.stdin.on('data', onData);
        });
    }
}

/**
 * ユーザーにテキスト入力を求める（GUI/CLI両対応）
 */
function askPrompt(question): Promise<string> {
    if (process.stdin.isTTY) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        return new Promise(resolve => {
            rl.question(question + ': ', answer => {
                rl.close();
                resolve(answer.trim());
            });
        });
    } else {
        const encoded = question.replace(/\n/g, '\\n');
        process.stdout.write(`[PROMPT] ${encoded}\n`);
        return new Promise(resolve => {
            let buf = '';
            const onData = (chunk) => {
                buf += chunk.toString();
                if (buf.includes('\n')) {
                    process.stdin.removeListener('data', onData);
                    process.stdin.pause();
                    resolve(buf.trim());
                }
            };
            process.stdin.resume();
            process.stdin.setEncoding('utf-8');
            process.stdin.on('data', onData);
        });
    }
}

// ─── プレビュー確認 ──────────────────────────────────────────

/**
 * GUI のプレビュー画面へ渡す [PREVIEW] マーカの中身（JSON 文字列）。
 * blankPages は黒い画素のない頁（1始まり）。プレビュー画面で注意を出す。
 */
function buildPreviewPayload(faxNumbers, previewPaths, ditherStatus, blankPages = []) {
    return JSON.stringify({
        faxNumbers: faxNumbers.map(f => ({ label: f.label, name: f.name, number: f.number })),
        images: previewPaths,
        ditherStatus: ditherStatus,
        blankPages,
    });
}

function askPreviewConfirm(faxNumbers, previewPaths, rawPaths, ditherStatus, blankPages = []): Promise<{ confirmed: boolean; faxNumbers: any[] }> {
    const faxList = faxNumbers
        .map((e, i) => `  ${i + 1}. ${formatFaxDestination(e)}  (${e.number})`)
        .join('\n');

    if (process.stdin.isTTY) {
        console.log('\n二値化プレビュー画像:');
        previewPaths.forEach((p, i) => console.log(`  ${i + 1}ページ: ${p}`));
        console.log('');
        return askConfirm(`以下の宛先に FAX 送信しますか？\n${faxList}`).then((ok: boolean) => ({
            confirmed: ok,
            faxNumbers: ok ? faxNumbers : []
        }));
    } else {
        const payload = buildPreviewPayload(faxNumbers, previewPaths, ditherStatus, blankPages);
        process.stdout.write(`[PREVIEW] ${payload}\n`);
        return new Promise((resolve) => {
            let buf = '';
            const onData = (chunk) => {
                buf += chunk.toString();
                while (buf.includes('\n')) {
                    const idx = buf.indexOf('\n');
                    const line = buf.substring(0, idx).trim();
                    buf = buf.substring(idx + 1);
                    if (!line) continue;

                    if (line.startsWith('REGEN ')) {
                        const parts = line.split(' ');
                        const pageNum = parseInt(parts[1]);
                        const useDither = parts[2] === 'dither';
                        regeneratePage(rawPaths[pageNum - 1], previewPaths[pageNum - 1], useDither)
                            .then(() => {
                                ditherStatus[pageNum - 1] = useDither;
                                process.stdout.write(`[REGEN_DONE] ${pageNum}\n`);
                            });
                    } else if (line.startsWith('CONFIRM_FAX ')) {
                        const json = line.substring('CONFIRM_FAX '.length);
                        try {
                            const nums = JSON.parse(json);
                            process.stdin.removeListener('data', onData);
                            process.stdin.pause();
                            resolve({ confirmed: true, faxNumbers: nums });
                        } catch (e) {
                            process.stdin.removeListener('data', onData);
                            process.stdin.pause();
                            resolve({ confirmed: false, faxNumbers: [] });
                        }
                        return;
                    } else if (line.toLowerCase() === 'n') {
                        process.stdin.removeListener('data', onData);
                        process.stdin.pause();
                        resolve({ confirmed: false, faxNumbers: [] });
                        return;
                    }
                }
            };
            process.stdin.resume();
            process.stdin.setEncoding('utf-8');
            process.stdin.on('data', onData);
        });
    }
}

// ─── IMAP Sent 保存 ───────────────────────────────────────────

async function saveToSent(rawMessage, mailConfig) {
    const client = new ImapFlow({
        host: mailConfig.imap.host,
        port: mailConfig.imap.port,
        secure: mailConfig.imap.secure,
        tls: { minVersion: mailConfig.imap.tlsMinVersion || 'TLSv1.2' },
        auth: {
            user: mailConfig.user,
            pass: mailConfig.password
        },
        logger: false
    });

    let connected = false;
    try {
        await client.connect();
        connected = true;
    } catch (error) {
        throw toMailServerError(error, {
            protocol: 'IMAP',
            action: '送信済みメールの保存',
            settingPath: 'mail.imap',
            host: mailConfig.imap.host,
            port: mailConfig.imap.port,
            secure: mailConfig.imap.secure,
        });
    }

    try {
        // Sent フォルダを探す（Sent / Sent Messages / 送信済み など）
        const mailboxes = await client.list();
        let sentPath = null;
        for (const mb of mailboxes) {
            const name = mb.path.toLowerCase();
            if (mb.specialUse === '\\Sent' || name.includes('sent') || name.includes('送信')) {
                sentPath = mb.path;
                break;
            }
        }
        if (!sentPath) {
            // フォールバック: "Sent" を直接試みる
            sentPath = 'Sent';
        }
        console.log(`[IMAP] Sentフォルダへ保存: ${sentPath}`);
        await client.append(sentPath, rawMessage, ['\\Seen']);
        console.log('[IMAP] 送信済みメールを保存しました。');
    } finally {
        if (connected) {
            await client.logout();
        }
    }
}

// ─── メール送信 ───────────────────────────────────────────────

/**
 * 宛先ごとに FAX 送信用のメールを送り、送ったメールを送信済みフォルダへ保存する（秒速FAXは束ごとに1通ずつ）。
 * 保存（archive）に失敗しても FAX のメールは送れているので、警告を出して残りの宛先へ進む
 * （以前は保存の失敗で止まり、後ろの宛先に送られなかった）。保存に失敗した通数を返す。
 * 送信そのもの（SMTP）の失敗は、そこで止めて例外にする。
 */
async function sendFaxMails({ faxNumbers, parts, attachFilename, sendConfiguration, transporter, archive }) {
    const { mailConfig } = sendConfiguration;
    let archiveFailures = 0;

    for (let i = 0; i < faxNumbers.length; i++) {
        const { label, name, number: faxNum } = faxNumbers[i];
        for (let k = 0; k < parts.length; k++) {
            const mailOptions = buildFaxMailOptions(sendConfiguration, {
                faxNumber: faxNum,
                filename: chunkAttachmentFilename(attachFilename, k, parts.length),
                content: parts[k].bytes,
            });
            const partText = parts.length > 1 ? ` [${k + 1}/${parts.length}通目]` : '';
            console.log(`[FAX ${i + 1}/${faxNumbers.length}]${partText} ${formatFaxDestination({ label, name })} (${faxNum}) → ${mailOptions.to}`);

            let info;
            try {
                info = await transporter.sendMail(mailOptions);
            } catch (error) {
                throw toMailServerError(error, {
                    protocol: 'SMTP',
                    action: 'FAX送信用メールの送信',
                    settingPath: 'mail.smtp',
                    host: mailConfig?.smtp?.host,
                    port: mailConfig?.smtp?.port,
                    secure: mailConfig?.smtp?.secure,
                });
            }
            console.log(`[FAX ${i + 1}/${faxNumbers.length}]${partText} 送信完了: ${info.messageId}`);

            // 全件IMAPに保存
            try {
                const rawMessage = await new Promise((resolve, reject) => {
                    const mail = nodemailer.createTransport({ streamTransport: true });
                    mail.sendMail(mailOptions, (err, info) => {
                        if (err) return reject(err);
                        const chunks = [];
                        info.message.on('data', c => chunks.push(c));
                        info.message.on('end', () => resolve(Buffer.concat(chunks)));
                        info.message.on('error', reject);
                    });
                });
                console.log(`[IMAP] 送信済みメールを保存中...`);
                await archive(rawMessage);
            } catch (error) {
                archiveFailures++;
                console.error(`[警告] 送信済みフォルダへ保存できませんでした（FAX のメールは送信済みです。送り直さないでください）: ${getErrorMessage(error)}`);
            }
        }
    }

    return { archiveFailures };
}

// ─── メイン ──────────────────────────────────────────────────

// 戻り値は、失敗で終わったら false、送信できた・使い方を出した・利用者が取りやめたら true（終了コードに使う）
async function main(runtime: any = {}) {
    const args = runtime.args || process.argv.slice(2);
    const loadConfigForSend = runtime.loadConfig || loadConfig;

    if (args.length < 1) {
        console.log('-------------------------------------------------------');
        console.log(' FAX送信ツール（mfax／秒速FAX）');
        console.log(' 使い方: node fax_send.js <送付書.md> <添付PDF...>');
        console.log('         node fax_send.js <添付PDF...>  (送付書なし)');
        console.log('         --provider=mfax|byosoku  で送信サービスを指定（既定は config.json の fax.provider）');
        console.log(' ドロップ: YYYY-MM-DD-送付書.md と 送付するPDFをドロップ');
        console.log('           または PDF のみドロップ（FAX番号を手入力）');
        console.log('-------------------------------------------------------');
        return true;
    }

    // ─ オプション解析 ─
    let noDither = false;
    let providerOverride = null;
    const fileArgs = [];
    for (const arg of args) {
        if (arg === '--no-dither') {
            noDither = true;
        } else if (arg.startsWith('--provider=')) {
            providerOverride = arg.substring('--provider='.length);
        } else {
            fileArgs.push(arg);
        }
    }

    // ─ ファイル分類 ─
    const { mdFile, attachPdfs } = classifyFaxInputFiles(fileArgs);

    if (attachPdfs.length === 0) {
        console.error('[エラー] 送信する PDF ファイルが見つかりません。');
        return false;
    }
    if (attachPdfs.length > 1) {
        console.log(`[FAX] PDF ${attachPdfs.length} 件を指定順に結合します。`);
        attachPdfs.forEach((pdfPath, i) => {
            console.log(`  ${i + 1}. ${path.basename(pdfPath)}`);
        });
    }

    // ─ _paged.md 自動検出 ─
    // PDFのみドロップ時: {basename}_paged.md があればFAX番号抽出に使用
    let pagedMdFile = null;
    if (!mdFile) {
        pagedMdFile = findPagedMarkdownForPdfs(attachPdfs);
        if (pagedMdFile) {
            console.log(`[FAX] _paged.md を検出: ${path.basename(pagedMdFile)}`);
        }
    }

    // ─ 設定読み込み ─
    // 設定不足のまま画像処理へ進み、利用者の時間を無駄にしないためPDF処理前に確認する。
    let sendConfiguration;
    try {
        const config = loadConfigForSend();
        const configPath = Object.prototype.hasOwnProperty.call(runtime, 'configPath')
            ? runtime.configPath
            : findConfigPath();
        sendConfiguration = getFaxSendConfiguration(config, {
            configPath,
            searchStartDirs: runtime.configSearchStartDirs || getConfigSearchStartDirs(),
            provider: providerOverride,
        });
    } catch (error) {
        console.error(`[設定エラー] ${getErrorMessage(error)}`);
        return false;
    }
    const { mailConfig, provider } = sendConfiguration;
    console.log(`[FAX] 送信サービス: ${FAX_PROVIDERS[provider]}`);

    // ─ FAX番号抽出 ─
    let faxNumbers = [];
    const faxMdSource = mdFile || pagedMdFile;
    if (faxMdSource) {
        const mdContent = fs.readFileSync(faxMdSource, 'utf-8');
        faxNumbers = extractFaxNumbers(mdContent, { fromReceipt: !!pagedMdFile && !mdFile });
        if (faxNumbers.length === 0) {
            console.log('[FAX] MDファイルからFAX番号を検出できませんでした。プレビュー画面で入力してください。');
        }
    } else if (process.stdin.isTTY) {
        // CLIモード: プレビュー画面がないので従来通りプロンプト
        console.log('[FAX] 送付書が指定されていないため、FAX番号を手動入力します。');
        const faxInput = await askPrompt('送信先FAX番号を入力してください（例: 03-1234-5678）');
        if (!faxInput) {
            console.error('[エラー] FAX番号が入力されませんでした。');
            return false;
        }
        const faxNum = faxInput.replace(/[^\d]/g, '');
        if (faxNum.length < 10) {
            console.error(`[エラー] FAX番号が短すぎます: ${faxInput}`);
            return false;
        }
        faxNumbers.push({ label: '手動入力', name: faxInput, number: faxNum });
    } else {
        // GUIモード: プレビュー画面で入力させる
        console.log('[FAX] FAX番号はプレビュー画面で入力してください。');
    }

    // ─ 送付書MD→PDF変換 ─
    registerJapaneseFonts();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfax_'));
    const coverPdfPath  = path.join(tmpDir, 'cover.pdf');
    const mergedPdfPath = path.join(tmpDir, 'fax_merged.pdf');
    const faxPdfPath    = path.join(tmpDir, 'fax_binarized.pdf');

    try {
        if (mdFile) {
            console.log(`[FAX] 送付書PDFを生成中: ${path.basename(mdFile)}`);
            await convertMdToPdf(mdFile, coverPdfPath);
            if (!fs.existsSync(coverPdfPath)) {
                throw new Error('送付書PDFの生成に失敗しました。');
            }

            // ─ PDF結合（送付書 + 添付PDF全件）─
            console.log(`[FAX] PDFを結合中...`);
            await mergePdfs([coverPdfPath, ...attachPdfs], mergedPdfPath);
        } else {
            // 送付書なし: PDF全件を指定順に使用
            if (attachPdfs.length === 1) {
                fs.copyFileSync(attachPdfs[0], mergedPdfPath);
            } else {
                console.log(`[FAX] PDFを結合中...`);
                await mergePdfs(attachPdfs, mergedPdfPath);
            }
        }

        // ─ 二値化 ─
        const modeMsg = noDither ? 'auto (ディザリングOFF)' : 'auto';
        console.log(`[FAX] FAX用に二値化中 (${FAX_DPI}dpi, mode=${modeMsg})...`);
        const { previewPaths, rawPaths, ditherStatus, pageDims } = await binarizePdfForFax(mergedPdfPath, tmpDir, noDither);

        // ─ 白紙の頁をプレビューの前に知らせる ─
        const blankPagesBeforePreview = await findBlankFaxPages(previewPaths);
        const blankWarning = formatBlankPagesWarning(blankPagesBeforePreview);
        if (blankWarning) console.log(blankWarning);

        // ─ プレビュー＋送信確認 ─
        const result: { confirmed: boolean; faxNumbers: any[] } = await askPreviewConfirm(faxNumbers, previewPaths, rawPaths, ditherStatus, blankPagesBeforePreview);
        if (!result.confirmed || result.faxNumbers.length === 0) {
            if (result.confirmed && result.faxNumbers.length === 0) {
                console.error('[エラー] FAX番号が指定されていません。');
                return false;
            }
            console.log('キャンセルしました。');
            return true;
        }
        faxNumbers = result.faxNumbers;

        // ─ 白紙頁の確認 ─
        const blankPages = await findBlankFaxPages(previewPaths);
        if (blankPages.length > 0) {
            const pagesText = blankPages.map(n => `${n}頁目`).join('、');
            if (provider === 'byosoku') {
                console.error(`[エラー] ${pagesText}が白紙です。秒速FAXは白紙の頁を全面黒にして届けるため、送信を止めました。`);
                console.error('         フォントが埋め込まれていないPDFは文字が描けず白紙になります。元のPDFを確認し、白紙頁を除くか、PDFを作り直してから送ってください。');
                return false;
            }
            console.log(`[注意] ${pagesText}が白紙です。フォントが埋め込まれていないPDFは文字が描けず白紙になるので、元のPDFを確認してください。`);
        }

        // ─ 確定したプレビューからFAX PDFを生成 ─
        console.log('[FAX] FAX PDF を生成中...');
        await buildFaxPdf(previewPaths, pageDims, faxPdfPath);

        const mergedPdfBytes = fs.readFileSync(faxPdfPath);
        const attachFilename = createFaxAttachmentFilename(attachPdfs);

        // ─ 送信する束（1通ずつの添付）を作る ─
        // mfax は全頁を1通で送る。秒速FAXは1通あたりの頁数・容量の上限に収まるよう分ける。
        let parts = [{ pages: previewPaths.map((_p, i) => i), bytes: mergedPdfBytes }];
        if (provider === 'byosoku') {
            parts = await buildFaxPdfParts(previewPaths, pageDims, tmpDir, {
                maxPages: sendConfiguration.maxPagesPerMail,
                maxBytes: sendConfiguration.maxBytesPerMail,
            });
            console.log(`[FAX] 秒速FAXの上限（${sendConfiguration.maxPagesPerMail}頁・${sendConfiguration.maxBytesPerMail}バイト）に合わせて ${parts.length} 通に分けます。`);
            parts.forEach((part, i) => {
                console.log(`  ${i + 1}通目: ${part.pages[0] + 1}〜${part.pages[part.pages.length - 1] + 1}頁（${part.pages.length}頁、${(part.bytes.length / 1024).toFixed(1)} KB）`);
            });
        }

        const transporter = nodemailer.createTransport({
            host: mailConfig.smtp.host,
            port: mailConfig.smtp.port,
            secure: mailConfig.smtp.secure,
            tls: { minVersion: mailConfig.smtp.tlsMinVersion || 'TLSv1.2' },
            auth: {
                user: mailConfig.user,
                pass: mailConfig.password
            }
        });

        // ─ 宛先ごとに個別送信（秒速FAXは束ごとに1通ずつ）─
        const { archiveFailures } = await sendFaxMails({
            faxNumbers,
            parts,
            attachFilename,
            sendConfiguration,
            transporter,
            archive: rawMessage => saveToSent(rawMessage, mailConfig),
        });

        transporter.close();

        console.log(`\n✅ FAX送信メールを送りました（${FAX_PROVIDERS[provider]}）。`);
        if (archiveFailures > 0) {
            console.log(`   ※ 送信済みフォルダへの保存に ${archiveFailures} 通失敗しました。FAX のメールは送信済みなので、送り直さないでください。`);
        }
        for (let i = 0; i < faxNumbers.length; i++) {
            const { label, name, number } = faxNumbers[i];
            console.log(`   ${i + 1}. ${formatFaxDestination({ label, name })}  (${number})`);
        }
        console.log(`   添付: ${attachFilename} (${(mergedPdfBytes.length / 1024).toFixed(1)} KB、${previewPaths.length}頁${parts.length > 1 ? `、${parts.length}通に分割` : ''})`);
        if (provider === 'byosoku') {
            console.log('   秒速FAXは正常終了の通知がありません。送れなかった場合だけエラーメールが届くので、数分後に受信箱を確認してください。');
        }
        if (attachPdfs.length > 1) {
            console.log('   結合順:');
            attachPdfs.forEach((pdfPath, i) => {
                console.log(`     ${i + 1}. ${path.basename(pdfPath)}`);
            });
        }
        return true;

    } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_e) {}
    }
}

if (require.main === module) {
    main().then(ok => {
        process.exit(ok === false ? 1 : 0);
    }).catch(err => {
        console.error(`[エラー] ${err.message}`);
        process.exit(1);
    });
}

module.exports = {
    wrapMarkdownInHtml,
    extractFaxNumbers,
    mergePdfs,
    classifyFaxInputFiles,
    createFaxAttachmentFilename,
    findPagedMarkdownForPdfs,
    getFaxSendConfiguration,
    normalizeFaxProvider,
    checkByosokuFromAddress,
    planFaxChunks,
    buildFaxMailOptions,
    chunkAttachmentFilename,
    buildFaxPdfParts,
    binarizePdfForFax,
    buildFaxPdf,
    isBlankFaxPage,
    findBlankFaxPages,
    formatBlankPagesWarning,
    buildPreviewPayload,
    describeMailServerError,
    sendFaxMails,
    main,
};
