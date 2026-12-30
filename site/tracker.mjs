import {today,state,stats,key,load,save,entry,hasListing,encode,decode,csv,labels} from './tracker-data.mjs';
const $ = selector => document.querySelector(selector);
const id = () => crypto.randomUUID();
const failure = err => err instanceof DOMException ? '保存できません。ブラウザの保存設定と空き容量をご確認ください。' : err.message;
const format = n => n.toLocaleString('ja-JP');

function element(tag,text,cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function download(text, name, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text],{type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),60000);
}

function connectListing(button) {
  const data = JSON.parse(button.dataset.trackerAdd);
  const message = button.parentElement.querySelector('[role=status]');
  button.hidden = false;
  button.onclick = () => {
    try {
      const {rows,raw} = load();
      if (hasListing(rows,data)) {
        message.textContent = '追加済みです。';
      } else {
        const row = entry({...data,id:id(),frequency:'1回のみ',status:'未応募',result:'未発表'});
        save(raw,[row,...rows]);
        message.textContent = 'このブラウザに追加しました。';
      }
    } catch {
      message.textContent = '追加できませんでした。管理ツールで保存状態をご確認ください。';
    }
  };
}
document.querySelectorAll('[data-tracker-add]').forEach(connectListing);

function showFollowInvite() {
  const dismiss = $('#follow-dismiss');
  if (!dismiss) return;
  const seen = 'reward-radar-tracker-follow-seen';
  try {
    if (localStorage.getItem(seen)) return;
    localStorage.setItem(seen,'1');
  } catch {
    // Keep the standard link when a one-time invitation cannot be remembered.
    return;
  }
  const link = $('.tracker-follow a');
  const label = link.textContent;
  link.textContent = '運営者のXを' + label;
  const parts = [$('#follow-note'),dismiss];
  for (const part of parts) part.hidden = false;
  dismiss.onclick = () => {
    link.textContent = label;
    for (const part of parts) part.hidden = true;
    $('.tracker-storage').focus({preventScroll:true});
  };
}

function start() {
  showFollowInvite();
  const dialog = $('#entry-dialog'), form = dialog.querySelector('form');
  const fields = form.elements, filter = $('#tracker-filter'), order = $('#tracker-order');
  const message = $('#tracker-message'), backup = $('#backup-status'), error = $('#tracker-error');
  let snapshot, editing, date;

  function open(row) {
    editing = row;
    form.reset();
    for (const [key,value] of Object.entries(row || {})) {
      if (Object.hasOwn(labels,key)) fields.namedItem(key).value = value;
    }
    for (const d of form.querySelectorAll('details')) d.open = false;
    $('#entry-heading').textContent = row ? '懸賞を編集' : '懸賞を追加';
    $('#entry-error').textContent = '';
    $('#remove-entry').hidden = !row;
    fields.last.max = today();
    dialog.showModal();
    dialog.scrollTop = 0;
    fields.title.focus();
  }

  function commit(rows, note) {
    snapshot = save(snapshot.raw, rows);
    render();
    message.textContent = note;
  }

  function renderRow(row) {
    const {tone,label,due} = state(row,date);
    const item = element('article','','tracker-row');
    const body = element('div','','tracker-info');
    const meta = element('div','','tracker-meta');
    meta.append(element('span',label,'tracker-tag ' + tone));
    const status = row.result !== '未発表' ? row.result : due ? '未応募' : row.status;
    meta.append(element('span',[row.deadline?.replaceAll('-','/'),row.frequency,status].filter(Boolean).join(' · ')));
    body.append(meta,element('h3',row.title));
    const info = [row.organizer,row.prize,row.method,row.last && '最終応募 ' + row.last,
      row.announcement && '発表 ' + row.announcement,row.received,row.amount && format(+row.amount) + '円'].filter(Boolean);
    if (info.length) {
      const facts = element('p','','tracker-facts');
      for (const value of info) facts.append(element('span',value));
      body.append(facts);
    }
    if (row.memo) {
      const notes = element('details','');
      notes.append(element('summary','メモ'),element('p',row.memo));
      body.append(notes);
    }
    if (row.unverified) body.append(element('p','主催者未確認｜応募前に掲載元・応募条件をご確認ください。','notice'));
    const actions = element('div','','tracker-actions');
    if (row.url) {
      const link = element('a','応募先 ↗');
      link.href = row.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      actions.append(link);
    }
    const edit = element('button','編集');
    edit.onclick = () => open(row);
    actions.append(edit);
    if (due) {
      const mark = element('button','✓ 応募した','tracker-mark');
      mark.onclick = () => {
        try {
          if (!state(row,today()).due) return render();
          commit(snapshot.rows.map(r => r === row ? {...r,status:'応募済み',last:today()} : r),'応募済みにしました。');
        } catch (err) { message.textContent = failure(err); }
      };
      actions.append(mark);
    }
    item.append(body,actions);
    return item;
  }

  function render() {
    date = today();
    const {rows} = snapshot;
    const totals = stats(rows,date);
    for (const el of document.querySelectorAll('[data-count-key]')) {
      const k = el.dataset.countKey;
      el.textContent = k === 'rate' ? totals.rate : format(totals[k]) + (k === 'value' ? '円' : '件');
    }
    const visible = rows.filter(row => {
      const s = state(row,date);
      switch (filter.value) {
        case 'すべて': return true;
        case '今日の未応募': return s.due;
        case '応募済み': return s.applied && !s.due;
        case '未発表': return s.applied && row.result === '未発表';
        case '終了': return s.ended;
        case '賞品未受取': return row.result === '当選' && row.received !== '受取済み';
        default: return [row.status,row.result].includes(filter.value);
      }
    });
    if (order.selectedIndex < 2) visible.sort((a,b) => {
      const ended = Number(state(a,date).ended) - Number(state(b,date).ended);
      if (ended) return ended;
      if (!a.deadline || !b.deadline) return Number(!a.deadline) - Number(!b.deadline);
      return a.deadline.localeCompare(b.deadline) * (order.selectedIndex ? -1 : 1);
    });
    $('#total').textContent = format(visible.length) + '件';
    const list = $('#entries');
    list.replaceChildren(...visible.map(renderRow));
    if (!visible.length) {
      const box = element('div','','tracker-empty');
      box.append(element('h3',rows.length ? '条件に合う懸賞はありません' : 'まだ懸賞がありません'));
      if (!rows.length) {
        box.append(element('p','懸賞名だけで登録できます。'));
        const browse = element('a','懸賞一覧から探す →');
        browse.href = '/ja/sweepstakes/';
        box.append(browse);
      }
      list.append(box);
    }
  }

  function refresh() {
    try {
      snapshot = load();
      error.hidden = true;
      $('#add-entry').disabled = false;
      render();
    } catch {
      snapshot = null;
      $('#entries').replaceChildren();
      $('#total').textContent = '';
      for (const el of document.querySelectorAll('[data-count-key]')) el.textContent = '—';
      $('#add-entry').disabled = true;
      error.hidden = false;
      error.textContent = '記録を読み取れません。保存設定またはデータをご確認ください。自動で上書きはしません。';
      try {
        const raw = localStorage.getItem(key);
        if (raw !== null) {
          const rescue = element('button','元データを保存');
          rescue.onclick = () => download(raw,'tracker-original.json','application/json');
          error.append(rescue);
        }
      } catch { /* Storage is disabled. */ }
    }
  }
  $('#add-entry').onclick = () => open(null);
  $('#cancel-entry').onclick = () => dialog.close();
  fields.status.onchange = () => {
    if (fields.status.value === '応募済み') fields.last.value ||= today();
    else {
      fields.last.value = fields.received.value = '';
      fields.result.value = '未発表';
    }
  };
  fields.last.onchange = () => { if (fields.last.value) fields.status.value = '応募済み'; };
  fields.result.onchange = () => {
    if (fields.result.value !== '未発表') fields.status.value = '応募済み';
    if (fields.result.value !== '当選') fields.received.value = '';
  };
  fields.received.onchange = () => {
    if (fields.received.value) {
      fields.result.value = '当選';
      fields.status.value = '応募済み';
    }
  };
  form.oninput = () => { $('#entry-error').textContent = ''; };
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const input = Object.fromEntries(new FormData(form));
      const row = entry({...editing,...input,id:editing?.id || id()});
      const rows = editing ? snapshot.rows.map(r => r === editing ? row : r) : [row,...snapshot.rows];
      if (!editing) filter.selectedIndex = 0;
      commit(rows, editing ? '変更を保存しました。' : '追加しました。');
      dialog.close();
    } catch (err) { $('#entry-error').textContent = failure(err); }
  };
  $('#remove-entry').onclick = () => {
    if (!confirm('この懸賞を削除しますか？')) return;
    try {
      commit(snapshot.rows.filter(r => r !== editing),'削除しました。');
      dialog.close();
    } catch (err) { $('#entry-error').textContent = failure(err); }
  };
  order.onchange = filter.onchange = () => { message.textContent = ''; if (snapshot) render(); };
  for (const type of ['json','csv']) {
    $('#' + type + '-export').onclick = () => {
      if (!snapshot) { backup.textContent = '記録を読み取れません。'; return; }
      const json = type === 'json';
      download(json ? encode(snapshot.rows) : csv(snapshot.rows),`kensho-${today()}.${type}`,
        json ? 'application/json' : 'text/csv;charset=utf-8');
    };
  }
  const file = $('#backup-file');
  $('#json-import').onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      if (selected.size > 5000000) throw new Error();
      const rows = decode(await selected.text());
      const raw = localStorage.getItem(key);
      if (snapshot && snapshot.raw !== raw) return refresh();
      if (!confirm(`現在の記録をすべて削除し、${rows.length}件に置き換えますか？元に戻せません。`)) return;
      save(raw,rows);
      filter.selectedIndex = 0;
      refresh();
      backup.textContent = '読み込みました。';
    } catch {
      backup.textContent = '読み込めませんでした。JSONの形式・重複・容量（5MB以内）と保存設定を確認してください。';
    }
  };
  refresh();
  const sync = () => { if (!dialog.open) refresh(); };
  window.addEventListener('storage',event => { if (event.key === key || event.key === null) sync(); });
  window.addEventListener('pageshow',sync);
  window.addEventListener('focus',sync);
  dialog.addEventListener('close',sync);
  setInterval(() => { if (date !== today()) sync(); },30000);
}
if ($('#entry-dialog')) start();
