/* Device access screen. Device identity, form submission, license enforcement and
   navigation after authentication use the player's existing portal controller. */
(() => {
  "use strict";
  function field(row, name, title, type, extra) {
    return '<label class="hp-tv-widget hp-tv-' + row + '">' +
      '<span class="hp-tv-sr">' + title + '</span>' +
      '<input name="' + name + '" type="' + type + '" placeholder="' + title +
      '" required ' + extra + '><span class="hp-tv-caption" aria-hidden="true"></span></label>';
  }

  window.showTVAccess = function (page, device, goBack) {
    const identity = H.identity || {};
    page("Entrar no HIPERAPPS",
      '<div class="hp-tv-access" role="region" tabindex="-1" aria-label="Acesso ao HIPERAPPS">' +
      '<canvas class="hp-tv-backdrop" aria-hidden="true"></canvas><div class="hp-tv-logo" hidden><img alt="HIPERAPPS"></div>' +
      '<div class="hp-tv-scene"><div class="hp-tv-panel" aria-hidden="true"></div>' +
      '<span class="hp-tv-mac-label" aria-hidden="true">MAC:</span><span class="hp-tv-key-label" aria-hidden="true">Chave do dispositivo:</span>' +
      '<output class="hp-tv-mac" aria-label="MAC do dispositivo"></output>' +
      '<output class="hp-tv-key" aria-label="Chave do dispositivo"></output>' +
      '<form data-hp-form="provider-xc">' +
      field("code", "code", "Código do Provedor", "text", 'inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off"') +
      field("user", "username", "Usuário", "text", 'autocomplete="username" autocapitalize="none" spellcheck="false"') +
      field("password", "password", "Senha", "password", 'autocomplete="current-password"') +
      '<button class="hp-tv-eye" data-tv-eye type="button" aria-label="Mostrar senha" aria-pressed="false">' +
      '<span class="hp-tv-eye-masked" aria-hidden="true"></span>' +
      '<svg viewBox="0 0 64 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="4"><path d="M4 24Q31 -7 60 24Q31 54 4 24Z"/><circle cx="32" cy="24" r="9"/></svg></button>' +
      '<button type="submit" class="hp-tv-widget hp-tv-enter"><span class="hp-tv-sr">Entrar</span><span class="hp-tv-busy" aria-hidden="true">Entrando…</span></button>' +
      '</form><a data-tv-activate class="hp-tv-widget hp-tv-activation" href="https://ativar.hiperapps.online" target="_blank" rel="noopener noreferrer">' +
      '<span class="hp-tv-sr">ativar.hiperapps.online</span></a>' +
      '<p class="hp-tv-feedback" role="status" aria-live="polite"></p></div></div>');
    const root = document.querySelector(".hp-tv-access");
    const header = root.closest(".shell").querySelector(".subhead");
    if (header) header.hidden = true;
    function showIdentity(selector, value) {
      const box = root.querySelector(selector);
      const text = document.createElement("span");
      text.textContent = value || "Indisponível";
      box.appendChild(text);
      // Older player registrations can have a 16-character key. Keep it complete.
      const room = box.clientWidth - 8;
      if (text.offsetWidth > room) {
        const size = parseFloat(getComputedStyle(box).fontSize);
        box.style.fontSize = (size * room / text.offsetWidth) + "px";
      }
    }
    showIdentity(".hp-tv-mac", device.mac || identity.mac);
    showIdentity(".hp-tv-key", identity.key);
    const feedback = root.querySelector(".hp-tv-feedback");
    if (device.active === false)
      feedback.textContent = device.plan === "trial" ? "Seu período de teste terminou." : "Seu período de acesso terminou.";

    const scene = root.querySelector(".hp-tv-scene");
    const canvas = root.querySelector(".hp-tv-backdrop");
    const logoBox = root.querySelector(".hp-tv-logo");
    const logo = logoBox.firstElementChild;
    const art = new Image();
    const left = new Image();
    let plainSkin, brandingVersion = 0, logoUrl = "", backgroundUrl = "";

    // Only stretch decorative edges and the gap between the logo and the form.
    // The central artwork, text and controls share one uniform scale.
    function fit() {
      if (!root.isConnected) return;
      const w = root.clientWidth, h = root.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(w / 1672, h / 941);
      const extraX = Math.max(0,w - 1672 * scale), extraY = Math.max(0,h - 941 * scale);
      const logoShift = Math.round(extraX * .28), panelShift = Math.round(extraX * .72);
      const topShift = Math.round(extraY * .42);
      scene.style.left = panelShift + "px";
      scene.style.top = topShift + "px";
      scene.style.setProperty("--hp-tv-scale", scale);
      Object.assign(logoBox.style, {
        left: (logoShift + 65 * scale) + "px", top: (topShift + 190 * scale) + "px",
        width: (700 * scale) + "px", height: (514 * scale) + "px"
      });
      if (!art.naturalWidth || backgroundUrl) return;
      if (logoUrl && left.naturalWidth && !plainSkin) {
        plainSkin = document.createElement("canvas");
        plainSkin.width = 1672; plainSkin.height = 941;
        const base = plainSkin.getContext("2d");
        base.drawImage(art,0,0);
        base.drawImage(left,0,0);
      }
      const skin = logoUrl && plainSkin ? plainSkin : art;
      const density = Math.min(window.devicePixelRatio || 1,2);
      const physicalW = Math.round(w*density), physicalH = Math.round(h*density);
      if (canvas.width!==physicalW) canvas.width=physicalW;
      if (canvas.height!==physicalH) canvas.height=physicalH;
      const ctx = canvas.getContext("2d");
      const srcX = [0,55,756,784,1626,1672], srcY = [0,34,869,941];
      const dstX = [0,55*scale+logoShift,756*scale+logoShift,784*scale+panelShift,1626*scale+panelShift,w];
      const dstY = [0,34*scale+topShift,869*scale+topShift,h];
      const px = dstX.map(v => Math.round(v*density)), py = dstY.map(v => Math.round(v*density));
      for (let y=0;y<srcY.length-1;y++) for (let x=0;x<srcX.length-1;x++) {
        ctx.drawImage(skin,srcX[x],srcY[y],srcX[x+1]-srcX[x],srcY[y+1]-srcY[y],
          px[x],py[y],px[x+1]-px[x],py[y+1]-py[y]);
      }
      root.classList.add("hp-tv-canvas-ready");
      logoBox.hidden = !logoUrl || !plainSkin;
    }
    art.onload=fit; left.onload=fit;
    art.src="/tv-login-art.png?v=HIPER-PLAYER-R03";
    const defaultLogo="/tv-brand-default.png?v=HIPER-PLAYER-R031";
    let requestedLogo, requestedBackground;
    function loadImage(url) {
      return new Promise(resolve => {
        if (!url) { resolve(""); return; }
        const image = new Image();
        image.referrerPolicy = "no-referrer";
        image.onload = () => resolve(url); image.onerror = () => resolve("");
        image.src = url;
      });
    }
    function updateBranding() {
      const b = H.tvBranding || {};
      if (requestedLogo===b.logo && requestedBackground===b.background) return;
      requestedLogo=b.logo; requestedBackground=b.background;
      const version = ++brandingVersion;
      if (b.logo && !left.src) left.src="/tv-brand-left.png?v=HIPER-PLAYER-R031";
      Promise.all([loadImage(b.logo),loadImage(b.background)]).then(urls => {
        if (!root.isConnected || version!==brandingVersion) return;
        logoUrl=urls[0]; backgroundUrl=urls[1];
        root.classList.toggle("hp-tv-background-custom",!!backgroundUrl);
        if (backgroundUrl) root.style.setProperty("--hp-tv-background","url("+JSON.stringify(backgroundUrl)+")");
        else root.style.removeProperty("--hp-tv-background");
        if (logoUrl || backgroundUrl) {
          logo.referrerPolicy="no-referrer";
          logo.src=logoUrl || defaultLogo;
        } else logo.removeAttribute("src");
        logoBox.hidden=!(backgroundUrl || (logoUrl && plainSkin));
        fit();
      });
    }
    fit(); updateBranding();
    window.addEventListener("resize", fit);
    window.addEventListener("hiper-branding", updateBranding);
    const observer = new MutationObserver(() => {
      if (!root.isConnected) {
        observer.disconnect();
        window.removeEventListener("resize", fit);
        window.removeEventListener("hiper-branding", updateBranding);
      }
    });
    observer.observe(document.getElementById("content"), {childList:true, subtree:true});

    const form = root.querySelector("form");
    const fields = [form.elements.code, form.elements.username, form.elements.password];
    const eye = root.querySelector("[data-tv-eye]");
    const submit = form.querySelector("[type=submit]");
    const footer = root.querySelector("[data-tv-activate]");
    const vertical = [...fields, submit, footer];
    let editing = false;
    function focusAt(element) {
      editing = false;
      if (element && !element.disabled) element.focus();
    }
    eye.onclick = () => {
      const show = fields[2].type === "password";
      fields[2].type = show ? "text" : "password";
      eye.setAttribute("aria-pressed", String(show));
      eye.setAttribute("aria-label", show ? "Ocultar senha" : "Mostrar senha");
    };
    form.addEventListener("input", () => { editing = true; feedback.textContent = ""; });
    form.addEventListener("pointerdown", event => { editing = fields.includes(event.target); });
    form.addEventListener("submit", () => { feedback.textContent = "Verificando credenciais…"; });
    form.addEventListener("invalid", event => {
      feedback.textContent = event.target.validationMessage;
    }, true);

    const remoteCodes = {13:"Enter",27:"Escape",37:"ArrowLeft",38:"ArrowUp",
      39:"ArrowRight",40:"ArrowDown",461:"BrowserBack",10009:"BrowserBack",8:"Backspace"};
    root.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      const key = remoteCodes[event.keyCode] || event.key;
      const active = document.activeElement;
      const inField = fields.includes(active);
      const back = ["Escape","BrowserBack","GoBack"].includes(key) ||
        (key === "Backspace" && !(inField && editing));
      function consume() { event.preventDefault(); event.stopPropagation(); }
      if (back) {
        consume();
        if (inField && editing) {
          editing = false;
          // Blurring dismisses the native IME. Keep focus in the TV form.
          root.focus();
          return;
        }
        goBack();
        return;
      }
      if (key === "Enter") {
        if (event.repeat) { consume(); return; }
        if (active === root) { consume(); focusAt(fields[0]); return; }
        if (inField) {
          consume();
          if (editing) focusAt(vertical[vertical.indexOf(active) + 1]);
          else { editing = true; active.focus(); active.click(); }
        } else if (active === eye || active === submit || active === footer) {
          consume(); active.click();
        }
        return;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        consume();
        const index = active === eye ? 2 : vertical.indexOf(active);
        if (index < 0) focusAt(fields[0]);
        else focusAt(vertical[Math.max(0, Math.min(vertical.length-1, index + (key === "ArrowDown" ? 1 : -1)))]);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        if (inField && editing) return; // native caret movement while typing
        consume();
        if (active === fields[2] && key === "ArrowRight") focusAt(eye);
        else if (active === eye && key === "ArrowLeft") focusAt(fields[2]);
        else if (active === root) focusAt(fields[0]);
      }
    });
    root.focus();
  };
})();
