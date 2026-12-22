'use strict';

const el = id => document.getElementById(id);
const dialog = el('settings');
const contacts = el('contacts');
const historyPane = el('history');
const draft = el('draft');
const connection = el('connection');
const maxChars = 2000;
let me = '', peer = '', online = false, ready = false, busy = false;
let mailboxUrl = '', checking = false, pendingInvite = '';
let covered = false, revision = 0, pollTimer, toastTimer, pending;
let lastVersion = '';
let transcript = [], lastDay = '';
let directory = { me: null, friends: [], incoming: [], outgoing: [] };
let editing = false, removal = null, contactTicket = '', listVersion = '';
let contactMessage = '', contactIssue = '';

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
  el('proceed').disabled = busy || !ready || (checking && pending?.startsWith('cloud/')) ||
    (pending === 'cloud/leave' && directory.busy);
  el('cancel').disabled = busy;
  el('options').disabled = busy;
  el('friends').disabled = el('getStarted').disabled = !ready || busy;
  el('leave').disabled = !ready || busy || checking || directory.busy;
  el('invite').disabled = el('checkMail').disabled = !ready || busy || checking;
  if (contacts.open) contactControls();
  draft.placeholder = online ? '写消息…' : usesMailbox() ? '写离线留言…' : '写消息，连接后自动发送…';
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
function usesMailbox() {
  return Boolean(mailboxUrl && (!directory.me || directory.friends.some(person => person.peer === peer)));
}
function updateMailbox(cloud) {
  const url = cloud?.url || '';
  const changed = url !== mailboxUrl;
  if (changed && pending?.startsWith('cloud/')) confirmAction();
  mailboxUrl = url;
  checking = Boolean(cloud?.busy);
  el('joinPane').hidden = Boolean(url);
  el('joinedPane').hidden = !url;
  el('checkMail').hidden = !peer || !usesMailbox();
  say(el('mailboxHost'), url.replace(/^https:\/\//, ''));
  say(el('mailboxMode'), url ? '已加入' : '未启用');
  const status = checking ? '正在连接信箱…' : cloud?.status || '';
  say(el('mailboxStatus'), status);
  el('mailboxStatus').hidden = !status || status === el('mailboxError').textContent;
  if (changed) showMailbox();
}
function refresh(data) {
  ready = true;
  const next = data.directory || { me: null, friends: [], incoming: [], outgoing: [] };
  const changed = me !== data.me || peer !== (data.peer || '') || directory.active !== next.active;
  if (me && (me !== data.me || (!busy && mailboxUrl !== (data.cloud?.url || '')))) closeContacts();
  directory = next;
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
  updateContacts();
  el('startup').hidden = true;
  el('setup').hidden = Boolean(peer);
  el('chat').hidden = !peer;
  el('options').hidden = false;
  el('peerDetails').hidden = el('clear').hidden = !peer;
  el('unpair').hidden = !peer || Boolean(directory.active);
  say(el('mine'), me);
  say(el('myCode'), me);
  say(el('peerCode'), peer);
  const selected = directory.active && directory.friends.find(person => person.peer === peer);
  say(el('title'), selected?.name || 'DeepChat');
  const label = peer ? (online ? '在线' : '未连接') + ' · ' +
    peer.slice(0, 4) + '…' + peer.slice(-4) : '双人私聊';
  say(connection, label + (usesMailbox() ? ' · 已加入信箱' : ''));
  connection.classList.toggle('online', online);
  if (peer) {
    const items = data.messages;
    updateOutbox(data.pendingCount, data.queueError);
    el('empty').hidden = items.length > 0;
    if (!items.length) {
      say(el('emptyTitle'), online ? '已连接' : mailboxUrl ? '对方暂未连接' : '可以先写消息');
      say(el('emptyHint'), online ? '发出第一条消息吧。' : directory.me && usesMailbox()
        ? '可以留一条加密消息，对方打开与你的聊天时即可收取。'
        : directory.me ? '当前是直接配对，消息会在连上后自动发送。互加好友后也可离线留言。'
        : mailboxUrl ? '双方都加入同一信箱后，可以给对方留言。'
        : '请让对方也填入你的设备码。消息会加密保存在本机，两边打开私聊页并连上后自动发送。');
      el('showCode').hidden = online || Boolean(directory.active);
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
    say(el('sending'), online ? '正在发送…' : usesMailbox() ? '正在投递到信箱…' : '正在保存到本机…');
    el('sending').hidden = false;
  }
  controls();
  try {
    await request(op, body);
    // Keep the composer locked until the selected room is confirmed locally.
    // An earlier poll, or a click from a second pane, must not pick the recipient.
    if (op.startsWith('contacts/') || op === 'cloud/leave') {
      lastVersion = '';
      if (covered) return;
      try {
        const state = await request('state');
        if (covered) return;
        refresh(state);
        lastVersion = state.revision || '';
      } catch {
        disconnected();
        return;
      }
    }
    done();
  } catch (e) {
    if (op.startsWith('cloud/')) confirmAction();
    const msg = e.name === 'Error' ? e.message :
      (op === 'send' ? '未确认送达，请核对记录后再发送。' : '未能确认结果，请稍后重试。');
    if (op.startsWith('contacts/')) {
      contactIssue = msg;
      contactMessage = '';
      contacts.scrollTop = 0;
    }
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
      if (covered) return;
      if (contacts.open) contactNotice('好友码已复制');
      else if (dialog.open) say(button, '已复制');
      else toast('设备码已复制');
    } catch {
      if (covered) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (contacts.open) contactNotice('已选中好友码，请手动复制');
      else if (dialog.open) say(button, '请手动复制');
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

// The local service owns the directory and its periodic refresh. Nothing in
// the dialog writes to browser storage or sends a request directly to a host.
function clearTicket() {
  contactTicket = el('ticket').value = '';
  say(el('ticketHost'), '');
  el('ticket').hidden = false;
  el('ticketPreview').hidden = true;
}
function closeContacts() {
  contacts.close();
  clearTicket();
  el('nickname').value = el('codeEntry').value = '';
  for (const id of ['myName', 'friendCode', 'removePeer', 'removeName', 'incoming', 'outgoing', 'connections']) {
    el(id).replaceChildren();
  }
  listVersion = '';
  contactMessage = contactIssue = '';
  editing = false;
  removal = null;
}
function contactNotice(message = '', issue = '') {
  contactMessage = message;
  contactIssue = issue;
  if (!contacts.open) return;
  contacts.scrollTop = 0;
  contactControls();
}
function contactControls() {
  const locked = !ready || busy || directory.busy;
  for (const button of contacts.querySelectorAll('button:not(#hideContacts)')) {
    button.disabled = locked;
  }
  el('saveProfile').disabled = locked || (!mailboxUrl && checking);
  el('nickname').disabled = el('ticket').disabled = el('codeEntry').disabled = busy;
  const issue = !ready ? '本机服务未连接，正在重试…' : contactIssue || directory.error;
  error('contactError', issue);
  const fetching = directory.busy || (mailboxUrl && !directory.me && !directory.synced);
  const status = busy ? '正在处理…' : fetching ? '正在同步好友…' : contactMessage;
  say(el('contactStatus'), status || '');
  el('contactStatus').hidden = !status || Boolean(issue);
}
function validTarget(entry) {
  return directory.friends.some(p => p.id === entry.id && p.peer === entry.peer);
}
function contactWrite(action, body, message, done) {
  if (busy || directory.busy || !contacts.open) return;
  contactNotice();
  write('contacts/' + action, body, () => {
    if (!contacts.open) return;
    done?.();
    if (contacts.open) {
      updateContacts();
      contactNotice(message);
    }
  }, 'contactError');
}
function commitContact(action, person, message) {
  const { peer, id } = person;
  contactWrite(action, { peer, id }, message, () => {
    if (action === 'open') closeContacts();
    if (action === 'remove') removal = null;
  });
}
function drawPeople(listId, people) {
  const fragment = document.createDocumentFragment();
  for (const person of people) {
    const row = document.createElement('li');
    const friend = listId === 'connections';
    const card = document.createElement(friend ? 'button' : 'div');
    card.className = 'person';
    const identity = textNode('span', 'personText', '');
    const name = textNode('bdi', 'personName', person.name);
    const fingerprint = person.peer.slice(0, 5) + '…' + person.peer.slice(-5);
    identity.append(name, textNode('span', 'fingerprint', fingerprint));
    const avatar = textNode('span', 'avatar', Array.from(person.name)[0]);
    avatar.setAttribute('aria-hidden', 'true');
    card.append(avatar, identity);
    card.title = person.name + ' · ' + person.peer;
    row.append(card);
    const button = (action, label, callback) => {
      const control = textNode('button', 'contactAction ' + action, label);
      control.type = 'button';
      control.setAttribute('aria-label', label + ' · ' + person.name + ' · ' + fingerprint);
      control.onclick = callback;
      row.append(control);
    };
    if (friend) {
      card.type = 'button';
      const isCurrent = directory.active === person.peer;
      card.setAttribute('aria-label', '与 ' + person.name + ' 聊天 · ' + fingerprint);
      if (isCurrent) card.append(textNode('span', 'current', '当前'));
      card.onclick = () => isCurrent ? closeContacts() : commitContact('open', person);
      button('remove', '删除', () => {
        removal = person;
        updateContacts();
        contactNotice();
        el('keepFriend').focus();
      });
    } else if (listId === 'incoming') {
      button('decline', '拒绝', () => commitContact('decline', person, '已拒绝申请'));
      button('accept', '同意', () => commitContact('accept', person, '已添加好友，点击昵称开始聊天'));
    } else {
      button('cancel', '撤回', () => commitContact('cancel', person, '已撤回申请'));
    }
    fragment.append(row);
  }
  el(listId).replaceChildren(fragment);
}
function updateContacts() {
  const { me: account, friends, incoming, outgoing, active } = directory;
  say(el('requestCount'), String(incoming.length));
  el('requestCount').hidden = !incoming.length;
  el('friends').setAttribute('aria-label', incoming.length ? `好友，${incoming.length} 条新申请` : '好友');
  say(el('accountTitle'), account ? '我的好友' : mailboxUrl ? '开通好友功能' : '邀请注册');
  say(el('accountHint'), account
    ? (incoming.length ? `${incoming.length} 条申请待处理` : `${friends.length} 位好友 · 点击添加或聊天`)
    : mailboxUrl ? '设置昵称，生成你的好友码' : '注册后用好友码添加联系人');
  if (!contacts.open) return;
  if (removal && !validTarget(removal)) removal = null;
  const profile = !account || editing;
  const waiting = Boolean(mailboxUrl && !account && !directory.synced);
  say(el('contactsTitle'), removal ? '删除好友？' : editing ? '修改昵称' :
    account || waiting ? '好友' : mailboxUrl ? '开通好友功能' : '邀请注册');
  el('sync').hidden = !mailboxUrl || editing || Boolean(removal);
  el('profileForm').hidden = !profile || waiting;
  el('addressBook').hidden = profile || Boolean(removal);
  el('removePane').hidden = !removal;
  el('backToPair').hidden = !active || editing || Boolean(removal);
  if (removal) {
    say(el('removeName'), removal.name);
    say(el('removePeer'), removal.peer);
    return;
  }
  if (profile) {
    say(el('profileHint'), editing ? '好友和收到申请的人会看到新昵称。' : mailboxUrl
      ? '请先收完原有留言。开通后旧留言将无法领取，双方互加好友后可以继续投递。'
      : '一台设备一个账号。请向信箱管理员索取专属邀请，每份邀请只能注册一次，10 分钟内有效。');
    el('newAccount').hidden = Boolean(mailboxUrl);
    el('cancelEdit').hidden = !editing;
    say(el('saveProfile'), editing ? '保存昵称' : mailboxUrl ? '生成好友码' : '注册并加入信箱');
    return;
  }
  say(el('myName'), account.name);
  say(el('friendCode'), account.code);
  const version = JSON.stringify([active, friends, incoming, outgoing]);
  if (version === listVersion) return;
  listVersion = version;
  drawPeople('incoming', incoming);
  drawPeople('connections', friends);
  drawPeople('outgoing', outgoing);
  el('inbound').hidden = !incoming.length;
  el('outbound').hidden = !outgoing.length;
  say(el('friendsTitle'), '我的好友 · ' + friends.length);
  say(el('friendsHint'), friends.length
    ? '点击昵称聊天。仅收发当前对话的消息，切换时会清空未发送的草稿。'
    : '还没有好友。把你的好友码私下发给对方，或输入对方的好友码。');
}
el('friends').onclick = el('getStarted').onclick = () => {
  if (!ready || busy || covered) return;
  contacts.showModal();
  updateContacts();
  contacts.scrollTop = 0;
  contactControls();
  if (!el('profileForm').hidden) el('nickname').focus();
};
el('hideContacts').onclick = contacts.oncancel = closeContacts;
el('sync').onclick = () => contactWrite('refresh', {}, '好友列表已刷新');
el('backToPair').onclick = () => contactWrite('back', {}, '', closeContacts);
el('editName').onclick = () => {
  editing = true;
  el('nickname').value = directory.me.name;
  updateContacts();
  contactNotice();
  el('nickname').focus();
};
el('keepFriend').onclick = el('cancelEdit').onclick = () => {
  removal = null;
  editing = false;
  updateContacts();
  contactNotice();
};
el('doRemove').onclick = () => {
  if (removal && validTarget(removal)) commitContact('remove', removal, '已删除好友');
};
el('ticket').oninput = e => {
  const value = e.target.value.trim();
  clearTicket();
  const host = inviteHost(value);
  if (!host) return contactNotice('', '请一次粘贴完整的管理员邀请。');
  contactTicket = value;
  say(el('ticketHost'), host);
  el('ticket').hidden = true;
  el('ticketPreview').hidden = false;
  contactNotice();
};
el('replaceTicket').onclick = () => { clearTicket(); el('ticket').focus(); };
el('profileForm').onsubmit = e => {
  e.preventDefault();
  if (el('saveProfile').disabled || el('profileForm').hidden) return;
  const name = el('nickname').value.trim();
  if (!name || Array.from(name).length > 20) return contactNotice('', '昵称需要 1 至 20 个字。');
  if (!mailboxUrl && !contactTicket) return contactNotice('', '请先粘贴管理员邀请。');
  const body = mailboxUrl ? { name } : { name, invite: contactTicket };
  clearTicket();
  contactWrite(mailboxUrl ? 'profile' : 'register', body, editing ? '昵称已更新' : '已注册，可以添加好友了', () => {
    editing = false;
    el('nickname').value = '';
  });
};
el('addForm').onsubmit = e => {
  e.preventDefault();
  const code = el('codeEntry').value.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(code)) return contactNotice('', '请核对对方的 16 位好友码。');
  if (code === directory.me?.code) return contactNotice('', '不能添加自己的好友码。');
  contactWrite('request', { code }, '申请已发出，等待对方同意', () => { el('codeEntry').value = ''; });
};

const actions = {
  clear: ['清空聊天记录？', '会清空本机所有插件中的记录并取消本机待发消息。已发出的消息不会撤回。', '确认清空'],
  unpair: ['解除配对？', '会清空本机记录并取消本机待发消息。已发出的消息不会撤回。再次联系需要重新配对。', '解除配对'],
  'cloud/join': ['加入私有信箱？', '请先与邀请人核对上方地址。服务方可见设备码和收发时间，离线消息会在本机加密。', '确认加入'],
  'cloud/leave': ['退出信箱并注销账号？', '注销将删除本机的云端账号、所有好友关系和云好友的本机待发消息。直接配对和它的待发消息会保留。即使信箱无法连接，也会停用本机的信箱功能。再次加入需要新邀请。', '确认注销并退出']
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
  closeContacts();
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
