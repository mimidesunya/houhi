/**
 * GUI が子プロセス（各ツール）を扱う道具（src/gui/process_utils.ts）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');

const { readLines, killProcessTree } = require('../dist/src/gui/process_utils.js');

function isAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (_err) {
        return false;
    }
}

async function waitFor(condition, timeoutMs = 10000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        if (condition()) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return condition();
}

test('readLines: a multi-byte character split across chunks is not broken', async () => {
    const stream = new PassThrough();
    const lines = [];
    let text = '';
    readLines(stream, line => lines.push(line), chunk => { text += chunk; });

    const bytes = Buffer.from('[PREVIEW] {"name":"東京地方裁判所"}\r\n2行目\n終わり', 'utf-8');
    // 1バイトずつ渡す（どの漢字も途中で切れる）
    for (const byte of bytes) {
        stream.write(Buffer.from([byte]));
    }
    stream.end();
    await new Promise(resolve => stream.on('end', resolve));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(lines, ['[PREVIEW] {"name":"東京地方裁判所"}', '2行目', '終わり']);
    assert.equal(text, bytes.toString('utf-8'));
    assert.doesNotMatch(text, /\uFFFD/);
});

test('killProcessTree: stops the child and the process it started', async () => {
    // 子が孫を起動し、孫の pid を出力する。どちらも放っておけば動き続ける
    const grandchildCode = 'setInterval(() => {}, 1000)';
    const childCode = `
        const { spawn } = require('child_process');
        const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: 'ignore' });
        console.log(grandchild.pid);
        setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['-e', childCode], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let grandchildPid = 0;
    try {
        grandchildPid = await new Promise((resolve, reject) => {
            readLines(child.stdout, line => resolve(Number(line.trim())));
            child.once('error', reject);
            child.once('exit', () => reject(new Error('child exited early')));
        });
        assert.ok(grandchildPid > 0);
        assert.ok(isAlive(child.pid));
        assert.ok(isAlive(grandchildPid));

        assert.equal(killProcessTree(child), true);
        assert.ok(await waitFor(() => child.exitCode !== null || child.signalCode !== null), 'child stops');
        if (process.platform === 'win32') {
            // taskkill /T は孫も止める（Windows 以外の kill() は当のプロセスだけ）
            assert.ok(await waitFor(() => !isAlive(grandchildPid)), 'grandchild stops');
        }

        // 終わったプロセスには何もしない
        assert.equal(killProcessTree(child), false);
    } finally {
        for (const pid of [child.pid, grandchildPid]) {
            if (pid && isAlive(pid)) {
                try { process.kill(pid); } catch (_err) { /* すでに終わっている */ }
            }
        }
    }
});
