// Kick Stream Notifier - Chat Wrap
// 配信ページのコメント欄が画面右端で切れる問題を直し、
// 長いコメントを折り返して全部表示する。
// content.js と同じグローバル空間を共有しないよう全体を関数で囲む。

(() => {
  const DEFAULTS = { chatWrapEnabled: true, chatWrapWidth: 420, chatCloseInTheater: true };
  let settings = { ...DEFAULTS };
  let rafId = null;
  // Kick のボタンでコメント欄が閉じられているときの、そのコメント欄の要素
  let collapsedChat = null;
  // これより狭いコメント欄は「閉じている」とみなす
  const COLLAPSED_MAX_WIDTH = 120;

  const styleEl = document.createElement('style');
  styleEl.id = 'kn-chat-wrap-style';
  styleEl.textContent = `
    html[data-kn-chatwrap] [data-kn-chat] {
      flex: 0 0 var(--kn-chat-width) !important;
      width: var(--kn-chat-width) !important;
      min-width: var(--kn-chat-width) !important;
      max-width: var(--kn-chat-width) !important;
      box-sizing: border-box !important;
      overflow-x: hidden !important;
    }
    html[data-kn-chatwrap] [data-kn-chat] * {
      box-sizing: border-box !important;
      white-space: normal !important;
      overflow-wrap: anywhere !important;
      max-width: 100% !important;
    }
    html[data-kn-chatwrap] [data-kn-chat] img,
    html[data-kn-chatwrap] [data-kn-chat] svg {
      max-width: 100% !important;
      height: auto;
    }
    html[data-kn-chatwrap] main {
      flex: 1 1 0 !important;
      min-width: 0 !important;
      max-width: calc(100vw - var(--kn-chat-width)) !important;
      box-sizing: border-box !important;
    }
    html[data-kn-chatwrap] main video {
      max-width: 100% !important;
      height: auto;
    }
    html[data-kn-chatwrap],
    html[data-kn-chatwrap] body {
      overflow-x: hidden !important;
    }
  `;

  function clampWidth(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULTS.chatWrapWidth;
    const max = Math.max(320, window.innerWidth - 480);
    return Math.min(Math.max(Math.round(n), 300), max);
  }

  function findSeparator() {
    return (
      document.querySelector('[role="separator"][aria-label="Resize chatroom"]') ||
      [...document.querySelectorAll('[role="separator"]')].find((el) => {
        const rect = el.getBoundingClientRect();
        return rect.x > window.innerWidth * 0.5 && rect.height > window.innerHeight * 0.5;
      }) ||
      null
    );
  }

  function findChatColumn(separator) {
    let el = separator ? separator.nextElementSibling : null;
    while (el) {
      if (el.querySelector('[contenteditable="true"], textarea, h2')) return el;
      el = el.nextElementSibling;
    }
    const input = document.querySelector('[contenteditable="true"], textarea');
    const main = document.querySelector('main');
    if (!input || !main) return null;
    let node = input;
    while (node && node.parentElement) {
      if ([...node.parentElement.children].includes(main)) return node;
      node = node.parentElement;
    }
    return null;
  }

  // この拡張機能の指定を外したときの、コメント欄本来の幅
  function naturalWidth(chat) {
    const root = document.documentElement;
    const applied = root.hasAttribute('data-kn-chatwrap');
    if (applied) root.removeAttribute('data-kn-chatwrap');
    const width = chat.getBoundingClientRect().width;
    if (applied) root.setAttribute('data-kn-chatwrap', '1');
    return width;
  }

  // コメント欄を閉じると、映像側に「チャット」ボタン（開き直す用）が出る
  function reopenButtonShown(main) {
    return [...main.querySelectorAll('button')].some(
      (b) => /^(チャット|chat)$/i.test(b.textContent.trim()) && b.getClientRects().length > 0
    );
  }

  function clear() {
    document.documentElement.removeAttribute('data-kn-chatwrap');
    document.documentElement.style.removeProperty('--kn-chat-width');
    document.querySelectorAll('[data-kn-chat]').forEach((el) => {
      el.removeAttribute('data-kn-chat');
    });
    styleEl.remove();
  }

  function apply() {
    rafId = null;
    // ポップアウトチャットや狭い画面では何もしない
    if (!settings.chatWrapEnabled || location.pathname.includes('/popout/') || window.innerWidth < 900) {
      clear();
      return;
    }
    const main = document.querySelector('main');
    const chat = findChatColumn(findSeparator());
    if (!main || !chat) {
      // コメント欄のないページへ移ったら、狭めたままにせず元に戻す
      collapsedChat = null;
      clear();
      return;
    }

    // Kick のボタンでコメント欄が閉じられているときは幅を固定しない
    // （固定すると、閉じたはずのコメント欄の場所が空白のまま残り、映像が見切れる）
    if (reopenButtonShown(main) || naturalWidth(chat) < COLLAPSED_MAX_WIDTH) {
      collapsedChat = chat;
      clear();
      return;
    }
    collapsedChat = null;

    if (!styleEl.isConnected) document.documentElement.appendChild(styleEl);
    document.documentElement.dataset.knChatwrap = '1';
    document.documentElement.style.setProperty(
      '--kn-chat-width',
      `${clampWidth(settings.chatWrapWidth)}px`
    );
    if (chat.dataset.knChat !== '1') {
      document.querySelectorAll('[data-kn-chat]').forEach((el) => {
        if (el !== chat) el.removeAttribute('data-kn-chat');
      });
      chat.dataset.knChat = '1';
    }
  }

  function schedule() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(apply);
  }

  chrome.storage.local.get(DEFAULTS, (stored) => {
    settings = { ...DEFAULTS, ...stored };
    schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let touched = false;
    for (const key of Object.keys(DEFAULTS)) {
      if (changes[key]) {
        settings[key] = changes[key].newValue ?? DEFAULTS[key];
        touched = true;
      }
    }
    if (touched) schedule();
  });

  // SPA遷移や再レンダリングでマーカーが外れたときだけ再適用する。
  // 自分のstyle/属性変更でループしないよう childList のみ監視する。
  new MutationObserver(() => {
    if (!settings.chatWrapEnabled) return;
    // 閉じている間はボタン操作（下の click）で開かれるまで待つ
    if (collapsedChat && collapsedChat.isConnected) return;
    const chat = document.querySelector('[data-kn-chat="1"]');
    if (chat && chat.isConnected) return;
    // コメント欄のあるページでだけ再適用を試みる
    if (document.querySelector('[role="separator"][aria-label="Resize chatroom"]')) {
      schedule();
    } else if (document.documentElement.hasAttribute('data-kn-chatwrap')) {
      schedule(); // 別ページへ移った直後の後片付け
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);

  // コメント欄の開閉ボタンが押されたら、開閉の動きが終わるのを待って状態を確かめ直す
  document.addEventListener(
    'click',
    (e) => {
      if (!e.target.closest?.('button')) return;
      if (settings.chatWrapEnabled) {
        setTimeout(schedule, 350);
        setTimeout(schedule, 1000);
      }
      setTimeout(checkTheater, 600);
    },
    true
  );

  // ============================================================
  // シアターモードに切り替えたら、コメント欄を自動で閉じる
  // ============================================================

  // シアターモードでは、検索欄のある上部のバーが消える
  function isTheater() {
    if (!document.querySelector('video')) return false;
    const search = document.querySelector(
      'input[type="search"], input[placeholder*="検索"], input[placeholder*="Search" i]'
    );
    if (!search) return false;
    const rect = search.getBoundingClientRect();
    return search.getClientRects().length === 0 || rect.bottom <= 0 || rect.height === 0;
  }

  // コメント欄の見出しにある「⇥」ボタン（Kick 自身の閉じるボタン）
  function findCollapseButton(chat) {
    const buttons = [...chat.querySelectorAll('button')];
    const labeled = buttons.find((b) =>
      /collapse|close|hide|閉じ|折りたた|非表示/i.test(
        `${b.getAttribute('aria-label') || ''} ${b.title || ''}`
      )
    );
    if (labeled) return labeled;
    const c = chat.getBoundingClientRect();
    return buttons.find((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.top - c.top < 80 && r.left - c.left < c.width / 2;
    });
  }

  // 映像側の「チャット」ボタン（コメント欄を開き直す）
  function findReopenButton(main) {
    return [...main.querySelectorAll('button')].find(
      (b) => /^(チャット|chat)$/i.test(b.textContent.trim()) && b.getClientRects().length > 0
    );
  }

  // ページを開いた時点の状態を基準にし、ボタンやキー操作で切り替わったときだけ動く
  let wasTheater = null;
  let closedByTheater = false;

  function checkTheater() {
    const theater = isTheater();
    if (wasTheater === null || theater === wasTheater) {
      wasTheater = theater;
      return;
    }
    wasTheater = theater;
    if (!settings.chatCloseInTheater || location.pathname.includes('/popout/')) return;

    const main = document.querySelector('main');
    const chat = findChatColumn(findSeparator());
    if (!main || !chat) return;

    if (theater && !findReopenButton(main)) {
      const button = findCollapseButton(chat);
      if (button) {
        button.click();
        closedByTheater = true;
      }
    } else if (!theater && closedByTheater) {
      // 自動で閉じた場合だけ、シアターモードを抜けたら開き直す
      findReopenButton(main)?.click();
      closedByTheater = false;
    }
  }

  setTimeout(checkTheater, 1500);
  document.addEventListener('keyup', () => setTimeout(checkTheater, 600), true);
  window.addEventListener('resize', () => setTimeout(checkTheater, 300));
})();
