type ConfigMap = Record<string, any>;

let loadedConfig: ConfigMap = {};

function byId<T extends HTMLElement>(id: string): T {
    const element = document.getElementById(id);
    if (!element) {
        throw new Error(`Missing element: ${id}`);
    }
    return element as T;
}

function input(id: string) {
    return byId<HTMLInputElement>(id);
}

function textarea(id: string) {
    return byId<HTMLTextAreaElement>(id);
}

function status(message: string, type: 'normal' | 'ok' | 'error' = 'normal') {
    const statusEl = byId('status');
    statusEl.textContent = message;
    statusEl.classList.toggle('ok', type === 'ok');
    statusEl.classList.toggle('error', type === 'error');
}

// 音声認識の API キーの一覧（並びが優先順位）。キーは伏せ字で、見分けるために末尾の4字だけを出す。
function createKeyList(id: string) {
    const container = byId(id);
    return (window as any).apiKeyList.createApiKeyList(container, {
        name: container.getAttribute('aria-label') || 'APIキー',
        placeholder: container.dataset.placeholder,
        inputType: 'password',
        onStatus: (message: string, type: string) => status(message, type === 'success' ? 'ok' : type === 'error' ? 'error' : 'normal'),
    });
}

const openaiKeyList = createKeyList('transcriptionOpenaiApiKeys');
const geminiKeyList = createKeyList('transcriptionGeminiApiKeys');

// 1つなら前の版と同じ文字列、予備があれば配列で保存する。
function keysForConfig(keys: string[]) {
    return keys.length > 1 ? keys : keys[0] || '';
}

function asObject(value: any): ConfigMap {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function setValue(id: string, value: any) {
    input(id).value = value == null ? '' : String(value);
}

function setChecked(id: string, value: any) {
    input(id).checked = Boolean(value);
}

function readPort(id: string) {
    const raw = input(id).value.trim();
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error(`${id} は 1 から 65535 の整数で入力してください。`);
    }
    return value;
}

function parseProperties() {
    const raw = textarea('copperProperties').value.trim();
    if (raw === '') {
        return {};
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('追加プロパティ JSON はオブジェクトで入力してください。');
    }
    return parsed;
}

function fillForm(config: ConfigMap) {
    const pdf = asObject(config.pdf);
    const copper = asObject(config.copper);
    const copperProperties = asObject(copper.properties);
    const mail = asObject(config.mail);
    const smtp = asObject(mail.smtp);
    const imap = asObject(mail.imap);
    const mfax = asObject(config.mfax);
    const fax = asObject(config.fax);
    const byosokuFax = asObject(config.byosokuFax);
    const transcription = asObject(config.transcription);

    setValue('pdfEngine', pdf.engine || 'chrome');
    setValue('chromePath', pdf.chromePath);

    setValue('copperServerUri', copper.serverUri);
    setValue('copperUser', copper.user);
    setValue('copperPassword', copper.password);
    textarea('copperProperties').value = JSON.stringify(copperProperties, null, 4);

    setValue('mailUser', mail.user);
    setValue('mailPassword', mail.password);

    setValue('smtpHost', smtp.host);
    setValue('smtpPort', smtp.port);
    setChecked('smtpSecure', smtp.secure);
    setValue('smtpTls', smtp.tlsMinVersion);

    setValue('imapHost', imap.host);
    setValue('imapPort', imap.port);
    setChecked('imapSecure', imap.secure);
    setValue('imapTls', imap.tlsMinVersion);

    setValue('mfaxSendPassword', mfax.sendPassword);
    setValue('mfaxFromAddress', mfax.fromAddress);
    setValue('mfaxSelfFax', mfax.selfFax);

    setValue('faxProvider', fax.provider || 'mfax');
    setValue('byosokuSendAddress', byosokuFax.sendAddress);
    setValue('byosokuFromAddress', byosokuFax.fromAddress);
    setValue('byosokuMaxPages', byosokuFax.maxPagesPerMail || 10);
    setValue('byosokuMaxBytes', byosokuFax.maxBytesPerMail || 1000000);

    setValue('transcriptionProvider', transcription.provider || 'openai');
    setValue('transcriptionLanguage', transcription.language || 'ja');
    setValue('transcriptionModel', transcription.model);
    openaiKeyList.setKeys(transcription.openaiApiKey);
    geminiKeyList.setKeys(transcription.geminiApiKey);
    setValue('transcriptionOpenaiModel', transcription.openaiModel || 'gpt-4o-transcribe-diarize');
    setValue('transcriptionGeminiModel', transcription.geminiModel || 'gemini-3.5-flash');
}

function buildConfigFromForm() {
    const config = { ...loadedConfig };
    const pdf = { ...asObject(config.pdf) };
    const copper = { ...asObject(config.copper) };
    const mail = { ...asObject(config.mail) };
    const smtp = { ...asObject(mail.smtp) };
    const imap = { ...asObject(mail.imap) };
    const mfax = { ...asObject(config.mfax) };
    const fax = { ...asObject(config.fax) };
    const byosokuFax = { ...asObject(config.byosokuFax) };
    const transcription = { ...asObject(config.transcription) };

    pdf.engine = input('pdfEngine').value.trim() || 'chrome';
    pdf.chromePath = input('chromePath').value.trim();

    copper.serverUri = input('copperServerUri').value.trim();
    copper.user = input('copperUser').value.trim();
    copper.password = input('copperPassword').value;
    copper.properties = parseProperties();

    mail.user = input('mailUser').value.trim();
    mail.password = input('mailPassword').value;

    smtp.host = input('smtpHost').value.trim();
    smtp.port = readPort('smtpPort');
    smtp.secure = input('smtpSecure').checked;
    smtp.tlsMinVersion = input('smtpTls').value.trim() || 'TLSv1.2';

    imap.host = input('imapHost').value.trim();
    imap.port = readPort('imapPort');
    imap.secure = input('imapSecure').checked;
    imap.tlsMinVersion = input('imapTls').value.trim() || 'TLSv1.2';

    mfax.sendPassword = input('mfaxSendPassword').value;
    mfax.fromAddress = input('mfaxFromAddress').value.trim();
    mfax.selfFax = input('mfaxSelfFax').value.trim();

    fax.provider = input('faxProvider').value.trim() || 'mfax';
    byosokuFax.sendAddress = input('byosokuSendAddress').value.trim();
    byosokuFax.fromAddress = input('byosokuFromAddress').value.trim();
    byosokuFax.maxPagesPerMail = Number(input('byosokuMaxPages').value) || 10;
    byosokuFax.maxBytesPerMail = Number(input('byosokuMaxBytes').value) || 1000000;

    transcription.provider = input('transcriptionProvider').value.trim() || 'openai';
    transcription.language = input('transcriptionLanguage').value.trim() || 'ja';
    transcription.model = input('transcriptionModel').value.trim();
    transcription.openaiApiKey = keysForConfig(openaiKeyList.getKeys());
    transcription.geminiApiKey = keysForConfig(geminiKeyList.getKeys());
    transcription.openaiModel = input('transcriptionOpenaiModel').value.trim() || 'gpt-4o-transcribe-diarize';
    transcription.geminiModel = input('transcriptionGeminiModel').value.trim() || 'gemini-3.5-flash';

    mail.smtp = smtp;
    mail.imap = imap;
    config.pdf = pdf;
    config.copper = copper;
    config.mail = mail;
    config.mfax = mfax;
    config.fax = fax;
    config.byosokuFax = byosokuFax;
    config.transcription = transcription;

    return config;
}

async function loadConfig() {
    status('設定を読み込んでいます。');
    const result = await window.electronAPI.getConfigForEditor();
    loadedConfig = result.config || {};
    byId('configPath').textContent = result.configPath || '(未決定)';
    byId('configPath').setAttribute('title', result.configPath || '');
    fillForm(loadedConfig);

    if (result.parseError) {
        status(`config.json の解析に失敗しました。保存すると現在のフォーム内容で上書きします: ${result.parseError}`, 'error');
    } else if (result.created && result.createdFromTemplate) {
        status('config.template.json から config.json を作成しました。', 'ok');
    } else if (result.created) {
        status('既定値で config.json を作成しました。', 'ok');
    } else {
        status('設定を読み込みました。', 'ok');
    }
}

async function saveConfig() {
    try {
        const saveButton = byId<HTMLButtonElement>('saveButton');
        saveButton.disabled = true;
        status('保存しています。');

        const config = buildConfigFromForm();
        const result = await window.electronAPI.saveConfigFromEditor(config);
        loadedConfig = result.config || config;
        // 空の行と重複を除いた、保存したとおりの並びに直す。
        openaiKeyList.setKeys(openaiKeyList.getKeys());
        geminiKeyList.setKeys(geminiKeyList.getKeys());
        byId('configPath').textContent = result.configPath || '(未決定)';
        status('保存しました。', 'ok');
    } catch (err) {
        status(err instanceof Error ? err.message : String(err), 'error');
    } finally {
        byId<HTMLButtonElement>('saveButton').disabled = false;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    byId('reloadButton').addEventListener('click', () => {
        loadConfig().catch(err => status(err instanceof Error ? err.message : String(err), 'error'));
    });
    byId('saveButton').addEventListener('click', () => {
        saveConfig();
    });

    loadConfig().catch(err => status(err instanceof Error ? err.message : String(err), 'error'));
});
