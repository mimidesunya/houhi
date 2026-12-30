const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    postprocessPdfJsAssets,
    requiredDirectories,
    requiredFiles,
    requiredRuntimeFiles,
} = require('../scripts/package_pdfjs_release.js');

test('PDF raster dependencies stay pinned to the compatible runtime pair', () => {
    const packageJson = require('../package.json');
    assert.equal(packageJson.dependencies['pdfjs-dist'], '4.10.38');
    assert.equal(packageJson.dependencies['@napi-rs/canvas'], '0.1.100');
    assert.equal(packageJson.dependencies.canvas, undefined);
});

test('Word generation dependency stays pinned for reproducible Windows releases', () => {
    const packageJson = require('../package.json');
    assert.equal(packageJson.dependencies.docx, '9.7.1');
    assert.ok(requiredRuntimeFiles.includes(path.join('app', 'node_modules', 'docx', 'dist', 'index.cjs')));
    assert.ok(requiredRuntimeFiles.includes(path.join('app', 'dist', 'src', 'convert_to_word.js')));
});

test('PDF.js release assets: copies every runtime asset required by the pinned version', (t) => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'houhi-pdfjs-release-'));
    t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

    const sourceDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const destinationDir = path.join(tempRoot, 'app', 'node_modules', 'pdfjs-dist');

    postprocessPdfJsAssets({
        sourceDir,
        destinationDir,
        packageDir: tempRoot,
        releaseRoot: tempRoot,
    });

    for (const relativePath of requiredFiles) {
        assert.ok(fs.statSync(path.join(destinationDir, relativePath)).isFile());
    }
    for (const relativePath of requiredDirectories) {
        assert.ok(fs.statSync(path.join(destinationDir, relativePath)).isDirectory());
    }
});

test('Windows packager: the node_modules filter keeps the PDF.js files the pinned version loads', () => {
    const { shouldCopyNodeModule } = require('../scripts/package_windows_release.js');
    const nodeModules = path.resolve('node_modules');
    // 上のフォルダから順に、コピーの判定をすべて通るか
    const isKept = (relativePath) => {
        const parts = relativePath.split('/');
        for (let depth = 1; depth <= parts.length; depth++) {
            const sourcePath = path.join(nodeModules, ...parts.slice(0, depth));
            const stat = fs.statSync(sourcePath);
            const entry = { name: parts[depth - 1], isDirectory: () => stat.isDirectory() };
            if (!shouldCopyNodeModule(sourcePath, '', entry)) return false;
        }
        return true;
    };

    for (const relativePath of requiredFiles) {
        assert.ok(isKept(`pdfjs-dist/${relativePath.replace(/\\/g, '/')}`), relativePath);
    }
    assert.ok(isKept('pdfjs-dist/image_decoders/pdf.image_decoders.mjs'));
    assert.ok(isKept('pdfjs-dist/cmaps/90ms-RKSJ-H.bcmap'));
    assert.ok(isKept('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
    assert.equal(isKept('pdfjs-dist/legacy/build/pdf.mjs.map'), false);
    assert.equal(isKept('pdfjs-dist/build/pdf.mjs'), false);
});
