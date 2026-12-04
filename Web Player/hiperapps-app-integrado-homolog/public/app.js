"use strict";
// Chromium 83 em TVs oferece append(), mas ainda não implementa replaceChildren().
if (!Element.prototype.replaceChildren) {
  Object.defineProperty(Element.prototype, "replaceChildren", {
    configurable: true, writable: true,
    value: function (...children) {
      const next = document.createDocumentFragment();
      next.append(...children);
      this.textContent = "";
      this.appendChild(next);
    }
  });
}
const content = document.querySelector("#content"),
  dialog = document.querySelector("#dialog");
const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const shapes = {
  tv: '<path d="m7 2 5 5 5-5"/><rect x="1.8" y="7" width="20.4" height="15" rx="2.5"/><path fill="#fe244b" stroke="#fe244b" stroke-width="1" d="m10 11 6 3.5-6 3.5z"/>',
  films:
    '<path fill="#f4e4e8" fill-rule="evenodd" stroke-width="0" d="M12 1a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2.1a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zm6.6 5a2.5 2.5 0 1 1-4.7 1.5 2.5 2.5 0 0 1 4.7-1.5zm-1.8 9a2.5 2.5 0 1 1-3-4 2.5 2.5 0 0 1 3 4zm-9.6 0a2.5 2.5 0 1 1 3-4 2.5 2.5 0 0 1-3 4zm-1.8-9a2.5 2.5 0 1 1 4.7 1.5 2.5 2.5 0 0 1-4.7-1.5z"/><path d="M22.5 11c0 6-3.4 10.3-9 11" stroke="#ff2548"/>',
  series:
    '<path d="m2 7 18-5 1 4-18 5zM6 6l3-3m4 1 2-2"/><rect x="3" y="11" width="18" height="11" rx="2"/><path fill="#ff2548" stroke="none" d="m10 13 6 3.5-6 3.5z"/>',
  heart:
    '<path d="M20.8 4.9a5.6 5.6 0 0 0-8.8 1 5.6 5.6 0 0 0-8.8 7L12 21l8.8-8.1a5.6 5.6 0 0 0 0-8z"/>',
  playlist: '<path d="M2 5h20M2 11h15M2 17h9m5-3 6 4-6 4z"/>',
  server:
    '<rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h1m-1 11h1"/>',
  history: '<path d="M3.5 9A9 9 0 1 1 4 17M1 7l2 4 4-2m5-4v6l4 2"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 9h18M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01"/>',
  settings:
    '<path d="m9.5 3 .7-1h3.6l.7 2.5 2 .9 2.5-.8 1.8 3.1-1.8 1.8.2 2.6 2 1.8-1.8 3.3-2.5-.5-2.1 1.4-.5 2.7H10l-.7-2.6-2.4-1-2.5.7-1.9-3.2 1.9-1.9v-2.4L2.6 9l1.8-3.3 2.6.6 2.1-1.2z"/><circle cx="12" cy="11.5" r="3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2z"/>',
  crown:
    '<path fill="currentColor" stroke-width="1" d="m2 6 5 4 5-7 5 7 5-4-3 13H5z"/><path d="M6 22h12"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-11v1"/>',
  lock: '<rect x="4" y="10" width="16" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 4v4"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 7l1 14h10l1-14"/>',
  play: '<path d="m5 2 16 10-16 10z"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20"/>',
  exit: '<path d="M10 3H3v18h7m-2-9h14m-5-5 5 5-5 5"/>',
  back: '<path d="m10 5-7 7 7 7m-7-7h18"/>',
};
function icon(name) {
  return (
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    (shapes[name] || shapes.info) +
    "</svg>"
  );
}
const brand =
  '<span class="brand" aria-label="HiperApps">HIPER<b>APPS</b></span>';
let screen = "",
  toastTimer,
  homeVersion = 0,
  deviceRequest = 0;
const H = (window.H = {
  esc: escapeHTML,
  icon,
  identity: null,
  token: null,
  device: null,
  async api(path, data, token = H.token) {
    const response = await fetch(path, {
      method: data === undefined ? "GET" : "POST",
      ...(path === "/api/me" || path.startsWith("/api/catalog/") ? {cache: "no-store"} : {}),
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("Servidor indisponível. Tente novamente.");
    }
    if (!response.ok) {
      const error=new Error(result.error || "Falha ao acessar o servidor.");
      error.status=response.status;throw error;
    }
    return result;
  },
  async refresh() {
    const token = H.token, request = ++deviceRequest;
    if (!token) return H.device;
    const device = await H.api("/api/me", undefined, token);
    if (H.token === token && request === deviceRequest) H.device = device;
    return device;
  },
  acceptSelection(device) {
    ++deviceRequest;
    H.device = device;
  },
  openSelectedPlaylist(id) {
    hpWaitingActivation = false;
    return window.showCatalog("all", {playlist:id, refreshSelected:true});
  },
  async restore(identity) {
    H.identity = {
      mac: identity.mac,
      key: identity.key,
      token: identity.token,
    };
    H.token = identity.token;
    localStorage.setItem("hiper.identity", JSON.stringify(H.identity));
    await H.refresh();
  },
  toast(msg) {
    const el = document.querySelector("#toast");
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.style.display = "none"), 4200);
  },
  page(title, html) {
    document.body.classList.remove("hp103-active");
    screen = "sub";
    document.body.classList.remove("dashboard");
    content.innerHTML =
      '<main class="shell"><header class="subhead">' +
      brand +
      "<h1>" +
      escapeHTML(title) +
      '</h1><button class="subback" id="goHome">' +
      icon("back") +
      ' Voltar</button></header><section id="subcontent">' +
      html +
      "</section></main>";
    document.querySelector("#goHome").onclick = () => H.home();
    scrollTo(0, 0);
  },
  async home() {
    if (!H.token) return initTV();
    try {
      await H.refresh();
      await showReadyScreen();
    } catch (e) {
      H.toast(e.message);
    }
  },
  playerFit: () => localStorage.getItem(prefKey("fit")) || "contain",
  playerMode: (kind) =>
    localStorage.getItem(
      prefKey("player." + (kind === "live" ? "live" : "vod")),
    ) || "native",
  parental,
});
function modal(html) {
  dialog.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  dialog
    .querySelector("[data-close]")
    ?.addEventListener("click", () => dialog.close());
}
const sampleNames = [
  "O amor floresce",
  "Minha Transformação",
  "Meu namorado atleta",
  "Meu inimigo arrogante",
  "Mago das Sombras",
];
function sample(i) {
  modal(
    '<img class="detail-art" alt="" src="/art/poster' +
      (i + 1) +
      '.jpg"><h2>' +
      sampleNames[i] +
      '</h2><p>Prévia do catálogo de minidramas. Adicione a sua playlist para ver os títulos disponíveis no seu provedor.</p><div class="pair"><button class="primary" id="addSample">Adicionar playlist</button><button data-close>Voltar</button></div>',
  );
  document.querySelector("#addSample").onclick = () => {
    dialog.close();
    showPortal("playlist");
  };
}
function clock() {
  const el = document.querySelector(".clock");
  if (!el) return;
  const d = new Date(),
    day = d.toLocaleDateString("pt-BR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  el.innerHTML =
    "<strong>" +
    d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) +
    "</strong><small>" +
    day.charAt(0).toUpperCase() +
    day.slice(1) +
    "</small>";
}
function toolbar(id, label, glyph, visible = false) {
  return (
    '<button data-act="' +
    id +
    '" title="' +
    label +
    '" aria-label="' +
    label +
    '">' +
    icon(glyph) +
    (visible ? label : "") +
    "</button>"
  );
}
function tile(id, title, subtitle, glyph) {
  return (
    '<button class="tile ' +
    id +
    '" data-act="' +
    id +
    '">' +
    icon(glyph) +
    "<strong>" +
    title +
    "</strong><small>" +
    subtitle +
    "</small></button>"
  );
}
function shortcut(id, title, desc, glyph) {
  return (
    '<button class="shortcut" data-act="' +
    id +
    '">' +
    icon(glyph) +
    "<span><strong>" +
    title +
    "</strong><small>" +
    desc +
    '</small></span><span class="chev">›</span></button>'
  );
}
function mini(name, src, i, actual = false) {
  return (
    '<button class="mini" data-' +
    (actual ? "item" : "sample") +
    '="' +
    H.esc(i) +
    '">' +
    (src ? '<img src="' + H.esc(src) + '" alt="">' : "") +
    "<strong>" +
    H.esc(name) +
    "</strong></button>"
  );
}
// HIPER_CONTINUE_REAL_20261122_V1 - historico VOD real da playlist ativa.
async function hpContinueWatching(version) {
  const device = H.device || {};
  const playlist = device.active_list;
  const grid = content.querySelector(".mini-grid");
  if (!grid || !playlist || !device.mac) return;
  const stillHome = () =>
    screen === "home" && version === homeVersion &&
    String(H.device?.active_list) === String(playlist);
  const empty = () => { if (stillHome()) grid.replaceChildren(); };

  let watched = [];
  try {
    const raw = JSON.parse(localStorage.getItem("hiperapps.history." + device.mac) || "[]");
    if (Array.isArray(raw)) watched = raw;
  } catch { /* Nao destruir historico invalido. */ }

  const ids = new Set();
  const recent = watched.filter((item) => {
    if (!item || typeof item.id !== "string" ||
        !/^[a-f0-9]{64}$/i.test(item.id) ||
        String(item.playlist) !== String(playlist) || ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  }).slice(0, 100);

  if (!recent.length) {
    if (stillHome()) grid.replaceChildren();
    return;
  }

  try {
    const params = new URLSearchParams({
      ids: recent.map((item) => item.id).join(","), limit: "100",
    });
    const data = await H.api("/api/catalog/items?" + params.toString());
    if (!stillHome() || String(data.playlist) !== String(playlist)) return;

    const byId = new Map();
    for (const item of data.items || []) if (!byId.has(item.id)) byId.set(item.id, item);
    const titles = recent.map((row) => ({ row, item: byId.get(row.id) }))
      .filter(({ item }) => item && (item.kind === "films" || item.kind === "series"))
      .slice(0, 5);
    if (!titles.length) {
      empty();
      return;
    }
    grid.innerHTML = titles.map(({ row, item }) => {
      const art = typeof item.logo === "string" && /^https?:\/\//i.test(item.logo)
        ? item.logo : "";
      const seconds = Number(row.offset) || 0;
      const caption = seconds > 10
        ? "Retomar de " + Math.floor(seconds / 60) + " min"
        : "Assistir novamente";
      return '<button class="mini" data-item="' + H.esc(item.id) +
        '" data-pos="' + H.esc(item.pos) + '" aria-label="' + H.esc(item.name + ". " + caption) + '">' +
        (art ? '<img src="' + H.esc(art) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '') +
        '<span class="hp-continue-caption" style="display:flex;flex:1;min-width:0;flex-direction:column;gap:4px"><strong style="display:block;overflow:hidden;text-overflow:ellipsis">' + H.esc(item.name) +
        '</strong><small style="display:block;opacity:.8;font-size:.72em">' + H.esc(caption) + '</small></span></button>';
    }).join("");
    grid.querySelectorAll("[data-item]").forEach((button) => {
      button.onclick = () => window.playCatalogItem(button.dataset.item,button.dataset.pos);
      const image = button.querySelector("img");
      if (image) image.onerror = () => image.remove();
    });
  } catch (e) {
    empty();
  }
}
function home() {
  document.body.classList.remove("hp103-active");
  if (!playerReady()) return showReadyScreen();
  const version = ++homeVersion;
  screen = "home";
  document.body.classList.add("dashboard");
  const d = H.device || {},
    has = d.active_list;
  const status =
    d.active === false
      ? "Expirada"
      : d.plan === "trial"
        ? "Em teste"
        : d.plan === "lifetime"
          ? "Vitalícia"
          : "Ativa";
  content.innerHTML =
    '<main class="shell"><header class="top">' +
    brand +
    '<div class="clock"></div><nav class="actions" aria-label="Dispositivo">' +
    toolbar("playlist", "Playlist", "playlist", true) +
    toolbar("sports", "Jogos", "calendar", true) +
    toolbar("history", "Histórico", "history") +
    toolbar("settings", "Configurações", "settings") +
    toolbar("account", "Minha conta", "user") +
    '</nav></header><section class="main-grid" aria-label="Biblioteca">' +
    tile("live", "TV AO VIVO", "Assista seus canais", "tv") +
    tile("films", "FILMES", "Lançamentos e clássicos", "films") +
    tile("series", "SÉRIES", "Suas séries favoritas", "series") +
    shortcut("favorites", "Favoritos", "Seus itens salvos", "heart") +
    shortcut("reminders", "Agenda", "Programação e gravações", "calendar") +

    '</section><div class="row-head"><h2>' +
    "CONTINUE ASSISTINDO" +
    '</h2><button class="textbtn" data-act="all">Lista M3U completa ›</button></div><section class="mini-grid" aria-label="Destaques">' +
      '' +
    '</section></main><footer class="foot"><span>' +
    icon("crown") +
    " Licença: <b>" +
    status +
    "</b></span><span><i></i><b>Conectado</b></span>" +
    (d.expires
      ? "<span>Válida até: <b>" +
        H.esc(new Date(d.expires).toLocaleDateString("pt-BR")) +
        "</b></span>"
      : "") +
    "<em>HIPERAPPS</em></footer>";
  clock();
  const actions = {
    provider: () => showPortal("provider"),
    sports: () => hpSports(),
    account: () => showPortal("account"),
    playlist: () => showPortal("playlist"),
    settings: () => settings(),
  };
  content.querySelectorAll("[data-act]").forEach(
    (el) =>
      (el.onclick = () => {
        const id = el.dataset.act;
        if (actions[id]) actions[id]();
        else if (d.active === false) showPortal("account");
        else showCatalog(id);
      }),
  );
  content
    .querySelectorAll("[data-sample]")
    .forEach((el) => (el.onclick = () => sample(Number(el.dataset.sample))));
  if (has) hpContinueWatching(version);
  scrollTo(0, 0);
}
// R10.6: read-only sports view; no third-party JS in the player.
async function hpSports() {
  H.page("HIPERAPPS Futebol", '<section class="hp-sports"><h2>Jogos de futebol</h2><nav class="hp-sports-menu"><button class="tile" data-day="today">'+icon('calendar')+'<strong>Hoje</strong><small>Jogos do dia</small></button><button class="tile" data-day="live">'+icon('tv')+'<strong>Ao vivo</strong><small>Placares em tempo real</small></button><button class="tile" data-day="tomorrow">'+icon('calendar')+'<strong>Amanhã</strong><small>Próximas partidas</small></button><button class="tile" data-day="standings">'+icon('playlist')+'<strong>Classificação</strong><small>Tabelas dos campeonatos</small></button></nav><p class="hp-sports-status" role="status"></p><div class="hp-sports-list"></div><button data-sports-back>Voltar</button></section>');
  screen = 'sports';
  const root=content.querySelector('.hp-sports'); if(!root)return;
  root.querySelector('[data-sports-back]').onclick=()=>H.home();
  let serial=0, timer;
  async function load(day){
    clearTimeout(timer);const run=++serial, status=root.querySelector('.hp-sports-status'), list=root.querySelector('.hp-sports-list');
    root.querySelectorAll('[data-day]').forEach(b=>{b.classList.toggle('active',b.dataset.day===day);b.setAttribute('aria-pressed',String(b.dataset.day===day));});
    status.textContent='Consultando dados…';list.replaceChildren();
    try{
      const data=await H.api('/api/sports?day='+encodeURIComponent(day));
      if(!root.isConnected||run!==serial)return;
      status.textContent=data.available?(data.stale?'Dados desatualizados · ':'')+(data.attribution||''):'Dados esportivos indisponíveis. A integração licenciada ainda não está configurada.';
      if(data.available&&!data.items.length)status.textContent+=' · Nenhum registro disponível.';
      for(const item of data.items){
        const card=document.createElement('article'); const title=document.createElement('h3');title.textContent=item.title;card.append(title);
        const meta=document.createElement('p');meta.textContent=item.meta;card.append(meta);
        if(item.details){const d=document.createElement('details'),sum=document.createElement('summary'),p=document.createElement('p');sum.textContent='Detalhes / escalações / estatísticas';p.textContent=item.details;d.append(sum,p);card.append(d);}
        list.append(card);
      }
    }catch(e){if(root.isConnected&&run===serial)status.textContent='Não foi possível consultar os jogos agora.';}
    if(root.isConnected&&run===serial&&(day==='live'||day==='today'))timer=setTimeout(()=>{if(root.isConnected)load(day);},60000);
  }
  root.querySelectorAll('[data-day]').forEach(b=>b.onclick=()=>load(b.dataset.day));load('today');
}
const prefKey = (k) => "hiper." + (H.device?.mac || "tv") + "." + k;
async function pinHash(value) {
  const encoded = new TextEncoder().encode(H.device.mac + "|" + value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
async function parental(group) {
  const hash = localStorage.getItem(prefKey("pin"));
  if (!hash || !/(adult|xxx|18\s*\+|er[oó]tic)/i.test(group || "")) return true;
  return new Promise((resolve) => {
    let ok = false;
    modal(
      '<h2>Controle parental</h2><form id="unlock"><label>Senha de 4 dígitos<input type="password" maxlength="4" inputmode="numeric" required></label><div class="pair"><button>Desbloquear</button><button type="button" data-close>Cancelar</button></div></form>',
    );
    dialog.addEventListener("close", () => resolve(ok), { once: true });
    dialog.querySelector("form").onsubmit = async (e) => {
      e.preventDefault();
      ok = (await pinHash(dialog.querySelector("input").value)) === hash;
      if (ok) dialog.close();
      else H.toast("Senha incorreta.");
    };
  });
}
const tabs = [
  ["info", "Informação Geral"],
  ["play", "Player de Vídeo"],
  ["settings", "Modo do App"],
  ["globe", "Idioma / Language"],
  ["lock", "Controle Parental"],
  ["history", "Limpar Assistidos"],
  ["trash", "Limpar Cache"],
];
function settings(index = 0) {
  const hasPin = !!localStorage.getItem(prefKey("pin"));
  const pref = localStorage.getItem(prefKey("fit")) || "contain";
  const panels = [
    "<p>Consulte os dados de ativação e as listas deste dispositivo.</p><p>MAC <b>" +
      H.esc(H.device?.mac) +
      '</b></p><div class="pair"><button id="account">Sua conta</button><button id="reminders">Programação agendada</button></div>',
    '<label>Formato de tela<select id="fit"><option value="contain">Original</option><option value="cover">Preencher</option><option value="fill">Esticar</option></select></label><label>Canais ao vivo<select data-playmode="live"><option value="native">Nativo</option><option value="html5">HTML5</option></select></label><label>Filmes e séries<select data-playmode="vod"><option value="native">Nativo</option><option value="html5">HTML5</option></select></label>',
    '<label>Exibição<select id="mode"><option value="auto">Adaptar à tela</option><option value="large">Texto ampliado</option></select></label>',
    "<p>Português (Brasil)</p>",
    '<p>Proteja as categorias adultas com uma senha neste aparelho.</p><form id="pinform">' +
      (hasPin
        ? '<label>Senha atual<input name="old" type="password" required></label>'
        : "") +
      '<label>Nova senha (4 dígitos)<input name="pin" type="password" pattern="[0-9]{4}" maxlength="4" required></label><label>Confirmar nova senha<input name="confirm" type="password" maxlength="4" required></label><button>Salvar nova senha</button></form>',
    '<p>Apaga o histórico de reprodução deste perfil e preserva seus favoritos.</p><button id="clear">Limpar assistidos</button>',
    '<p>Remova os dados temporários do player neste aparelho. Sua ativação e suas listas ficam salvas.</p><button id="clear">Limpar cache</button>',
    '<p>Volte à tela de acesso do dispositivo.</p><button id="signout">Sair da conta</button>',
  ];
  H.page(
    "Configurações",
    '<div class="settings"><nav>' +
      tabs
        .map(
          ([g, n], i) =>
            '<button class="' +
            (i === index ? "selected" : "") +
            '" data-tab="' +
            i +
            '">' +
            icon(g) +
            n +
            "</button>",
        )
        .join("") +
      '<button id="hp-playlist-settings" type="button">' + icon("playlist") + ' Playlists</button>' +
      '</nav><article class="pane"><h2>' +
      tabs[index][1] +
      "</h2>" +
      panels[index] +
      "</article></div>",
  );
  content
    .querySelectorAll("[data-tab]")
    .forEach((b) => (b.onclick = () => settings(+b.dataset.tab)));
  const q = (s) => content.querySelector(s);
  q("#hp-playlist-settings").onclick = () => showPortal("playlist");
  if (index === 0) {
    q("#account").onclick = () => showPortal("account");
    q("#reminders").onclick = () => showCatalog("reminders");
  }
  if (index === 1) {
    content.querySelectorAll("[data-playmode]").forEach((el) => {
      el.value = H.playerMode(el.dataset.playmode);
      el.onchange = () => {
        localStorage.setItem(
          prefKey("player." + el.dataset.playmode),
          el.value,
        );
        H.toast("Player salvo.");
      };
    });
    q("#fit").value = pref;
    q("#fit").onchange = (e) => {
      localStorage.setItem(prefKey("fit"), e.target.value);
      document.documentElement.style.setProperty(
        "--player-fit",
        e.target.value,
      );
      H.toast("Formato salvo.");
    };
  }
  if (index === 2) {
    q("#mode").value = localStorage.getItem(prefKey("mode")) || "auto";
    q("#mode").onchange = (e) => {
      localStorage.setItem(prefKey("mode"), e.target.value);
      applyPrefs();
    };
  }
  if (index === 4)
    q("#pinform").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        if (
          hasPin &&
          (await pinHash(f.get("old"))) !== localStorage.getItem(prefKey("pin"))
        )
          return H.toast("Senha atual incorreta.");
        if (f.get("pin") !== f.get("confirm"))
          return H.toast("As senhas precisam coincidir.");
        localStorage.setItem(prefKey("pin"), await pinHash(f.get("pin")));
        H.toast("Senha salva.");
        settings(4);
      } catch {
        H.toast("O controle parental requer conexão HTTPS ou localhost.");
      }
    };
  if (index === 5 || index === 6)
    q("#clear").onclick = () => {
      modal(
        "<h2>" +
          tabs[index][1] +
          '?</h2><div class="pair"><button id="confirm">Confirmar</button><button data-close>Cancelar</button></div>',
      );
      dialog.querySelector("#confirm").onclick = async () => {
        if (index === 5)
          localStorage.removeItem("hiperapps.history." + H.device.mac);
        else if (window.caches)
          for (const key of await caches.keys())
            if (key.startsWith("hiperapps-")) await caches.delete(key);
        dialog.close();
        H.toast("Concluído.");
      };
    };
}
function applyPrefs() {
  document.documentElement.style.fontSize =
    localStorage.getItem(prefKey("mode")) === "large" ? "118%" : "";
  document.documentElement.style.setProperty(
    "--player-fit",
    localStorage.getItem(prefKey("fit")) || "contain",
  );
}

// HIPER_BACK_TV_V1
(function () {
    "use strict";

    var lastBack = 0;
    var dispatching = false;
    var historyEnabled = false;
    var exiting = false;

    function backKey(event) {
        var key = event.key || "";
        var code = event.keyCode || event.which || 0;

        return [
            "Escape", "Backspace", "BrowserBack",
            "GoBack", "XF86Back", "Back"
        ].indexOf(key) !== -1 ||
        [8, 27, 461, 10009].indexOf(code) !== -1;
    }

    function visible(element) {
        return element &&
            !element.hidden &&
            element.getClientRects().length > 0;
    }

    function consume(event) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
    }

    function visibleButton(selector) {
        var buttons = document.querySelectorAll(selector);

        for (var i = buttons.length - 1; i >= 0; i--) {
            if (visible(buttons[i])) return buttons[i];
        }

        return null;
    }

    function handleInternalBack() {

        // Tela de entrada: utilizar o retorno original.
        var login = document.querySelector(".hp-tv-access");

        if (visible(login)) {
            dispatching = true;

            try {
                login.dispatchEvent(new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true
                }));
            } finally {
                dispatching = false;
            }

            return true;
        }

        // Fechar lembrete ou guia EPG antes do player.
        var modalClose = visibleButton(
            ".hp-reminder-close, .hp-epg-modal-close"
        );

        if (modalClose) {
            modalClose.click();
            return true;
        }

        // Fechar dialogo nativo.
        if (dialog && dialog.open) {
            var cancel = new Event("cancel", {
                cancelable: true
            });

            if (dialog.dispatchEvent(cancel)) {
                dialog.close();
            }

            return true;
        }

        // Fechar video e preservar catalogo original.
        var playerBack = visibleButton(".hp-player-back");

        if (playerBack) {
            playerBack.click();
            return true;
        }

        // Retornar ao inicio do HIPERAPPS.
        if (screen === "sub" || screen === "sports") {
            H.home();
            return true;
        }

        return false;
    }

    window.addEventListener("keydown", function (event) {

        if (dispatching || !backKey(event)) return;

        if (event.isComposing || event.keyCode === 229) return;

        var target = event.target || {};
        var tag = target.tagName || "";

        // Preservar o teclado da tela de login.
        if (visible(document.querySelector(".hp-tv-access"))) {
            return;
        }

        // Backspace deve continuar apagando texto.
        if ((event.key === "Backspace" || event.keyCode === 8) &&
            (["INPUT", "TEXTAREA"].indexOf(tag) !== -1 ||
             target.isContentEditable)) {
            return;
        }

        var now = Date.now();

        if (event.repeat || now - lastBack < 350) {
            consume(event);
            return;
        }

        // Em campos editaveis, primeiro encerrar a edicao.
        if (["INPUT", "TEXTAREA", "SELECT"].indexOf(tag) !== -1) {
            if (typeof target.blur === "function") target.blur();
            lastBack = now;
            consume(event);
            return;
        }

        if (handleInternalBack()) {
            lastBack = now;
            consume(event);
        }

        // Na Home, permitir o retorno nativo.
    }, true);

    // Protecao contra retorno prematuro pelo historico.
    try {
        var original = history.state;

        history.replaceState({
            hiperBackBase: true,
            previousState: original
        }, "");

        history.pushState({
            hiperBackGuard: true
        }, "");

        historyEnabled = true;

    } catch (error) {
        console.warn("HIPERAPPS: historico indisponivel.");
    }

    window.addEventListener("popstate", function (event) {

        if (!historyEnabled || exiting) return;

        if (!event.state || !event.state.hiperBackBase) return;

        if (Date.now() - lastBack < 350) {
            history.pushState({hiperBackGuard: true}, "");
            return;
        }

        if (handleInternalBack()) {
            lastBack = Date.now();
            history.pushState({hiperBackGuard: true}, "");
            return;
        }

        // Somente na Home liberar retorno ao MSX.
        exiting = true;
        history.back();

        // Permitir nova tentativa se nao houver pagina anterior.
        setTimeout(function () {
            exiting = false;
        }, 1000);

    });

})();
// FIM_HIPER_BACK_TV_V1


document.addEventListener("keydown", (e) => {
  if (
    ![
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Escape",
      "Backspace",
    ].includes(e.key) ||
    ["INPUT", "SELECT", "TEXTAREA", "VIDEO"].includes(e.target.tagName)
  )
    return;
  if (e.key === "Escape" || e.key === "Backspace") {
    if (dialog.open) return;
    if (screen === "sub") {
      e.preventDefault();
      H.home();
    }
    return;
  }
  const root = dialog.open ? dialog : content,
    all = Array.from(
      root.querySelectorAll(
        "button:not(:disabled),[href],input,select,video[controls]",
      ),
    ).filter((el) => el.offsetWidth && el.offsetHeight);
  if (!all.length) return;
  e.preventDefault();
  if (!all.includes(document.activeElement)) {
    (root.querySelector(".live") || all[0]).focus();
    return;
  }
  const rect = document.activeElement.getBoundingClientRect(),
    cx = rect.x + rect.width / 2,
    cy = rect.y + rect.height / 2,
    hor = e.key === "ArrowLeft" || e.key === "ArrowRight",
    sign = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
  let best = null,
    score = Infinity;
  for (const el of all) {
    const r = el.getBoundingClientRect(),
      dx = r.x + r.width / 2 - cx,
      dy = r.y + r.height / 2 - cy;
    const forward = (hor ? dx : dy) * sign,
      off = Math.abs(hor ? dy : dx);
    if (forward < 2) continue;
    const distance = forward + off * 3;
    if (distance < score) {
      score = distance;
      best = el;
    }
  }
  best?.focus();
});
// HIPER_TV_UI_20261122_V1 - prontidao real e verificacao automatica.
let hpWaitingActivation = false;
let hpPollingActivation = false;
function playerReady() {
  const d = H.device;
  if (!d || d.active !== true || !d.active_list || !Array.isArray(d.lists)) return false;
  const list = d.lists.find((item) => String(item.id) === String(d.active_list));
  if (!list || !list.unlocked || typeof list.url !== "string" || !list.url.trim()) return false;
  if (list.expires) {
    const date = String(list.expires);
    const time = Date.parse(date.length === 10 ? date + "T23:59:59" : date);
    if (!Number.isFinite(time) || time <= Date.now()) return false;
  }
  return true;
}
let hpR04LastReady=false, hpR04HadList=false;
async function showReadyScreen() {
  let reason=hpR04Reason(H.device);
  if(reason==='ready' && playerReady()){hpWaitingActivation=false;hpR04LastReady=true;hpR04HadList=true;return home();}
  if(reason==='missing' && hpR04HadList)reason='removed';
  hpR04LastReady=false;hpWaitingActivation=true;
  if(['trial','license','playlist','removed','unavailable','connection','revoked'].includes(reason))return hpR04Notice(reason);
  return showPortal(reason==='choose'?'playlist':'provider');
}
async function initTV() {
  try {
    let saved = JSON.parse(localStorage.getItem("hiper.identity") || "null");
    if (!saved) {
      saved = await H.api("/api/device", {});
      await H.restore(saved);
    } else if (!saved.token) {
      H.page("Identificação do dispositivo",'<article class="pane"><p>Identidade indisponível. Solicite a transferência ao administrador.</p></article>');
      return;
    } else {
      H.identity = saved;
      H.token = saved.token;
      await H.refresh();
    }
    applyPrefs();
    if (H.device?.active && H.device.lists?.length > 1 && H.device.lists.some(item=>item.unlocked || item.locked && (!item.expires || Date.parse(item.expires)>Date.now()))) {
      hpWaitingActivation=false;
      await showPortal("playlist");
    } else await showReadyScreen();
  } catch (e) {
    if(H.identity){hpWaitingActivation=true;return hpR04Notice(e.status===401||e.status===403?"revoked":"connection");}
    H.page(
      "Acesso ao dispositivo",
      '<article class="pane"><p>' +
        H.esc(e.message) +
        '</p><div class="pair"><button id="retry">Tentar novamente</button></div></article>',
    );
    document.querySelector("#retry").onclick = initTV;
  }
}
function route() {
  const slug = (location.hash.slice(1) || location.pathname.slice(1)).replace(
    /\/$/,
    "",
  );
  // This domain is the installed player, never the customer portal.
  initTV();
}
window.addEventListener("DOMContentLoaded", route);
window.addEventListener("hashchange", route);
setInterval(clock, 15000);
async function hpR04Poll(){
 if(!H.token||hpPollingActivation||!/^\/tv\/?$/.test(location.pathname))return;
 hpPollingActivation=true;
 try{
   await H.refresh();
   let reason=hpR04Reason(H.device);if(reason==='missing'&&hpR04HadList)reason='removed';
   const notice=content.querySelector('.hp-r04-expiry');
   if(reason==='ready'&&playerReady()) {if(hpWaitingActivation||notice)await showReadyScreen();else{hpR04LastReady=true;hpR04HadList=true;}}
   else if(hpR04LastReady||!hpWaitingActivation||notice&&notice.dataset.reason!==reason||!notice&&['trial','license','playlist','removed','unavailable'].includes(reason)){
     if(dialog.open)dialog.close();try{if(document.fullscreenElement)await document.exitFullscreen();}catch{}await showReadyScreen();
   }
 }catch(error){if(error.status===401||error.status===403){if(dialog.open)dialog.close();try{if(document.fullscreenElement)await document.exitFullscreen();}catch{}hpWaitingActivation=true;if(!content.querySelector('[data-reason="revoked"]'))hpR04Notice('revoked');}}
 finally{hpPollingActivation=false;}
}
setInterval(hpR04Poll,5000);window.addEventListener('focus',hpR04Poll);
