// Kick Stream Notifier - Popup Script

const syncFollowsBtn = document.getElementById('syncFollowsBtn');
const checkNowBtn = document.getElementById('checkNowBtn');
const streamerList = document.getElementById('streamerList');
const emptyState = document.getElementById('emptyState');
const errorMsg = document.getElementById('errorMsg');
const liveCount = document.getElementById('liveCount');
const FALLBACK_ICON = 'icons/icon48.png';


// 初期化
document.addEventListener('DOMContentLoaded', async () => {
  await Promise.all([loadStreamers(), loadActivity()]);
});

// フォロー中を同期ボタン
syncFollowsBtn.addEventListener('click', syncFollowedChannels);

// 今すぐ更新ボタン
checkNowBtn.addEventListener('click', () => {
  checkNowBtn.disabled = true;
  chrome.runtime.sendMessage({ type: 'CHECK_NOW' }, () => {
    setTimeout(async () => {
      await loadStreamers();
      checkNowBtn.disabled = false;
    }, 1500);
  });
});

// フォロー中チャンネルを取得して一括登録
function syncFollowedChannels() {
  syncFollowsBtn.disabled = true;
  syncFollowsBtn.querySelector('span').textContent = '取得中...';
  hideError();

  chrome.runtime.sendMessage({ type: 'SYNC_FOLLOWS' }, async (result) => {
    syncFollowsBtn.disabled = false;

    if (!result || result.error) {
      showError(result?.error || '不明なエラーが発生しました');
      syncFollowsBtn.querySelector('span').textContent = '同期';
      return;
    }

    await loadStreamers();
    syncFollowsBtn.querySelector('span').textContent =
      result.added ? `${result.added}件追加` : '変更なし';
    setTimeout(() => {
      syncFollowsBtn.querySelector('span').textContent = '同期';
    }, 2500);
  });
}

// 一覧から外す。非表示リストにも入れて、次回の同期で戻ってこないようにする
async function removeStreamer(username) {
  const { streamers = [], liveStatus = {}, autoJoinStreamers = [], hiddenStreamers = [] } =
    await chrome.storage.local.get(['streamers', 'liveStatus', 'autoJoinStreamers', 'hiddenStreamers']);
  delete liveStatus[username];
  await chrome.storage.local.set({
    streamers: streamers.filter((s) => s !== username),
    liveStatus,
    autoJoinStreamers: autoJoinStreamers.filter((u) => u !== username),
    hiddenStreamers: [...new Set([...hiddenStreamers, username])],
  });
  await loadStreamers();
}

async function loadStreamers() {
  const { streamers = [], liveStatus = {} } = await chrome.storage.local.get([
    'streamers',
    'liveStatus',
  ]);

  streamerList.innerHTML = '';

  if (streamers.length === 0) {
    streamerList.appendChild(emptyState);
    emptyState.classList.remove('hidden');
    liveCount.classList.add('hidden');
    return;
  }

  // ライブ中を上位に表示
  const sorted = [...streamers].sort((a, b) => {
    const aLive = liveStatus[a]?.isLive ? 1 : 0;
    const bLive = liveStatus[b]?.isLive ? 1 : 0;
    return bLive - aLive;
  });

  // ライブ中カウント更新
  const liveNum = sorted.filter((u) => liveStatus[u]?.isLive).length;
  if (liveNum > 0) {
    liveCount.textContent = `${liveNum} LIVE`;
    liveCount.classList.remove('hidden');
  } else {
    liveCount.classList.add('hidden');
  }

  const { autoJoinStreamers = [] } = await chrome.storage.local.get('autoJoinStreamers');

  for (const username of sorted) {
    const status = liveStatus[username];
    const autoJoin = autoJoinStreamers.includes(username);
    const li = createStreamerRow(username, status, autoJoin);
    streamerList.appendChild(li);
  }
}

// 配信タイトルは配信者が自由に付けられるため、innerHTML を使わず textContent で入れる
function createStreamerRow(username, status, autoJoin) {
  const isLive = !!status?.isLive;
  const url = `https://kick.com/${username}`;
  const li = el('li', 'streamer-item');

  const avatarWrap = el('div', `avatar-wrap${isLive ? ' is-live' : ''}`);
  const img = document.createElement('img');
  img.alt = username;
  // 拡張機能のページではインラインの onerror が動かないため addEventListener で設定する
  img.addEventListener('error', () => { img.src = FALLBACK_ICON; }, { once: true });
  img.src = status?.avatar || status?.thumbnail || FALLBACK_ICON;
  avatarWrap.append(img);
  if (isLive) avatarWrap.append(el('span', 'live-dot'));

  const info = el('div', 'item-info');
  const titleText = isLive ? status.title || username : 'オフライン';
  info.append(
    link(`item-title${isLive ? '' : ' offline'}`, url, titleText),
    link('item-username', url, username)
  );
  if (isLive && status.viewers > 0) {
    info.append(el('span', 'item-viewers', `${status.viewers.toLocaleString()}人視聴中`));
  }

  const toggle = el('div', `toggle-sm${autoJoin ? ' active' : ''}`);
  toggle.title = '自動入場';
  toggle.append(el('div', 'toggle-thumb'));
  const removeBtn = el('button', 'btn-remove', '✕');
  removeBtn.title = '削除';
  const actions = el('div', 'item-actions');
  actions.append(toggle, removeBtn);

  li.append(avatarWrap, info, actions);

  removeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    removeStreamer(username);
  });

  toggle.addEventListener('click', async (e) => {
    e.stopPropagation();
    const isActive = toggle.classList.toggle('active');
    const { autoJoinStreamers: current = [] } = await chrome.storage.local.get('autoJoinStreamers');
    const updated = isActive
      ? [...new Set([...current, username])]
      : current.filter((u) => u !== username);
    await chrome.storage.local.set({ autoJoinStreamers: updated });
  });

  return li;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(className, href, text) {
  const a = el('a', className, text);
  a.href = href;
  a.target = '_blank';
  return a;
}

function showError(msg) {
  errorMsg.textContent = msg;
  errorMsg.classList.remove('hidden');
}

function hideError() {
  errorMsg.classList.add('hidden');
}

// 動作の履歴と最終チェック時刻を表示する
async function loadActivity() {
  const { activityLog = [], lastCheckedAt } = await chrome.storage.local.get(['activityLog', 'lastCheckedAt']);
  document.getElementById('lastChecked').textContent = lastCheckedAt
    ? `最終チェック ${formatTime(lastCheckedAt)}`
    : '';
  const list = document.getElementById('activityLog');
  list.replaceChildren(
    ...(activityLog.length
      ? activityLog.map((e) => el('li', 'activity-item', `${formatTime(e.t)}  ${e.text}`))
      : [el('li', 'activity-item', 'まだ記録はありません')])
  );
}

function formatTime(t) {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return today ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

// ポップアップを開いている間も表示を最新に保つ
chrome.storage.onChanged.addListener((changes) => {
  if (changes.activityLog || changes.lastCheckedAt) loadActivity();
});

// コメント欄（折り返し表示）の設定。リスト描画とは独立に初期化する
async function initChatWrapSettings() {
  const enabledEl = document.getElementById('chatWrapEnabled');
  const widthEl = document.getElementById('chatWrapWidth');
  const widthValueEl = document.getElementById('chatWrapWidthValue');
  const theaterEl = document.getElementById('chatCloseInTheater');
  if (!enabledEl || !widthEl || !widthValueEl) return;

  const { chatWrapEnabled = true, chatWrapWidth = 420, chatCloseInTheater = true } =
    await chrome.storage.local.get(['chatWrapEnabled', 'chatWrapWidth', 'chatCloseInTheater']);
  enabledEl.checked = chatWrapEnabled;
  if (theaterEl) {
    theaterEl.checked = chatCloseInTheater;
    theaterEl.addEventListener('change', () => {
      chrome.storage.local.set({ chatCloseInTheater: theaterEl.checked });
    });
  }
  widthEl.value = chatWrapWidth;
  widthValueEl.textContent = chatWrapWidth;

  enabledEl.addEventListener('change', () => {
    chrome.storage.local.set({ chatWrapEnabled: enabledEl.checked });
  });
  widthEl.addEventListener('input', () => {
    widthValueEl.textContent = widthEl.value;
  });
  widthEl.addEventListener('change', () => {
    chrome.storage.local.set({ chatWrapWidth: Number(widthEl.value) });
  });
}
initChatWrapSettings().catch(() => {});

// 表示中の配信ページから、不具合の調査に使う画面の情報を取ってコピーする
document.getElementById('diagnoseBtn').addEventListener('click', async () => {
  const button = document.getElementById('diagnoseBtn');
  const output = document.getElementById('diagnoseResult');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const info = await chrome.tabs.sendMessage(tab.id, { type: 'DIAGNOSE' });
    output.value = JSON.stringify(info);
    output.classList.remove('hidden');
    output.select();
    await navigator.clipboard.writeText(output.value);
    button.textContent = 'コピーしました。チャットに Ctrl+V で貼ってください';
  } catch {
    button.textContent = '取得できません。配信ページを再読み込み（F5）してから押してください';
  }
});
