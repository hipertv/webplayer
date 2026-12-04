(function () {
  'use strict';
  var config = {};
  var requestId = 0;
  var backgroundRequest = 0;
  var backgroundChoice = '';
  var storageKey = 'hiperapps.branding.changed';
  var root = document.documentElement;

  function url(key) {
    var value = config[key + '_url'];
    if (!value) return '';
    try {
      var parsed = new URL(value);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
    } catch (_) { return ''; }
  }

  function isLogin() {
    var partner = document.querySelector('main#hb-business #hb-dashboard');
    if (partner) return partner.hidden;
    return !!document.querySelector('main.login-screen.active');
  }

  function setWallpaper(source) {
    if (backgroundChoice === source) return;
    backgroundChoice = source;
    var revision = ++backgroundRequest;
    root.classList.remove('hp-brand-wallpaper');
    root.style.removeProperty('--hp-portal-background');
    if (!source) return;
    var image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.onload = function () {
      if (revision !== backgroundRequest) return;
      root.style.setProperty('--hp-portal-background', 'url(' + JSON.stringify(source) + ')');
      root.classList.add('hp-brand-wallpaper');
    };
    image.onerror = function () { if (revision === backgroundRequest) backgroundChoice = ''; };
    image.src = source;
  }

  function setLogo(image, source) {
    var business = image.hasAttribute('data-partner-logo');
    if (!business && !image.hasAttribute('data-brand-original')) {
      image.setAttribute('data-brand-original', image.getAttribute('src'));
    }
    var fallback = image.getAttribute('data-brand-original') || '';
    if (image.getAttribute('data-brand-choice') === source) return;
    image.setAttribute('data-brand-choice', source);
    var wordmark = business && image.parentElement.querySelector('[data-partner-wordmark]');
    function showDefault() {
      image.onload = image.onerror = null;
      image.classList.remove('hp-brand-image');
      if (business) {
        image.hidden = true;
        wordmark.hidden = false;
        image.removeAttribute('src');
      } else if (image.getAttribute('src') !== fallback) {
        image.src = fallback;
      }
    }
    if (!source) { showDefault(); return; }
    image.referrerPolicy = 'no-referrer';
    image.onerror = showDefault;
    image.onload = function () {
      image.classList.add('hp-brand-image');
      if (business) { image.hidden = false; wordmark.hidden = true; }
    };
    image.src = source;
  }

  function demoOverlay(frame, name) {
    var overlay = document.createElement('span');
    overlay.className = 'hp-demo-overlay ' + name;
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
    var image = document.createElement('img');
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.onload = function () { overlay.hidden = false; };
    image.onerror = function () { overlay.hidden = true; };
    overlay.appendChild(image);
    frame.appendChild(overlay);
    return image;
  }

  function renderDemos(logo) {
    var screenshots = document.querySelectorAll('.sales-hero-visual img, .sales-screens figure img');
    for (var i = 0; i < screenshots.length; i++) {
      var screenshot = screenshots[i];
      if (screenshot.closest('.hp-demo-overlay')) continue;
      var src = screenshot.getAttribute('data-brand-original') || screenshot.getAttribute('src') || '';
      var type = /(?:^|\/)tela_(dashboard|configuracoes|carregamento)\.webp$/.exec(src);
      if (!type) continue;
      var frame = screenshot.parentElement;
      if (!logo) {
        if (frame.classList.contains('hp-brand-demo')) frame.parentElement.replaceChild(screenshot, frame);
        continue;
      }
      if (!frame.classList.contains('hp-brand-demo')) {
        var holder = document.createElement('div');
        holder.className = 'hp-brand-demo hp-demo-' + type[1];
        frame.insertBefore(holder, screenshot);
        holder.appendChild(screenshot);
        frame = holder;
        demoOverlay(frame, 'hp-demo-main');
        if (type[1] === 'dashboard') demoOverlay(frame, 'hp-demo-signature');
      }
      if (frame.getAttribute('data-logo') !== logo) {
        frame.setAttribute('data-logo', logo);
        var images = frame.querySelectorAll('.hp-demo-overlay img');
        for (var j = 0; j < images.length; j++) {
          images[j].parentElement.hidden = true;
          images[j].src = logo;
        }
      }
    }
  }

  function render() {
    var logo = url('logo');
    var portrait = window.matchMedia('(orientation: portrait)').matches;
    var wallpaper = isLogin() ? url('activation_background') :
      url('background') || (portrait ? url('background_vertical') : '');
    setWallpaper(wallpaper);
    var marks = document.querySelectorAll('img[src$="assets/logo.png"],img[src*="assets/tela_carregamento"],img[data-brand-original],img[data-partner-logo]');
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      if (mark.closest('.hp-demo-overlay')) continue;
      var original = mark.getAttribute('data-brand-original') || mark.getAttribute('src') || '';
      var preview = original.indexOf('tela_carregamento') !== -1;
      var activation = !!mark.closest('.login-screen');
      var specific = activation ? url('activation_logo') : '';
      setLogo(mark, preview ? (logo ? '' : url('loading_logo')) : (logo || specific));
    }
    renderDemos(logo);
  }

  function refresh() {
    var revision = ++requestId;
    return fetch('/api/branding', {credentials:'omit', cache:'no-store'}).then(function (response) {
      if (!response.ok) throw Error();
      return response.json();
    }).then(function (brand) {
      if (revision === requestId) { config = brand; render(); }
    }).catch(function () {});
  }

  function changed() {
    try { localStorage.setItem(storageKey, String(Date.now())); } catch (_) {}
    return refresh();
  }

  window.HiperBranding = {render:render, changed:changed};
  var partner = document.querySelector('main#hb-business #hb-dashboard');
  if (partner) new MutationObserver(render).observe(partner, {attributes:true, attributeFilter:['hidden']});
  window.addEventListener('orientationchange', render);
  window.addEventListener('resize', render);
  window.addEventListener('focus', refresh);
  window.addEventListener('pageshow', function (event) { if (event.persisted) refresh(); });
  window.addEventListener('storage', function (event) { if (event.key === storageKey) refresh(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  window.setInterval(function () { if (!document.hidden) refresh(); }, 60000);
  refresh();
})();
