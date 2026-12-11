// NIVO SMART start screen (see index.html). A file of its own: the security policy allows no inline scripts.
// Start screen: the opening plays once the logo's pictures are there (at most 1.2 s of waiting) and the screen
// stays until the app says it is ready (window.nvSplashDone), but at least until the opening has played.
// A second start in the same tab skips the opening. Never longer than 12 s, whatever happens.
// In the phone app the phone's own (still) start screen goes away the moment this one starts moving.
(function () {
  var s = document.getElementById('nv-splash');
  var logo = document.getElementById('nv-splash-logo');
  var slogan = document.getElementById('nv-slogan');
  var started = 0, ready = 0, gone = false, quick = false;
  try {
    if (localStorage.getItem('gt-lang') === 'de') {
      slogan.textContent = 'Ihr Unternehmen. Ihre Belege. Ihre Buchhaltung – alles an einem Ort.';
      slogan.setAttribute('dir', 'ltr');
    }
  } catch (e) {}
  try { quick = sessionStorage.getItem('nv-intro') === '1'; sessionStorage.setItem('nv-intro', '1'); } catch (e) {}
  if (quick) logo.className = 'nv-logo nv-loading';
  function hideNative() {
    try { var C = window.Capacitor; if (C && C.Plugins && C.Plugins.SplashScreen) C.Plugins.SplashScreen.hide(); } catch (e) {}
  }
  function out() {
    if (gone) return;
    gone = true;
    hideNative();
    s.classList.add('nv-out');
    setTimeout(function () { if (s.parentNode) s.parentNode.removeChild(s); }, 450);
  }
  function maybeOut() {
    if (!ready || !started || gone) return;
    setTimeout(out, quick ? 0 : Math.max(0, started + 3000 - Date.now()));
  }
  function play() {
    if (started) return;
    started = Date.now();
    s.classList.remove('nv-wait');
    hideNative();
    maybeOut();
  }
  var imgs = Array.prototype.slice.call(s.getElementsByTagName('img'));
  if (window.Promise && imgs[0] && imgs[0].decode) {
    Promise.all(imgs.map(function (i) { return i.decode().catch(function () {}); })).then(play);
  } else {
    play();
  }
  setTimeout(play, 1200);
  window.addEventListener('load', function () { if (started) hideNative(); });
  window.nvSplashDone = function () {
    if (ready) return;
    ready = Date.now();
    maybeOut();
  };
  setTimeout(out, 12000);
})();
