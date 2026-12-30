const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    executeScript: (scriptKey, filePaths, options) => ipcRenderer.invoke('execute-script', { scriptKey, filePaths, options }),
    openConfigSettings: () => ipcRenderer.invoke('open-config-settings'),
    openDraftingKitFolder: () => ipcRenderer.invoke('open-drafting-kit-folder'),
    getConfigForEditor: () => ipcRenderer.invoke('config:get'),
    saveConfigFromEditor: (config) => ipcRenderer.invoke('config:save', config),
    onLog: (callback) => ipcRenderer.on('script-log', (_event, value) => callback(value)),
    getPathForFile: (file) => webUtils.getPathForFile(file)
});

// 受け口の外へファイルを落としても、窓をそのファイルへ移らせない。
// 画面の側が受け取ったもの（受け口、FAX の順番の並べ替え）には手を出さない
for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, (event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        const transfer = (event as DragEvent).dataTransfer;
        if (transfer) transfer.dropEffect = 'none';
    });
}
