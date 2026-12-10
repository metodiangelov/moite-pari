'use strict';
// Video help in the bottom-right corner. The list comes from help.json; an empty list shows nothing.
// A video may name a "screen": guest, register, login, app or privacy. A screen with its own
// videos shows only those; every other screen shows the videos that name no screen.
(async () => {
  const youtubeId = url => /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/.exec(url || '')?.[1];
  let videos = [];
  try { videos = (await (await fetch('/api/config')).json()).help.filter(v => youtubeId(v.url)); } catch { return; }
  if (!videos.length) return;
  const screen = () => document.body.dataset.screen || (location.pathname === '/privacy' ? 'privacy' : '');
  let list = [];

  const store = {
    get: () => { try { return localStorage.getItem('help_min') === '1'; } catch { return false; } },
    set: min => { try { localStorage.setItem('help_min', min ? '1' : '0'); } catch { /* the choice just isn't remembered */ } },
  };
  let minimized = store.get(), index = 0, playing = false;
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const button = (cls, text, label, onClick) => {
    const b = make('button', cls, text); b.type = 'button'; b.setAttribute('aria-label', label); b.onclick = onClick; return b;
  };
  const root = make('aside', 'help'); root.setAttribute('aria-label', 'Видео помощ'); document.body.append(root);

  // "screen": "intro" is a card on top of the guest page, until the visitor skips it.
  const intro = videos.find(v => v.screen === 'intro');
  const card = make('section', 'card intro'); card.hidden = true;
  document.getElementById('guestBar').before(card);
  const seen = () => { try { return localStorage.getItem('intro_seen') === '1'; } catch { return false; } };
  let skipped = seen(), watching = false;
  function drawIntro() {
    card.replaceChildren();
    card.hidden = !intro || skipped || screen() !== 'guest';
    if (card.hidden) return;
    const title = intro.title || 'Виж как работи';
    const box = make('div', 'intro-video' + (intro.wide ? ' wide' : ''));
    if (watching) box.append(player(intro, title));
    else {
      const play = button('help-play', '', 'Пусни: ' + title, () => { watching = true; drawIntro(); });
      play.append(picture(intro), playIcon());
      box.append(play);
    }
    const hello = make('h2'); iconText(hello, 'hand', 'Нов си тук?');
    card.append(hello, make('p', 'mut', title), box,
      button('link', watching ? 'Затвори видеото' : 'Пропусни', 'Скрий видеото', () => {
        skipped = true; try { localStorage.setItem('intro_seen', '1'); } catch { /* shown again next time */ } drawIntro(); draw();
      }));
  }

  function player(v, title) {
    const frame = make('iframe');
    frame.src = `https://www.youtube-nocookie.com/embed/${youtubeId(v.url)}?autoplay=1&playsinline=1&rel=0`;
    frame.title = title; frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; frame.allowFullscreen = true;
    // YouTube refuses to play without knowing which site embeds it; the page's own policy sends no referrer.
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    return frame;
  }

  // The picture comes from our own server. Without one the button stays plain.
  const picture = v => {
    const img = make('img', 'thumb'); img.alt = ''; img.src = `/thumb/${youtubeId(v.url)}.jpg`; img.onerror = () => img.remove();
    return img;
  };

  const playIcon = () => { const s = make('span', 'help-icon'); s.append(icon('play')); return s; };

  function draw() {
    root.replaceChildren();
    const own = videos.filter(v => v.screen === screen());
    list = own.length ? own : videos.filter(v => !v.screen);
    // The corner stays out of the way while the card on top is showing.
    root.hidden = !list.length || !card.hidden;
    if (root.hidden) return;
    if (minimized) {
      const fab = button('help-fab pri', '', 'Покажи видео помощта', () => toggle(false));
      fab.append(icon('play'));
      return root.append(fab);
    }
    const v = list[index % list.length], title = v.title || 'Как се ползва';
    const bar = make('div', 'help-bar');
    if (list.length > 1) bar.append(button('', `${(index % list.length) + 1}/${list.length} ›`, 'Следващо видео', () => { index++; playing = false; draw(); }));
    bar.append(button('pri', 'Минимизирай', 'Минимизирай видео помощта', () => toggle(true)));
    const box = make('div', 'help-box' + (v.wide ? ' wide' : ''));
    if (playing) {
      box.append(player(v, title));
    } else {
      // Nothing is loaded from YouTube until the visitor presses play.
      const play = button('help-play', '', 'Пусни: ' + title, () => { playing = true; draw(); });
      play.append(picture(v), playIcon(), make('span', '', title));
      box.append(play);
    }
    root.append(bar, box);
  }
  function toggle(min) { minimized = min; playing = false; store.set(min); draw(); }
  drawIntro(); draw();
  // Another screen starts from its first video, with nothing playing.
  new MutationObserver(() => { index = 0; playing = false; watching = false; drawIntro(); draw(); }).observe(document.body, { attributes: true, attributeFilter: ['data-screen'] });
})();
