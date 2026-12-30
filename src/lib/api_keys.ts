/**
 * 予備の API キー。
 *
 * 設定の API キーの欄には、キーを1つ書くほか、カンマ・空白・改行で区切って複数書ける（配列でもよい）。
 * 先頭から順に使い、クレジット切れ・無効・権限なし・割当て超過でそのキーが使えなくなったら次のキーへ替えて、
 * 同じ実行の残りはそのキーで続ける。前のキーへは戻らない（次の実行はまた先頭から試す）。
 *
 * キーの値はログに出さない。何番目のキーかだけを出す。
 * （mimi-ocr の src/lib/api_keys.ts と同じ考え方。判定の語句を直すときは両方を直す）
 */

const PROVIDER_LABELS: Record<string, string> = { gemini: 'Gemini', openai: 'OpenAI' };

/**
 * 文字列（1つ、又はカンマ・空白・改行区切り）か配列を、重複のないキーの並びにする。
 */
export function parseApiKeys(...values: unknown[]): string[] {
    const keys: string[] = [];
    const seen = new Set<string>();
    const add = (value: unknown) => {
        if (Array.isArray(value)) {
            value.forEach(add);
            return;
        }
        if (typeof value !== 'string') return;
        for (const part of value.split(/[\s,;]+/)) {
            const key = part.trim();
            if (!key || seen.has(key)) continue;
            seen.add(key);
            keys.push(key);
        }
    };
    values.forEach(add);
    return keys;
}

/**
 * キーの置き場所を優先順に並べて渡すと、最初にキーが見つかった置き場所のキーを返す。
 * 設定ファイルにキーがあれば環境変数は見ない、というこれまでの順序を保つ。
 */
export function firstConfiguredApiKeys(...sources: unknown[]): string[] {
    for (const source of sources) {
        const keys = parseApiKeys(source);
        if (keys.length > 0) return keys;
    }
    return [];
}

function errorText(err: any): string {
    if (!err) return '';
    if (typeof err === 'string') return err;
    const parts = [err.message, err.code, err.type, err.error?.message, err.error?.type, err.error?.code, err.error?.status];
    return parts.filter(part => typeof part === 'string' && part).join(' ');
}

function errorStatus(err: any): number {
    const direct = Number(err?.status ?? err?.statusCode ?? err?.response?.status);
    if (Number.isInteger(direct) && direct >= 100 && direct <= 599) return direct;
    const text = errorText(err);
    const match = text.match(/"code"\s*:\s*([1-5]\d\d)\b/)
        || text.match(/\b(?:HTTP|status|error|failed)[ :]+([1-5]\d\d)\b/i);
    return match ? Number(match[1]) : 0;
}

// キーそのものが拒まれた（無効・期限切れ・権限なし・アカウント停止）
const KEY_REJECTED_PATTERN = /API[_ ]?key (?:not valid|expired|invalid)|API_KEY_INVALID|invalid_api_key|incorrect api key|invalid x-api-key|authentication_error|account_deactivated|PERMISSION_DENIED|permission_error/i;
// 残高・月や日の上限を使い切った（待っても戻らない）
const CREDIT_EXHAUSTED_PATTERN = /insufficient_quota|credit balance is too low|credits? (?:are|is|have been|has been) (?:depleted|exhausted)|prepayment credits|billing[_ ]hard[_ ]limit|usage limits?\b[^.]*\.\s*You will regain|PerDay|per day|daily (?:limit|quota)/i;
// 1分あたりの上限（少し待てば戻るので、キーは替えない）
const SHORT_RATE_LIMIT_PATTERN = /PerMinute|per min(?:ute)?\b|\b[RT]PM\b|rate_limit_error|rate limit reached/i;

/**
 * このキーではもう続けられない失敗なら、その理由（ログ用の短い語）を返す。そうでなければ ''。
 */
export function describeApiKeyFailure(err: unknown): string {
    const status = errorStatus(err);
    const text = errorText(err);
    if (status === 401 || status === 403 || KEY_REJECTED_PATTERN.test(text)) return 'キーが無効か、権限がない';
    if (status === 402 || CREDIT_EXHAUSTED_PATTERN.test(text)) return 'クレジットか割当てを使い切った';
    if (status === 429 && !SHORT_RATE_LIMIT_PATTERN.test(text)) return '割当てを超えた';
    return '';
}

/**
 * 1つのプロバイダーのキーの並びと、今使っているキーの位置。
 */
export class ApiKeyChain {
    readonly provider: string;
    readonly keys: string[];
    private index = 0;
    private allFailedWarned = false;

    constructor(providerName: string, keys: unknown) {
        this.provider = String(providerName || '').trim().toLowerCase();
        this.keys = parseApiKeys(keys);
    }

    get label(): string {
        return PROVIDER_LABELS[this.provider] || this.provider;
    }

    get size(): number {
        return this.keys.length;
    }

    get current(): string {
        return this.keys[this.index] || '';
    }

    /** 今使っているキーが何番目か（1 始まり）。ログ用 */
    get ordinal(): number {
        return this.index + 1;
    }

    /**
     * failedKey が使えなかったときに呼ぶ。別のキーで続けられるなら true、もう無ければ false。
     * 並行のリクエストが同じキーで続けて失敗しても、キーは1つずつしか進まない。
     */
    advance(failedKey: string, reason = ''): boolean {
        const failedIndex = this.keys.indexOf(failedKey);
        if (failedIndex >= 0 && failedIndex < this.index) return true;
        if (this.index + 1 >= this.keys.length) {
            if (this.keys.length > 1 && !this.allFailedWarned) {
                this.allFailedWarned = true;
                console.warn(`[APIキー] ${this.label} は予備も含めて ${this.keys.length} 本とも使えません${reason ? `（${reason}）` : ''}。`);
            }
            return false;
        }
        this.index += 1;
        console.warn(`[APIキー] ${this.label} の ${this.index} 番目のキーが使えません${reason ? `（${reason}）` : ''}。予備の ${this.index + 1} 番目（全 ${this.keys.length} 本）に替えて続けます。`);
        return true;
    }
}

/**
 * request(apiKey) を今のキーで呼び、キーのせいで失敗したら予備のキーで呼び直す。
 * キーのせいでない失敗と、予備が尽きたあとの失敗は、そのまま投げる。
 */
export async function withApiKeyFallback<T>(chain: ApiKeyChain, request: (apiKey: string) => Promise<T>): Promise<T> {
    for (;;) {
        const apiKey = chain.current;
        try {
            return await request(apiKey);
        } catch (err) {
            const reason = describeApiKeyFailure(err);
            if (!reason || !chain.advance(apiKey, reason)) throw err;
        }
    }
}

/**
 * HTTP の失敗を、状態コードつきの Error にする（describeApiKeyFailure が状態コードを読めるように）。
 */
export function httpError(message: string, status: number): Error & { status: number } {
    return Object.assign(new Error(message), { status });
}

/**
 * エラーの文面にキーが写っていたら伏せる（API の応答が、送ったキーをそのまま、又は一部だけ返すことがある）。
 */
export function maskApiKeys(text: string, keys: unknown): string {
    let masked = String(text ?? '');
    for (const key of parseApiKeys(keys)) {
        masked = masked.split(key).join('（APIキー）');
    }
    // OpenAI は「Incorrect API key provided: sk-…abcd.」と、キーの頭と末尾を返す
    return masked.replace(/(Incorrect API key provided:\s*)[^\s"\\]+/gi, '$1（APIキー）');
}
