'use strict';

const el = id => document.getElementById(id);
const dialog = el('settings');
const historyPane = el('history');
const draft = el('draft');
const connection = el('connection');
const maxChars = 2000;
let me = '', peer = '', online = false, ready = false, busy = false;
let mailboxUrl = '', checking = false, pendingInvite = '';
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
  if (path === 'state' && !document.hidden && !covered) headers['X-DChat-Visible'] = '1';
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
  el('send').disabled = !ready || !peer || busy || !draft.value.trim() ||
    Array.from(draft.value.trim()).length > maxChars;
  el('proceed').disabled = busy || !ready || (checking && pending?.startsWith('cloud/'));
  el('cancel').disabled = busy;
  el('options').disabled = busy;
  el('invite').disabled = el('checkMail').disabled = el('leave').disabled = !ready || busy || checking;
  draft.placeholder = online ? '写消息…' : mailboxUrl ? '写离线留言…' : '写消息，连接后自动发送…';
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
  const last = items.at(-1);
  const appended = last && !transcript.some(item => item.id === last.id);
  const follow = nearBottom() || !transcript.length || !last || (appended && last.mine);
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
    const state = {
      pending: '本机待发', sending: '发送中', delivered: '已送达', failed: '未确认送达',
      queued: '已投递信箱 · 最多暂存 24 小时'
    }[m.status];
    if (m.status === 'failed') row.classList.add('failed');
    const stamp = clock.format(when) + (m.mine && state ? ' · ' + state : '');
    const meta = textNode('span', 'stamp', stamp);
    if (m.mine && m.status === 'delivered') meta.title = '对方设备已确认接收，不提供已读回执';
    if (m.mine && m.status === 'pending') {
      const body = { peer, id: m.id };
      const cancel = textNode('button', 'cancelSend', '取消发送');
      cancel.type = 'button';
      cancel.title = '停止后续尝试，无法撤回已发出的消息';
      cancel.onclick = () => write('cancel', body, () => toast('已取消本机待发'), 'sendError');
      meta.append(cancel);
    }
    row.append(bubble, meta);
    fragment.append(row);
  }
  if (start) list.append(fragment);
  else list.replaceChildren(fragment);
  if (follow) bottom();
  else if (appended) el('jump').hidden = false;
  transcript = items.map(({ id, status }) => ({ id, status }));
  lastDay = today;
}
function forgetView() {
  el('messages').replaceChildren();
  el('outbox').hidden = true;
  transcript = [];
  lastDay = '';
  el('jump').hidden = true;
}
function updateOutbox(count, problem) {
  const note = el('outbox');
  const summary = count ? `本机待发 ${count} 条` : '';
  const hint = problem || (count && !online ? '两边打开私聊页并连上后自动发送' : '');
  say(note, [summary, hint].filter(Boolean).join(' · '));
  note.hidden = !count && !problem;
  note.classList.toggle('issue', Boolean(problem));
}
function updateMailbox(cloud) {
  const url = cloud?.url || '';
  const changed = url !== mailboxUrl;
  if (changed && pending?.startsWith('cloud/')) confirmAction();
  mailboxUrl = url;
  checking = Boolean(cloud?.busy);
  el('joinPane').hidden = Boolean(url);
  el('joinedPane').hidden = !url;
  el('checkMail').hidden = !peer;
  say(el('mailboxHost'), url.replace(/^https:\/\//, ''));
  say(el('mailboxMode'), url ? '已加入' : '未启用');
  const status = checking ? '正在连接信箱…' : cloud?.status || '';
  say(el('mailboxStatus'), status);
  el('mailboxStatus').hidden = !status || status === el('mailboxError').textContent;
  if (changed) showMailbox();
}
function refresh(data) {
  ready = true;
  const changed = me !== data.me || peer !== (data.peer || '');
  if (changed) {
    me = data.me;
    peer = data.peer || '';
    closeSettings();
    draft.value = el('theirs').value = '';
    error('sendError');
    error('pairError');
    forgetView();
  }
  online = Boolean(peer && data.online);
  updateMailbox(data.cloud);
  el('startup').hidden = true;
  el('setup').hidden = Boolean(peer);
  el('chat').hidden = !peer;
  el('options').hidden = false;
  el('peerDetails').hidden = el('clear').hidden = el('unpair').hidden = !peer;
  say(el('mine'), me);
  say(el('myCode'), me);
  say(el('peerCode'), peer);
  const label = peer ? (online ? '在线' : '未连接') + ' · ' +
    peer.slice(0, 4) + '…' + peer.slice(-4) : '双人私聊';
  say(connection, label + (mailboxUrl ? ' · 已加入信箱' : ''));
  connection.classList.toggle('online', online);
  if (peer) {
    const items = data.messages;
    updateOutbox(data.pendingCount, data.queueError);
    el('empty').hidden = items.length > 0;
    if (!items.length) {
      say(el('emptyTitle'), online ? '已连接' : mailboxUrl ? '对方暂未连接' : '可以先写消息');
      say(el('emptyHint'), online ? '发出第一条消息吧。' : mailboxUrl
        ? '双方都加入同一信箱后，可以给对方留言。'
        : '请让对方也填入你的设备码。消息会加密保存在本机，两边打开私聊页并连上后自动发送。');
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
  const cancelButtons = el('messages').querySelectorAll('.cancelSend');
  for (const button of cancelButtons) button.disabled = true;
  if (op === 'send') {
    say(el('sending'), online ? '正在发送…' : mailboxUrl ? '正在投递到信箱…' : '正在保存到本机…');
    el('sending').hidden = false;
  }
  controls();
  try {
    await request(op, body);
    done();
  } catch (e) {
    if (op.startsWith('cloud/')) confirmAction();
    const msg = e.name === 'Error' ? e.message :
      (op === 'send' ? '未确认送达，请核对记录后再发送。' : '未能确认结果，请稍后重试。');
    error(errorBox, msg);
    if (op.startsWith('cloud/')) showMailbox();
  } finally {
    for (const button of cancelButtons) button.disabled = false;
    el('sending').hidden = true;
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
// Preview only. The local service validates the address independently before contacting it.
function inviteHost(value) {
  const encoded = /^dchat-invite-v1\.([A-Za-z0-9_-]{1,1024})$/.exec(value)?.[1];
  if (!encoded) return '';
  try {
    const invite = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')));
    const { url, token } = invite;
    const origin = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+run\.app$/;
    if (Object.keys(invite).length !== 2 || typeof url !== 'string' || url.length > 260 || !origin.test(url)) return '';
    if (typeof token !== 'string' || !/^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/i.test(token)) return '';
    return new URL(url).host;
  } catch { return ''; }
}
const actions = {
  clear: ['清空聊天记录？', '会清空本机所有插件中的记录并取消本机待发消息。已发出的消息不会撤回。', '确认清空'],
  unpair: ['解除配对？', '会清空本机记录并取消本机待发消息。已发出的消息不会撤回。再次联系需要重新配对。', '解除配对'],
  'cloud/join': ['加入私有信箱？', '请先与邀请人核对上方地址。服务方可见设备码和收发时间，离线消息会在本机加密。', '确认加入'],
  'cloud/leave': ['退出私有信箱？', '会尝试注销这台设备。即使信箱无法连接，也会停用本机的信箱功能。再次加入需要新邀请。', '退出信箱']
};
function confirmAction(op, host = '') {
  const returning = pending?.startsWith('cloud/');
  pending = op;
  pendingInvite = el('invite').value = '';
  error('mailboxError');
  error('actionError');
  el('details').hidden = Boolean(op);
  el('confirm').hidden = !op;
  say(el('settingsTitle'), op ? actions[op][0] : '聊天设置');
  say(el('confirmHost'), host);
  el('confirmHost').hidden = !host;
  if (op) {
    const [, note, label] = actions[op];
    say(el('confirmText'), note + (mailboxUrl && op === 'unpair' ? '本机会保留信箱设置。' : ''));
    say(el('proceed'), label);
    el('proceed').classList.toggle('danger', op !== 'cloud/join');
    el('cancel').focus();
  } else if (returning) showMailbox();
  controls();
}
el('options').onclick = el('showCode').onclick = () => {
  confirmAction();
  el('mailbox').open = false;
  dialog.showModal();
};
function closeSettings() {
  pendingInvite = el('invite').value = '';
  pending = undefined;
  dialog.close();
}
dialog.oncancel = closeSettings;
function showMailbox() {
  if (dialog.open && el('mailbox').open) el('mailbox').scrollIntoView({ block: 'nearest' });
}
el('mailbox').ontoggle = () => {
  if (el('mailbox').open) showMailbox();
  else { el('invite').value = ''; error('mailboxError'); }
};
el('invite').oninput = e => {
  const value = e.target.value.trim();
  e.target.value = '';
  const host = inviteHost(value);
  if (!host) {
    error('mailboxError', '请一次粘贴完整的私有信箱邀请。');
    showMailbox();
    return;
  }
  confirmAction('cloud/join', host);
  pendingInvite = value;
};
el('checkMail').onclick = () => {
  say(el('checkMail'), '正在收取…');
  write('cloud/poll', {}, () => {}, 'mailboxError').finally(() => say(el('checkMail'), '立即收取'));
};
el('leave').onclick = () => confirmAction('cloud/leave', new URL(mailboxUrl).host);
el('dismiss').onclick = closeSettings;
el('clear').onclick = () => confirmAction('clear');
el('unpair').onclick = () => confirmAction('unpair');
el('cancel').onclick = () => confirmAction();
el('proceed').onclick = () => {
  const op = pending;
  if (!op || el('proceed').disabled) return;
  if (op.startsWith('cloud/')) {
    const joining = op === 'cloud/join';
    const body = joining ? { invite: pendingInvite } : {};
    pendingInvite = '';
    say(el('proceed'), joining ? '正在加入…' : '正在退出…');
    write(op, body, () => {
      closeSettings();
      toast(joining ? '已加入私有信箱' : '已退出私有信箱');
    }, 'mailboxError');
    return;
  }
  write(op, { peer }, () => {
    closeSettings();
    lastVersion = '';
    forgetView();
    draft.value = '';
    resizeDraft();
    toast(op === 'unpair' ? '已解除配对' : '本机记录已清空');
  }, 'actionError');
};
function cover() {
  closeSettings();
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
