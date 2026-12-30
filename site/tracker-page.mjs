import {labels,methods,frequencies,results,statuses} from './tracker-data.mjs';

const operator = 'BehindSpecs';
export const trackerPath = 'sweepstakes-tracker';
const options = values => values.map(v => `<option>${v}</option>`).join('');
const select = (name,values,optional=false) => `<label>${labels[name]}<select name="${name}">${optional ? '<option value="">未設定</option>' : ''}${options(values)}</select></label>`;
const field = (name,type='text',attrs='') => `<label>${labels[name]}<input type="${type}" name="${name}" maxlength="${type === 'url' ? 2048 : 500}" ${attrs}></label>`;

const calendar = `<svg class="tracker-art" aria-hidden="true" viewBox="0 0 210 116" fill="none">
<path d="M1 78q35-42 53-6t54 12 84-37" stroke="#6eab93" stroke-dasharray="4 6" stroke-width="2"/>
<g transform="rotate(-10 107 58)"><rect x="68" y="22" width="87" height="82" rx="12" fill="#b3d2be"/>
<rect x="62" y="15" width="87" height="82" rx="12" fill="white" stroke="#22614e" stroke-width="3"/>
<path d="M62 39V27q0-12 12-12h63q12 0 12 12v12Z" fill="#22614e"/>
<path d="M83 8v15m45-15v15" stroke="#123f30" stroke-width="6" stroke-linecap="round"/>
<path d="M79 53h54M79 68h54M79 83h32" stroke="#b8dfca" stroke-width="7" stroke-dasharray="9 10"/>
</g><circle cx="146" cy="80" r="24" fill="#d97c0d" stroke="white" stroke-width="4"/>
<path d="m136 80 7 7 14-16" stroke="white" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
<path d="m32 20 3 9 9 3-9 3-3 9-3-9-9-3 9-3zm146-7 2 7 7 2-7 2-2 7-2-7-7-2 7-2z" fill="#ea9c20"/></svg>`;

export function trackerPage() {
  return `<div class="tracker">
<header class="tracker-head"><div><p class="tracker-date">登録不要・無料</p><h1>懸賞の締切・応募管理ツール</h1>
<p>気になる懸賞をまとめて、今日の応募をチェック。</p></div>${calendar}</header>
<aside class="tracker-follow" aria-label="運営者のX">
<div>運営者のX <b>@${operator}</b><span id="follow-note" hidden>フォローは任意です。Xで確認してから決められます。</span></div>
<a class="button" target="_blank" rel="noopener noreferrer" href="https://x.com/intent/follow?screen_name=${operator}">フォローする</a>
<button type="button" id="follow-dismiss" hidden>このまま使う</button>
</aside>
<p class="tracker-storage" tabindex="-1">記録はこのブラウザだけに保存します。Xなどのアプリ内ブラウザでは引き継げない場合があります。<a href="#backup">バックアップ</a></p>
<noscript>記録するには JavaScript をオンにしてください。</noscript>
<div id="tracker-error" role="alert" hidden></div>
<section aria-label="応募の集計" class="tracker-numbers">
${[['due','今日の未応募'],['closing','7日以内の締切'],['applied','応募数'],['wins','当選数'],['rate','当選率'],['value','当選賞品の目安']].map(([id,label]) => `<div>${label}<strong data-count-key="${id}">—</strong></div>`).join('')}
</section>
<div class="tracker-bar"><h2>懸賞リスト <small id="total"></small></h2><button class="button" id="add-entry" disabled>＋ 懸賞を追加</button></div>
<div class="tracker-filters"><select id="tracker-filter" aria-label="応募状況で絞り込み">${options(['すべて','今日の未応募','応募済み','見送り','終了','当選','落選','未発表','賞品未受取'])}</select>
<select id="tracker-order" aria-label="並び替え">${options(['締切が近い順','締切が遠い順','追加が新しい順'])}</select></div>
<p id="tracker-message" role="status"></p>
<div id="entries"></div>
<details id="backup"><summary>バックアップとCSV出力</summary>
<p>ブラウザのデータを消す前や端末の変更前に、JSONを保存してください。読み込むと確認後に全件を置き換えます。記録IDや掲載回が重複するファイルは読み込めません。</p>
<p>ExcelやGoogle スプレッドシートで見るにはCSVを使います。ファイルにはメモも含まれるため、保管場所にご注意ください。</p>
<div class="actions"><button id="json-export">JSONを保存</button><button id="csv-export">CSVを保存</button><button id="json-import">JSONを読み込む</button>
<input type="file" id="backup-file" accept=".json,application/json" hidden></div><p id="backup-status" role="status"></p></details>
<section class="tracker-tips"><h2>使い方と締切管理のコツ</h2>
<p>懸賞名だけで追加できます。<a href="/ja/sweepstakes/">懸賞一覧</a>の詳細ページからも追加できます。応募はご自身で行い、終わったら「応募した」を押して記録します。</p>
<p>毎日応募は日本時間の午前0時、毎週応募は月曜の午前0時に未応募に戻ります。締切当日も対象です。締切順では終了した懸賞を最後に表示します。締切時刻やはがきの必着・消印の条件はメモに残しましょう。</p>
<p>応募数は応募済みの懸賞の数です。繰り返し応募しても1件と数えます。当選率は結果が分かった懸賞（当選＋落選）のうち当選した割合です。当選賞品の目安は当選分の入力金額を合計します。</p>
<a href="/ja/guides/sweepstakes-prize-tax-basics/">当選した賞品と税金の基本を読む</a></section>
<dialog id="entry-dialog" aria-labelledby="entry-heading"><form method="dialog" autocomplete="off" novalidate>
<div class="tracker-bar"><h2 id="entry-heading">懸賞を追加</h2><button type="button" id="cancel-entry">閉じる</button></div>
${field('title','text','required placeholder="例：季節の果物プレゼント"')}
<div class="tracker-fields">${field('deadline','date')}${select('frequency',frequencies)}</div>
<details><summary>主催・賞品・応募方法・URL</summary>
${field('organizer')}${field('prize')}${select('method',methods,true)}${field('url','url','placeholder="https://"')}</details>
<details><summary>応募状況・当選結果・メモ</summary>
<div class="tracker-fields">${select('status',statuses)}${field('last','date')}${select('result',results)}${field('announcement')}
${select('received',['未受取','受取済み'],true)}${field('amount','text','inputmode="numeric"')}</div>
<label>メモ<textarea name="memo" maxlength="4000" rows="3"></textarea></label></details>
<p id="entry-error" role="alert"></p>
<div class="tracker-bar"><button type="button" id="remove-entry">削除</button><button class="button" type="submit">保存する</button></div>
</form></dialog></div>`;
}
