'use strict';

const el = id => document.getElementById(id);
const dialog = el('settings');
const historyPane = el('history');
const draft = el('draft');
const connection = el('connection');
const maxChars = 2000;
let me = '', peer = '', online = false, ready = false, busy = false;
let covered = false, revision = 0, pollTimer, toastTimer, pending;
let lastVersion = '';
let transcript = [], lastDay = '';

function say(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
function error(id, value = '') {
  say(el(id), value);
  el(id).hidden = !value;
}
function toast(value) {
  clearTimeout(toastTimer);
  say(el('toast'), value);
  el('toast').hidden = false;
  toastTimer = setTimeout(() => { el('toast').hidden = true; }, 2200);
}
async function request(path, body) {
  const headers = { 'X-DChat': '1' };
  if (path === 'state' && lastVersion) headers['X-DChat-Revision'] = lastVersion;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers, mode: 'same-origin', cache: 'no-store', redirect: 'error',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(body ? 30000 : 8000)
  });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || '操作失败，请稍后重试。');
  return data;
}

function controls() {
  el('pair').disabled = !ready || busy || !el('theirs').value.trim();
  el('send').disabled = !online || busy || !draft.value.trim() ||
    Array.from(draft.value.trim()).length > maxChars;
  el('proceed').disabled = busy || !ready;
  el('options').disabled = busy;
  draft.placeholder = online ? '写消息…' : '对方上线后即可发送';
}
function resizeDraft() {
  draft.style.height = 'auto';
  draft.style.height = draft.scrollHeight + 'px';
}
function bottom() {
  historyPane.scrollTop = historyPane.scrollHeight;
  el('jump').hidden = true;
}
function nearBottom() {
  return historyPane.scrollHeight - historyPane.clientHeight - historyPane.scrollTop < 52;
}

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
function textNode(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
function draw(items) {
  const list = el('messages');
  const today = new Date().toDateString();
  const unchanged = today === lastDay && transcript.length <= items.length &&
    transcript.every((item, i) => item.id === items[i].id && item.status === items[i].status);
  if (unchanged && items.length === transcript.length) return;
  const follow = nearBottom() || !transcript.length || !items.length ||
    (items.at(-1)?.mine && items.at(-1)?.id !== transcript.at(-1)?.id);
  const start = unchanged ? transcript.length : 0;
  const fragment = document.createDocumentFragment();
  let prev = start ? new Date(items[start - 1].at).toDateString() : '';
  for (let i = start; i < items.length; i++) {
    const m = items[i];
    const when = new Date(m.at);
    const day = when.toDateString();
    if (prev !== day) {
      fragment.append(textNode('li', 'day', today === day ? '今天' : date.format(when)));
      prev = day;
    }
    const row = document.createElement('li');
    row.className = m.mine ? 'message mine' : 'message';
    const bubble = textNode('p', 'bubble', m.text);
    bubble.dir = 'auto';
    const state = { sending: '发送中', delivered: '已送达', failed: '未确认送达' }[m.status];
    if (m.status === 'failed') row.classList.add('failed');
    const stamp = clock.format(when) + (m.mine && state ? ' · ' + state : '');
    row.append(bubble, textNode('span', 'stamp', stamp));
    fragment.append(row);
  }
  if (start) list.append(fragment);
  else list.replaceChildren(fragment);
  if (follow) bottom();
  else if (items.at(-1)?.id !== transcript.at(-1)?.id) el('jump').hidden = false;
  transcript = items.map(({ id, status }) => ({ id, status }));
  lastDay = today;
}
function forgetView() {
  el('messages').replaceChildren();
  transcript = [];
  lastDay = '';
  el('jump').hidden = true;
}
function refresh(data) {
  ready = true;
  const changed = me !== data.me || peer !== (data.peer || '');
  if (changed) {
    me = data.me;
    peer = data.peer || '';
    dialog.close();
    draft.value = el('theirs').value = '';
    error('sendError');
    error('pairError');
    forgetView();
  }
  online = Boolean(peer && data.online);
  el('startup').hidden = true;
  el('setup').hidden = Boolean(peer);
  el('chat').hidden = !peer;
  el('options').hidden = !peer;
  say(el('mine'), me);
  say(el('myCode'), me);
  say(el('peerCode'), peer);
  say(connection, peer ? (online ? '在线' : '未连接') + ' · ' +
    peer.slice(0, 4) + '…' + peer.slice(-4) : '双人私聊');
  connection.classList.toggle('online', online);
  if (peer) {
    const items = data.messages;
    el('empty').hidden = items.length > 0;
    if (!items.length) {
      say(el('emptyTitle'), online ? '已连接' : '等待对方上线');
      say(el('emptyHint'), online ? '发出第一条消息吧。' : '请让对方也填入你的设备码，并保持两端服务运行。');
      el('showCode').hidden = online;
    }
    if (changed) resizeDraft();
    draw(items);
  }
  controls();
}
function disconnected() {
  lastVersion = '';
  forgetView();
  ready = online = false;
  connection.classList.remove('online');
  say(connection, '本机服务未连接 · 正在重试');
  say(el('startupText'), '请先启动本机插件服务。');
  el('retry').hidden = false;
  controls();
}
// A response started before a write must not restore a cleared conversation.
async function poll() {
  clearTimeout(pollTimer);
  if (covered || busy) return;
  const ticket = ++revision;
  try {
    const data = await request('state');
    if (ticket === revision && data) {
      refresh(data);
      lastVersion = data.revision || '';
    }
  } catch {
    if (ticket === revision) disconnected();
  } finally {
    if (ticket === revision) {
      pollTimer = setTimeout(poll, document.hidden ? 15000 : 2000);
    }
  }
}
async function write(op, body, done, errorBox) {
  if (busy || covered || !ready) return;
  busy = true;
  revision++;
  clearTimeout(pollTimer);
  error(errorBox);
  controls();
  try {
    await request(op, body);
    done();
  } catch (e) {
    const msg = e.name === 'Error' ? e.message :
      (op === 'send' ? '未确认送达，请核对记录后再发送。' : '未能确认结果，请稍后重试。');
    error(errorBox, msg);
  } finally {
    busy = false;
    controls();
    poll();
  }
}

el('theirs').oninput = () => { error('pairError'); controls(); };
el('pairForm').onsubmit = e => {
  e.preventDefault();
  const value = el('theirs').value.trim();
  if (value) write('pair', { peer: value }, () => { el('theirs').value = ''; }, 'pairError');
};
draft.oninput = () => {
  resizeDraft();
  error('sendError', Array.from(draft.value.trim()).length > maxChars ? '每条消息最多 2,000 字。' : '');
  controls();
};
draft.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!el('send').disabled && !e.repeat) el('sendForm').requestSubmit();
  }
};
el('sendForm').onsubmit = e => {
  e.preventDefault();
  if (!peer || el('send').disabled) return;
  const value = draft.value;
  draft.focus();
  write('send', { text: value.trim(), peer }, () => {
    if (draft.value === value) { draft.value = ''; resizeDraft(); }
  }, 'sendError');
};
historyPane.onscroll = () => { if (nearBottom()) el('jump').hidden = true; };
el('jump').onclick = bottom;
el('retry').onclick = poll;
document.querySelectorAll('[data-copy]').forEach(button => {
  button.onclick = async () => {
    const node = el(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(node.textContent);
      if (dialog.open) say(button, '已复制');
      else toast('设备码已复制');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (dialog.open) say(button, '请手动复制');
      else toast('已选中，请手动复制');
    }
  };
});
function confirmAction(op) {
  pending = op;
  error('actionError');
  el('details').hidden = Boolean(op);
  el('confirm').hidden = !op;
  say(el('settingsTitle'), op === 'unpair' ? '解除配对？' : op ? '清空聊天记录？' : '聊天设置');
  if (op) {
    say(el('confirmText'), op === 'unpair'
      ? '会清空本机记录。再次联系需要重新配对。'
      : '本机所有插件中的这段记录都会清空，对方的记录保留。');
    say(el('proceed'), op === 'unpair' ? '解除配对' : '确认清空');
    el('cancel').focus();
  }
}
el('options').onclick = el('showCode').onclick = () => {
  confirmAction();
  dialog.showModal();
};
el('dismiss').onclick = () => dialog.close();
el('clear').onclick = () => confirmAction('clear');
el('unpair').onclick = () => confirmAction('unpair');
el('cancel').onclick = () => confirmAction();
el('proceed').onclick = () => {
  const op = pending;
  write(op, op === 'unpair' ? { peer } : {}, () => {
    dialog.close();
    lastVersion = '';
    forgetView();
    draft.value = '';
    resizeDraft();
    toast(op === 'unpair' ? '已解除配对' : '本机记录已清空');
  }, 'actionError');
};
function cover() {
  dialog.close();
  window.getSelection()?.removeAllRanges();
  covered = true;
  lastVersion = '';
  revision++;
  clearTimeout(pollTimer);
  el('app').hidden = true;
  el('toast').hidden = true;
  el('covered').hidden = false;
  forgetView();
  el('restore').focus();
}
el('cover').onclick = cover;
el('restore').onclick = () => {
  covered = false;
  el('covered').hidden = true;
  el('app').hidden = false;
  if (peer) resizeDraft();
  poll();
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !covered && !e.isComposing) cover();
});
window.addEventListener('pagehide', cover);
document.addEventListener('visibilitychange', poll);
poll();
