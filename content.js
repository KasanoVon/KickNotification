// Kick Stream Notifier - Content Script
// kick.com/following/channels のフォロー一覧を読み取り background.js に送る

// 拡張機能の再読み込み後に再注入されても宣言が衝突しないよう、全体を関数で囲む
(() => {
  const FOLLOWING_PATH = '/following/channels';
  // チャンネルのスラグ（例: /toro72, /kohey-nishi）
  const SLUG_RE = /^\/([a-zA-Z0-9_-]{2,50})$/;
  // チャンネルではない kick.com のページ（未ログイン時の案内リンクなど）
  const SYSTEM_PATHS = new Set([
    'browse', 'categories', 'following', 'home', 'search', 'login', 'signup',
    'settings', 'dashboard', 'subscriptions', 'clips', 'videos', 'wallet', 'terms',
    'privacy', 'help', 'about', 'contact', 'community-guidelines', 'dmca',
  ]);

  // background.js からのメッセージを受信
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'GET_FOLLOWED') {
      const read = msg.scroll ? loadAllAndRead() : waitForStableList(8000);
      read.then((usernames) => sendResponse({ usernames }));
      return true; // 非同期レスポンスのため true を返す
    }
    if (msg.type === 'RUN_AUTO_SYNC') {
      // SPA 内の遷移で /following/channels に来たとき background.js から呼ばれる
      tryAutoSync();
    }
  });

  function getFollowedFromDOM() {
    if (window.location.pathname !== FOLLOWING_PATH) return [];

    // フォロー中セクション。見つからなければ見出し配下のグリッドにフォールバック
    let root = document.querySelector('section[data-testid="following"]');
    if (!root) {
      const heading = [...document.querySelectorAll('h2')].find(
        (el) => el.textContent.trim() === 'フォローしているチャンネル'
      );
      root = heading?.closest('section')?.querySelector('.grid');
    }
    if (!root) return [];

    const channels = new Set();
    root.querySelectorAll('a[href]').forEach((a) => {
      const m = (a.getAttribute('href') || '').match(SLUG_RE);
      const slug = m?.[1].toLowerCase();
      if (slug && !SYSTEM_PATHS.has(slug)) channels.add(slug);
    });
    return [...channels];
  }

  // 一覧の件数が落ち着くまで待ってから返す（描画途中の不完全な一覧を送らないため）
  async function waitForStableList(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let prev = [];
    while (Date.now() < deadline) {
      const current = getFollowedFromDOM();
      if (current.length > 0 && current.length === prev.length) return current;
      prev = current;
      await sleep(700);
    }
    return prev;
  }

  // 一覧がスクロールで続きを読み込む場合に備え、件数が増えなくなるまで下までスクロールする
  // （同期用に開いたウィンドウでだけ使う。ユーザーが開いているタブはスクロールしない）
  async function loadAllAndRead() {
    let list = await waitForStableList(8000);
    for (let i = 0; i < 30; i++) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1000);
      const current = getFollowedFromDOM();
      if (current.length <= list.length) {
        // もう一度だけ待って、増えなければ読み込み完了とみなす
        await sleep(1000);
        const again = getFollowedFromDOM();
        if (again.length <= list.length) break;
        list = again;
      } else {
        list = current;
      }
    }
    return list;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ============================================================
  // /following/channels を開いたときの自動同期
  // ============================================================

  let lastAutoSyncTime = 0;

  function tryAutoSync() {
    if (window.location.pathname !== FOLLOWING_PATH) return;
    const now = Date.now();
    if (now - lastAutoSyncTime < 10000) return; // 10秒クールダウン
    lastAutoSyncTime = now;
    waitForStableList(30000).then((usernames) => {
      sendNew(usernames);
      watchForMore();
    });
  }

  // 同期は追加のみなので、まだ送っていないチャンネルだけを送る
  const sent = new Set();

  function sendNew(usernames) {
    const fresh = usernames.filter((u) => !sent.has(u));
    if (fresh.length === 0) return;
    fresh.forEach((u) => sent.add(u));
    // 拡張機能をリロードした後の古いページからは送れない。監視も止める
    if (!chrome.runtime?.id) {
      observer?.disconnect();
      return;
    }
    chrome.runtime.sendMessage({ type: 'AUTO_SYNC_FOLLOWS', usernames: fresh }).catch(() => {});
  }

  // ページを開いている間、スクロールなどで一覧の続きが読み込まれたら、それも追加する
  let observer = null;

  function watchForMore() {
    if (observer) return;
    let timer = null;
    observer = new MutationObserver(() => {
      if (window.location.pathname !== FOLLOWING_PATH) return;
      clearTimeout(timer);
      timer = setTimeout(() => sendNew(getFollowedFromDOM()), 1000);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  tryAutoSync();
})();
