'use strict';
// Video help in the bottom-right corner. The list comes from help.json; an empty list shows nothing.
(async () => {
  const youtubeId = url => /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([\w-]{11})/.exec(url || '')?.[1];
  let videos = [];
  try { videos = (await (await fetch('/api/config')).json()).help.filter(v => youtubeId(v.url)); } catch { return; }
  if (!videos.length) return;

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

  function draw() {
    root.replaceChildren();
    if (minimized) return root.append(button('help-fab pri', '▶', 'Покажи видео помощта', () => toggle(false)));
    const v = videos[index % videos.length], title = v.title || 'Как се ползва';
    const bar = make('div', 'help-bar');
    if (videos.length > 1) bar.append(button('', `${(index % videos.length) + 1}/${videos.length} ›`, 'Следващо видео', () => { index++; playing = false; draw(); }));
    bar.append(button('pri', 'Минимизирай', 'Минимизирай видео помощта', () => toggle(true)));
    const box = make('div', 'help-box' + (v.wide ? ' wide' : ''));
    if (playing) {
      const frame = make('iframe');
      frame.src = `https://www.youtube-nocookie.com/embed/${youtubeId(v.url)}?autoplay=1&playsinline=1&rel=0`;
      frame.title = title; frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; frame.allowFullscreen = true;
      // YouTube refuses to play without knowing which site embeds it; the page's own policy sends no referrer.
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      box.append(frame);
    } else {
      // Nothing is loaded from YouTube until the visitor presses play.
      const play = button('help-play', '', 'Пусни: ' + title, () => { playing = true; draw(); });
      play.append(make('span', 'help-icon', '▶'), make('span', '', title));
      box.append(play);
    }
    root.append(bar, box);
  }
  function toggle(min) { minimized = min; playing = false; store.set(min); draw(); }
  draw();
})();
