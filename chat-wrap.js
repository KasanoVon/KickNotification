// Kick Stream Notifier - Chat Wrap
// 配信ページのコメント欄が画面右端で切れる問題を直し、
// 長いコメントを折り返して全部表示する。
// content.js と同じグローバル空間を共有しないよう全体を関数で囲む。

(() => {
  const DEFAULTS = { chatWrapEnabled: true, chatWrapWidth: 420 };
  let settings = { ...DEFAULTS };
  let rafId = null;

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
      clear();
      return;
    }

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
})();
