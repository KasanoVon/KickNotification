// Kick Stream Notifier - Service Worker
// Kick APIを定期的にポーリングして配信開始を検知する

// 配信チェックの間隔（Chrome のアラームで指定できる最短の 30 秒）
const CHECK_INTERVAL_MINUTES = 0.5;
const SYNC_INTERVAL_MINUTES = 15;
const FETCH_CONCURRENCY = 4;
// フォロー一覧に無かったチャンネルを削除するまでの猶予。
// 1 回の同期で反映が重なっても、この時間をあけて 2 回欠けたときだけ削除する
const REMOVE_AFTER_MS = 10 * 60 * 1000;
// 一覧から消えたチャンネルを覚えておく期間（戻ってきたときに配信開始を通知するため）
const REMOVED_MEMORY_MS = 30 * 24 * 60 * 60 * 1000;
const KICK_API_BASE = 'https://kick.com/api/v2/channels/';
const FOLLOWING_PATH = '/following/channels';
const FOLLOWING_URL = `https://kick.com${FOLLOWING_PATH}`;

// ============================================================
// 定期実行
// ============================================================

chrome.runtime.onInstalled.addListener(() => {
  setupAlarm();
  // 廃止した Kick ログイン機能のデータ（Client Secret を含む）と旧形式のキーを消す
  chrome.storage.local.remove([
    'kickAccessToken', 'kickRefreshToken', 'kickTokenExpiry',
    'kickClientId', 'kickClientSecret', 'kickUser', 'missingOnce',
  ]);
});

chrome.runtime.onStartup.addListener(() => {
  setupAlarm();
  // Chrome を閉じている間に始まった配信にすぐ気づけるよう、起動時にも確認する
  checkAllStreams();
});

function setupAlarm() {
  chrome.alarms.clearAll(() => {
    chrome.alarms.create('checkStreams', { periodInMinutes: CHECK_INTERVAL_MINUTES });
    chrome.alarms.create('syncFollows', { periodInMinutes: SYNC_INTERVAL_MINUTES });
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'checkStreams') checkAllStreams();
  if (alarm.name === 'syncFollows') syncFollowedChannels();
});

// ============================================================
// 配信状態のチェックと通知
// ============================================================

// 登録された全ストリーマーのライブ状態をチェックする。
// アラーム・同期後・「更新」ボタンから同時に呼ばれても重ならないよう 1 本ずつ実行する
// （重なると両方が配信開始と判定し、通知と自動入場が二重になる）
let checkInFlight = null;
let checkQueued = false;

// 配信チェックと同期の反映は、どちらも配信状態を読んで書き戻すため、同時に動くと
// 片方の書き込みがもう片方に上書きされる。必ず 1 つずつ順番に実行する
let storageLock = Promise.resolve();

function exclusive(fn) {
  const result = storageLock.then(fn);
  storageLock = result.catch(() => {});
  return result;
}

function checkAllStreams() {
  if (checkInFlight) {
    checkQueued = true;
    return checkInFlight;
  }
  checkInFlight = (async () => {
    do {
      checkQueued = false;
      await exclusive(runCheck);
    } while (checkQueued);
  })().finally(() => {
    checkInFlight = null;
  });
  return checkInFlight;
}

async function runCheck() {
  const { streamers = [], liveStatus: previousStatus = {} } =
    await chrome.storage.local.get(['streamers', 'liveStatus']);

  if (streamers.length === 0) return;

  const newStatus = {};
  const wentLive = [];
  const failed = [];

  await forEachLimited(streamers, FETCH_CONCURRENCY, async (username) => {
    const before = previousStatus[username];
    try {
      const channelData = await fetchChannelData(username);
      if (!channelData) {
        if (before) newStatus[username] = before;
        return;
      }

      const live = channelData.livestream;
      newStatus[username] = {
        isLive: !!live,
        // 配信ごとに変わる ID。前回と違えば、新しい配信が始まったと判断できる
        streamId: live ? String(live.id ?? live.slug ?? live.created_at ?? '') : '',
        title: live?.session_title || '',
        category: live?.categories?.[0]?.name || '',
        viewers: live?.viewer_count || 0,
        thumbnail: live?.thumbnail?.url || channelData.user?.profile_pic || '',
        avatar: channelData.user?.profile_pic || '',
      };

      // 前回の状態がない（追加直後）ときは基準として記録するだけで通知しない
      if (before && isNewStream(before, newStatus[username])) {
        wentLive.push(username);
      }
    } catch (err) {
      // 通信の一時的な失敗はよくあるため警告にとどめる（前回の状態を引き継ぐ）
      console.warn(`Failed to check ${username}:`, err.message);
      failed.push(username);
      // 一時的な失敗で前回の状態を失うと、復帰時に同じ配信を再通知してしまう
      if (before) newStatus[username] = before;
    }
  });

  await chrome.storage.local.set({ liveStatus: newStatus, lastCheckedAt: Date.now() });
  if (failed.length > 0) logEvent(`取得に失敗: ${failed.join(', ')}`);

  for (const username of wentLive) {
    sendNotification(username, newStatus[username]);
  }
}

// オフライン→ライブになったか、ライブのまま別の配信に変わった（Chrome を閉じていた間に
// 配信が終わって次の配信が始まった、など）ときに true
function isNewStream(before, now) {
  if (!now.isLive) return false;
  if (!before.isLive) return true;
  return !!before.streamId && !!now.streamId && before.streamId !== now.streamId;
}

// items を最大 limit 件ずつ並行して処理する（一度に全件問い合わせると接続を切られるため）
async function forEachLimited(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function fetchChannelData(username) {
  let response;
  try {
    response = await fetchChannel(username);
  } catch {
    // 接続が切られた場合は少し待って 1 回だけやり直す
    await sleep(1000);
    response = await fetchChannel(username);
  }
  if (response.status === 429) {
    await sleep(3000);
    response = await fetchChannel(username);
  }

  if (!response.ok) {
    if (response.status === 404) {
      console.warn(`Channel not found: ${username}`);
      return null;
    }
    throw new Error(`HTTP ${response.status}`);
  }

  return response.json();
}

function fetchChannel(username) {
  return fetch(`${KICK_API_BASE}${username}`, { headers: { Accept: 'application/json' } });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 動作の履歴（ポップアップの「履歴」に表示）。新しいものから最大 50 件
const LOG_LIMIT = 50;
let logQueue = Promise.resolve();

function logEvent(text) {
  logQueue = logQueue
    .then(async () => {
      const { activityLog = [] } = await chrome.storage.local.get('activityLog');
      await chrome.storage.local.set({
        activityLog: [{ t: Date.now(), text }, ...activityLog].slice(0, LOG_LIMIT),
      });
    })
    .catch(() => {});
  return logQueue;
}

async function sendNotification(username, info) {
  const { autoJoinStreamers = [] } = await chrome.storage.local.get('autoJoinStreamers');
  const autoJoin = autoJoinStreamers.includes(username);
  logEvent(`${username}: 配信開始を検知（自動入場 ${autoJoin ? 'ON' : 'OFF'}）`);

  // 自動入場が有効なら配信ページを開く（すでに開いていれば新しく開かない）
  if (autoJoin) {
    try {
      const opened = await openChannel(username, { focus: false });
      logEvent(`${username}: ${opened ? 'タブを開きました' : 'すでにタブが開いていたため開きませんでした'}`);
    } catch (err) {
      logEvent(`${username}: タブを開けませんでした（${err.message}）`);
    }
  }

  const notifId = `kick-live-${username}-${Date.now()}`;
  const message = info.title
    ? `${info.title}${info.category ? ` [${info.category}]` : ''}`
    : '配信を開始しました';

  try {
    await chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: `${username} が配信開始！${autoJoin ? ' (自動入場)' : ''}`,
      message,
      priority: 2,
    });
  } catch (err) {
    console.warn('Notification creation failed:', err.message);
    logEvent(`${username}: 通知を表示できませんでした（${err.message}）`);
  }
}

chrome.notifications.onClicked.addListener((notifId) => {
  if (notifId.startsWith('kick-live-')) {
    const parts = notifId.split('-');
    const username = parts.slice(2, -1).join('-');
    openChannel(username, { focus: true });
    chrome.notifications.clear(notifId);
  }
});

// チャンネルのページを開く。すでにタブがあれば新しく開かず、focus のときはそのタブに切り替える。
// 新しく開いたときは true を返す
async function openChannel(username, { focus }) {
  const tabs = await chrome.tabs.query({ url: `https://kick.com/${username}*` });
  const existing = tabs.find((t) => {
    try {
      return new URL(t.url).pathname.replace(/\/$/, '').toLowerCase() === `/${username}`;
    } catch {
      return false;
    }
  });
  if (!existing) {
    await chrome.tabs.create({ url: `https://kick.com/${username}`, active: true });
    return true;
  }
  if (focus) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  }
  return false;
}

// SPA 内の遷移で /following/channels に来たときも自動同期する
// （content.js はページとは別の環境で動くため、ページ側の pushState を検知できない）
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  const url = new URL(changeInfo.url);
  if (url.hostname === 'kick.com' && url.pathname === FOLLOWING_PATH) {
    chrome.tabs.sendMessage(tabId, { type: 'RUN_AUTO_SYNC' }).catch(() => {});
  }
});

// メッセージリスナー
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'CHECK_NOW') {
    checkAllStreams().then(() => sendResponse({ success: true }));
    return true;
  }
  if (message.type === 'SYNC_FOLLOWS') {
    syncFollowedChannels().then(sendResponse);
    return true;
  }
  if (message.type === 'AUTO_SYNC_FOLLOWS') {
    const usernames = Array.isArray(message.usernames) ? message.usernames : [];
    // 同期用に開いたウィンドウや同期中の自動同期は、同期の結果と二重に反映されるので無視する
    const fromSyncWindow = syncTabIds.has(sender.tab?.id);
    if (usernames.length > 0 && !fromSyncWindow && !syncInFlight) applyFollowedList(usernames);
    sendResponse({ success: true });
    return true;
  }
});

// ============================================================
// フォロー一覧の同期
// ============================================================

// 同期の取得元:
//   1. すでに開いている /following/channels タブ（何も開かない）
//   2. なければ最小化した別ウィンドウで開いて読み、すぐ閉じる
// ※ 非表示ページ（offscreen）の iframe は kick.com のログイン状態が引き継がれないため使えない
let syncInFlight = null;
const syncTabIds = new Set();

function syncFollowedChannels() {
  if (!syncInFlight) {
    syncInFlight = runSync().finally(() => {
      syncInFlight = null;
    });
  }
  return syncInFlight;
}

async function runSync() {
  try {
    const usernames = await fetchFollowedList();
    if (usernames.length === 0) {
      return {
        error:
          'フォロー中チャンネルを読み取れませんでした。\nkick.com にログインした状態でお試しください。',
      };
    }
    return await applyFollowedList(usernames);
  } catch (err) {
    console.error('syncFollowedChannels error:', err);
    return { error: `エラー: ${err.message}` };
  }
}

async function fetchFollowedList() {
  const [openTab] = await chrome.tabs.query({ url: `${FOLLOWING_URL}*` });
  if (openTab) {
    const fromTab = await readFromTab(openTab.id);
    if (fromTab.length > 0) return fromTab;
  }

  return readViaMinimizedWindow();
}

// フォロー一覧をストレージに反映する（追加だけでなく、フォロー解除したチャンネルも削除する）。
// 読み込み途中などで一時的に欠けた一覧を誤って反映しないよう、削除は
// REMOVE_AFTER_MS 以上あけて 2 回続けて一覧に無かったチャンネルだけに行う
function applyFollowedList(followed) {
  return exclusive(() => applyFollowedListNow(followed));
}

async function applyFollowedListNow(followed) {
  const {
    streamers = [],
    liveStatus = {},
    hiddenStreamers = [],
    missingSince = {},
    removedAt = {},
  } = await chrome.storage.local.get([
    'streamers', 'liveStatus', 'hiddenStreamers', 'missingSince', 'removedAt',
  ]);

  const now = Date.now();
  const followedSet = new Set(followed);
  const hidden = new Set(hiddenStreamers);
  const known = [...new Set([...streamers, ...hiddenStreamers])];
  const missing = known.filter((u) => !followedSet.has(u));

  // 描画途中などで一覧が大きく欠けていた場合は削除の判定自体を見送る
  const incomplete = streamers.length >= 5 && followed.length < streamers.length / 2;
  const gone = new Set(
    incomplete
      ? []
      : missing.filter((u) => missingSince[u] && now - missingSince[u] >= REMOVE_AFTER_MS)
  );

  const next = [
    ...streamers.filter((u) => !gone.has(u)),
    ...followed.filter((u) => !hidden.has(u) && !streamers.includes(u)),
  ];
  const keep = new Set(next);
  const added = next.filter((u) => !streamers.includes(u));
  const removed = streamers.filter((u) => !keep.has(u));

  // 一度消えて戻ってきたチャンネル（一覧の読み取り漏れで消え、配信開始で一覧の上に
  // 戻ってきた場合など）は「オフラインだった」として記録し、ライブなら次のチェックで通知する。
  // 本当に初めて追加したチャンネルは、これまでどおり記録するだけで通知しない
  const nextLiveStatus = Object.fromEntries(
    Object.entries(liveStatus).filter(([u]) => keep.has(u))
  );
  for (const u of added) {
    if (removedAt[u] && !nextLiveStatus[u]) nextLiveStatus[u] = { isLive: false, streamId: '' };
  }
  const nextRemovedAt = Object.fromEntries(
    Object.entries(removedAt).filter(([u, t]) => !keep.has(u) && now - t < REMOVED_MEMORY_MS)
  );
  for (const u of removed) nextRemovedAt[u] = now;

  // 初めて欠けた時刻を記録する（一覧に戻ったチャンネルの記録は消える）
  const nextMissingSince = incomplete
    ? missingSince
    : Object.fromEntries(
        missing.filter((u) => !gone.has(u)).map((u) => [u, missingSince[u] || now])
      );

  // 自動入場の設定はチャンネル名ごとに残しておく（一覧から一時的に消えても失われないように）
  await chrome.storage.local.set({
    streamers: next,
    liveStatus: nextLiveStatus,
    removedAt: nextRemovedAt,
    // フォロー解除が確定したチャンネルは非表示リストからも外す（再フォロー時に表示されるように）
    hiddenStreamers: hiddenStreamers.filter((u) => !gone.has(u)),
    missingSince: nextMissingSince,
  });

  if (added.length) logEvent(`同期: 追加 ${added.join(', ')}`);
  if (removed.length) logEvent(`同期: 削除 ${removed.join(', ')}`);

  checkAllStreams();
  return { success: true, added: added.length, removed: removed.length };
}

// タブの content.js にフォロー一覧を問い合わせる。未注入なら注入してから再度問い合わせる
async function readFromTab(tabId, { scroll = false } = {}) {
  let usernames = await askContentScript(tabId, scroll);
  if (usernames === null) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (err) {
      console.warn('content.js injection failed:', err.message);
      return [];
    }
    usernames = await askContentScript(tabId, scroll);
  }
  return usernames || [];
}

// content.js が注入されていないときは null を返す
function askContentScript(tabId, scroll) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'GET_FOLLOWED', scroll }, (response) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(response?.usernames || []);
    });
  });
}

// ---- 最小化ウィンドウ経由 ----

async function readViaMinimizedWindow() {
  const win = await chrome.windows.create({
    url: FOLLOWING_URL,
    state: 'minimized',
    focused: false,
  });
  const tabId = win.tabs[0].id;
  syncTabIds.add(tabId);
  try {
    await waitForTabLoad(tabId);
    // 同期用のウィンドウなので、スクロールして一覧の続きも読み込ませる
    return await readFromTab(tabId, { scroll: true });
  } finally {
    chrome.windows.remove(win.id).catch(() => {});
    syncTabIds.delete(tabId);
  }
}

// タブのページ読み込み完了を待機（最大 15 秒）
function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    const listener = (id, changeInfo) => {
      if (id === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, 15000);
  });
}
