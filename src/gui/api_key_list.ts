// API キーの一覧の入力欄。上のキーから順に使うので、並びがそのまま優先順位になる。
// mimi-ocr と houhi で同じファイルを使う。直すときは両方の src/gui/api_key_list.ts を直す。

type ApiKeyListStatus = 'normal' | 'success' | 'error';

type ApiKeyListOptions = {
    /** 読み上げに使う名前（「Gemini のAPIキー」など）。 */
    name: string;
    placeholder?: string;
    inputType?: 'text' | 'password';
    buttonClass?: string;
    /** 渡すと、各行に貼り付けのボタンを出す。 */
    readClipboard?: () => Promise<string>;
    onStatus?: (message: string, type: ApiKeyListStatus) => void;
};

type ApiKeyListFocus = { index: number; part: 'input' | 'up' | 'down' };

const apiKeyListApi = (() => {
    /** 文字列（1つ、又はカンマ・空白・改行区切り）や配列を、重複のないキーの並びにする。 */
    function splitApiKeys(...values: any[]): string[] {
        const keys: string[] = [];
        values.forEach(value => {
            const parts = Array.isArray(value) ? splitApiKeys(...value) : String(value ?? '').split(/[\s,;]+/);
            parts.forEach(key => {
                if (key && !keys.includes(key)) keys.push(key);
            });
        });
        return keys;
    }

    function rankLabel(index: number) {
        return index === 0 ? '最初に使う' : `予備${index}`;
    }

    /** index の行を offset だけ動かした並びを返す。端からはみ出すときは元のまま。 */
    function moveApiKey(values: string[], index: number, offset: number): string[] {
        const target = index + offset;
        const moved = values.slice();
        if (index < 0 || index >= moved.length || target < 0 || target >= moved.length) return moved;
        const [value] = moved.splice(index, 1);
        moved.splice(target, 0, value);
        return moved;
    }

    /** index の行を text のキーで置き換える。複数あれば続けて行を足し、ほかの行にあるキーは入れない。 */
    function putApiKeys(values: string[], index: number, text: string): { values: string[]; count: number } {
        const others = values.filter((_value, i) => i !== index);
        const fresh = splitApiKeys(text).filter(key => !others.includes(key));
        if (fresh.length === 0) return { values: values.slice(), count: 0 };
        const next = values.slice();
        next.splice(index, 1, ...fresh);
        return { values: next, count: fresh.length };
    }

    /** 頭の文字はどのキーも似ているので、見分けのつく末尾の4字を出す。 */
    function keyTail(value: string) {
        const key = value.trim();
        return key.length >= 12 ? `…${key.slice(-4)}` : '';
    }

    function createApiKeyList(container: HTMLElement, options: ApiKeyListOptions) {
        const rowsEl = document.createElement('div');
        rowsEl.className = 'api-key-rows';
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = ['api-key-add', options.buttonClass].filter(Boolean).join(' ');
        addBtn.textContent = '＋ キーを追加';
        container.classList.add('api-key-list');
        container.replaceChildren(rowsEl, addBtn);

        const inputs = () => Array.from(rowsEl.querySelectorAll<HTMLInputElement>('input'));
        const values = () => inputs().map(input => input.value.trim());
        const report = (message: string, type: ApiKeyListStatus = 'normal') => options.onStatus?.(message, type);

        function button(className: string, text: string, title: string, onClick: () => void, disabled = false) {
            const el = document.createElement('button');
            el.type = 'button';
            el.className = [className, options.buttonClass].filter(Boolean).join(' ');
            el.textContent = text;
            el.title = title;
            el.setAttribute('aria-label', title);
            el.disabled = disabled;
            el.addEventListener('click', onClick);
            return el;
        }

        function put(index: number, text: string) {
            const result = putApiKeys(values(), index, text);
            if (result.count === 0) {
                report('そのキーはもう入っています。');
                return;
            }
            render(result.values, { index: index + result.count - 1, part: 'input' });
            report(result.count > 1
                ? `キーを ${result.count} 個入れました。「保存」で確定します。`
                : 'キーを入れました。「保存」で確定します。', 'success');
        }

        async function pasteInto(index: number) {
            try {
                const text = String(await options.readClipboard?.() || '').trim();
                // 空のクリップボードで、入っているキーを消さない。
                if (!text) report('クリップボードに文字列がありません。');
                else put(index, text);
            } catch (err: any) {
                report(`貼り付けに失敗しました: ${err?.message || err}`, 'error');
            }
        }

        function move(index: number, offset: number) {
            render(moveApiKey(values(), index, offset), { index: index + offset, part: offset < 0 ? 'up' : 'down' });
            report(`優先順位を ${index + 1} 番目から ${index + offset + 1} 番目に変えました。「保存」で確定します。`, 'success');
        }

        function remove(index: number) {
            const next = values();
            const [removed] = next.splice(index, 1);
            render(next, { index: Math.min(index, next.length - 1), part: 'input' });
            if (removed) report(`${index + 1} 番目のキーを外しました。「保存」で確定します。`, 'success');
        }

        function createRow(value: string, index: number, count: number) {
            const row = document.createElement('div');
            row.className = 'api-key-row';
            const multiple = count > 1;

            const rank = document.createElement('span');
            rank.className = 'api-key-rank';
            rank.textContent = rankLabel(index);

            const input = document.createElement('input');
            input.type = options.inputType || 'text';
            input.className = 'settings-input';
            input.autocomplete = 'off';
            input.spellcheck = false;
            input.placeholder = options.placeholder || '';
            input.value = value;
            input.setAttribute('aria-label', multiple ? `${options.name}（${rankLabel(index)}）` : options.name);

            const tail = document.createElement('span');
            tail.className = 'api-key-tail';
            tail.title = 'キーの末尾の4字';
            tail.textContent = keyTail(value);
            input.addEventListener('input', () => { tail.textContent = keyTail(input.value); });
            // 区切りの入った文字列を貼り付けたら、1行に1つずつに分ける。
            input.addEventListener('paste', event => {
                const text = event.clipboardData?.getData('text') || '';
                if (splitApiKeys(text).length < 2) return;
                event.preventDefault();
                put(index, text);
            });

            const actions = document.createElement('span');
            actions.className = 'api-key-actions';
            if (multiple) {
                actions.append(
                    button('api-key-up', '▲', '優先順位を上げる', () => move(index, -1), index === 0),
                    button('api-key-down', '▼', '優先順位を下げる', () => move(index, 1), index === count - 1),
                );
            }
            if (options.readClipboard) {
                actions.append(button('api-key-paste', multiple ? '📋' : '📋 貼り付け', 'クリップボードのキーをこの行に入れる', () => pasteInto(index)));
            }
            if (multiple) actions.append(button('api-key-remove', '✕', 'このキーを外す', () => remove(index)));

            if (multiple) row.append(rank, input, tail, actions);
            else row.append(input, ...(actions.hasChildNodes() ? [actions] : []));
            return row;
        }

        function render(next: string[], focus?: ApiKeyListFocus) {
            const list = next.length > 0 ? next : [''];
            container.classList.toggle('is-multiple', list.length > 1);
            rowsEl.replaceChildren(...list.map((value, index) => createRow(value, index, list.length)));
            if (!focus) return;
            const row = rowsEl.children[focus.index];
            const wanted = focus.part === 'input' ? null : row?.querySelector<HTMLButtonElement>(`.api-key-${focus.part}:not(:disabled)`);
            // 端に着いて押したボタンが使えなくなったら、反対向きのボタンへ移す。
            const fallback = focus.part === 'input' ? row?.querySelector('input') : row?.querySelector<HTMLButtonElement>('.api-key-actions button:not(:disabled)');
            (wanted || fallback)?.focus();
        }

        addBtn.addEventListener('click', () => {
            const current = values();
            const empty = current.indexOf('');
            if (empty >= 0) inputs()[empty].focus();
            else render([...current, ''], { index: current.length, part: 'input' });
        });

        render([]);
        return {
            getKeys: () => splitApiKeys(values()),
            setKeys: (...keys: any[]) => render(splitApiKeys(...keys)),
        };
    }

    return { splitApiKeys, rankLabel, moveApiKey, putApiKeys, keyTail, createApiKeyList };
})();

if (typeof window !== 'undefined') {
    (window as any).apiKeyList = apiKeyListApi;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = apiKeyListApi;
}
