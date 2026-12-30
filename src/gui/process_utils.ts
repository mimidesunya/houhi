/**
 * GUI から起動した子プロセス（各ツール）の出力の読み取りと、止め方。
 */
const { spawn } = require('child_process');

/**
 * 子プロセスの出力を行ごとに渡す。
 * データの切れ目は文字の途中に来ることがあるので、Buffer ごとに toString せず、utf8 として読む
 * （漢字の途中で切れると、行が文字化けし、[PREVIEW] の JSON の中の名前も壊れる）。
 * 改行で終わらない最後の行は、出力が終わったときに渡す。
 */
export function readLines(stream: any, onLine: (line: string) => void, onText?: (text: string) => void) {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (text: string) => {
        if (onText) onText(text);
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            onLine(line.replace(/\r$/, ''));
        }
    });
    stream.on('end', () => {
        if (buffer) {
            const rest = buffer;
            buffer = '';
            onLine(rest.replace(/\r$/, ''));
        }
    });
}

/**
 * 子プロセスを、そこから起動されたプロセスごと止める。すでに終わっていれば何もしない。
 * Windows の kill() は当のプロセスしか止めないので、taskkill /T で子孫も止める。
 */
export function killProcessTree(child: any) {
    if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) {
        return false;
    }

    if (process.platform === 'win32') {
        try {
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
                shell: false
            });
            // taskkill を起動できなければ、当のプロセスだけでも止める
            killer.on('error', () => {
                try { child.kill(); } catch (_err) { /* すでに終わっている */ }
            });
            return true;
        } catch (_err) {
            // 下の kill() に任せる
        }
    }

    try {
        return child.kill();
    } catch (_err) {
        return false;
    }
}
