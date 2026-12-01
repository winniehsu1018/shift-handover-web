'use strict';
const config = window.HANDOVER_CONFIG || {};
const main = document.querySelector('#main');
const nav = document.querySelector('#nav');
const dialog = document.querySelector('#dialog');
const message = document.querySelector('#message');
const labels = { draft: '草稿', off: '未排班', open: '尚未截止', missing: '未提交', confirm: '待接班確認',
  review: '待主管審閱', reviewed: '已審閱', returned: '退回補充', void: '已作廢',
  approve: '主管審閱', return: '退回補充', read: '已閱讀', historical: '歷史版本' };
const roles = { employee: '員工', supervisor: '主管', admin: '管理員' };
let home, token, pending, timer, page, notice, renderSerial = 0;
const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const badge = state => '<span class="badge ' + escape(state) + '">' + escape(labels[state] || state) + '</span>';
const recordButton = (id, text) => '<button type="button" data-record="' + escape(id) + '">' + text + '</button>';
const localTime = value => value ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
const isManager = () => ['supervisor', 'admin'].includes(home.user.role);
const isSupervisor = () => home.user.role === 'supervisor';
const dateShift = (value, days) => new Date(+new Date(value + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const routes = { home: '首頁', new: '新增交接', inbox: '待我接班', review: '待我審閱', history: '歷史紀錄', overview: '管理總覽', admin: '系統設定' };
const landing = () => {
  return isSupervisor() ? 'review' : isManager() ? 'admin' : 'home';
};

function notify(text, sticky = false) {
  clearTimeout(timer);
  notice = text;
  const inline = dialog.querySelector('#dialog-message');
  const target = dialog.open && inline ? inline : message;
  message.textContent = '';
  if (inline) inline.textContent = '';
  target.textContent = text;
  if (!sticky) timer = setTimeout(() => { target.textContent = ''; }, 6500);
}
async function api(action, data = {}, requestId) {
  const response = await fetch(config.apiUrl, {
    method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ token, action, data, requestId })
  });
  if (!response.ok) throw new Error('服務暫時無法連線');
  const result = await response.json();
  if (!result.ok) throw new Error(result.error);
  return result.result;
}
async function mutate(action, data) {
  const signature = JSON.stringify([action, data]);
  if (pending?.signature !== signature) pending = { signature, id: crypto.randomUUID() };
  const result = await api(action, data, pending.id);
  pending = null;
  return result;
}
async function busy(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  notify('處理中…', true);
  try { await work(); if (notice === '處理中…') notify('操作完成'); }
  catch (e) { notify(e.message); }
  finally { button.disabled = false; }
}
function confirmDialog(title, content, label, work) {
  message.textContent = '';
  dialog.innerHTML = '<form method="dialog"><h2>' + escape(title) + '</h2>' + content +
    '<p id="dialog-message" role="status" aria-live="polite"></p>' +
    '<div class="actions"><button value="cancel">取消</button><button type="button" class="primary" id="accept">' + escape(label) + '</button></div></form>';
  dialog.querySelector('#accept').onclick = event => busy(event.currentTarget, async () => {
    await work();
    dialog.close();
  });
  dialog.showModal();
}
async function loadHome() {
  home = await api('home');
  const identity = document.querySelector('#identity');
  identity.textContent = home.user.name + ' · ' + roles[home.user.role];
}
function navButtons() {
  nav.innerHTML = Object.entries(routes).filter(([key]) =>
    key === 'admin' ? home.user.role === 'admin' : key === 'review' ? isSupervisor() : key === 'overview' ? isManager() : true)
    .map(([key, title]) => '<button data-page="' + key + '"' + (key === page ? ' aria-current="page"' : '') + '>' + title + '</button>').join('');
}
async function show(target, data) {
  const serial = ++renderSerial;
  page = target;
  main.onchange = null;
  navButtons();
  main.innerHTML = '<p>載入中…</p>';
  if (target === 'home') {
    const waiting = home.records.filter(r => r.receiver === home.user.id && r.state === 'confirm').length;
    const drafts = home.records.filter(r => r.owner === home.user.id && ['draft', 'returned'].includes(r.state)).length;
    main.innerHTML = '<h1>交接班首頁</h1><p class="muted">精密加工 1、2 區</p><section class="card">' +
      '<h2>目前班別</h2><p>' + escape(home.suggested.date + ' · ' + home.suggested.shift) + '</p>' +
      '<div class="actions"><button data-page="new" class="primary">新增交接班紀錄</button>' +
      '<button data-page="inbox">待我接班 ' + waiting + ' 筆</button><button data-page="history">草稿與歷史紀錄</button></div>' +
      (drafts ? '<p>有 ' + drafts + ' 筆草稿或退回待補充紀錄。</p>' : '') + '</section>';
    return;
  }
  if (target === 'new') return form();
  if (['history', 'inbox'].includes(target)) return list(target);
  try {
    if (target === 'record') {
      const payload = await api('detail', { id: data });
      if (serial === renderSerial) detail(payload);
    }
    if (target === 'overview' || target === 'review') {
      if (serial === renderSerial) dashboard(target, data);
    }
    if (target === 'admin') {
      const payload = await api('admin');
      if (serial === renderSerial) admin(payload);
    }
  } catch (e) { if (serial === renderSerial) main.innerHTML = '<p>' + escape(e.message) + '</p>'; }
}
function chooser(date, shift, receiver, locked) {
  const options = home.people.filter(u => u.id !== home.user.id).map(u =>
    '<option value="' + escape(u.id) + '"' + (receiver === u.id ? ' selected' : '') + '>' + escape(u.name) + '</option>');
  return '<div class="card grid"><label>生產日期<input id="date" type="date" min="2000-01-01" max="2099-12-31" value="' + escape(date) + '"' +
    (locked ? ' readonly' : '') + '></label><label>班別<select id="shift"' + (locked ? ' disabled' : '') + '>' +
    ['白班', '晚班'].map(s => '<option' + (s === shift ? ' selected' : '') + '>' + s + '</option>').join('') +
    '</select></label><label>交班人<input readonly value="' + escape(home.user.name) + '"></label>' +
    '<label>接班人<select id="receiver"><option value="">選擇授權員工</option>' + options.join('') + '</select></label></div>';
}
function form(payload) {
  const r = payload?.record;
  const initial = r?.draft?.details || [];
  const photos = [...(payload?.draftPhotos || [])];
  main.innerHTML = '<h1>' + (r?.version ? '補充交接內容' : r ? '編輯草稿' : '新增交接班紀錄') + '</h1>' +
    '<p class="muted">精密加工 1、2 區 · 各分類預設為無特殊事項</p>' +
    chooser(r?.date || home.suggested.date, r?.shift || home.suggested.shift, r?.draft?.receiver ?? r?.receiver, r?.version) +
    Object.entries(home.form).map(([category, items]) => {
      const selected = initial.filter(d => d.category === category);
      return '<fieldset data-category="' + escape(category) + '"><legend>' + escape(category) + '</legend>' +
        '<label>交接情況<select class="toggle"><option value="none">無特殊事項</option><option value="some"' +
        (selected.length ? ' selected' : '') + '>有交接事項</option></select></label><div class="choices"' + (selected.length ? '' : ' hidden') + '>' +
        items.map(item => {
          const prior = selected.find(d => d.item === item);
          return '<div data-item="' + escape(item) + '"><label class="check"><input type="checkbox"' +
            (prior ? ' checked' : '') + '>' + escape(item) + '</label><label' + (prior ? '' : ' hidden') +
            '>說明<textarea maxlength="2000">' + escape(prior?.note) + '</textarea></label></div>';
        }).join('') + '</div></fieldset>';
    }).join('') +
    '<section class="card"><h2>現場照片</h2><label>每張最多 2 MiB，限 JPG／PNG，最多 5 張<input type="file" id="file" accept="image/jpeg,image/png"></label>' +
    '<div id="photo-list"></div></section><div class="actions"><button id="save">暫存草稿</button><button id="submit" class="primary">預覽並提交</button></div>';
  for (const category of main.querySelectorAll('fieldset')) {
    category.querySelector('.toggle').onchange = e => { category.querySelector('.choices').hidden = e.target.value === 'none'; };
    for (const checkbox of category.querySelectorAll('input[type=checkbox]')) {
      checkbox.onchange = () => { checkbox.parentElement.nextElementSibling.hidden = !checkbox.checked; };
    }
  }
  const refreshPhotos = () => {
    document.querySelector('#photo-list').innerHTML = photos.map((p, i) =>
      '<div class="actions"><span>' + escape(p.name) + '</span><button type="button" data-remove="' + i + '">移除</button></div>').join('');
  };
  refreshPhotos();
  document.querySelector('#photo-list').onclick = e => {
    if (e.target.dataset.remove !== undefined) { photos.splice(Number(e.target.dataset.remove), 1); refreshPhotos(); }
  };
  document.querySelector('#file').onchange = async e => {
    const input = e.currentTarget;
    const file = input.files[0];
    if (!file) return;
    await busy(input, async () => {
      if (photos.length >= 5 || file.size > 2097152 || !['image/jpeg', 'image/png'].includes(file.type)) throw new Error('照片須為 2 MiB 以下 JPG／PNG，每筆最多 5 張');
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('無法讀取照片'));
        reader.readAsDataURL(file);
      });
      photos.push(await mutate('upload', { name: file.name, mime: file.type, base64: encoded }));
      refreshPhotos();
    });
    input.value = '';
  };
  const collect = () => ({
    id: r?.id, revision: r?.revision, date: document.querySelector('#date').value, shift: document.querySelector('#shift').value,
    receiver: document.querySelector('#receiver').value, photos: photos.map(p => p.id),
    details: [...main.querySelectorAll('[data-item]')].filter(el =>
      !el.parentElement.hidden && el.querySelector('input').checked).map(el => ({
      category: el.closest('fieldset').dataset.category, item: el.dataset.item, note: el.querySelector('textarea').value
    }))
  });
  async function save(action, data) {
    const result = await mutate(action, data);
    await loadHome();
    await show('record', result.id);
  }
  document.querySelector('#save').onclick = e => busy(e.currentTarget, () => save('draft', collect()));
  document.querySelector('#submit').onclick = e => {
    const data = collect();
    if (document.querySelector('#file').disabled) return notify('請等待照片上傳完成');
    const incomplete = [...main.querySelectorAll('fieldset')].some(field =>
      field.querySelector('.toggle').value === 'some' && !field.querySelector('input:checked'));
    if (!data.date || !data.receiver || incomplete || data.details.some(d => !d.note.trim())) {
      return notify('請選擇日期、接班人，並填寫所有勾選事項');
    }
    confirmDialog('確認正式提交', '<p>' + escape(data.date + ' ' + data.shift) + ' · 接班人 ' +
      escape(home.people.find(u => u.id === data.receiver)?.name) + '</p>' + detailItems(data.details) +
      '<p>照片 ' + photos.length + ' 張</p>', '正式提交', () => save('submit', data));
  };
}
function detailItems(details) {
  return details.length ? '<ul>' + details.map(d => '<li class="item-note"><strong>' +
    escape(d.category + ' · ' + d.item) + '</strong>　' + escape(d.note) + '</li>').join('') + '</ul>' : '<p>無特殊事項</p>';
}
function list(target) {
  const inbox = target === 'inbox';
  main.innerHTML = '<h1>' + routes[target] + '</h1>' + (inbox ? '' : '<div class="card grid"><label>起日<input type="date" id="from"></label><label>迄日<input type="date" id="to"></label></div>') + '<div id="records"></div>';
  const populate = () => {
    const from = main.querySelector('#from')?.value;
    const to = main.querySelector('#to')?.value;
    const records = home.records.filter(r => inbox ? r.receiver === home.user.id && ['confirm', 'confirmReviewed'].includes(r.state) :
      (!from || r.date >= from) && (!to || r.date <= to));
    document.querySelector('#records').innerHTML = records.sort((a, b) => b.date.localeCompare(a.date)).map(r =>
      '<div class="card"><strong>' + escape(r.date + ' · ' + r.shift) + '</strong> ' + badge(r.state) +
      '<p>交班 ' + escape(r.ownerName) + ' · 接班 ' + escape(r.receiverName || '未指定') + '</p>' + recordButton(r.id, '查看紀錄') + '</div>').join('') || '<p>目前沒有符合條件的紀錄。</p>';
  };
  main.onchange = populate;
  populate();
}
function snapshot(v) {
  return '<h2>版本 ' + v.version + '</h2><p>交班 ' + escape(v.ownerName) + ' · 接班 ' + escape(v.receiverName) +
    '<br>提交 ' + escape(localTime(v.submittedAt)) + '</p>' + detailItems(v.details) +
    v.photos.map(p => '<div><button data-photo="' + escape(p.id) + '">查看照片 ' + escape(p.name) + '</button></div>').join('') +
    (v.logs.length ? '<h3>確認與審閱</h3><ul>' + v.logs.map(l => '<li class="item-note">' +
      escape([l.type === 'confirm' ? '已確認接班' : labels[l.type] || l.type, l.actorName, localTime(l.at), l.note].filter(Boolean).join(' · ')) + '</li>').join('') + '</ul>' : '');
}
function detail(payload) {
  const { record: r, snapshots, audit } = payload;
  const live = snapshots.find(v => v.version === r.version);
  const state = home.records.find(row => row.id === r.id)?.state;
  main.innerHTML = '<h1>' + escape(r.date + ' · ' + r.shift) + '</h1><p>紀錄編號 ' + escape(r.id) + ' ' + badge(state) + '</p>' +
    (live ? '<section class="card">' + snapshot(live) + '</section>' : '') +
    (r.draft ? '<section class="card"><h2>草稿</h2>' + detailItems(r.draft.details) +
      payload.draftPhotos.map(p => '<div><button data-photo="' + escape(p.id) + '">查看照片 ' + escape(p.name) + '</button></div>').join('') + '</section>' : '') +
    '<div class="actions" id="detail-actions"></div>' + snapshots.filter(v => v !== live).reverse().map(v =>
      '<details class="card"><summary>歷史版本 ' + v.version + '</summary>' + snapshot(v) + '</details>').join('') +
    (audit.length ? '<details class="card"><summary>操作歷史</summary><ul>' + audit.map(a =>
      '<li>' + escape((labels[a.action] || a.action) + ' · ' + a.actorName + ' · ' + localTime(a.at)) + '</li>').join('') + '</ul></details>' : '');
  const actions = document.querySelector('#detail-actions');
  if (r.owner === home.user.id && ['draft', 'returned'].includes(r.state)) addAction(actions, '編輯交接紀錄', () => form(payload));
  const active = r.state === 'submitted' && live;
  if (active && r.receiver === home.user.id && !live.logs.some(l => l.type === 'confirm')) {
    if (!live.logs.some(l => l.type === 'read')) addAction(actions, '確認已閱讀', () => recordAction('read', r, '確認已閱讀'));
    addAction(actions, '確認接班', () => recordAction('confirm', r, '確認接班'));
  }
  if (active && isSupervisor() && !live.logs.some(l => l.type === 'approve')) {
    addAction(actions, '完成審閱', () => recordAction('approve', r, '完成審閱'));
    addAction(actions, '退回補充', () => recordAction('return', r, '退回補充'));
  }
  if (home.user.role === 'admin' && r.version && r.state !== 'void') addAction(actions, '作廢紀錄', () => recordAction('void', r, '作廢紀錄'));
  main.querySelectorAll('[data-photo]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      const photo = await api('photo', { id: r.id, photoId: button.dataset.photo });
      if (!['image/jpeg', 'image/png'].includes(photo.mime) || !/^[a-z\d+/=]+$/i.test(photo.base64)) throw new Error('照片格式無效');
      const img = document.createElement('img');
      img.className = 'photo';
      img.alt = button.textContent;
      img.src = 'data:' + photo.mime + ';base64,' + photo.base64;
      button.replaceWith(img);
    });
  });
}
function addAction(parent, label, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = run;
  parent.append(button);
}
function recordAction(action, r, title) {
  const required = ['return', 'void'].includes(action);
  confirmDialog(title, '<p>紀錄版本 ' + r.version + '</p><label>' + (required ? '原因（必填）' : '補充意見（選填）') +
    '<textarea id="note" maxlength="2000"></textarea></label>', title, async () => {
    const note = dialog.querySelector('#note').value;
    if (required && !note.trim()) throw new Error('請填寫原因');
    const item = { id: r.id, version: r.version };
    await mutate(action, ['approve', 'return'].includes(action) ? { items: [item], note } : { ...item, note });
    await loadHome();
    await show('record', r.id);
  });
}
function dashboard(target, date) {
  const review = target === 'review';
  const start = date || home.previous || home.today;
  main.innerHTML = '<h1>' + (review ? '主管審閱' : '交接班管理總覽') + '</h1><p class="muted">精密加工 1、2 區 · 台灣時間</p>' +
    '<form id="range" class="card"><div class="grid range-grid"><label>查詢期間<select id="preset">' +
    ['前一生產日','今日','本月','上月','自訂區間'].map((label, i) => '<option value="' + i + '"' + (date && i === 4 ? ' selected' : '') + '>' + label + '</option>').join('') +
    '</select></label><label>起日<input id="from" required type="date" value="' + escape(start) + '"></label><label>迄日<input id="to" required type="date" value="' + escape(start) +
    '"></label></div><button class="primary" type="submit">查詢</button></form><div id="report"></div>';
  const range = document.querySelector('#range');
  const from = range.querySelector('#from');
  const to = range.querySelector('#to');
  const report = document.querySelector('#report');
  range.querySelector('#preset').onchange = e => {
    const month = home.today.slice(0, 7) + '-01';
    const next = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10);
    const last = dateShift(month, -1);
    const values = [[home.previous || home.today, home.previous || home.today], [home.today, home.today],
      [month, dateShift(next, -1)], [last.slice(0, 7) + '-01', last]];
    if (values[e.target.value]) [from.value, to.value] = values[e.target.value];
  };
  const draw = async () => {
    const data = await api('overview', { from: from.value, to: to.value });
    const m = data.metrics;
    const rate = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
    const stats = { '應提交': m.expected, '已提交': m.submitted, '未提交': m.missing, '待接班確認': m.confirm,
      '待主管審閱': m.review, '已審閱': m.reviewed, '退回補充': m.returned,
      '提交完成率': rate(m.submitted, m.expected), '審閱完成率': rate(m.reviewed, m.review + m.reviewed + m.returned) };
    const singleDayReview = review && data.days.length === 1;
    report.innerHTML = (singleDayReview ? '<div id="day-review"></div>' : '') +
      '<section class="card"><h2>期間統計</h2><div class="metrics">' +
      Object.entries(stats).map(([k, v]) => '<div class="metric">' + k + '<strong>' + v + '</strong></div>').join('') +
      '</div></section><section class="card"><h2>每日班別</h2><table><thead><tr><th>生產日期</th><th>白班</th><th>晚班</th></tr></thead><tbody>' +
      data.days.map(d => '<tr><th scope="row">' + d.date + '</th>' + d.shifts.map(s => '<td>' +
        (s.id ? recordButton(s.id, badge(s.status)) : badge(s.status)) + '</td>').join('') + '</tr>').join('') + '</tbody></table></section>';
    if (singleDayReview) await reviewPanel(report.querySelector('#day-review'), data.days[0]);
  };
  range.onsubmit = e => { e.preventDefault(); busy(range.querySelector('button'), draw); };
  draw().catch(e => notify(e.message));
}
async function reviewPanel(container, day) {
  const panel = document.createElement('div');
  panel.className = 'review-grid';
  container.append(panel);
  const records = await Promise.all(day.shifts.map(s => s.id ? api('detail', { id: s.id }) : null));
  panel.innerHTML = records.map((payload, i) => {
    const s = day.shifts[i];
    const r = payload?.record;
    const v = payload?.snapshots.find(snapshot => snapshot.version === r.version);
    return '<section class="card"><h2>' + s.shift + '</h2><p>' + badge(s.status) + '</p>' +
      (v ? '<p>接班 ' + (s.confirmed ? '已確認' : '待確認') + ' · 主管 ' + (s.reviewed ? '已審閱' : '待審閱') + '</p>' +
        snapshot(v) + recordButton(r.id, '開啟完整紀錄及單班審閱') +
        (!s.reviewed && r.state === 'submitted' ? '<label class="check"><input type="checkbox" data-review="' + i + '">已閱讀' + s.shift + '</label>' : '') : '') +
      '</section>';
  }).join('');
  panel.querySelectorAll('[data-photo]').forEach(button => {
    button.onclick = () => busy(button, async () => {
      const index = [...panel.children].indexOf(button.closest('section'));
      const photo = await api('photo', { id: records[index].record.id, photoId: button.dataset.photo });
      const img = document.createElement('img');
      img.className = 'photo';
      img.alt = button.textContent;
      img.src = 'data:' + photo.mime + ';base64,' + photo.base64;
      button.replaceWith(img);
    });
  });
  if (panel.querySelectorAll('[data-review]').length !== 2) return;
  addAction(container, '一次審閱兩班', () => {
    if (panel.querySelectorAll('[data-review]:checked').length !== 2) return notify('請先勾選已閱讀兩班');
    confirmDialog('一次審閱兩班', '<label>主管意見（選填）<textarea id="note" maxlength="2000"></textarea></label>', '完成兩班審閱', async () => {
      await mutate('approve', { items: records.map(({ record: r }) => ({ id: r.id, version: r.version, read: true })), note: dialog.querySelector('#note').value });
      await loadHome();
      await show('review', day.date);
    });
  });
}
function admin(data) {
  const { users, settings, calendar, audit, notifications } = data;
  main.innerHTML = '<h1>系統設定</h1><form id="people" class="card"><h2>員工與 LINE 綁定</h2><label>已建員工<select id="pick"><option value="">新增員工</option>' +
    users.map(u => '<option value="' + escape(u.id) + '">' + escape(u.name + ' · ' + (u.lineId ? '已綁定' : '未綁定')) + '</option>').join('') +
    '</select></label><div class="grid"><label>員工編號<input name="id" required maxlength="80"></label><label>姓名<input name="employeeName" required maxlength="80"></label>' +
    '<label>角色<select name="role">' + Object.entries(roles).map(([id, label]) => '<option value="' + id + '">' + label + '</option>').join('') +
    '</select></label></div><label class="check"><input type="checkbox" name="active" checked>帳號啟用</label>' +
    '<div class="actions"><button class="primary">儲存員工</button><button type="button" id="invite">產生一次性邀請</button><button type="button" id="unbind">解除綁定</button></div></form>' +
    '<form id="settings" class="card"><h2>工作日、班別與通知</h2><div class="actions">' +
    ['日','一','二','三','四','五','六'].map((d, i) => '<label class="check"><input type="checkbox" name="weekday" value="' + i + '"' +
      (settings.weekdays.includes(i) ? ' checked' : '') + '>週' + d + '</label>').join('') + '</div>' +
    ['白班', '晚班'].map((s, i) => '<fieldset><legend>' + s + '</legend><div class="grid">' +
      '<label>開始<input type="time" name="start' + i + '" required value="' + escape(settings.shifts[s].start) + '"></label>' +
      '<label>結束<input type="time" name="end' + i + '" required value="' + escape(settings.shifts[s].end) + '"></label>' +
      '<label>截止寬限（分鐘）<input type="number" min="0" max="720" name="grace' + i + '" required value="' + settings.shifts[s].grace + '"></label></div></fieldset>').join('') +
    '<label>每日審閱通知時間<input type="time" name="reviewTime" required value="' + escape(settings.reviewTime) + '"></label>' +
    '<label class="check"><input type="checkbox" name="notifications"' + (settings.notifications ? ' checked' : '') + '>啟用 LINE 通知</label>' +
    '<label class="check"><input type="checkbox" name="quiet"' + (settings.quiet ? ' checked' : '') + '>無待處理事項時略過每日通知</label><button class="primary">儲存設定</button></form>' +
    '<form id="calendar" class="card"><h2>指定日期排班</h2><div class="grid"><label>生產日期<input type="date" name="date" required></label>' +
    '<label>班別<select name="shift"><option>白班</option><option>晚班</option></select></label><label>排班<select name="scheduled"><option value="yes">有出勤</option><option value="no">未排班</option></select></label></div>' +
    '<button class="primary">儲存排班</button><ul>' + calendar.slice().sort((a,b) => b.date.localeCompare(a.date)).map(r =>
      '<li>' + escape(r.date + ' · ' + r.shift + ' · ' + (r.scheduled ? '有出勤' : '未排班')) + '</li>').join('') + '</ul></form>' +
    '<section class="card"><h2>LINE 通知紀錄</h2>' + (notifications.length ? notifications.map(n => '<div class="actions"><span>' +
      escape(n.recipient + ' · ' + n.state + ' · ' + (n.result || '待發送') + ' · ' + localTime(n.lastAt)) + '</span>' +
      (n.state === 'failed' ? '<button data-retry="' + escape(n.id) + '">重試</button>' : '') + '</div>').join('') : '<p>尚無通知。</p>') +
    '</section><details class="card"><summary>最近 100 筆操作紀錄</summary><ol>' + audit.map(a =>
      '<li>' + escape(localTime(a.at) + ' · ' + a.actorName + ' · ' + (labels[a.action] || a.action)) + '</li>').join('') + '</ol></details>';
  const people = main.querySelector('#people');
  const pick = main.querySelector('#pick');
  pick.onchange = () => {
    const u = users.find(row => row.id === pick.value);
    people.elements.id.value = u?.id || '';
    people.elements.id.readOnly = Boolean(u);
    people.elements.employeeName.value = u?.name || '';
    people.elements.role.value = u?.role || 'employee';
    people.elements.active.checked = u?.active ?? true;
  };
  const submit = (form, action, read) => {
    form.onsubmit = e => {
      e.preventDefault();
      busy(e.submitter, async () => { await mutate(action, read(new FormData(form))); await show('admin'); });
    };
  };
  submit(people, 'user', f => ({ id: f.get('id'), name: f.get('employeeName'), role: f.get('role'), active: f.has('active') }));
  main.querySelector('#invite').onclick = e => busy(e.currentTarget, async () => {
    if (!pick.value) throw new Error('請先選擇員工');
    const result = await mutate('invite', { id: pick.value });
    confirmDialog('一次性綁定邀請', '<p>員工編號 ' + escape(result.id) + '</p><p>有效至 ' + escape(localTime(result.expires)) +
      '</p><label>邀請碼<input readonly value="' + escape(result.code) + '"></label>', '關閉', async () => {});
  });
  main.querySelector('#unbind').onclick = () => {
    if (!pick.value) return notify('請先選擇員工');
    confirmDialog('解除 LINE 綁定', '<p>此員工須使用新邀請重新綁定。</p>', '解除綁定', async () => {
      await mutate('unbind', { id: pick.value });
      await show('admin');
    });
  };
  submit(main.querySelector('#settings'), 'settings', f => ({
    shifts: Object.fromEntries(['白班', '晚班'].map((s, i) => [s, { start: f.get('start' + i), end: f.get('end' + i), grace: Number(f.get('grace' + i)) }])),
    weekdays: f.getAll('weekday').map(Number), reviewTime: f.get('reviewTime'), notifications: f.has('notifications'), quiet: f.has('quiet')
  }));
  submit(main.querySelector('#calendar'), 'calendar', f => ({ date: f.get('date'), shift: f.get('shift'), scheduled: f.get('scheduled') === 'yes' }));
  main.querySelectorAll('[data-retry]').forEach(button => {
    button.onclick = () => busy(button, async () => { await mutate('retry', { id: button.dataset.retry }); await show('admin'); });
  });
}
nav.onclick = e => { const target = e.target.closest('[data-page]'); if (target) show(target.dataset.page); };
main.onclick = e => {
  const target = e.target.closest('[data-record], [data-page]');
  if (target?.dataset.record) show('record', target.dataset.record);
  else if (target?.dataset.page) show(target.dataset.page);
};
async function start() {
  {
    if (!config.liffId) {
      main.innerHTML = '<h1>電子交接班 TEST</h1><p>LINE 登入驗收尚未啟用。</p>';
      return;
    }
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('無法載入 LINE LIFF'));
      document.head.append(script);
    });
    await liff.init({ liffId: config.liffId });
    if (!config.apiUrl) {
      main.innerHTML = '<h1>電子交接班 TEST</h1><p>資料服務尚未開放。</p>';
      if (!liff.isLoggedIn()) addAction(main, '登入 LINE', () => liff.login());
      else {
        const status = document.createElement('p');
        const hasIdToken = Boolean(liff.getIDToken());
        const claims = hasIdToken ? liff.getDecodedIDToken() : null;
        const matches = claims?.aud === config.liffId.split('-')[0];
        status.textContent = hasIdToken
          ? matches ? 'LINE 登入已完成，ID Token 的 Channel ID 比對通過（尚待伺服器驗證）。'
            : 'LINE 登入已完成，但 ID Token 的 Channel ID 比對未通過。'
          : 'LINE 登入未提供 ID Token，請確認 LIFF 的 openid 權限。';
        main.append(status);
      }
      if (config.probeUrl) {
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        addAction(main, '測試 GAS 連線', async () => {
          status.textContent = '測試中…';
          try {
            const res = await fetch(config.probeUrl, {
              method: 'POST', credentials: 'omit', redirect: 'follow',
              headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
              body: 'shift-handover-cors-v1'
            });
            const json = await res.json();
            if (!res.ok || json.ok !== true || json.probe !== 'shift-handover-cors-v1') throw new Error();
            status.textContent = 'GAS POST 與 JSON 讀取通過；重新導向：' + (res.redirected ? '有' : '無') +
              '；環境：' + (liff.isInClient() ? 'LINE 內建瀏覽器' : '外部瀏覽器') + '。';
          } catch {
            status.textContent = 'GAS 連線或 JSON 讀取未通過。';
          }
        });
        main.append(status);
      }
      return;
    }
    if (!liff.isLoggedIn()) { liff.login(); return; }
    token = liff.getIDToken();
    if (!token) throw new Error('無法取得 LINE 登入憑證');
  }
  try { await loadHome(); } catch (e) {
    if (e.message !== '此 LINE 帳號未獲授權') throw e;
    main.innerHTML = '<h1>首次綁定</h1><p>請向管理員取得一次性邀請。</p><form class="card"><label>員工編號<input name="id" required></label>' +
      '<label>一次性邀請碼<input name="code" type="password" required></label><button class="primary">驗證並綁定</button></form>';
    const form = main.querySelector('form');
    form.onsubmit = event => {
      event.preventDefault();
      busy(event.submitter, async () => { await mutate('bind', Object.fromEntries(new FormData(form))); location.reload(); });
    };
    return;
  }
  const params = new URLSearchParams(location.search);
  if (params.get('record')) await show('record', params.get('record'));
  else if (isSupervisor() && params.get('date')) await show('review', params.get('date'));
  else await show(landing());
}
start().catch(e => { main.innerHTML = '<h1>無法開啟系統</h1><p>' + escape(e.message) + '</p>'; });
