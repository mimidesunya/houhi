/**
 * FAX 送信の確認画面（プレビュー）の HTML を作る。
 * 宛先の名前などは送付書の Markdown から来るので、そのまま script に埋め込まない。
 */
const path = require('path');

type FaxPreviewData = {
    faxNumbers?: any[];
    images?: string[];
    ditherStatus?: boolean[];
    blankPages?: any[];
};

/**
 * 値を <script> の中へ JSON として埋め込む文字列にする。
 * 「<」を逃がさないと、宛先の名前に「</script>」があったとき script がそこで終わり、続きが HTML として解釈される
 * （確認画面の中で勝手なスクリプトが動くと、「送信する」を押したことにできてしまう）。
 */
export function toInlineScriptJson(value: any) {
    return JSON.stringify(value === undefined ? null : value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlAttribute(value: any) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * [PREVIEW] マーカの中身（src/fax_send.ts の buildPreviewPayload）から確認画面の HTML を作る。
 * 画像は HTML と同じフォルダに置かれるので、ファイル名だけで指す。
 */
export function buildFaxPreviewHtml(previewData: FaxPreviewData) {
    const images = Array.isArray(previewData.images) ? previewData.images : [];
    const ditherStatus = Array.isArray(previewData.ditherStatus) ? previewData.ditherStatus : [];
    const faxNumbers = Array.isArray(previewData.faxNumbers) ? previewData.faxNumbers : [];
    // 黒い画素のない頁（1始まり）。二値化で白紙になった頁に気づけるよう注意を出す
    const blankPages: number[] = (Array.isArray(previewData.blankPages) ? previewData.blankPages : [])
        .map(Number).filter(Number.isInteger);
    const blankWarningHtml = blankPages.length > 0
        ? `<div class="blank-warning">白紙の頁があります: ${blankPages.map(n => `${n}頁目`).join('、')}（黒い画素がありません）。送る前に元のPDFを確かめてください。</div>`
        : '';

    const imgHtml = images.map((imgPath, i) => {
        const dithered = ditherStatus[i] ? 'true' : 'false';
        const btnLabel = ditherStatus[i] ? 'ディザリング: ON' : 'ディザリング: OFF';
        const blankTag = blankPages.includes(i + 1) ? ' <span class="blank-tag">白紙</span>' : '';
        return `<div class="page"><div class="page-header"><span>ページ ${i+1}${blankTag}</span><button class="btn-dither${ditherStatus[i] ? ' active' : ''}" id="dither-${i+1}" data-dithered="${dithered}" onclick="toggleDither(${i+1})">${btnLabel}</button></div><img id="img-${i+1}" src="${escapeHtmlAttribute(path.basename(String(imgPath)))}" /></div>`;
    }).join('');

    return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>
body{margin:0;padding:0;background:#1a1a2e;color:#e0e0e0;font-family:'Segoe UI',system-ui,sans-serif}
.header{position:sticky;top:0;background:#1a1a2e;padding:16px 20px;border-bottom:1px solid #333;z-index:10}
h2{margin:0 0 12px 0;font-size:18px;color:#64b5f6}
.fax-section{margin-bottom:8px}
.fax-row{display:flex;gap:8px;align-items:center;margin:4px 0;font-size:13px}
.fax-row input{background:#2a2a3e;border:1px solid #444;border-radius:4px;padding:4px 8px;color:#e0e0e0;font-size:13px}
.fax-row .fax-meta{min-width:140px;max-width:280px;color:#b0bec5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fax-row input.fax-number-input{width:160px;font-family:monospace}
.fax-row .fax-remove{background:#c62828;color:white;border:none;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:12px}
.fax-row .fax-remove:hover{background:#e53935}
.fax-add{background:#1565c0;color:white;border:none;border-radius:4px;padding:4px 12px;cursor:pointer;font-size:12px;margin-top:4px}
.fax-add:hover{background:#1976d2}
.fax-error{color:#ef5350;font-size:12px;margin-top:4px;display:none}
.blank-warning{background:#4a1c1c;border:1px solid #c62828;border-radius:4px;color:#ffcdd2;font-size:13px;padding:6px 10px;margin-bottom:8px}
.blank-tag{color:#ef5350;font-weight:bold}
.pages{padding:16px;padding-bottom:80px}
.page{margin-bottom:16px;background:#222;border-radius:8px;overflow:hidden}
.page-header{padding:8px 12px;background:#2a2a3e;font-size:13px;color:#888;display:flex;justify-content:space-between;align-items:center}
.page img{width:100%;display:block}
.btn-dither{padding:4px 12px;border:1px solid #555;border-radius:4px;font-size:12px;cursor:pointer;background:#333;color:#aaa;transition:all .2s}
.btn-dither.active{background:#2e7d32;border-color:#4caf50;color:#fff}
.btn-dither:hover:not(:disabled){background:#444}
.btn-dither.active:hover:not(:disabled){background:#388e3c}
.btn-dither:disabled{opacity:0.5;cursor:wait}
.footer{position:fixed;bottom:0;left:0;right:0;background:#1a1a2e;border-top:1px solid #333;padding:12px 20px;display:flex;justify-content:flex-end;gap:10px}
button{padding:8px 24px;border:none;border-radius:6px;font-size:14px;cursor:pointer}
.btn-send{background:#4caf50;color:white;font-weight:bold}.btn-send:hover{background:#45a049}
.btn-cancel{background:#444;color:#e0e0e0}.btn-cancel:hover{background:#555}
</style></head><body>
<div class="header">
<h2>FAX送信プレビュー</h2>
${blankWarningHtml}
<div class="fax-section">
<div id="fax-list"></div>
<button class="fax-add" onclick="addFaxRow('','','')">＋ 宛先を追加</button>
<div class="fax-error" id="fax-error">FAX番号を1件以上入力してください。</div>
</div>
</div>
<div class="pages">${imgHtml}</div>
<div class="footer">
<button class="btn-cancel" onclick="document.title='__CANCEL__'">キャンセル</button>
<button class="btn-send" onclick="confirmSend()">送信する</button>
</div>
<script>
var faxData = ${toInlineScriptJson(faxNumbers)};
function renderFaxList(){
  var el=document.getElementById('fax-list');
  el.innerHTML='';
  faxData.forEach(function(f,i){
    var row=document.createElement('div');row.className='fax-row';
    row.innerHTML='<span>'+(i+1)+'.</span>'
      +'<span class="fax-meta" title="'+escAttr(faxMetaText(f))+'">'+escHtml(faxMetaText(f))+'</span>'
      +'<input class="fax-number-input" placeholder="FAX番号" value="'+escAttr(f.number)+'" onchange="faxData['+i+'].number=this.value">'
      +'<button class="fax-remove" onclick="removeFax('+i+')">✕</button>';
    el.appendChild(row);
  });
}
function faxMetaText(f){
  var parts=[];
  if(f.label){parts.push('['+f.label+']');}
  if(f.name){parts.push(f.name);}
  return parts.length>0 ? parts.join(' ') : '手入力';
}
function escAttr(s){return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function escHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function addFaxRow(label,name,number){faxData.push({label:label||'',name:name||'',number:number||''});renderFaxList();document.getElementById('fax-error').style.display='none';}
function removeFax(i){faxData.splice(i,1);renderFaxList();}
function confirmSend(){
  var valid=[];
  for(var i=0;i<faxData.length;i++){
    var num=String(faxData[i].number||'').replace(/[^0-9]/g,'');
    if(num.length>=10){valid.push({label:faxData[i].label,name:faxData[i].name,number:num});}
  }
  if(valid.length===0){document.getElementById('fax-error').style.display='block';return;}
  document.title='__CONFIRM_FAX_'+JSON.stringify(valid)+'__';
}
renderFaxList();
if(faxData.length===0){addFaxRow('','','');}
function toggleDither(n){var b=document.getElementById('dither-'+n);var d=b.dataset.dithered==='true';var m=d?'nodither':'dither';b.disabled=true;b.textContent='処理中...';document.title='__REGEN_'+n+'_'+m+'__';}
function reloadPage(n){var img=document.getElementById('img-'+n);img.src=img.src.split('?')[0]+'?t='+Date.now();var b=document.getElementById('dither-'+n);var was=b.dataset.dithered==='true';b.dataset.dithered=was?'false':'true';b.textContent=was?'ディザリング: OFF':'ディザリング: ON';if(was){b.classList.remove('active')}else{b.classList.add('active')}b.disabled=false;}
// ファイルを落としても、この画面をそのファイルへ移らせない
document.addEventListener('dragover',function(e){e.preventDefault();});
document.addEventListener('drop',function(e){e.preventDefault();});
</script>
</body></html>`;
}
