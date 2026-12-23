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
let waitForChange = false, stateRequest;
let transcript = [], lastDay = '';
let directory = { me: null, friends: [], incoming: [], outgoing: [] };
let contactPage = '', target = null, listVersion = '', deviceVersion = '';
let viaTicket = false, contactTicket = '', loginLink = '';
let selectedService = '', legacyEmail = false, recipient = '', usedTicket = false;
let customService = false, firstScreen = true;
let homeVersion = '', pairingExpanded = false;
let captchaId = '', captchaRevision = 0, loadingCaptcha = false, captchaTimer;
let resendAt = 0, resendTimer;
let contactMessage = '', contactIssue = '';

const groupDialog = el('groupDialog');
let group = '', showingChat = false, bookTab = 'rooms';
let conversations = [], roomsVersion = '', previousUnread, reading = '', readTimer;
function currentGroup() {
  return group && directory.groups?.find(item => item.id === group);
}
function memberName(sender, room = currentGroup()) {
  const person = room?.members.find(m => devicesOf(m).includes(sender));
  if (!person) return '已退出群的成员';
  const same = room.members.filter(m => m.name === person.name);
  return same.length > 1 ? person.name + ' · ' + sender.slice(-5) : person.name;
}
function isCurrent(row) {
  if (row.group) return row.group === group;
  return peer && row.peer === peer && (row.link || '') === (directory.active ? chatFriend()?.id : '');
}
function badge(node, number) {
  node.hidden = !number;
  say(node, number > 99 ? '99+' : String(number));
  node.setAttribute('aria-label', number + ' 条未读');
}
function viewing() {
  return showingChat && ready && !covered && !document.hidden && document.hasFocus() &&
    !dialog.open && !contacts.open && !groupDialog.open && historyPane.clientHeight > 0 && nearBottom();
}
// Delaying until paint keeps transient selections and background panels unread.
// The service checks both the current room and the last received message ID.
function scheduleRead() {
  clearTimeout(readTimer);
  const row = conversations.find(isCurrent);
  if (!row?.unread || !row.lastId || !viewing()) return;
  readTimer = setTimeout(async () => {
    if (busy || reading || !viewing() || !isCurrent(row) || !transcript.some(m => m.id === row.lastId)) return;
    const target = row.group ? { group: row.group } : { peer: row.peer, link: row.link || undefined };
    reading = row.lastId;
    try {
      await request('contacts/read', { ...target, lastId: row.lastId });
      lastVersion = '';
    } catch {
      // Keep the normal polling cadence on a stale read or failed disk write.
      lastVersion = '';
      return;
    } finally {
      reading = '';
    }
    if (!busy && !covered) poll();
  }, 350);
}
function updateBadges() {
  const total = conversations.reduce((sum, row) => sum + row.unread, 0);
  const other = conversations.reduce((sum, row) => sum + (isCurrent(row) && viewing() ? 0 : row.unread), 0);
  badge(el('totalBadge'), total);
  badge(el('backBadge'), other);
  document.title = total ? '(' + total + ') DeepChat' : 'DeepChat';
  if (previousUnread !== undefined && total > previousUnread && other) toast('收到新消息');
  previousUnread = total;
  scheduleRead();
}
function openRoom(row) {
  if (!ready || busy || directory.busy || covered) return;
  if (row.group) {
    write('contacts/group_open', { group: row.group }, () => showChat(row), 'homeError');
  } else if (row.link) {
    write('contacts/open', { peer: row.peer, id: row.link }, () => showChat(row), 'homeError');
  } else if (isCurrent(row)) {
    showChat(row);
  } else {
    write('contacts/back', {}, () => showChat(row), 'homeError');
  }
}
function showChat(row) {
  if (covered || !isCurrent(row)) return;
  showingChat = true;
  bookTab = 'rooms';
  lastVersion = '';
  poll();
}
function showList(tab = 'rooms') {
  if (busy || covered) return;
  if (!Array.isArray(directory.groups)) return;
  showingChat = false;
  bookTab = tab;
  forgetView();
  lastVersion = '';
  poll();
}
function roomTime(ms) {
  if (!ms) return '';
  const day = new Date(ms), today = new Date();
  if (day.toDateString() === today.toDateString()) return clock.format(day);
  today.setDate(today.getDate() - 1);
  if (day.toDateString() === today.toDateString()) return '昨天';
  return (day.getMonth() + 1) + '月' + day.getDate() + '日';
}
function drawRooms(available) {
  const groups = directory.groups || [];
  const rows = available ? [...conversations] : [];
  if (available) {
    for (const item of groups) {
      if (!rows.some(r => r.group === item.id)) rows.push({ group: item.id, unread: 0 });
    }
    if (peer && !directory.active && !rows.some(isCurrent)) rows.push({ peer, unread: 0 });
  }
  const list = available && bookTab === 'rooms';
  el('tabs').hidden = !available;
  el('rooms').hidden = !list;
  el('noRooms').hidden = !list || rows.length > 0;
  el('bookTools').hidden = el('homeList').hidden = list;
  el('toRooms').setAttribute('aria-pressed', String(list));
  el('toFriends').setAttribute('aria-pressed', String(!list));
  el('newGroup').hidden = !Array.isArray(directory.groups);
  el('quickAdd').hidden = !list;
  el('getStarted').hidden = list;
  el('togglePair').hidden ||= list;
  el('pairForm').hidden ||= list;
  if (list) el('homeEmpty').hidden = el('homeShare').hidden = true;
  say(el('startChat'), directory.friends.length ? '从好友发起聊天' : '添加第一位好友');
  const signature = JSON.stringify([rows, groups, directory.friends, new Date().toDateString()]);
  if (signature === roomsVersion) return;
  roomsVersion = signature;
  const fragment = document.createDocumentFragment();
  for (const item of rows.sort((a, b) => (b.at || 0) - (a.at || 0))) {
    const room = item.group && groups.find(r => r.id === item.group);
    const friend = item.link && directory.friends.find(p => p.id === item.link && devicesOf(p).includes(item.peer));
    if (item.group && !room || item.link && !friend) continue;
    const name = room?.name || friend?.name || '设备配对';
    const suffix = room ? room.members.length + ' 人' : !friend ? item.peer.slice(-5) :
      devicesOf(friend).length === 1 ? '' : '设备 ' + (devicesOf(friend).indexOf(item.peer) + 1);
    const button = textNode('button', 'room', '');
    button.type = 'button';
    button.onclick = () => openRoom(item);
    const initials = Array.from(name);
    const avatar = textNode('span', 'avatar', initials.length === 2 && /^[\u3400-\u9fff]{2}$/.test(name) ? name : initials[0]);
    if (room) {
      avatar.classList.add('groupAvatar');
      avatar.replaceChildren(el('newGroup').querySelector('svg').cloneNode(true));
    }
    avatar.setAttribute('aria-hidden', 'true');
    const detail = textNode('span', 'roomDetail', '');
    const title = textNode('span', 'roomName', '');
    title.append(textNode('bdi', '', name), textNode('small', '', suffix));
    const from = room && item.sender ? memberName(item.sender, room) + ' · ' : '';
    const preview = item.text ? from + item.text : room ? '群聊已创建' : '开始聊天';
    detail.append(title, textNode('bdi', 'preview', preview));
    const meta = textNode('span', 'roomMeta', '');
    const count = textNode('span', 'badge', '');
    badge(count, item.unread);
    meta.append(textNode('time', '', roomTime(item.at)), count);
    button.append(avatar, detail, meta);
    const li = document.createElement('li');
    li.append(button);
    fragment.append(li);
  }
  el('rooms').replaceChildren(fragment);
}
el('toList').onclick = el('toRooms').onclick = () => showList();
el('toFriends').onclick = () => showList('friends');
el('quickAdd').onclick = () => el('homeAdd').click();
el('startChat').onclick = () => directory.friends.length ? showList('friends') : el('homeAdd').click();
function groupControls() {
  const choices = [...el('choices').querySelectorAll('input')];
  const count = choices.filter(n => n.checked).length;
  const length = Array.from(el('groupName').value.trim()).length;
  for (const choice of choices) choice.disabled = busy || (count >= 7 && !choice.checked);
  el('groupName').disabled = busy;
  el('cancelGroup').disabled = busy;
  el('createGroup').disabled = !ready || busy || directory.busy || count < 2 || count > 7 || !length || length > 24;
  say(el('memberHint'), length > 24 ? '群名称最多 24 个字' : choices.length < 2 ? '至少需要两位有登录设备的好友' :
    '选择 2 至 7 位好友 · 已选 ' + count);
}
el('newGroup').onclick = () => {
  if (!ready || busy || covered || !directory.me) return;
  el('groupName').value = '';
  error('groupError');
  el('choices').replaceChildren();
  for (const friend of directory.friends.filter(f => devicesOf(f).length)) {
    const label = textNode('label', 'choice', '');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = friend.peer;
    box.dataset.link = friend.id;
    label.append(box, textNode('bdi', '', friend.name), textNode('small', '', friend.peer.slice(-5)));
    el('choices').append(label);
  }
  groupControls();
  groupDialog.showModal();
  el('groupName').focus();
};
el('groupForm').oninput = groupControls;
el('cancelGroup').onclick = () => groupDialog.close();
groupDialog.onclose = () => {
  el('choices').replaceChildren();
  el('groupName').value = '';
};
el('groupForm').onsubmit = e => {
  e.preventDefault();
  if (el('createGroup').disabled || !groupDialog.open) return;
  const chosen = [...el('choices').querySelectorAll('input:checked')];
  if (chosen.some(n => !directory.friends.some(f => f.peer === n.value && f.id === n.dataset.link))) {
    return error('groupError', '好友列表已更新，请重新选择。');
  }
  const name = el('groupName').value.trim();
  const peers = chosen.map(n => n.value);
  write('contacts/group_create', { name, peers }, () => {
    groupDialog.close();
    if (currentGroup()?.name === name) showChat({ group });
  }, 'groupError');
};
function groupDetails() {
  const room = showingChat && currentGroup();
  el('groupInfo').hidden = !room;
  el('members').replaceChildren();
  if (!room) return;
  say(el('leaveGroup'), room.owner ? '解散群聊' : '退出群聊');
  for (const member of room.members) {
    const li = textNode('li', '', '');
    li.append(textNode('bdi', '', member.name), textNode('small', '', devicesOf(member).includes(me) ? '我' : member.peer.slice(-5)));
    el('members').append(li);
  }
}
el('leaveGroup').onclick = () => confirmAction(currentGroup()?.owner ? 'dissolve' : 'leaveGroup');
for (const modal of [dialog, contacts, groupDialog]) modal.addEventListener('close', scheduleRead);
window.addEventListener('focus', scheduleRead);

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
async function request(path, body, signal) {
  const headers = { 'X-DChat': '1' };
  if (path === 'state' && lastVersion) headers['X-DChat-Revision'] = lastVersion;
  if (path === 'state' && lastVersion && waitForChange) headers['X-DChat-Wait'] = '1';
  if (path === 'state' && !document.hidden && !covered) headers['X-DChat-Visible'] = '1';
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers, mode: 'same-origin', cache: 'no-store', redirect: 'error',
    body: body ? JSON.stringify(body) : undefined,
    signal: signal || AbortSignal.timeout(body ? 30000 : 8000)
  });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || '操作失败，请稍后重试。');
  return data;
}

function controls() {
  el('pair').disabled = !ready || busy || !el('theirs').value.trim();
  el('toList').disabled = busy;
  if (groupDialog.open) groupControls();
  el('send').disabled = !ready || !showingChat || (!peer && !currentGroup()) || busy || !draft.value.trim() ||
    Array.from(draft.value.trim()).length > maxChars;
  el('proceed').disabled = busy || !ready || (checking && pending?.startsWith('cloud/')) ||
    (pending === 'cloud/leave' && directory.busy);
  el('cancel').disabled = busy;
  el('options').disabled = busy;
  el('friends').disabled = el('getStarted').disabled = !ready || busy;
  for (const b of el('homeBook').querySelectorAll('button:not([data-copy])')) {
    b.disabled = !ready || busy || directory.busy;
  }
  el('leave').disabled = !ready || busy || checking || directory.busy;
  el('invite').disabled = !ready || busy || checking || directory.emailPending;
  el('refreshInbox').disabled = el('checkMail').disabled = !ready || busy || checking;
  el('mailboxLogin').disabled = !ready || busy;
  if (contacts.open) contactControls();
  draft.placeholder = group ? '写群消息…' : online ? '写消息…' : usesMailbox() ? '写离线留言…' : '写消息，连接后自动发送…';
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
    if (group && !m.mine) row.append(textNode('bdi', 'sender', memberName(m.sender)));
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
// A legacy contact has one device. An explicitly empty device list means
// that none of the account's devices are available for a conversation.
function devicesOf(person) {
  return person.devices ?? [person.peer];
}
function emailAccount() {
  return Boolean(directory.devices?.includes(me));
}
function chatFriend() {
  return directory.friends.find(person => devicesOf(person).includes(peer));
}
function usesMailbox() {
  return Boolean(mailboxUrl && !directory.revoked && (!directory.me || chatFriend()));
}
function updateMailbox(cloud) {
  const url = cloud?.url || '';
  const changed = url !== mailboxUrl;
  if (changed && pending?.startsWith('cloud/')) confirmAction();
  mailboxUrl = url;
  checking = Boolean(cloud?.busy);
  el('joinPane').hidden = Boolean(url);
  el('joinedPane').hidden = !url;
  el('checkMail').hidden = !Array.isArray(directory.groups) && (!peer || !usesMailbox());
  say(el('mailboxHost'), url.replace(/^https:\/\//, ''));
  say(el('mailboxMode'), url ? '已加入' : '未启用');
  say(el('leave'), emailAccount() || directory.revoked ? '退出本机' : '退出信箱');
  const status = checking ? '正在连接信箱…' : cloud?.status || '';
  say(el('mailboxStatus'), status);
  el('mailboxStatus').hidden = !status || status === el('mailboxError').textContent;
  if (changed) showMailbox();
}
function refresh(data) {
  waitForChange = data.wait === true;
  ready = true;
  const next = data.directory || { me: null, friends: [], incoming: [], outgoing: [] };
  const accountChanged = me !== data.me || directory.me?.code !== next.me?.code || mailboxUrl !== (data.cloud?.url || '');
  const changed = accountChanged || peer !== (data.peer || '') || directory.active !== next.active ||
    group !== (data.activeGroup || '');
  if (accountChanged) {
    groupDialog.close();
    previousUnread = undefined;
    bookTab = 'rooms';
  }
  const unified = Boolean(next.me && !next.revoked && Array.isArray(next.groups));
  conversations = data.conversations || [];
  if (me && (me !== data.me || (!busy && mailboxUrl !== (data.cloud?.url || '')))) closeContacts();
  if (directory.emailSession !== next.emailSession) {
    const remaining = next.emailResendInMs;
    const waitMs = Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= 60000 ? remaining : 60000;
    resendAt = next.emailMethod === 'code' ? Date.now() + waitMs : 0;
    if (contacts.open) {
      const expired = !busy && directory.emailMethod === 'code' && !next.emailPending && next.error;
      const invite = usedTicket;
      clearRegistration();
      if (expired) {
        // Keep the confirmed destination visible, without contacting it again.
        contactPage = 'email';
        viaTicket = invite;
        if (!invite) selectedService = directory.emailUrl;
        contactIssue = next.error;
      } else if (!busy && directory.emailPending) contactIssue = '验证请求已更改或过期，请重新核对。';
    }
    usedTicket = false;
  }
  if (pending === 'cloud/leave' && (emailAccount() !== Boolean(next.devices?.includes(data.me)) ||
      directory.revoked !== next.revoked || directory.synced !== next.synced)) confirmAction();
  directory = next;
  if (changed) {
    me = data.me;
    peer = data.peer || '';
    group = data.activeGroup || '';
    // Another plugin may have switched the shared service. Never redirect an
    // existing draft or acknowledge a room this window did not choose.
    showingChat = !unified && Boolean(peer);
    closeSettings();
    draft.value = el('theirs').value = '';
    error('sendError');
    error('pairError');
    forgetView();
  }
  online = Boolean(peer && data.online);
  updateMailbox(data.cloud);
  drawHome();
  updateContacts();
  el('startup').hidden = true;
  el('setup').hidden = showingChat;
  el('chat').hidden = !showingChat;
  el('toList').hidden = !showingChat || !unified;
  el('friends').hidden = unified && !showingChat;
  el('refreshInbox').hidden = !unified || showingChat;
  el('options').hidden = false;
  el('clear').hidden = !showingChat;
  el('peerDetails').hidden = !peer || !showingChat;
  el('unpair').hidden = !peer || Boolean(directory.active) || !showingChat;
  groupDetails();
  say(el('mine'), me);
  say(el('myCode'), me);
  say(el('peerCode'), peer);
  const selected = directory.active && chatFriend();
  const room = currentGroup();
  say(el('title'), showingChat ? room?.name || selected?.name || '设备配对' : 'DeepChat');
  const label = room ? '群聊 · ' + room.members.length + ' 人' :
    (online ? '在线' : usesMailbox() ? '可留言' : '未连接') + ' · ' + peer.slice(0, 4) + '…' + peer.slice(-4);
  say(connection, showingChat ? label : unified ? directory.me.name : '消息与好友');
  connection.classList.toggle('online', showingChat && online);
  if (showingChat) {
    const items = data.messages;
    updateOutbox(group ? 0 : data.pendingCount, group ? '' : data.queueError);
    el('empty').hidden = items.length > 0;
    if (!items.length && room) {
      say(el('emptyTitle'), '群聊已创建');
      say(el('emptyHint'), '发一条消息，和大家打个招呼。');
      el('showCode').hidden = true;
    } else if (!items.length) {
      say(el('emptyTitle'), online ? '已连接' : mailboxUrl ? '对方暂未连接' : '可以先写消息');
      say(el('emptyHint'), online ? '发出第一条消息吧。' : directory.me && usesMailbox()
        ? '可以先留言，对方上线后即可收取。'
        : directory.me ? '当前是直接配对，消息会在连上后自动发送。互加好友后也可离线留言。'
        : mailboxUrl ? '双方都加入同一信箱后，可以给对方留言。'
        : '请让对方也填入你的设备码。消息会加密保存在本机，两边打开私聊页并连上后自动发送。');
      el('showCode').hidden = online || Boolean(directory.active);
    }
    if (changed || !transcript.length) resizeDraft();
    draw(items);
  }
  controls();
  updateBadges();
  if (firstScreen) {
    firstScreen = false;
    if (!peer && !mailboxUrl && !directory.me && presetService() && !covered && !contacts.open) {
      el('getStarted').click();
    }
  }
}
function disconnected() {
  waitForChange = false;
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
  stateRequest?.abort();
  const controller = stateRequest = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 12000);
  const ticket = ++revision;
  try {
    const data = await request('state', undefined, controller.signal);
    if (ticket === revision && data) {
      refresh(data);
      lastVersion = data.revision || '';
    }
  } catch {
    if (ticket === revision) disconnected();
  } finally {
    clearTimeout(deadline);
    if (controller === stateRequest) stateRequest = undefined;
    if (ticket === revision) {
      // A single local request waits for the next revision. This keeps
      // hidden panels responsive without polling the cloud per window.
      if (waitForChange && lastVersion) queueMicrotask(poll);
      else pollTimer = setTimeout(poll, document.hidden ? 15000 : 2000);
    }
  }
}
async function write(op, body, done, errorBox) {
  if (busy || covered || !ready) return;
  busy = true;
  revision++;
  stateRequest?.abort();
  clearTimeout(pollTimer);
  error(errorBox);
  const cancelButtons = el('messages').querySelectorAll('.cancelSend');
  for (const button of cancelButtons) button.disabled = true;
  if (op === 'send' || op === 'contacts/group_send') {
    say(el('sending'), group ? '正在发送…' : online ? '正在发送…' : usesMailbox() ? '正在投递到信箱…' : '正在保存到本机…');
    el('sending').hidden = false;
  }
  controls();
  try {
    await request(op, body);
    // Keep the composer locked until the selected room is confirmed locally.
    // An earlier poll, or a click from a second pane, must not pick the recipient.
    if (op.startsWith('contacts/') || op === 'cloud/leave' || op === 'pair') {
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
    if (op.startsWith('cloud/') && dialog.open) confirmAction();
    const msg = e.name === 'Error' ? e.message :
      (op === 'send' ? '未确认送达，请核对记录后再发送。' : '未能确认结果，请稍后重试。');
    if (op.startsWith('contacts/') && contacts.open) {
      contactIssue = msg;
      contactMessage = '';
      contacts.scrollTop = 0;
    }
    error(errorBox, msg);
    if (op.startsWith('cloud/') && dialog.open) showMailbox();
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
  if (value) write('pair', { peer: value }, () => { el('theirs').value = ''; showChat({ peer }); }, 'pairError');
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
  if ((!peer && !group) || el('send').disabled) return;
  const value = draft.value;
  draft.focus();
  const target = group ? { group } : { peer };
  write(group ? 'contacts/group_send' : 'send', { text: value.trim(), ...target }, () => {
    if (draft.value === value) { draft.value = ''; resizeDraft(); }
  }, 'sendError');
};
historyPane.onscroll = () => {
  if (nearBottom()) el('jump').hidden = true;
  scheduleRead();
};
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
      else toast(node.id === 'homeCode' ? '好友码已复制' : '设备码已复制');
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
const mailboxPattern = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+run\.app$/;
function inviteHost(value) {
  const encoded = /^dchat-invite-v1\.([A-Za-z0-9_-]{1,1024})$/.exec(value)?.[1];
  if (!encoded) return '';
  try {
    const invite = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')));
    const { url, token } = invite;
    if (Object.keys(invite).length !== 2 || typeof url !== 'string' || url.length > 260 || !mailboxPattern.test(url)) return '';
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
function clearLink() {
  loginLink = el('loginLink').value = '';
  el('loginLink').hidden = false;
  el('linkPreview').hidden = true;
}
function presetService() {
  const url = directory.defaultService;
  return !mailboxUrl && typeof url === 'string' && url.length <= 260 && mailboxPattern.test(url) ? url : '';
}
function emailService() {
  return selectedService || (viaTicket ? '' : mailboxUrl || (customService ? '' : presetService()));
}
function clearCaptcha() {
  ++captchaRevision;
  clearTimeout(captchaTimer);
  loadingCaptcha = false;
  captchaId = el('captchaAnswer').value = '';
  el('captchaImage').hidden = true;
  el('captchaImage').removeAttribute('src');
  el('captchaPrompt').hidden = false;
  say(el('captchaPrompt'), '点击获取图片');
}
async function loadCaptcha() {
  const url = emailService();
  if (!contacts.open || contactView() !== 'email' || legacyEmail || !mailboxPattern.test(url)) return;
  clearCaptcha();
  const ticket = captchaRevision;
  loadingCaptcha = true;
  say(el('captchaPrompt'), '正在加载…');
  contactNotice();
  try {
    // Until the user submits the form, send only the confirmed service origin.
    const { captcha, image } = await request('contacts/email_captcha', { url });
    if (ticket !== captchaRevision) return;
    if (typeof captcha !== 'string' || !/^[a-f0-9]{32}$/.test(captcha) ||
        typeof image !== 'string' || image.length > 96 * 1024 || image.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(image) || !atob(image).startsWith('\x89PNG\r\n\x1a\n')) {
      throw new Error('图形验证码格式有误，请重新获取。');
    }
    const img = el('captchaImage');
    img.src = 'data:image/png;base64,' + image;
    await img.decode();
    if (ticket !== captchaRevision) return;
    img.hidden = false;
    el('captchaPrompt').hidden = true;
    captchaId = captcha;
    loadingCaptcha = false;
    captchaTimer = setTimeout(() => {
      clearCaptcha();
      say(el('captchaPrompt'), '已过期，换一张');
      contactControls();
    }, 120000);
    contactControls();
  } catch (e) {
    if (ticket !== captchaRevision) return;
    clearCaptcha();
    contactNotice('', e.name === 'Error' ? e.message : '图片加载失败，请点击重新获取。');
  }
}
function updateResend(locked) {
  clearTimeout(resendTimer);
  if (directory.emailMethod !== 'code' || !directory.emailPending || !contacts.open) return;
  const seconds = Math.ceil((resendAt - Date.now()) / 1000);
  el('resendCode').disabled = locked || seconds > 0;
  say(el('resendCode'), seconds > 0 ? `${seconds} 秒后重发` : '重新发送');
  if (seconds > 0) resendTimer = setTimeout(() => updateResend(!ready || busy || directory.busy), 1000);
}
function clearRegistration() {
  clearLink();
  clearTicket();
  clearCaptcha();
  clearTimeout(resendTimer);
  viaTicket = legacyEmail = customService = false;
  selectedService = recipient = el('emailCode').value = '';
  say(el('codeRecipient'), '');
  say(el('serviceHost'), '');
  el('otherMethods').open = false;
  el('serviceUrl').value = el('email').value = el('loginName').value = el('nickname').value = '';
  say(el('loginHost'), '');
}
function closeContacts() {
  contacts.close();
  clearRegistration();
  el('codeEntry').value = '';
  for (const id of ['myName', 'friendCode', 'removePeer', 'removeName', 'incoming', 'outgoing', 'connections',
    'deviceList', 'deviceOwner', 'revokePeer', 'contactError', 'contactStatus']) {
    el(id).replaceChildren();
  }
  listVersion = deviceVersion = '';
  contactMessage = contactIssue = '';
  contactPage = '';
  target = null;
}
function showContactPage(page = '', subject = null) {
  clearRegistration();
  contactPage = page;
  target = subject;
  updateContacts();
  contactNotice();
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
  const email = !el('emailAddress').hidden && !el('profileForm').hidden;
  el('saveProfile').disabled = locked || (checking && (!mailboxUrl || contactView() === 'email')) ||
    (email && !legacyEmail && !captchaId);
  el('captchaButton').disabled = el('refreshCaptcha').disabled = locked || loadingCaptcha;
  el('refreshCaptcha').hidden = !captchaId;
  el('captchaAnswer').disabled = busy || !captchaId;
  el('emailCode').disabled = busy || directory.emailMethod !== 'code';
  updateResend(locked);
  el('finishLogin').disabled = locked || checking || !directory.emailSession || !directory.emailUrl;
  el('serviceUrl').disabled = busy || el('emailFields').hidden || viaTicket;
  el('email').disabled = busy || !email;
  for (const id of ['nickname', 'ticket', 'codeEntry', 'loginName', 'loginLink']) el(id).disabled = busy;
  // A read-only challenge refresh does not clear the last failed write in the directory.
  const issue = !ready ? '本机服务未连接，正在重试…' : contactIssue ||
    (email && (loadingCaptcha || captchaId || legacyEmail) ? '' : directory.error);
  error('contactError', issue);
  const fetching = directory.busy || contactView() === 'waiting';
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
    if (action === 'open') { closeContacts(); showChat({ peer, link: id }); }
    if (action === 'remove') showContactPage();
  });
}
function openDevice(person, device) {
  const current = directory.friends.find(p => p.id === person.id);
  if (!current || !devicesOf(current).includes(device)) return contactNotice('', '设备列表已更改，请刷新。');
  if (directory.active === device) { closeContacts(); showChat({ peer: device, link: person.id }); }
  else commitContact('open', { peer: device, id: person.id });
}
function drawHome() {
  const { me: account, friends, incoming, outgoing } = directory;
  const signedIn = Boolean(account && !directory.revoked);
  const waiting = Boolean(!account && mailboxUrl && !directory.synced && !directory.revoked);
  if (!signedIn) pairingExpanded = false;
  el('homeBook').hidden = !signedIn && !waiting;
  el('togglePair').hidden = !signedIn;
  el('togglePair').setAttribute('aria-expanded', String(pairingExpanded));
  say(el('togglePair'), pairingExpanded ? '收起设备配对' : '使用设备码直接配对');
  el('pairForm').hidden = waiting || (signedIn && !pairingExpanded);
  el('setup').classList.toggle('hasAccount', signedIn || waiting);
  el('homeAdd').hidden = el('homeShare').hidden = !signedIn;
  el('homeEmpty').hidden = !signedIn || friends.length > 0 || Boolean(directory.error);
  say(el('homeCode'), signedIn ? account.code : '');
  say(el('homeTitle'), signedIn ? '我的好友 · ' + friends.length : '我的好友');
  const problem = el('mailboxStatus').textContent;
  const notice = /已暂停收信|请先阅读|请重新登录|已跳过/.test(problem) ? problem : '';
  const status = directory.error || notice || (waiting || directory.busy ? '正在同步好友…' : '');
  say(el('homeStatus'), status);
  el('homeStatus').hidden = !status;
  el('homeRequests').hidden = !signedIn || !incoming.length && !outgoing.length;
  say(el('homeRequests'), [incoming.length && '收到申请 · ' + incoming.length,
    outgoing.length && '已发申请 · ' + outgoing.length].filter(Boolean).join('　'));
  const version = signedIn ? JSON.stringify([account.code, friends]) : '';
  if (version !== homeVersion) {
    homeVersion = version;
    error('homeError');
    drawPeople('homeList', signedIn ? friends : []);
  }
  drawRooms(signedIn && Array.isArray(directory.groups));
}
function togglePair() {
  if (peer && !directory.active && !group) return showChat({ peer });
  pairingExpanded = !pairingExpanded;
  drawHome();
  if (pairingExpanded) el('theirs').focus();
}
el('togglePair').onclick = () => {
  if (directory.active || group) write('contacts/back', {}, togglePair, 'homeError');
  else togglePair();
};
el('homeRefresh').onclick = () => write('contacts/refresh', {}, () => {
  if (!directory.error) toast('好友列表已刷新');
}, 'homeError');
el('homeAdd').onclick = el('homeRequests').onclick = event => {
  el('friends').click();
  if (!contacts.open || contactView() !== 'book') return;
  if (event.currentTarget === el('homeAdd')) el('codeEntry').focus();
  else el(directory.incoming.length ? 'inbound' : 'outbound').scrollIntoView({ block: 'nearest' });
};
function drawPeople(listId, people) {
  const home = listId === 'homeList';
  const fragment = document.createDocumentFragment();
  for (const person of people) {
    const row = document.createElement('li');
    const friend = home || listId === 'connections';
    const devices = devicesOf(person);
    const card = document.createElement(friend && devices.length ? 'button' : 'div');
    card.className = 'person';
    const identity = textNode('span', 'personText', '');
    const name = textNode('bdi', 'personName', person.name);
    const key = devices.length === 1 ? devices[0] : person.peer;
    const fingerprint = key.slice(0, 5) + '…' + key.slice(-5);
    const description = !devices.length ? '暂无登录设备' : friend && devices.length > 1
      ? `${devices.length} 台设备 · 选择设备` : fingerprint;
    identity.append(name, textNode('span', 'fingerprint', description));
    const avatar = textNode('span', 'avatar', Array.from(person.name)[0]);
    avatar.setAttribute('aria-hidden', 'true');
    card.append(avatar, identity);
    card.title = person.name + ' · ' + key;
    row.append(card);
    const button = (action, label, callback) => {
      const control = textNode('button', 'contactAction ' + action, label);
      control.type = 'button';
      control.setAttribute('aria-label', label + ' · ' + person.name + ' · ' + fingerprint);
      control.onclick = callback;
      row.append(control);
    };
    if (friend) {
      if (devices.length) {
        card.type = 'button';
        card.setAttribute('aria-label', '与 ' + person.name + ' 聊天 · ' + description);
        if (devices.includes(directory.active)) card.append(textNode('span', 'current', '当前'));
        card.onclick = () => {
          if (home) {
            if (!ready || directory.busy || busy || covered) return;
            const current = directory.friends.find(p => p.id === person.id);
            if (!current || !devicesOf(current).includes(devices[0])) return;
            if (devices.length === 1) {
              openRoom({ peer: devices[0], link: person.id });
              return;
            }
            el('friends').click();
            if (!contacts.open) return;
          }
          if (devices.length === 1) openDevice(person, devices[0]);
          else showContactPage('select', person);
        };
      }
      if (!home) button('remove', '删除', () => {
        showContactPage('remove', person);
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
function drawDevices(person) {
  const devices = person ? devicesOf(person) : directory.devices;
  const version = JSON.stringify([person?.id, devices, directory.active]);
  say(el('deviceOwner'), person ? person.name : directory.me.name);
  say(el('deviceHint'), person
    ? '核对设备码后，选择接收消息的设备。消息按设备单独加密，切换时会清空草稿。'
    : '在其他设备上用同一信箱和邮箱登录，即可同步昵称和好友。聊天记录仅留在各台设备上。');
  if (version === deviceVersion) return;
  deviceVersion = version;
  const fragment = document.createDocumentFragment();
  devices.forEach((device, index) => {
    const row = document.createElement('li');
    const identity = document.createElement('div');
    identity.className = 'personText';
    identity.append(textNode('strong', '', device === me ? '本机' : '设备 ' + (index + 1)),
      textNode('span', 'fingerprint', device));
    row.append(identity);
    if (person || device !== me) {
      const label = person ? (device === directory.active ? '当前' : '聊天') : '退出';
      const button = textNode('button', 'contactAction ' + (person ? 'accept' : 'remove'), label);
      button.type = 'button';
      button.setAttribute('aria-label', label + ' · ' + device);
      button.onclick = () => {
        if (person) openDevice(person, device);
        else {
          showContactPage('revoke', device);
          el('keepDevice').focus();
        }
      };
      row.append(button);
    }
    fragment.append(row);
  });
  el('deviceList').replaceChildren(fragment);
}
function contactView() {
  if (directory.emailPending) return 'login';
  if ((contactPage === 'email' || directory.revoked) && !emailAccount()) return 'email';
  if (mailboxUrl && !directory.me && !directory.synced) return 'waiting';
  if (!directory.me) return mailboxUrl ? 'profile' : contactPage === 'invite' ? 'invite' : 'email';
  if (contactPage === 'rename') return 'rename';
  if (contactPage === 'remove' && target && validTarget(target)) return 'remove';
  if (contactPage === 'select' && target) {
    target = directory.friends.find(p => p.id === target.id);
    if (target && devicesOf(target).length) return 'select';
  }
  if (emailAccount()) {
    if (contactPage === 'devices') return 'devices';
    if (contactPage === 'revoke' && target !== me && directory.devices.includes(target)) return 'revoke';
  }
  contactPage = '';
  target = null;
  return 'book';
}
function drawProfile(view) {
  const email = view === 'email';
  const service = emailService();
  const setup = email && !service;
  const preset = presetService();
  const standard = Boolean(preset && service === preset && !viaTicket && !legacyEmail);
  el('serviceInfo').hidden = standard;
  el('customService').hidden = !email || !standard;
  el('defaultLogin').hidden = !email || !preset || standard;
  el('emailFields').hidden = !setup;
  el('emailAddress').hidden = !email || setup;
  el('humanCheck').hidden = legacyEmail;
  el('otherMethods').hidden = !email;
  el('nicknamePane').hidden = email;
  el('newAccount').hidden = !(view === 'invite' || (setup && viaTicket));
  el('chooseInvite').hidden = !email || Boolean(mailboxUrl);
  el('bindEmail').hidden = view !== 'profile';
  el('cancelEdit').hidden = !(view === 'rename' || view === 'invite' || (email && mailboxUrl && !directory.revoked));
  say(el('cancelEdit'), view === 'invite' ? '改用邮箱登录' : '返回');
  el('profilePrivacy').hidden = email;
  if (email) {
    el('serviceUrl').hidden = viaTicket;
    el('serviceLabel').hidden = viaTicket;
    say(el('useTicket'), viaTicket ? (mailboxUrl ? '不用邀请' : '手动填写') : '使用邀请');
    say(el('serviceHost'), standard ? '' : service.replace(/^https:\/\//, ''));
    say(el('changeService'), !mailboxUrl ? '更换' : viaTicket ? '更换邀请' : '使用邀请');
    say(el('switchMethod'), legacyEmail ? '使用邮箱验证码' : '使用邮件链接（旧版服务）');
    say(el('saveProfile'), setup ? '下一步' : legacyEmail ? '发送登录链接' : '获取邮箱验证码');
    say(el('profileHint'), setup ? '请向可信的管理员索取服务地址或邀请。'
      : directory.me ? '验证后可在其他设备上用这个邮箱登录。'
      : '未注册的邮箱将自动创建账号。');
    return;
  }
  say(el('saveProfile'), view === 'rename' ? '保存昵称' :
    mailboxUrl ? '生成好友码' : '注册并加入信箱');
  say(el('profileHint'), view === 'rename' ? '好友和收到申请的人会看到新昵称。'
    : mailboxUrl ? '请先收完原有留言。开通后旧留言将无法领取，双方互加好友后可以继续投递。'
    : '向信箱管理员索取邀请，每份邀请只能注册一次，10 分钟内有效。注册后可再绑定邮箱。');
}
function updateContacts() {
  const { me: account, friends, incoming, outgoing, active, emailPending } = directory;
  const code = directory.emailMethod === 'code';
  say(el('requestCount'), String(incoming.length));
  el('requestCount').hidden = !incoming.length;
  el('friends').setAttribute('aria-label', incoming.length ? `好友，${incoming.length} 条新申请` : '好友');
  say(el('accountTitle'), emailPending ? '继续邮箱验证' : directory.revoked ? '重新登录' :
    account ? account.name : mailboxUrl && !directory.synced ? '正在同步账号' : mailboxUrl ? '开通好友功能' : '邮箱登录 / 注册');
  say(el('accountHint'), emailPending ? (code ? '输入 6 位邮箱验证码' : '粘贴邮件中的一次性登录链接') : directory.revoked ? '本机已退出信箱' : account
    ? '管理好友、昵称与登录设备'
    : mailboxUrl ? '设置昵称，生成你的好友码' : '添加好友，在多台设备间同步联系人');
  if (!contacts.open) return;
  const view = contactView();
  const titles = {
    book: '好友', waiting: '好友', email: !emailService() ? '连接好友服务' :
      legacyEmail ? '邮件链接登录（旧版）' : account ? '绑定邮箱' : '邮箱登录 / 注册',
    login: '验证邮箱', invite: '邀请注册', profile: '开通好友功能', rename: '修改昵称',
    remove: '删除好友？', select: '选择聊天设备', devices: '已登录的设备', revoke: '让这台设备退出？'
  };
  say(el('contactsTitle'), titles[view]);
  el('sync').hidden = !['book', 'waiting', 'devices', 'select'].includes(view);
  el('retryLogin').hidden = view !== 'waiting';
  el('profileForm').hidden = !['email', 'invite', 'profile', 'rename'].includes(view);
  el('loginForm').hidden = view !== 'login';
  el('addressBook').hidden = view !== 'book';
  el('removePane').hidden = view !== 'remove';
  el('devicesPane').hidden = view !== 'devices' && view !== 'select';
  el('revokePane').hidden = view !== 'revoke';
  el('backToPair').hidden = (!active && !group) || view !== 'book';
  if (view === 'waiting') return;
  if (view === 'login') {
    const standard = code && directory.emailUrl && directory.emailUrl === presetService();
    el('loginService').hidden = Boolean(standard);
    say(el('loginHost'), standard ? '' : directory.emailUrl?.replace(/^https:\/\//, '') || '地址未确认，请取消后重试');
    el('codeLogin').hidden = el('resendCode').hidden = !code;
    el('linkLogin').hidden = code;
    say(el('codeRecipient'), recipient ? '验证码已发送至 ' + recipient.replace(/^(.).*@/, '$1***@') : '请查收登录邮件。');
    say(el('cancelLogin'), code ? '更换邮箱' : '取消登录');
    el('loginNamePane').hidden = Boolean(account);
    say(el('finishLogin'), account ? '确认绑定' : '验证并登录');
    return;
  }
  if (!el('profileForm').hidden) return drawProfile(view);
  if (view === 'select' || view === 'devices') return drawDevices(view === 'select' ? target : null);
  if (view === 'revoke') return say(el('revokePeer'), target);
  if (view === 'remove') {
    say(el('removeName'), target.name);
    say(el('removePeer'), target.peer);
    return;
  }
  say(el('accountDevices'), emailAccount() ? '设备 · ' + directory.devices.length : '绑定邮箱');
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
    ? '点昵称发消息。切换会话将清空未发送的草稿。'
    : '还没有好友。把你的好友码私下发给对方，或输入对方的好友码。');
}
el('friends').onclick = el('getStarted').onclick = el('mailboxLogin').onclick = () => {
  if (!ready || busy || covered) return;
  closeSettings();
  contacts.showModal();
  showContactPage();
  if (contactView() === 'email') beginEmail();
  else if (!el('profileForm').hidden) el('nickname').focus();
  else if (directory.emailPending) el(directory.emailMethod === 'code' ? 'emailCode' : 'loginLink').focus();
};
el('hideContacts').onclick = contacts.oncancel = closeContacts;
el('sync').onclick = () => contactWrite('refresh', {}, '好友列表已刷新');
el('backToPair').onclick = () => contactWrite('back', {}, '', () => {
  closeContacts();
  if (peer) showChat({ peer });
  else bookTab = 'friends';
});
el('editName').onclick = () => {
  showContactPage('rename');
  el('nickname').value = directory.me.name;
  el('nickname').focus();
};
el('keepFriend').onclick = el('cancelEdit').onclick = el('leaveDevices').onclick = () => {
  showContactPage();
  if (contactView() === 'email') beginEmail();
};
el('doRemove').onclick = () => {
  if (contactView() === 'remove') commitContact('remove', target, '已删除好友');
};
el('retryLogin').onclick = el('bindEmail').onclick = el('accountDevices').onclick = () => {
  showContactPage(emailAccount() ? 'devices' : 'email');
  if (!emailAccount()) beginEmail();
};
el('keepDevice').onclick = () => showContactPage('devices');
el('doRevoke').onclick = () => {
  if (contactView() !== 'revoke') return;
  contactWrite('revoke', { peer: target }, '该设备已退出', () => showContactPage('devices'));
};
el('chooseInvite').onclick = () => {
  showContactPage('invite');
  el('ticket').focus();
};
function beginEmail() {
  if (emailService()) {
    el('email').focus();
    if (!legacyEmail) loadCaptcha();
  } else {
    el(viaTicket ? 'ticket' : 'serviceUrl').focus();
  }
}
el('captchaButton').onclick = el('refreshCaptcha').onclick = async () => {
  await loadCaptcha();
  if (captchaId) el('captchaAnswer').focus();
};
el('switchMethod').onclick = () => {
  clearCaptcha();
  legacyEmail = !legacyEmail;
  el('otherMethods').open = false;
  updateContacts();
  contactNotice();
  beginEmail();
};
el('defaultLogin').onclick = () => {
  showContactPage('email');
  beginEmail();
};
el('customService').onclick = el('changeService').onclick = () => {
  clearCaptcha();
  clearTicket();
  customService = true;
  el('otherMethods').open = false;
  selectedService = el('email').value = '';
  viaTicket = Boolean(mailboxUrl);
  updateContacts();
  contactNotice();
  beginEmail();
};
el('useTicket').onclick = () => {
  viaTicket = !viaTicket;
  clearTicket();
  el('serviceUrl').value = '';
  updateContacts();
  contactNotice();
  beginEmail();
};
el('ticket').oninput = e => {
  const value = e.target.value.trim();
  clearTicket();
  const host = inviteHost(value);
  if (!host) return contactNotice('', '请一次粘贴完整的管理员邀请。');
  if (mailboxUrl && 'https://' + host !== mailboxUrl) return contactNotice('', '请使用当前私有信箱的邀请。');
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
  const view = contactView();
  if (view === 'email') {
    if (!emailService()) {
      if (viaTicket && !contactTicket) return contactNotice('', '请先粘贴管理员邀请。');
      const url = viaTicket ? 'https://' + inviteHost(contactTicket) : el('serviceUrl').value.trim().replace(/\/$/, '');
      if (url.length > 260 || !mailboxPattern.test(url)) return contactNotice('', '请填写完整的 https://…run.app 服务地址。');
      selectedService = url;
      el('otherMethods').open = false;
      updateContacts();
      contactNotice();
      beginEmail();
      return;
    }
    const email = el('email').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return contactNotice('', '请填写完整的邮箱地址。');
    const body = { url: emailService(), email };
    if (viaTicket) body.invite = contactTicket;
    if (!legacyEmail) {
      const answer = el('captchaAnswer').value;
      if (!captchaId || !/^\d{4}$/.test(answer)) return contactNotice('', '请输入图中的 4 位数字。');
      Object.assign(body, { captcha: captchaId, answer });
      clearCaptcha();
      say(el('captchaPrompt'), '重新获取图片');
    }
    contactWrite('email_start', body, '', () => {
      showContactPage();
      usedTicket = Boolean(body.invite);
      recipient = email;
      queueMicrotask(() => el(directory.emailMethod === 'code' ? 'emailCode' : 'loginLink').focus());
    });
    return;
  }
  const name = el('nickname').value.trim();
  if (!name || Array.from(name).length > 20) return contactNotice('', '昵称需要 1 至 20 个字。');
  if (!mailboxUrl && !contactTicket) return contactNotice('', '请先粘贴管理员邀请。');
  const body = mailboxUrl ? { name } : { name, invite: contactTicket };
  clearTicket();
  contactWrite(mailboxUrl ? 'profile' : 'register', body,
    view === 'rename' ? '昵称已更新' : '已注册，可以添加好友了', () => showContactPage());
};
el('loginLink').oninput = e => {
  const link = e.target.value.trim();
  clearLink();
  if (!directory.emailPending || !contacts.open) return;
  try {
    const url = new URL(link);
    if (link.length > 4096 || url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/\.(firebaseapp\.com|web\.app)$/.test(url.hostname) ||
        !['/__/auth/action', '/__/auth/links'].includes(url.pathname) || !url.search) throw new Error();
  } catch {
    return contactNotice('', '请从登录邮件中复制完整的链接地址。');
  }
  loginLink = link;
  el('loginLink').hidden = true;
  el('linkPreview').hidden = false;
  contactNotice();
};
el('replaceLink').onclick = () => { clearLink(); el('loginLink').focus(); };
el('emailCode').onpaste = e => {
  const code = e.clipboardData?.getData('text').replace(/[\s-]/g, '');
  if (/^\d{6}$/.test(code)) {
    e.preventDefault();
    el('emailCode').value = code;
  }
};
el('resendCode').onclick = el('cancelLogin').onclick = e => {
  const resend = e.currentTarget === el('resendCode');
  if (resend && Date.now() < resendAt) return;
  const code = directory.emailMethod === 'code';
  const url = directory.emailUrl;
  const email = resend ? recipient : '';
  const invite = usedTicket;
  el('emailCode').value = '';
  clearLink();
  contactWrite('cancel_login', {}, invite && code ? '请使用新邀请重新验证。' : '', () => {
    showContactPage(code ? 'email' : '');
    if (!code || directory.emailPending) return;
    viaTicket = invite;
    selectedService = invite ? '' : url;
    el('email').value = email;
    if (!mailboxUrl && !invite) el('serviceUrl').value = url;
    queueMicrotask(beginEmail);
  });
};
function afterLogin() {
  if (directory.me && !peer) closeContacts();
  else showContactPage();
}
el('loginForm').onsubmit = e => {
  e.preventDefault();
  if (el('finishLogin').disabled || el('loginForm').hidden || !directory.emailPending) return;
  if (directory.emailMethod === 'code') {
    const code = el('emailCode').value;
    if (!/^\d{6}$/.test(code)) return contactNotice('', '请输入邮件中的 6 位数字。');
    el('emailCode').value = '';
    contactWrite('email_login', { session: directory.emailSession, code },
      directory.me ? '已绑定邮箱' : '已登录', afterLogin);
    return;
  }
  const name = directory.me ? '' : el('loginName').value.trim();
  if (Array.from(name).length > 20) return contactNotice('', '昵称最多 20 个字，已有账号请留空。');
  if (!loginLink) return contactNotice('', '请先粘贴邮件中的登录链接。');
  const body = { name, link: loginLink, session: directory.emailSession };
  clearLink();
  contactWrite('email_login', body, directory.me ? '已绑定邮箱' : '已登录', afterLogin);
};
el('addForm').onsubmit = e => {
  e.preventDefault();
  const code = el('codeEntry').value.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(code)) return contactNotice('', '请核对对方的 16 位好友码。');
  if (code === directory.me?.code) return contactNotice('', '不能添加自己的好友码。');
  contactWrite('request', { code }, '申请已发出，等待对方同意', () => { el('codeEntry').value = ''; });
};

const actions = {
  leaveGroup: ['退出群聊？', '本机将清空此群的聊天记录。退出后将收不到新群消息。', '退出群聊'],
  dissolve: ['解散群聊？', '群聊将对所有成员关闭，此操作无法撤销。', '确认解散'],
  clear: ['清空聊天记录？', '会清空本机各插件中此会话的记录并取消此会话的本机待发消息。已发出的消息不会撤回。', '确认清空'],
  unpair: ['解除配对？', '会清空本机记录并取消本机待发消息。已发出的消息不会撤回。再次联系需要重新配对。', '解除配对'],
  'cloud/join': ['加入私有信箱？', '请先与邀请人核对上方地址。服务方可见设备码和收发时间，离线消息会在本机加密。', '确认加入'],
  logout: ['仅退出本机？', '本机将退出私有信箱，清除云好友的本机待发消息。邮箱账号、好友关系和其他设备的登录会保留。直接配对不受影响。', '确认退出本机'],
  unverified: ['退出信箱？', '暂时无法确认账号类型。邮箱账号仅退出本机，未绑定邮箱的账号会注销并删除好友关系。本机云好友待发消息会被清除，直接配对不受影响。', '确认退出'],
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
  const action = op !== 'cloud/leave' ? actions[op] : emailAccount() || directory.revoked
    ? actions.logout : !directory.synced ? actions.unverified : actions[op];
  say(el('settingsTitle'), op ? action[0] : '聊天设置');
  say(el('confirmHost'), host);
  el('confirmHost').hidden = !host;
  if (op) {
    const [, note, label] = action;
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
el('refreshInbox').onclick = () => {
  write('cloud/poll', {}, () => toast('已检查新消息'), 'homeError');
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
  if (op === 'leaveGroup' || op === 'dissolve') {
    write('contacts/group_leave', { group }, () => {
      closeSettings();
      toast(op === 'dissolve' ? '群聊已解散' : '已退出群聊');
    }, 'actionError');
    return;
  }
  write(op, group ? { group } : { peer }, () => {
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
  groupDialog.close();
  covered = true;
  stateRequest?.abort();
  document.title = 'DeepChat';
  el('rooms').replaceChildren();
  roomsVersion = '';
  conversations = [];
  clearTimeout(readTimer);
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
  if (Array.isArray(directory.groups)) showingChat = false;
  if (showingChat) resizeDraft();
  poll();
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !covered && !e.isComposing) cover();
});
window.addEventListener('pagehide', cover);
document.addEventListener('visibilitychange', () => { scheduleRead(); poll(); });
poll();
