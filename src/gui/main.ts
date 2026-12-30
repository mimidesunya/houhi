const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { loadConfigForEditor, saveConfigFromEditor } = require('../lib/config_editor');
const { buildFaxPreviewHtml } = require('./fax_preview_html');
const { readLines, killProcessTree } = require('./process_utils');

let settingsWindow = null;
// GUI から起動して、まだ動いている子プロセス。アプリを終えるときに止める
const runningChildren = new Set<any>();
const DRAFTING_KIT_FILE_NAME = 'houhi-drafting-kit.zip';
const NODE_EXECUTABLE_NAME = process.platform === 'win32' ? 'node.exe' : 'node';

function findUpward(startDir, fileName) {
    let currentDir = path.resolve(startDir);

    while (true) {
        const candidatePath = path.join(currentDir, fileName);
        if (fs.existsSync(candidatePath)) {
            return candidatePath;
        }

        const parentDir = path.dirname(currentDir);
        if (parentDir === currentDir) {
            return null;
        }
        currentDir = parentDir;
    }
}

function findProjectRootFallback(searchRoots) {
    for (const searchRoot of searchRoots) {
        let currentDir = path.resolve(searchRoot);

        while (true) {
            if (
                fs.existsSync(path.join(currentDir, 'package.json')) ||
                fs.existsSync(path.join(currentDir, 'config.template.json'))
            ) {
                return currentDir;
            }

            const parentDir = path.dirname(currentDir);
            if (parentDir === currentDir) {
                break;
            }
            currentDir = parentDir;
        }
    }

    return process.cwd();
}

function resolveDraftingKitInfo() {
    const searchRoots = [
        process.cwd(),
        __dirname,
        path.resolve(__dirname, '../../..'),
        path.dirname(process.execPath),
    ].filter(Boolean);

    for (const searchRoot of searchRoots) {
        const zipPath = findUpward(searchRoot, DRAFTING_KIT_FILE_NAME);
        if (zipPath) {
            return {
                exists: true,
                zipPath,
                folderPath: path.dirname(zipPath),
                fileName: DRAFTING_KIT_FILE_NAME,
                openError: null,
            };
        }
    }

    const folderPath = findProjectRootFallback(searchRoots);
    return {
        exists: false,
        zipPath: path.join(folderPath, DRAFTING_KIT_FILE_NAME),
        folderPath,
        fileName: DRAFTING_KIT_FILE_NAME,
        openError: null,
    };
}

function resolveAppIconPath() {
    const candidates = [
        path.resolve(__dirname, '../../../platforms/windows/launcher/app.ico'),
        path.resolve(process.cwd(), 'platforms', 'windows', 'launcher', 'app.ico')
    ];

    return candidates.find(candidate => fs.existsSync(candidate));
}

const appIconPath = resolveAppIconPath();

function createWindow() {
    const win = new BrowserWindow({
        width: 480,
        height: 730,
        icon: appIconPath,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        },
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#00000000',
            symbolColor: '#74b1be'
        },
        transparent: true, // For glass effect background
        vibrancy: 'under-window', // macOS specific, but good to have
        backgroundColor: '#00000000' // Transparent
    });

    win.loadFile(path.join(__dirname, 'index.html'));
    // win.webContents.openDevTools(); // For debugging
}

function createConsoleWindow() {
    const consoleWin = new BrowserWindow({
        width: 800,
        height: 500,
        icon: appIconPath,
        webPreferences: {
            preload: path.join(__dirname, 'console_preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        },
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#1a1a2e',
            symbolColor: '#64b5f6'
        },
        backgroundColor: '#1a1a2e',
        show: false
    });

    consoleWin.loadFile(path.join(__dirname, 'console.html'));
    
    consoleWin.once('ready-to-show', () => {
        consoleWin.show();
    });

    // consoleWin.webContents.openDevTools(); // For debugging

    return consoleWin;
}

function createSettingsWindow(parentWin = null) {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.focus();
        return settingsWindow;
    }

    settingsWindow = new BrowserWindow({
        width: 720,
        height: 820,
        minWidth: 640,
        minHeight: 680,
        parent: parentWin || undefined,
        icon: appIconPath,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        },
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#141a21',
            symbolColor: '#64b5f6'
        },
        backgroundColor: '#171d24',
        show: false
    });

    settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
    settingsWindow.once('ready-to-show', () => {
        settingsWindow.show();
    });
    settingsWindow.on('closed', () => {
        settingsWindow = null;
    });

    return settingsWindow;
}

app.whenReady().then(() => {
    if (process.platform === 'win32') {
        app.setAppUserModelId('jp.mimidesunya.houhi');
    }

    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

// 画面を別のページへ移らせず、新しい窓も開かせない。
// HTML ファイルを窓へ落とすとそのページへ移り、preload の API（ツールの実行、設定の読み書き）を使えてしまう
app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => {
        event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// アプリを終えるときに、残っている子プロセスを止める（Windows では親が終わっても子は動き続ける）
app.on('will-quit', () => {
    for (const child of runningChildren) {
        killProcessTree(child);
    }
    runningChildren.clear();
});

// Script definitions
const SCRIPTS = {
    'pdf': { path: 'src/convert_to_pdf.js', name: '裁判文書PDF作成' },
    'word': { path: 'src/convert_to_word.js', name: '裁判文書Word作成' },
    'ai_archive': { path: 'src/archive_for_ai.js', name: 'AI分析用アーカイブ作成' },
    'stamp': { path: 'src/stamp_evidence_number.js', name: '号証スタンプ' },
    'fax_send': { path: 'src/fax_send.js', name: 'FAX送信（mfax／秒速FAX）' },
    'transcribe_audio': { path: 'src/transcribe_audio.js', name: '音声認識' },
    'address_label': { path: 'src/address_label.js', name: '宛名ラベルPDF作成' }
};

function resolveBundledNodePath() {
    const resourcesPath = (process as any).resourcesPath;
    const runtimeRoot = process.execPath ? path.dirname(path.dirname(process.execPath)) : null;
    const candidates = [
        process.env.HOUHI_NODE || null,
        runtimeRoot ? path.join(runtimeRoot, 'node', NODE_EXECUTABLE_NAME) : null,
        resourcesPath ? path.join(resourcesPath, 'node', NODE_EXECUTABLE_NAME) : null,
        path.resolve(__dirname, '../../../../runtime/node', NODE_EXECUTABLE_NAME),
        path.resolve(__dirname, '../../../../node', NODE_EXECUTABLE_NAME)
    ].filter(Boolean);

    return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function resolveNodeRuntime() {
    const bundledNodePath = resolveBundledNodePath();
    if (bundledNodePath) {
        return {
            command: bundledNodePath,
            label: 'houhi bundled-node'
        };
    }

    return {
        command: NODE_EXECUTABLE_NAME,
        label: NODE_EXECUTABLE_NAME
    };
}

function createNodeScriptProcess(scriptPath, scriptArgs, cwd, nodeRuntime) {
    return spawn(nodeRuntime.command, [scriptPath, ...scriptArgs], {
        cwd,
        shell: false,
        windowsHide: true,
        env: { ...process.env }
    });
}

function isIgnorableChildStderrLine(line) {
    return line.includes('crashpad') &&
        line.includes('CreateFile') &&
        line.includes('Access is denied');
}

ipcMain.handle('execute-script', async (event, { scriptKey, filePaths, options }) => {
    if (!SCRIPTS[scriptKey]) {
        throw new Error('Invalid script key');
    }

    const script = SCRIPTS[scriptKey];
    const scriptRoot = path.resolve(__dirname, '../../');
    const scriptPath = path.resolve(scriptRoot, script.path);
    const extraArgs = Array.isArray(options) ? options : [];
    const scriptArgs = [...extraArgs, ...filePaths];
    const nodeRuntime = resolveNodeRuntime();

    // Create console window for this task
    const consoleWin = createConsoleWindow();

    // Wait for console window to be ready
    await new Promise(resolve => {
        consoleWin.webContents.once('did-finish-load', () => {
            setTimeout(resolve, 100); // Small delay to ensure preload is ready
        });
    });

    // Send task info to console window
    consoleWin.webContents.send('console-task-info', {
        taskName: script.name,
        fileCount: filePaths.length,
        files: filePaths.map(p => path.basename(p))
    });

    // Log command to console window
    const quotedOptions = extraArgs.map(arg => `"${arg}"`).join(' ');
    const quotedPaths = filePaths.map(p => `"${p}"`).join(' ');
    const command = `"${nodeRuntime.command}" "${scriptPath}" ${quotedOptions} ${quotedPaths}`.trim();
    consoleWin.webContents.send('console-command', `実行コマンド: ${nodeRuntime.label} ${path.basename(scriptPath)} ...`);
    consoleWin.webContents.send('console-info', `作業ディレクトリ: ${scriptRoot}`);

    // Also send to main window
    event.sender.send('script-log', `実行コマンド: ${command}\n`);

    return new Promise((resolve, reject) => {
        // Use spawn for real-time output streaming
        // shell: false to properly handle spaces in file paths
        // Prefer the Node runtime bundled with the Windows release package so
        // clean machines do not need a separate Node.js install.
        const childProcess = createNodeScriptProcess(scriptPath, scriptArgs, scriptRoot, nodeRuntime);
        runningChildren.add(childProcess);

        let stdout = '';
        let stderr = '';
        // コンソールの窓を閉じて処理を止めたとき true
        let cancelled = false;

        // Safe send helper — guards against destroyed window
        const safeSend = (channel, data) => {
            if (consoleWin && !consoleWin.isDestroyed()) {
                consoleWin.webContents.send(channel, data);
            }
        };

        // 子プロセスの標準入力へ書く。終わったプロセスへ書くと EPIPE になるので、動いているときだけ書く
        const writeToChild = (text) => {
            if (childProcess.exitCode === null && childProcess.signalCode === null && childProcess.stdin.writable) {
                childProcess.stdin.write(text);
            }
        };
        childProcess.stdin.on('error', () => {
            // 子プロセスが先に終わった
        });

        // コンソールの窓を閉じたら、動いている処理も止める
        // （止めないと、窓がないまま裏で動き続け、FAX の確認待ちなどが残る）
        consoleWin.once('closed', () => {
            if (killProcessTree(childProcess)) {
                cancelled = true;
            }
        });

        let activePreviewWin = null;
        const handleStdoutLine = async (line) => {
            if (!line.trim()) return;

            // [REGEN_DONE] マーカ: プレビューウィンドウの画像を更新
            if (line.startsWith('[REGEN_DONE]') && activePreviewWin && !activePreviewWin.isDestroyed()) {
                const pageNum = parseInt(line.replace('[REGEN_DONE]', '').trim());
                activePreviewWin.webContents.executeJavaScript(`reloadPage(${pageNum})`);
                return;
            }

            // [PREVIEW] マーカはプレビューウィンドウに変換
            if (line.startsWith('[PREVIEW]')) {
                const raw = line.replace('[PREVIEW]', '').trim();
                let previewData;
                try {
                    previewData = JSON.parse(raw);
                    if (!Array.isArray(previewData.images) || previewData.images.length === 0) {
                        throw new Error('プレビュー画像がありません');
                    }
                } catch (err) {
                    // 確認画面を出せないときは送らない
                    safeSend('console-error', `プレビューを表示できませんでした: ${err.message}`);
                    writeToChild('n\n');
                    return;
                }
                const previewDir = path.dirname(previewData.images[0]);
                const previewHtmlPath = path.join(previewDir, '_preview.html');
                fs.writeFileSync(previewHtmlPath, buildFaxPreviewHtml(previewData), 'utf-8');

                const parentWin = consoleWin && !consoleWin.isDestroyed() ? consoleWin : null;
                const previewWin = new BrowserWindow({
                    width: 720,
                    height: 860,
                    parent: parentWin,
                    modal: true,
                    webPreferences: { nodeIntegration: false, contextIsolation: true },
                    backgroundColor: '#1a1a2e',
                    show: false
                });
                activePreviewWin = previewWin;
                previewWin.setMenuBarVisibility(false);
                previewWin.loadFile(previewHtmlPath);
                previewWin.once('ready-to-show', () => previewWin.show());

                let confirmedFaxJson = '';
                previewWin.on('page-title-updated', (ev, title) => {
                    ev.preventDefault();
                    const confirmFaxMatch = title.match(/^__CONFIRM_FAX_(.+)__$/);
                    if (confirmFaxMatch) {
                        confirmedFaxJson = confirmFaxMatch[1];
                        activePreviewWin = null;
                        previewWin.close();
                        return;
                    }
                    if (title === '__CANCEL__') {
                        activePreviewWin = null;
                        previewWin.close();
                        return;
                    }
                    const regenMatch = title.match(/^__REGEN_(\d+)_(dither|nodither)__$/);
                    if (regenMatch) {
                        writeToChild(`REGEN ${regenMatch[1]} ${regenMatch[2]}\n`);
                    }
                });

                await new Promise(resolve => {
                    previewWin.on('closed', resolve);
                });

                if (confirmedFaxJson) {
                    writeToChild(`CONFIRM_FAX ${confirmedFaxJson}\n`);
                } else {
                    writeToChild('n\n');
                }
                return;
            }

            // Detect different types of messages
            if (line.includes('エラー') || line.includes('Error') || line.includes('error')) {
                safeSend('console-error', line);
            } else if (line.includes('警告') || line.includes('Warning') || line.includes('warning')) {
                safeSend('console-warning', line);
            } else if (line.includes('完了') || line.includes('成功') || line.includes('Success')) {
                safeSend('console-success', line);
            } else if (line.includes('処理中') || line.includes('開始') || line.includes('...')) {
                safeSend('console-info', line);
            } else {
                safeSend('console-log', line);
            }
        };

        // Stream stdout in real-time（行ごとに処理する。確認画面を待つあいだも、次の行は受け取る）
        readLines(childProcess.stdout, (line) => {
            handleStdoutLine(line).catch((err) => {
                safeSend('console-error', `出力の処理に失敗しました: ${err.message}`);
            });
        }, (text) => {
            stdout += text;
        });

        // Stream stderr in real-time
        readLines(childProcess.stderr, (line) => {
            if (line.trim() && !isIgnorableChildStderrLine(line)) {
                stderr += line + '\n';
                safeSend('console-error', line);
            }
        });

        childProcess.on('close', (code) => {
            runningChildren.delete(childProcess);

            // Auto-close logic
            const setAutoClose = () => {
                if (!consoleWin.isDestroyed()) {
                    consoleWin.webContents.send('console-info', 'ℹ️ このウィンドウは10分後に自動的に閉じます');
                    setTimeout(() => {
                        if (!consoleWin.isDestroyed()) {
                            consoleWin.close();
                        }
                    }, 10 * 60 * 1000); // 10 minutes
                }
            };

            if (code === 0) {
                safeSend('console-success', '─'.repeat(50));
                safeSend('console-success', '✅ 処理が正常に完了しました');
                safeSend('console-complete', true);
                setAutoClose();
                resolve({ 
                    success: true, 
                    output: stdout 
                });
            } else {
                safeSend('console-error', '─'.repeat(50));
                safeSend('console-error', `❌ 処理がエラーで終了しました (コード: ${code})`);
                safeSend('console-complete', false);
                setAutoClose();
                resolve({ 
                    success: false, 
                    output: stdout, 
                    error: stderr, 
                    code: code,
                    cancelled
                });
            }
        });

        childProcess.on('error', (error) => {
            runningChildren.delete(childProcess);
            safeSend('console-error', `プロセスエラー: ${error.message}`);
            safeSend('console-complete', false);
            resolve({ 
                success: false, 
                output: stdout, 
                error: error.message, 
                code: -1 
            });
        });
    });
});

ipcMain.handle('open-config-settings', (event) => {
    createSettingsWindow(BrowserWindow.fromWebContents(event.sender));
    return true;
});

ipcMain.handle('open-drafting-kit-folder', async () => {
    const kitInfo = resolveDraftingKitInfo();

    if (kitInfo.exists) {
        shell.showItemInFolder(kitInfo.zipPath);
        return kitInfo;
    }

    const openError = await shell.openPath(kitInfo.folderPath);
    return {
        ...kitInfo,
        openError: openError || null,
    };
});

ipcMain.handle('config:get', () => {
    return loadConfigForEditor();
});

ipcMain.handle('config:save', (_event, config) => {
    return saveConfigFromEditor(config);
});
