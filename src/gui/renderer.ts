document.addEventListener('DOMContentLoaded', () => {
    const dropZone = document.getElementById('dropZone') as HTMLElement;
    const consoleOutput = document.getElementById('consoleOutput') as HTMLElement;
    const toolCards = document.querySelectorAll<HTMLElement>('.tool-card');
    const progressBar = document.getElementById('progressBar') as HTMLElement;
    const dropText = document.querySelector('.drop-text') as HTMLElement;
    const dropSubtext = document.querySelector('.drop-subtext') as HTMLElement;
    const optionsBar = document.getElementById('optionsBar') as HTMLElement;
    const pdfEngineOption = document.getElementById('pdfEngineOption') as HTMLElement;
    const optPdfEngine = document.getElementById('optPdfEngine') as HTMLSelectElement;
    const optNoBlankPages = document.getElementById('optNoBlankPages') as HTMLInputElement;
    const optNoTab = document.getElementById('optNoTab') as HTMLInputElement;
    const optMints = document.getElementById('optMints') as HTMLInputElement;
    const optNoDither = document.getElementById('optNoDither') as HTMLInputElement;
    const audioTargetOption = document.getElementById('audioTargetOption') as HTMLElement;
    const audioModelOption = document.getElementById('audioModelOption') as HTMLElement;
    const optAudioTarget = document.getElementById('optAudioTarget') as HTMLSelectElement;
    const optAudioModel = document.getElementById('optAudioModel') as HTMLSelectElement;
    const faxOrderModal = document.getElementById('faxOrderModal') as HTMLElement;
    const faxOrderList = document.getElementById('faxOrderList') as HTMLOListElement;
    const faxOrderCancel = document.getElementById('faxOrderCancel') as HTMLButtonElement;
    const faxOrderConfirm = document.getElementById('faxOrderConfirm') as HTMLButtonElement;

    let currentScript: ScriptKey = 'pdf';
    type ToolCardKey = ScriptKey | 'drafting' | 'settings';
    type GuiState = {
        currentScript?: ScriptKey;
        pdfEngine?: string;
        noBlankPages?: boolean;
        noTab?: boolean;
        mints?: boolean;
        noDither?: boolean;
        audioTarget?: string;
        audioModel?: string;
        // 以前は宛名ラベルの種別（ordinary／letterpack）を保存していた。普通郵便の配置を廃止して
        // レターパックだけにしたので、残っていても読まない（ordinary もレターパックで作る）
        addressLabelLayout?: string;
    };

    const GUI_STATE_KEY = 'houhi.gui.state.v1';
    const DEFAULT_PDF_ENGINE = 'chrome';

    const toolDescriptions: Record<ToolCardKey, string> = {
        pdf: 'Markdown/HTMLをPDFへ変換（Copper PDF を選ぶと書類を公開サーバー cti.li へ送る）',
        word: 'Markdownを編集可能なWord（.docx）へ変換',
        ai_archive: 'AI分析用データをZIP化',
        stamp: 'PDFに号証番号を赤字でスタンプ（mints 提出用も選べる）',
        fax_send: 'メールFAX（mfax／秒速FAX）で送信（設定のエンジンが Copper PDF なら送付書を cti.li で組む）',
        transcribe_audio: '音声をMarkdownへ変換',
        address_label: 'vCardから宛名ラベルPDFを作成（レターパック・定形封筒兼用。Copper PDF の公開サーバー cti.li で組む）',
        drafting: 'ChatGPT用の起案キットを開く',
        settings: 'config.jsonを編集'
    };

    const getToolCardKey = (element: HTMLElement): ToolCardKey => {
        const action = element.dataset.action as ToolCardKey | undefined;
        const script = element.dataset.script as ScriptKey | undefined;
        return action || script || 'pdf';
    };

    const getScriptKey = (element: HTMLElement): ScriptKey | null => {
        return (element.dataset.script as ScriptKey | undefined) || null;
    };

    const isScriptKey = (value: any): value is ScriptKey => {
        return value === 'pdf' || value === 'word' || value === 'ai_archive' || value === 'stamp' || value === 'fax_send' || value === 'transcribe_audio' || value === 'address_label';
    };

    const isPdfEngine = (value: any) => value === 'chrome' || value === 'copper';
    const isAudioTarget = (value: any) => value === 'houhi' || value === 'general';
    const isAudioModel = (value: any) => value === 'openai:gpt-4o-transcribe-diarize' || value === 'gemini:gemini-3.5-flash';

    const loadGuiState = (): GuiState => {
        try {
            const raw = localStorage.getItem(GUI_STATE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_err) {
            return {};
        }
    };

    const saveGuiState = () => {
        const state: GuiState = {
            currentScript,
            pdfEngine: optPdfEngine.value || DEFAULT_PDF_ENGINE,
            noBlankPages: optNoBlankPages.checked,
            noTab: optNoTab.checked,
            mints: optMints.checked,
            noDither: optNoDither.checked,
            audioTarget: optAudioTarget.value || 'houhi',
            audioModel: optAudioModel.value || 'openai:gpt-4o-transcribe-diarize',
        };
        localStorage.setItem(GUI_STATE_KEY, JSON.stringify(state));
    };

    const savedState = loadGuiState();

    const updateOptionsVisibility = (scriptKey: ScriptKey) => {
        // 宛名ラベルは選ぶものがない（配置はレターパックだけ、PDF はラベル側の既定の Copper で組む）
        optionsBar.style.display = (scriptKey === 'pdf' || scriptKey === 'stamp' || scriptKey === 'fax_send' || scriptKey === 'transcribe_audio') ? '' : 'none';
        pdfEngineOption.style.display = scriptKey === 'pdf' ? '' : 'none';
        optNoBlankPages.parentElement!.style.display = scriptKey === 'stamp' ? '' : 'none';
        optNoTab.parentElement!.style.display = scriptKey === 'stamp' ? '' : 'none';
        optMints.parentElement!.style.display = scriptKey === 'stamp' ? '' : 'none';
        optNoDither.parentElement!.style.display = scriptKey === 'fax_send' ? '' : 'none';
        audioTargetOption.style.display = scriptKey === 'transcribe_audio' ? '' : 'none';
        audioModelOption.style.display = scriptKey === 'transcribe_audio' ? '' : 'none';
    };

    const getScriptOptions = (): string[] => {
        const opts: string[] = [];
        // 宛名ラベルには PDF エンジンを渡さない。ラベルは文字の大きさの見積もりを Copper に合わせているので、
        // ラベル側の既定（Copper）で組む。PDF 変換と共用のエンジン欄（既定 Chrome）には従わない
        if (currentScript === 'pdf') {
            opts.push(`--pdf-engine=${optPdfEngine.value || DEFAULT_PDF_ENGINE}`);
        }
        if (currentScript === 'pdf') {
            // コマンドラインの既定は「開かない」。GUI では従来どおり作成後に開く
            opts.push('--open');
        }
        if (currentScript === 'stamp' && optNoBlankPages.checked) {
            opts.push('--no-blank-pages');
        }
        if (currentScript === 'stamp' && optNoTab.checked) {
            opts.push('--no-tab');
        }
        if (currentScript === 'stamp' && optMints.checked) {
            opts.push('--mints');
        }
        if (currentScript === 'fax_send' && optNoDither.checked) {
            opts.push('--no-dither');
        }
        if (currentScript === 'transcribe_audio') {
            opts.push(`--target=${optAudioTarget.value || 'houhi'}`);
            const [provider, model] = String(optAudioModel.value || 'openai:gpt-4o-transcribe-diarize').split(':');
            opts.push(`--provider=${provider || 'openai'}`);
            opts.push(`--model=${model || 'gpt-4o-transcribe-diarize'}`);
        }
        return opts;
    };

    const resetDropMessage = () => {
        dropText.innerText = 'ここにファイルをドロップ';
        dropSubtext.innerText = 'または クリックして選択';
    };

    const showCardDescription = (toolKey: ToolCardKey) => {
        dropText.innerText = toolDescriptions[toolKey] || 'ここにファイルをドロップ';
        if (toolKey === 'drafting') {
            dropSubtext.innerText = 'クリックでZIPの場所と使い方を表示';
        } else if (toolKey === 'settings') {
            dropSubtext.innerText = 'クリックで設定画面を開く';
        } else {
            dropSubtext.innerText = 'ここへ直接ドロップして実行';
        }
    };

    const selectToolCard = (card: HTMLElement, script: ScriptKey) => {
        toolCards.forEach(c => c.classList.remove('active'));
        card.classList.add('active');
        currentScript = script;
        updateOptionsVisibility(script);
        saveGuiState();
    };

    const openSettings = async () => {
        try {
            await window.electronAPI.openConfigSettings();
        } catch (err) {
            log(`設定画面を開けませんでした: ${err.message}`, 'error');
        }
    };

    const openDraftingKit = async () => {
        try {
            const result = await window.electronAPI.openDraftingKitFolder();

            if (result.openError) {
                log(`起案キットのフォルダを開けませんでした: ${result.openError}`, 'error');
                return;
            }

            if (!result.exists) {
                log(`${result.fileName} が見つかりません。npm run setup を実行すると作成できます。`, 'error');
                log(`確認先フォルダ: ${result.folderPath}`);
                return;
            }

            log(`起案キットをエクスプローラーで表示しました: ${result.zipPath}`, 'success');
            log([
                'ChatGPTでの使い方:',
                `1. 開いたフォルダの ${result.fileName} をChatGPTにアップロードします。`,
                '2. アップロード時に、次の指示文もChatGPTに送ってください。',
                '---',
                `添付した ${result.fileName} を読み込み、まず 00_START_HERE.md の指示に従ってください。私がこのメッセージで「訴状を起案してほしい」などの具体的な要望を書いている場合は、その要望を優先してください。具体的な要望がない場合は、法匪の書面起案アシスタントとして自己紹介し、何の書面を作成したいか私に質問してください。`,
                '---',
                '3. すぐ依頼したい場合は、上の指示文に続けて「訴状を起案してほしい」のような要望を書き足してかまいません。',
                '4. ChatGPTが質問してきたら、事件資料、OCR結果、当事者情報、事件番号、請求内容、証拠番号などを伝えます。',
                '5. Markdown原案ができたら .md ファイルとして保存し、法匪の「PDF作成」へドロップするとPDFにできます。'
            ].join('\n'));
        } catch (err) {
            log(`起案キットを開けませんでした: ${err.message}`, 'error');
        }
    };

    const getDroppedFilePaths = (event: DragEvent): string[] => {
        return Array.from(event.dataTransfer?.files || []).map(f => window.electronAPI.getPathForFile(f));
    };

    const isPdfPath = (filePath: string) => /\.pdf$/i.test(filePath);
    const getBasename = (filePath: string) => {
        const parts = filePath.split(/[\\/]/);
        return parts[parts.length - 1] || filePath;
    };

    const chooseFaxPdfOrder = (pdfPaths: string[]): Promise<string[] | null> => {
        let ordered = [...pdfPaths];

        return new Promise(resolve => {
            let draggedIndex = -1;

            const cleanup = () => {
                faxOrderModal.classList.remove('visible');
                faxOrderModal.setAttribute('aria-hidden', 'true');
                faxOrderCancel.onclick = null;
                faxOrderConfirm.onclick = null;
            };

            const finish = (result: string[] | null) => {
                cleanup();
                resolve(result);
            };

            const moveItem = (index: number, delta: number) => {
                const nextIndex = index + delta;
                if (nextIndex < 0 || nextIndex >= ordered.length) return;
                const [item] = ordered.splice(index, 1);
                ordered.splice(nextIndex, 0, item);
                renderOrder();
            };

            const renderOrder = () => {
                faxOrderList.innerHTML = '';
                ordered.forEach((filePath, index) => {
                const item = document.createElement('li');
                item.className = 'order-item';
                    item.draggable = true;
                    item.dataset.index = String(index);

                    const grip = document.createElement('span');
                    grip.className = 'order-grip';
                    grip.innerText = '↕';
                    grip.title = 'ドラッグして順序変更';

                    const number = document.createElement('span');
                    number.className = 'order-index';
                    number.innerText = String(index + 1);

                    const name = document.createElement('span');
                    name.className = 'order-name';
                    name.innerText = getBasename(filePath);
                    name.title = filePath;

                    const actions = document.createElement('span');
                    actions.className = 'order-actions';

                    const up = document.createElement('button');
                    up.type = 'button';
                    up.innerText = '↑';
                    up.title = '上へ';
                    up.disabled = index === 0;
                    up.onclick = () => moveItem(index, -1);

                    const down = document.createElement('button');
                    down.type = 'button';
                    down.innerText = '↓';
                    down.title = '下へ';
                    down.disabled = index === ordered.length - 1;
                    down.onclick = () => moveItem(index, 1);

                    actions.append(up, down);
                    item.addEventListener('dragstart', (event) => {
                        draggedIndex = index;
                        item.classList.add('dragging');
                        event.dataTransfer?.setData('text/plain', String(index));
                        if (event.dataTransfer) {
                            event.dataTransfer.effectAllowed = 'move';
                        }
                    });

                    item.addEventListener('dragend', () => {
                        draggedIndex = -1;
                        item.classList.remove('dragging');
                        faxOrderList.querySelectorAll('.drag-target').forEach(el => el.classList.remove('drag-target'));
                    });

                    item.addEventListener('dragover', (event) => {
                        event.preventDefault();
                        if (draggedIndex === -1 || draggedIndex === index) return;
                        item.classList.add('drag-target');
                        if (event.dataTransfer) {
                            event.dataTransfer.dropEffect = 'move';
                        }
                    });

                    item.addEventListener('dragleave', () => {
                        item.classList.remove('drag-target');
                    });

                    item.addEventListener('drop', (event) => {
                        event.preventDefault();
                        item.classList.remove('drag-target');
                        if (draggedIndex === -1 || draggedIndex === index) return;

                        const rect = item.getBoundingClientRect();
                        const placeAfter = event.clientY > rect.top + rect.height / 2;
                        let insertIndex = placeAfter ? index + 1 : index;
                        if (draggedIndex < insertIndex) {
                            insertIndex -= 1;
                        }
                        const [draggedItem] = ordered.splice(draggedIndex, 1);
                        ordered.splice(insertIndex, 0, draggedItem);
                        draggedIndex = -1;
                        renderOrder();
                    });

                    item.append(grip, number, name, actions);
                    faxOrderList.appendChild(item);
                });
            };

            faxOrderCancel.onclick = () => finish(null);
            faxOrderConfirm.onclick = () => finish(ordered);
            faxOrderModal.classList.add('visible');
            faxOrderModal.setAttribute('aria-hidden', 'false');
            renderOrder();
            faxOrderConfirm.focus();
        });
    };

    const prepareFaxFileOrder = async (filePaths: string[]): Promise<string[] | null> => {
        if (currentScript !== 'fax_send') {
            return filePaths;
        }

        const pdfPaths = filePaths.filter(isPdfPath);
        if (pdfPaths.length <= 1) {
            return filePaths;
        }

        const orderedPdfs = await chooseFaxPdfOrder(pdfPaths);
        if (!orderedPdfs) {
            return null;
        }

        const nonPdfPaths = filePaths.filter(filePath => !isPdfPath(filePath));
        return [...nonPdfPaths, ...orderedPdfs];
    };

    const executeCurrentScript = async (filePaths: string[]) => {
        if (filePaths.length === 0) {
            return;
        }

        const orderedFilePaths = await prepareFaxFileOrder(filePaths);
        if (!orderedFilePaths) {
            log('FAX送信をキャンセルしました。');
            return;
        }

        const options = getScriptOptions();
        log(`${orderedFilePaths.length} 個のファイルを処理中 (${currentScript})...`);
        setLoading(true);

        try {
            const result = await window.electronAPI.executeScript(currentScript, orderedFilePaths, options);
            if (result.success) {
                log('処理が正常に完了しました。', 'success');
            } else if (result.cancelled) {
                log('コンソールの窓を閉じたので、処理を止めました。', 'error');
            } else {
                log(`処理失敗 (コード: ${result.code})`, 'error');
            }
        } catch (err) {
            log(`エラー: ${err.message}`, 'error');
        } finally {
            setLoading(false);
        }
    };

    toolCards.forEach(card => {
        const toolKey = getToolCardKey(card);
        const script = getScriptKey(card);

        card.addEventListener('mouseenter', () => showCardDescription(toolKey));
        card.addEventListener('mouseleave', resetDropMessage);
        card.addEventListener('click', async () => {
            if (toolKey === 'drafting') {
                await openDraftingKit();
                return;
            }

            if (!script) {
                await openSettings();
                return;
            }

            selectToolCard(card, script);
            log(`ツール変更: ${(card.querySelector('.tool-name') as HTMLElement).innerText}`);
        });

        card.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.classList.add('drag-over');
        });

        card.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.classList.remove('drag-over');
        });

        card.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            card.classList.remove('drag-over');

            if (toolKey === 'drafting') {
                await openDraftingKit();
                return;
            }

            if (!script) {
                await openSettings();
                return;
            }

            selectToolCard(card, script);
            log(`ツール変更: ${(card.querySelector('.tool-name') as HTMLElement).innerText}`);
            await executeCurrentScript(getDroppedFilePaths(e));
        });
    });

    if (isPdfEngine(savedState.pdfEngine)) {
        optPdfEngine.value = savedState.pdfEngine;
    } else {
        optPdfEngine.value = DEFAULT_PDF_ENGINE;
    }
    optNoBlankPages.checked = Boolean(savedState.noBlankPages);
    optNoTab.checked = Boolean(savedState.noTab);
    optMints.checked = Boolean(savedState.mints);
    optNoDither.checked = Boolean(savedState.noDither);
    optAudioTarget.value = isAudioTarget(savedState.audioTarget) ? savedState.audioTarget : 'houhi';
    optAudioModel.value = isAudioModel(savedState.audioModel) ? savedState.audioModel : 'openai:gpt-4o-transcribe-diarize';
    // savedState.addressLabelLayout（以前の ordinary／letterpack）は読まない。次に保存するときに消える

    const restoredScript = isScriptKey(savedState.currentScript) ? savedState.currentScript : currentScript;
    const restoredCard = Array.from(toolCards).find(card => getScriptKey(card) === restoredScript);
    if (restoredCard) {
        selectToolCard(restoredCard, restoredScript);
    } else {
        updateOptionsVisibility(currentScript);
        saveGuiState();
    }
    resetDropMessage();

    optPdfEngine.addEventListener('change', saveGuiState);
    optNoBlankPages.addEventListener('change', saveGuiState);
    optNoTab.addEventListener('change', saveGuiState);
    optMints.addEventListener('change', saveGuiState);
    optNoDither.addEventListener('change', saveGuiState);
    optAudioTarget.addEventListener('change', saveGuiState);
    optAudioModel.addEventListener('change', saveGuiState);
    window.addEventListener('beforeunload', saveGuiState);

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.add('drag-over');
    });

    dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove('drag-over');
    });

    dropZone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove('drag-over');

        const files = getDroppedFilePaths(e);
        await executeCurrentScript(files);
    });

    dropZone.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.onchange = async (e) => {
            const target = e.target as HTMLInputElement | null;
            const files = Array.from(target?.files || []).map(f => window.electronAPI.getPathForFile(f));
            await executeCurrentScript(files);
        };
        input.click();
    });

    window.electronAPI.getConfigForEditor().then(result => {
        if (isPdfEngine(savedState.pdfEngine)) {
            return;
        }
        const engine = String(result.config?.pdf?.engine || '').toLowerCase();
        if (engine === 'chrome' || engine === 'copper') {
            optPdfEngine.value = engine;
            saveGuiState();
        }
    }).catch(() => {
        // 設定が読めない場合は画面上の既定値を使います。
    });

    window.electronAPI.onLog((msg) => {
        log(msg);
    });

    function log(message, type = 'normal') {
        const line = document.createElement('div');
        line.classList.add('log-line');
        if (type === 'error') line.classList.add('log-error');
        if (type === 'success') line.classList.add('log-success');

        message.split('\n').forEach(subMsg => {
            if (subMsg.trim() !== '') {
                const subLine = line.cloneNode() as HTMLElement;
                subLine.innerText = subMsg;
                consoleOutput.appendChild(subLine);
            }
        });

        consoleOutput.scrollTop = consoleOutput.scrollHeight;
    }

    function setLoading(isLoading) {
        if (isLoading) {
            progressBar.style.width = '100%';
            progressBar.classList.add('loading');
        } else {
            progressBar.style.width = '0%';
            setTimeout(() => progressBar.classList.remove('loading'), 300);
        }
    }
});
