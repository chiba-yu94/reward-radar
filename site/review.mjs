import {createReviewStore, japanGiveawayScope} from './review-state.mjs';
import {createCardMotion} from './review-motion.mjs';
import {campaignNotice, campaignLinkLabel, conditionFields, isJapanGiveaway, japanExceptions, matchesResidence} from './conditions.mjs';
import {deadlineExpiry, deadlineLabel, japanDeadlineLabel, japanDaysLeft} from './deadlines.mjs';

const copy = {
  ja:{
    title:'新着カード', start:'カードで確認する', saved:'あとで応募', close:'一覧に戻る', undo:'直前の操作を取り消す',
    reset:'国・確認履歴・保存をリセット', resetDone:'この端末の国・確認履歴・保存を消去しました。',
    first:n => `最近追加された案件を${n}件紹介します（直近7日から最大5件）。`,
    next:(n,total) => `未確認の新着は${total}件です。今回のカードは${n}件です。`,
    empty:'今回の新着はありません。', all:'今回の新着をすべて確認しました！',
    some:(n,left) => `表示した${n}件を確認しました。残り${left}件です。`,
    partial:left => `カードを閉じました。未確認の新着は${left}件です。`,
    countUnknown:n => `表示した${n}件を確認しました。最新の残り件数は取得できませんでした。`,
    loading:'新着を確認しています。', failed:'新着データを取得できませんでした。一覧は引き続きご覧いただけます。',
    local:'この環境では端末に保存できません。選択はこのページを開いている間だけ保持します。',
    later:'あとで応募', skip:'今回は見送る', detail:'応募条件の詳細', official:'公式の応募先を開く',
    progress:(i,n) => `新着カード · ${i} / ${n}`, savedTitle:'あとで応募する案件',
    savedNote:'保存しても応募は完了しません。応募は各主催者の公式ページからお願いします。',
    actionNote:'保存だけでは応募は完了しません。', savedEmpty:'保存した案件はありません。', deadline:'締切', unknown:'締切未確認',
    status:{open:'受付中',changed:'重要な応募条件が変更されました',ended:'受付終了',unavailable:'掲載状況を確認できません'},
    stored:'端末内のデータ',loadSaved:'保存済みの一覧を見る',
  },
  en:{
    title:'New listings', start:'Review with cards', saved:'Apply later', close:'Back to list', undo:'Undo last action',
    reset:'Reset country, review history and saved listings', resetDone:'Your country, review history and saved listings have been cleared on this device.',
    first:n => `Recently added listings: ${n} from the last seven days (up to five).`,
    next:(n,total) => `${total} new listings remain. This round has ${n}.`,
    empty:'There are no new listings to review.', all:'You have reviewed all the new listings!',
    some:(n,left) => `You reviewed the ${n} listings shown. ${left} remain.`,
    partial:left => `Cards closed. ${left} new listings remain.`,
    countUnknown:n => `You reviewed the ${n} listings shown. The remaining count is unavailable.`,
    loading:'Checking for new listings.', failed:'New listing data could not be loaded. You can still browse the directory.',
    local:'Device storage is unavailable. Your choices last only while this page is open.',
    later:'Apply later', skip:'Skip this time', detail:'View entry requirements', official:'Open official entry page',
    progress:(i,n) => `New listings · ${i} / ${n}`, savedTitle:'Saved for later',
    savedNote:'Saving a listing does not submit an entry. Enter on the organizer’s official website yourself. Freebie Trail and AI tools do not enter on your behalf.',
    actionNote:'Saving does not submit an entry.', savedEmpty:'You have no saved listings.', deadline:'Deadline', unknown:'Deadline unconfirmed',
    status:{open:'Open',changed:'Important entry terms have changed',ended:'Entries closed',unavailable:'Listing status unconfirmed'},
    stored:'On-device data',loadSaved:'View saved listings',
  },
};

function element(tag, text, attrs = {}) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  for (const [name,value] of Object.entries(attrs)) el.setAttribute(name,value);
  return el;
}

function button(label, marker) {
  return element('button',label,{type:'button',[marker]:''});
}

function officialLink(url, label, marker) {
  try {
    const address = new URL(url);
    if (address.protocol === 'https:' && !address.username && !address.password) {
      return element('a',label,{href:address.href,target:'_blank',rel:'noopener noreferrer',[marker]:''});
    }
  } catch { /* A missing destination leaves the listing readable. */ }
  return null;
}

function startHub(hub) {
  const lang = document.documentElement.lang === 'ja' ? 'ja' : 'en';
  const t = copy[lang];
  const scope = hub.dataset.reviewScope.toUpperCase();
  const japanGiveaways = hub.hasAttribute('data-japan-giveaways');
  const reviewScope = japanGiveaways ? japanGiveawayScope : scope;
  let storage;
  try { storage = window.localStorage; } catch { /* The store supports an in-memory session. */ }
  const store = createReviewStore(storage);
  let catalog = [];
  let ended = [];
  let loading;
  let verified = false;
  let busy = false;
  let session = null;
  let outcome = null;
  let view = 'list';
  let deadlineTimer;
  const heading = element('h2',t.title,{id:'review-hub-title'});
  hub.setAttribute('aria-labelledby',heading.id);
  const message = element('p',t.loading,{'data-review-message':'',role:'status',tabindex:'-1'});
  const start = button(t.start,'data-review-start');
  const saved = button(t.loadSaved,'data-review-saved');
  const listUndo = button(t.undo,'data-review-undo');
  const actions = element('div','',{class:'actions review-launch'});
  actions.append(start,saved,listUndo);
  const settings = element('details','',{class:'review-settings'});
  const reset = button(japanGiveaways ? '確認履歴と保存を消去' : t.reset,'data-review-reset');
  settings.append(element('summary',t.stored),reset);
  const storageMessage = element('p',t.local,{class:'small'});
  const panel = element('dialog','',{'data-review-panel':'','aria-labelledby':'review-panel-title'});
  const top = element('div','',{class:'review-panel-heading'});
  const title = element('h2','',{id:'review-panel-title',tabindex:'-1'});
  const close = button(t.close,'data-review-close');
  top.append(title,close);
  const content = element('div','',{class:'review-panel-content'});
  const footer = element('div','',{class:'review-panel-actions'});
  const skip = button(t.skip,'data-review-skip');
  const later = button(t.later,'data-review-later');
  const panelUndo = button(t.undo,'data-review-undo');
  skip.setAttribute('aria-keyshortcuts','ArrowLeft');
  later.setAttribute('aria-keyshortcuts','ArrowRight');
  panelUndo.setAttribute('aria-keyshortcuts','Control+Z Meta+Z');
  skip.prepend(element('span','← ',{'aria-hidden':'true'}));
  later.append(element('span',' →',{'aria-hidden':'true'}));
  footer.append(skip,later,panelUndo,element('p',t.actionNote,{class:'small'}));
  panel.append(top,content,footer);
  hub.append(heading,message,actions,settings,storageMessage,panel);
  hub.hidden = false;
  listUndo.hidden = true;
  start.disabled = true;
  storageMessage.hidden = store.persistent;

  let transition = null;
  let pendingPanelUpdate = false;
  const motion = createCardMotion(content,() => view === 'cards' && !busy && !transition,decide);

  function visibleRecords() {
    return catalog.filter(record => record.locales.includes(lang) &&
      (japanGiveaways ? isJapanGiveaway(record) : scope === 'ALL' || matchesResidence(record.eligibility_conditions,scope)));
  }

  async function refresh() {
    if (!loading) {
      loading = (async () => {
        try {
          const response = await fetch('/opportunities.json',{cache:'no-store'});
          if (!response.ok) throw new Error('Catalog unavailable');
          const data = await response.json();
          if (!Array.isArray(data.records)) throw new Error('Invalid catalog');
          catalog = data.records;
          ended = data.ended_rounds || [];
          verified = true;
        } catch {
          verified = false;
        } finally {
          loading = null;
        }
      })();
    }
    await loading;
  }

  function renderHub() {
    const records = visibleRecords();
    const offer = store.offer(reviewScope,records);
    const history = session?.history.length || 0;
    const remaining = () => store.remaining(reviewScope,records);
    let text;
    if (outcome === 'reset') text = japanGiveaways ? 'この端末の確認履歴と保存を消去しました。' : t.resetDone;
    else if (outcome === 'done') {
      if (!verified) text = t.countUnknown(history);
      else text = remaining() ? t.some(history,remaining()) : t.all;
    } else if (!verified) text = t.failed;
    else if (outcome === 'exit') text = t.partial(remaining());
    else if (!offer.count) text = t.empty;
    else if (offer.first && japanGiveaways) {
      text = `直近7日の新着は${offer.total}件です。` + (offer.total > offer.count ? `まず${offer.count}件を表示します。` : '');
    } else text = offer.first ? t.first(offer.count) : t.next(offer.count,offer.total);
    message.textContent = text;
    start.disabled = busy || (verified && offer.count === 0);
    start.dataset.count = offer.count;
    start.dataset.total = offer.total;
    listUndo.hidden = !(view === 'list' && history);
    listUndo.disabled = busy;
    storageMessage.hidden = store.persistent;
    saved.disabled = reset.disabled = busy;
  }

  function showFacts(row) {
    const details = element('details','',{class:'review-terms'});
    details.append(element('summary',t.detail));
    const list = element('dl','',{class:'facts'});
    for (const [name,value] of conditionFields(row.eligibility_conditions,lang,scope === 'ALL' ? undefined : scope)) {
      const item = element('div');
      item.append(element('dt',name),element('dd',value));
      list.append(item);
    }
    details.append(list);
    return details;
  }

  function addListing(container,row,status,marker) {
    const recordLang = row['title_' + lang] ? lang : row.locales?.[0] || (lang === 'ja' ? 'en' : 'ja');
    const name = row['title_' + recordLang];
    const description = row['description_' + recordLang];
    container.append(element('h3',name,{lang:recordLang}));
    const notice = campaignNotice(row,lang);
    if (notice) container.append(element('p',notice,{class:'notice','data-organizer-unverified':''}));
    const conditions = row.eligibility_conditions;
    if (japanGiveaways && row.category === 'sweepstakes' && recordLang === 'ja') {
      const prize = row.giveaway_ja?.prize || description;
      if (prize) container.append(element('p',prize,{class:'card-summary'}));
      if (row.giveaway_ja?.winners) container.append(element('p','当選人数 · ' + row.giveaway_ja.winners));
      const date = japanDeadlineLabel(row);
      const remaining = japanDaysLeft(row,Date.now());
      container.append(element('p',[date ? '締切 ' + date : t.unknown,remaining].filter(Boolean).join(' · '),{class:'country-deadline'}));
      if (conditions) {
        const items = japanExceptions(row);
        if (items.length) {
          const exceptions = element('ul');
          for (const item of items) exceptions.append(element('li',item));
          container.append(exceptions);
        }
      }
      if (status === 'open' || status === 'changed') {
        const detail = element('p');
        detail.append(element('a','応募手順と注意点',{href:'/ja/opportunities/' + encodeURIComponent(row.id) + '/'}));
        container.append(detail);
      }
    } else {
      if (description) container.append(element('p',description,{lang:recordLang,class:'card-summary'}));
      const eligibility = conditions?.eligibility_summary?.[recordLang];
      if (eligibility) container.append(element('p',eligibility,{lang:recordLang}));
      if (conditions && conditions.residence.status !== 'verified') {
        container.append(element('p',lang === 'ja' ? '居住条件未確認' : 'Residence conditions unconfirmed',{class:'notice'}));
      }
      const deadline = deadlineLabel(row,lang,Date.now()) || t.unknown;
      container.append(element('p',t.deadline + ' · ' + deadline,{class:'country-deadline'}));
      if (conditions) container.append(showFacts(row));
    }
    if (status !== 'open') container.append(element('p',t.status[status],{class:'notice','data-review-status':status}));
    if (status === 'open' || status === 'changed') {
      const label = campaignLinkLabel(row,lang,t.official);
      const link = officialLink(row.official_url,label,marker);
      if (link) container.append(link);
    }
  }

  function liveRow(fixed) {
    return catalog.find(row => row.id === fixed.id && row.round_id === fixed.round_id);
  }

  function cardStatus(fixed,current) {
    if (current?.availability === 'ended' || deadlineExpiry(current || fixed) <= Date.now() || ended.some(row => row.id === fixed.id && row.round_id === fixed.round_id)) return 'ended';
    return current && verified ? 'open' : 'unavailable';
  }

  function renderPanel(focus = false) {
    const active = document.activeElement;
    const refocus = !focus && content.contains(active);
    const focusId = refocus ? active.closest('[data-id]')?.dataset.id : null;
    const oldScroll = content.scrollTop;
    const expanded = focus ? [] : [...content.querySelectorAll('.review-terms[open]')].map(item => item.closest('[data-id]').dataset.id);
    motion.reset();
    content.replaceChildren();
    footer.hidden = view !== 'cards';
    if (view === 'saved') {
      title.textContent = t.savedTitle;
      content.append(element('p',t.savedNote));
      const items = store.saved(verified ? catalog : [],Date.now(),ended);
      if (!items.length) content.append(element('p',t.savedEmpty));
      for (const {record,status} of items) {
        const item = element('article','',{class:'review-saved-item','data-saved-item':'','data-id':record.id,
          'data-round-id':record.round_id,'data-saved-status':status});
        addListing(item,record,status,'data-saved-official');
        content.append(item);
      }
    } else if (view === 'cards') {
      const fixed = store.current(session);
      if (!fixed) { void finish(false); return; }
      title.textContent = t.progress(session.records.indexOf(fixed) + 1,session.records.length);
      const current = liveRow(fixed);
      const status = cardStatus(fixed,current);
      const card = element('article','',{class:'review-card','data-review-card':'','data-id':fixed.id,'data-round-id':fixed.round_id});
      addListing(card,current || fixed,status,'data-review-official');
      content.append(card);
      setCardControls(status);
    }
    if (focus) {
      content.scrollTop = 0;
      title.focus({preventScroll:true});
    } else {
      for (const disclosure of content.querySelectorAll('.review-terms')) {
        disclosure.open = expanded.includes(disclosure.closest('[data-id]').dataset.id);
      }
      content.scrollTop = oldScroll;
      if (refocus) {
        const item = [...content.querySelectorAll('[data-id]')].find(el => el.dataset.id === focusId);
        const target = active.matches('a') ? Array.from(item?.querySelectorAll('a') || []).find(link => link.href === active.href)
          : item?.querySelector('summary');
        (target || title).focus({preventScroll:true});
      }
    }
  }

  function openPanel(which) {
    view = which;
    if (!panel.open) panel.showModal();
    renderPanel(true);
    renderHub();
  }

  function interruptMotion() {
    transition = null;
    pendingPanelUpdate = false;
    motion.reset();
  }

  function exitPanel() {
    interruptMotion();
    view = 'list';
    panel.close();
    renderHub();
    (start.disabled ? message : start).focus({preventScroll:true});
  }

  async function openCards() {
    if (busy) return;
    busy = true;
    renderHub();
    await refresh();
    busy = false;
    if (verified && store.offer(reviewScope,visibleRecords()).count) {
      session = store.start(reviewScope,visibleRecords());
      outcome = null;
      openPanel('cards');
    } else {
      outcome = null;
      renderHub();
    }
    scheduleDeadline();
  }

  async function openSaved() {
    if (busy) return;
    busy = true;
    renderHub();
    await refresh();
    busy = false;
    openPanel('saved');
    scheduleDeadline();
  }

  async function finish(completed) {
    busy = true;
    outcome = null;
    exitPanel();
    message.textContent = t.loading;
    await refresh();
    outcome = completed ? 'done' : 'exit';
    busy = false;
    renderHub();
    scheduleDeadline();
  }

  function setCardControls(status) {
    skip.disabled = !!transition;
    later.disabled = !!transition || status !== 'open';
    panelUndo.disabled = !!transition || !session.history.length;
  }

  function updatePanel() {
    if (view === 'list') return;
    if (transition) pendingPanelUpdate = true;
    else renderPanel();
  }

  function beginTransition() {
    transition = Symbol();
    setCardControls();
    return transition;
  }

  function endTransition(token) {
    if (transition !== token) return;
    transition = null;
    const row = store.current(session);
    if (pendingPanelUpdate || !row) {
      pendingPanelUpdate = false;
      renderPanel();
    } else setCardControls(cardStatus(row,liveRow(row)));
  }

  async function commitAfterExit(token, card, row, choice) {
    await motion.leave(card,choice === 'save' ? 1 : -1);
    if (transition !== token) return;
    const current = liveRow(row);
    // The catalog or another tab can change the displayed round while it moves.
    if ((choice === 'save' && cardStatus(row,current) !== 'open') ||
        !store.decide(session,choice,current || row)) {
      pendingPanelUpdate = true;
    } else if (!store.current(session)) {
      void finish(true);
      return;
    } else {
      renderPanel(true);
      await motion.enter(content.querySelector('[data-review-card]'));
    }
    endTransition(token);
    renderHub();
  }

  function decide(choice) {
    if (busy || transition || view !== 'cards') return false;
    const row = store.current(session);
    const shown = content.querySelector('[data-review-card]');
    if (!row || row.id !== shown?.dataset.id || row.round_id !== shown.dataset.roundId ||
        (choice === 'save' && cardStatus(row,liveRow(row)) !== 'open')) {
      renderPanel(true);
      return false;
    }
    void commitAfterExit(beginTransition(),shown,row,choice);
    return true;
  }

  async function undo() {
    if (busy || transition || !session) return;
    const previous = session.history.at(-1);
    if (!store.undo(session)) return;
    const token = beginTransition();
    outcome = null;
    openPanel('cards');
    await motion.enter(content.querySelector('[data-review-card]'),previous.action === 'save' ? 1 : -1);
    endTransition(token);
  }

  function closeReview() {
    if (view === 'cards') void finish(false);
    else if (view === 'saved') { exitPanel(); saved.focus({preventScroll:true}); }
  }

  function scheduleDeadline() {
    clearTimeout(deadlineTimer);
    const now = Date.now();
    const savedRows = view === 'saved' ? store.saved(catalog,now,ended).map(item => item.record) : [];
    const times = [...catalog,...savedRows].map(deadlineExpiry).filter(end => Number.isFinite(end) && end > now);
    const next = times.length ? Math.min(...times) - now + 1 : 86_400_000;
    deadlineTimer = setTimeout(() => {
      renderHub();
      updatePanel();
      void update();
    },Math.min(next,86_400_000));
  }

  async function update() {
    await refresh();
    if (!busy) {
      renderHub();
      updatePanel();
    }
    scheduleDeadline();
  }

  content.addEventListener('click',event => {
    const link = event.target.closest('[data-review-official],[data-saved-official]');
    if (!link) return;
    const shown = link.closest('[data-id]');
    const live = liveRow({id:shown.dataset.id,round_id:shown.dataset.roundId});
    if (!live || cardStatus(live,live) !== 'open') {
      event.preventDefault();
      updatePanel();
    }
  });
  start.addEventListener('click',openCards);
  saved.addEventListener('click',openSaved);
  close.addEventListener('click',closeReview);
  later.addEventListener('click',() => decide('save'));
  skip.addEventListener('click',() => decide('skip'));
  panelUndo.addEventListener('click',undo);
  listUndo.addEventListener('click',undo);
  reset.addEventListener('click',() => {
    store.reset();
    if (!japanGiveaways) {
      try { storage?.removeItem('freebietrail.residence'); } catch { /* Storage may be unavailable. */ }
      window.dispatchEvent(new Event('freebietrail:residence-reset'));
    }
    session = null;
    outcome = 'reset';
    settings.open = false;
    renderHub();
    message.focus();
  });
  hub.addEventListener('keydown',event => {
    if (view === 'list' && !listUndo.hidden && !event.repeat &&
        (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      undo();
    }
  });
  panel.addEventListener('cancel',event => { event.preventDefault(); closeReview(); });
  panel.addEventListener('keydown',event => {
    if (view !== 'cards' || event.repeat || event.isComposing || event.altKey) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault(); undo(); return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      decide(event.key === 'ArrowRight' ? 'save' : 'skip');
    }
  });
  window.addEventListener('focus',() => { if (!document.hidden) void update(); });
  window.addEventListener('pagehide',interruptMotion);
  window.addEventListener('pageshow',event => { if (event.persisted) void update(); });
  document.addEventListener('visibilitychange',() => { if (!document.hidden) void update(); });
  window.addEventListener('storage',() => { if (!busy) { renderHub(); updatePanel(); } });
  void update();
}

const hub = document.querySelector('[data-review-hub]');
if (hub) startHub(hub);
