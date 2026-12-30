// blob の URL を消すまでの時間。すぐ消すと、保存が始まる前に URL が無効になるブラウザがある
const REVOKE_DELAY_MS = 60000;

/**
 * 作ったファイル（PDF・ZIP）をブラウザに保存させる
 */
export function downloadBytes(filename: string, bytes: Uint8Array, mimeType: string) {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([arrayBuffer], { type: mimeType }));
    const link = document.createElement('a');

    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
