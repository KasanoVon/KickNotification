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

  const motionEl = document.createElement('style');
  motionEl.id = 'kn-chat-motion-style';
  motionEl.textContent = `
    html[data-kn-animating] main,
    html[data-kn-animating] main video,
    html[data-kn-animating] main ~ *,
    html[data-kn-animating] [role="separator"] ~ * {
      transition-property: width, min-width, max-width, height, flex-basis, margin, transform, right, left !important;
      transition-duration: 280ms !important;
      transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1) !important;
    }
  `;
  let animationTimer = null;

  function animate() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!motionEl.isConnected) document.documentElement.appendChild(motionEl);
    document.documentElement.setAttribute('data-kn-animating', '1');
    clearTimeout(animationTimer);
    animationTimer = setTimeout(() => {
      document.documentElement.removeAttribute('data-kn-animating');
    }, 1200);
  }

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
    const animating = root.hasAttribute('data-kn-animating');
    if (animating) root.removeAttribute('data-kn-animating');
    if (applied) root.removeAttribute('data-kn-chatwrap');
    const width = chat.getBoundingClientRect().width;
    if (applied) root.setAttribute('data-kn-chatwrap', '1');
    if (animating) {
      chat.getBoundingClientRect(); // 戻した幅を確定させてから再開する
      root.setAttribute('data-kn-animating', '1');
    }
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
      // シアターモードのボタンは <button> とは限らないので、どのクリックでも確かめ直す
      animate();
      if (settings.chatWrapEnabled && e.target.closest?.('button')) {
        setTimeout(schedule, 350);
        setTimeout(schedule, 1000);
      }
      checkTheaterSoon();
    },
    true
  );

  // ============================================================
  // シアターモードに切り替えたら、コメント欄を自動で閉じる
  // ============================================================

  // シアターモードでは、上部のバー（検索欄）が消えるか映像の下に隠れて、映像が画面の上端に来る
  function searchVisible() {
    const inputs = document.querySelectorAll(
      'input[type="search"], input[placeholder*="検索"], input[placeholder*="Search" i]'
    );
    return [...inputs].some((input) => {
      const r = input.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom <= 0) return false;
      // 上に別の画面が重なっていないか
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && (hit === input || input.contains(hit) || hit.contains(input));
    });
  }

  function videoRect() {
    const rects = [...document.querySelectorAll('video')].map((v) => v.getBoundingClientRect());
    return rects.sort((a, b) => b.width * b.height - a.width * a.height)[0] || null;
  }

  function isTheater() {
    const video = videoRect();
    if (!video || video.width < window.innerWidth * 0.4) return false;
    // ページを下にスクロールしただけの状態などを拾わないよう、映像の位置と検索欄の両方を見る
    return video.top < 40 && !searchVisible();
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

  // 実際のページで判定できないときに原因がわかるよう、ポップアップの「履歴」に残す
  let lastVideoWidth = null;

  function report(text) {
    chrome.runtime.sendMessage({ type: 'LOG', text })?.catch?.(() => {});
  }

  // 切り替わったらすぐ閉じられるよう、直後から何回か確かめる
  function checkTheaterSoon() {
    for (const delay of [60, 200, 500, 1200]) setTimeout(checkTheater, delay);
  }

  function checkTheater() {
    if (document.fullscreenElement) return; // 全画面表示は対象外
    const theater = isTheater();
    const video = videoRect();
    if (video && settings.chatCloseInTheater) {
      // 映像の大きさが大きく変わった（表示モードが切り替わった可能性がある）ときに状態を記録
      if (lastVideoWidth !== null && Math.abs(video.width - lastVideoWidth) > 80) {
        report(
          `映像の表示が変化: シアター判定=${theater ? 'はい' : 'いいえ'} ` +
            `上端=${Math.round(video.top)} 幅=${Math.round(video.width)}/${window.innerWidth} ` +
            `検索欄=${searchVisible() ? '見える' : '見えない'}`
        );
      }
      lastVideoWidth = video.width;
    }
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
        report('シアターモードを検知: コメント欄を閉じました');
      } else {
        report('シアターモードを検知: コメント欄を閉じるボタンが見つかりません');
      }
    } else if (!theater && closedByTheater) {
      // 自動で閉じた場合だけ、シアターモードを抜けたら開き直す
      findReopenButton(main)?.click();
      closedByTheater = false;
    }
  }

  // ポップアップの「画面の情報をコピー」用。部品の位置とボタン名を読むだけで何も変更しない
  function diagnose() {
    const box = (e) => {
      const r = e.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].map(Math.round);
    };
    const all = (selector) => [...document.querySelectorAll(selector)];
    return {
      window: [window.innerWidth, window.innerHeight],
      fullscreen: !!document.fullscreenElement,
      theater: isTheater(),
      searchVisible: searchVisible(),
      video: all('video').map(box),
      inputs: all('input').map((i) => [i.type, i.placeholder, box(i)]),
      separators: all('[role="separator"]').map((e) => [e.getAttribute('aria-label'), box(e)]),
      buttons: all('button')
        .filter((b) => b.getClientRects().length)
        .map((b) => [b.getAttribute('aria-label'), b.title, b.textContent.trim().slice(0, 20), box(b)]),
      root: [document.documentElement.className, document.body.className, { ...document.body.dataset }],
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'DIAGNOSE') sendResponse(diagnose());
  });

  setTimeout(checkTheater, 1500);
  document.addEventListener(
    'keyup',
    () => {
      animate();
      checkTheaterSoon();
    },
    true
  );
  window.addEventListener('resize', checkTheaterSoon);
})();
