/* HiperApps catalog. Preferences belong to the current device and playlist. */
(() => {
  const titles = {
    live: "TV ao vivo",
    films: "Filmes",
    series: "Séries",
    all: "Explorar conteúdos",
    favorites: "Favoritos",
    history: "Continuar assistindo",
    reminders: "Agenda e gravações",
  };
  const api = (name, fields = {}, post = false) => {
    const q = new URLSearchParams(fields).toString();
    return H.api(
      "/api/catalog/" + name + (q ? "?" + q : ""),
      post ? {} : undefined,
    );
  };
  const el = (node, s) => node.querySelector(s);
  const safeImage = (url) =>
    /^https?:\/\//i.test(url || "") ? H.esc(url) : "";
  const when = (t) =>
    new Date(t * 1000).toLocaleString("pt-BR", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  const formatTime = (s) =>
    Math.floor(s / 3600)
      ? Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "min"
      : Math.floor(s / 60) + "min";
  const key = (type) =>
    "hiperapps." + type + "." + (window.H?.device?.mac || "");
  function saved(type) {
    try {
      const data = JSON.parse(localStorage.getItem(key(type)) || "[]");
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }
  function write(type, data) {
    try {
      localStorage.setItem(key(type), JSON.stringify(data));
    } catch {
      H.toast("Não foi possível salvar neste dispositivo.");
    }
  }
  const same = (entry, id, playlist) =>
    entry.id === id && String(entry.playlist) === String(playlist);
  const active = (node) => !!node?.isConnected;
  const message = (root, msg) => {
    if (active(root)) el(root, ".cat-msg").textContent = msg;
  };
  function manager() {
    if (window.showPlaylists) return window.showPlaylists();
    if (window.showPortal) return window.showPortal("playlist");
    H.home();
  }
  function shell(title, markup) {
    stopVideo();
    H.page(
      title,
      '<section class="cat-root"><div class="cat-msg" role="status"></div>' +
        markup +
        "</section>",
    );
    return document.querySelector(".cat-root");
  }
  function showError(root, e) {
    message(root, e?.message || "Não foi possível carregar o catálogo.");
    const retry = el(root, ".cat-retry");
    if (retry) retry.hidden = false;
  }
  let lastKind = "all";
  window.showCatalog = async (kind = "all") => {
    if (!Object.prototype.hasOwnProperty.call(titles, kind)) kind = "all";
    lastKind = kind;
    const root = shell(
      titles[kind],
      '<div class="cat-toolbar"><strong class="cat-listname"></strong><button class="cat-swap">Trocar playlist</button><button class="cat-retry" hidden>Atualizar lista</button></div><div class="cat-filter"></div><div class="cat-grid"></div><div class="cat-pager"><button class="cat-prev" hidden>Página anterior</button><button class="cat-next" hidden>Próxima página</button></div>',
    );
    el(root, ".cat-swap").onclick = manager;
    el(root, ".cat-retry").onclick = async () => {
      try {
        await api("refresh", {}, true);
        if (active(root)) window.showCatalog(kind);
      } catch (e) {
        showError(root, e);
      }
    };
    message(root, "Abrindo a playlist…");
    let status;
    try {
      status = await api("status");
      if (!active(root)) return;
      el(root, ".cat-listname").textContent = status.name || "";
      const waiting = ["queued", "loading"].includes(status.status);
      if (waiting && (!status.version || !Number(status.available ?? status.amount))) {
        message(root, "Preparando sua playlist…");
        setTimeout(() => { if (active(root)) window.showCatalog(kind); }, 1000);
        return;
      }
      el(root, ".cat-retry").hidden = waiting;
      message(root, status.status === "error" ? (status.amount ? "Atualização indisponível. Exibindo o último catálogo válido." : status.message || "Não foi possível importar a lista.") : "");
      if (status.status === "error" && !status.amount) return;
      if (waiting) {
        const poll = async () => {
          if (!active(root)) return;
          try {
            const newer = await api("status");
            if (!active(root)) return;
            if (newer.version !== status.version || newer.playlist !== status.playlist || !["queued","loading"].includes(newer.status)) {
              return window.showCatalog(kind);
            }
          } catch (e) { if (active(root)) showError(root, e); }
          if (active(root)) setTimeout(poll, 1000);
        };
        setTimeout(poll, 1000);
      }
      if (kind === "reminders") return drawAgenda(root, status.playlist);
      await browse(root, kind, status);
    } catch (e) {
      if (active(root)) showError(root, e);
    }
  };

  async function browse(root, kind, status) {
    const pinned = kind === "favorites" || kind === "history";
    const pins = pinned
      ? saved(kind).filter(
          (row) => String(row.playlist) === String(status.playlist),
        )
      : [];
    let group = "",
      term = "",
      cursor = 0,
      nextCursor = null,
      request = 0;
    const visited = [];
    const next = el(root, ".cat-next"),
      prev = el(root, ".cat-prev"),
      grid = el(root, ".cat-grid"),
      filter = el(root, ".cat-filter");
    const sameCatalog = (result) => {
      if (result.version === status.version && String(result.playlist) === String(status.playlist)) return true;
      if (active(root)) window.showCatalog(kind);
      return false;
    };
    if (!pinned) {
      filter.innerHTML =
        '<form class="cat-search"><input aria-label="Buscar por título" type="search" placeholder="Buscar por título"><button>Buscar</button></form><div class="cat-group-picker"><select aria-label="Grupo da playlist"><option value="">Todos os grupos</option></select><button class="cat-more-groups" hidden>Mais grupos</button></div>';
      const select = el(filter, "select"),
        moreGroups = el(filter, ".cat-more-groups");
      let groupsAfter = 0;
      const fetchGroups = async () => {
        moreGroups.disabled = true;
        try {
          const result = await api("groups", {
            kind,
            after: groupsAfter,
            limit: 50,
          });
          if (!active(root) || !sameCatalog(result)) return;
          for (const name of result.groups) select.add(new Option(name, name));
          groupsAfter = result.next;
          moreGroups.hidden = groupsAfter == null;
        } catch (e) {
          showError(root, e);
        } finally {
          moreGroups.disabled = false;
        }
      };
      moreGroups.onclick = fetchGroups;
      select.onchange = async () => {
        const name = select.value;
        if (name && H.parental && !(await H.parental(name))) {
          select.value = group;
          return;
        }
        group = name;
        load(true);
      };
      el(filter, "form").onsubmit = (ev) => {
        ev.preventDefault();
        term = el(filter, "input").value.trim();
        load(true);
      };
      fetchGroups();
    }
    async function load(reset) {
      const id = ++request;
      if (reset) {
        cursor = 0;
        visited.length = 0;
      }
      next.disabled = prev.disabled = true;
      try {
        let items, after;
        if (pinned) {
          const chunk = pins.slice(cursor, cursor + 30);
          const result = chunk.length
            ? await api("items", {
                ids: chunk.map((row) => row.id).join(","),
                limit: 100,
              })
            : { items: [] };
          if (chunk.length && (!active(root) || id !== request || !sameCatalog(result))) return;
          const byId = new Map();
          for (const row of result.items) if (!byId.has(row.id)) byId.set(row.id, row);
          items = chunk.map((row) => byId.get(row.id)).filter(Boolean);
          after = cursor + 30 < pins.length ? cursor + 30 : null;
        } else {
          const params = { kind, after: cursor, limit: 36 };
          if (group) params.group = group;
          if (term) params.q = term;
          const result = await api("items", params);
          if (!active(root) || id !== request || !sameCatalog(result)) return;
          items = result.items;
          after = result.next;
        }
        if (!active(root) || id !== request) return;
        grid.replaceChildren();
        for (const item of items) {
          const button = document.createElement("button");
          const image = safeImage(item.logo);
          button.className = "cat-tile";
          button.innerHTML =
            '<span class="cat-thumb">' +
            (image
              ? '<img alt="" loading="lazy" referrerpolicy="no-referrer" src="' +
                image +
                '">'
              : "") +
            '<span aria-hidden="true">▶</span></span><span class="cat-label"><strong>' +
            H.esc(item.name) +
            "</strong><small>" +
            H.esc(item.group_name) +
            "</small></span>";
          const img = button.querySelector("img");
          if (img) img.onerror = () => img.remove();
          button.onclick = () => window.playCatalogItem(item.id,item.pos);
          grid.appendChild(button);
        }
        nextCursor = after;
        prev.hidden = visited.length === 0;
        next.hidden = after == null;
        if (!grid.childElementCount && after == null) {
          message(
            root,
            kind === "favorites"
              ? "Os títulos que você favoritar aparecem aqui."
              : kind === "history"
                ? "Seu histórico aparece aqui quando você começa a assistir."
                : "Nenhum título encontrado nesta seleção.",
          );
        } else message(root, status.status === "error" ? (status.amount ? "Atualização indisponível. Exibindo o último catálogo válido." : status.message || "Não foi possível importar a lista.") : "");
      } catch (e) {
        if (id === request) showError(root, e);
      } finally {
        if (id === request) next.disabled = prev.disabled = false;
      }
    }
    next.onclick = () => {
      if (nextCursor != null) {
        visited.push(cursor);
        cursor = nextCursor;
        load(false);
      }
    };
    prev.onclick = () => {
      if (visited.length) {
        cursor = visited.pop();
        load(false);
      }
    };
    await load(true);
  }

  let hlsPromise, currentVideo, currentHls, currentTs, saveProgress, licenseTimer;
  // HIPER_MULTIFORMAT_V16: usa MPEGTS.js somente para transporte TS.
  let mpegtsPromise;
  function isMpegTs(url) {
    try {
      const u = new URL(url, location.href);
      return /\.(?:ts|m2ts)(?:$)/i.test(u.pathname) ||
        /^(?:mpegts|mpeg-ts|ts)$/i.test(u.searchParams.get('output') || '') ||
        /^(?:mpegts|mpeg-ts|ts)$/i.test(u.searchParams.get('format') || '');
    } catch { return false; }
  }
  function mpegtsLibrary() {
    if (window.mpegts) return Promise.resolve(window.mpegts);
    if (!mpegtsPromise) mpegtsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/mpegts.min.js';
      s.onload = () => window.mpegts ? resolve(window.mpegts) : reject(new Error('Biblioteca MPEG-TS indisponível.'));
      s.onerror = () => { mpegtsPromise = undefined; s.remove(); reject(new Error('Biblioteca MPEG-TS não instalada no servidor.')); };
      document.head.appendChild(s);
    });
    return mpegtsPromise;
  }

  function hlsLibrary() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsPromise)
      hlsPromise = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "/vendor/hls.light.min.js";
        s.onload = () => resolve(window.Hls);
        s.onerror = () => {
          hlsPromise = undefined;
          s.remove();
          reject(new Error("O suporte a HLS não carregou."));
        };
        document.head.appendChild(s);
      });
    return hlsPromise;
  }
  H.startMedia = async function(video, item, isCurrent, report, own) {
    const sourceUrl = item.source_url || item.url;
    const url = new URL(sourceUrl, location.href);
    const manifest = /\.m3u8$/i.test(url.pathname) ||
      ["output","format"].some(key => /^(hls|m3u8)$/i.test(url.searchParams.get(key) || ""));
    let failed = false;
    const fail = (message) => {
      if (isCurrent()) { failed = true; report(message); }
    };
    video.onerror = () => fail("Não foi possível abrir o vídeo. Verifique a origem e a compatibilidade do formato nesta TV.");
    if (isMpegTs(sourceUrl)) {
      const lib = await mpegtsLibrary();
      if (!isCurrent()) return;
      if (lib?.isSupported()) {
        const ts = lib.createPlayer({type:"mpegts", url:item.url, isLive:item.kind === "live"});
        own(null, ts);
        ts.on(lib.Events.ERROR, () => fail("Falha no fluxo MPEG-TS. Confira a origem, a permissão de acesso e o codec."));
        ts.attachMediaElement(video);
        ts.load();
      } else if (video.canPlayType("video/mp2t")) video.src = item.url;
      else throw Error("Este aparelho não oferece reprodução MPEG-TS compatível.");
    } else if (manifest && (!video.canPlayType("application/vnd.apple.mpegurl") || H.playerMode?.(item.kind) === "html5")) {
      const lib = await hlsLibrary();
      if (!isCurrent()) return;
      if (lib?.isSupported()) {
        const hls = new lib();
        own(hls, null);
        hls.on(lib.Events.ERROR, (_ev, data) => {
          if (data.fatal) fail("Falha no HLS. Verifique o manifesto, os segmentos e a permissão de acesso do provedor.");
        });
        hls.loadSource(item.url);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) video.src = item.url;
      else throw Error("Este aparelho não oferece reprodução HLS compatível.");
    } else video.src = item.url;
    try { await video.play(); }
    catch (error) {
      if (isCurrent() && !failed && error.name !== "AbortError")
        fail(error.name === "NotAllowedError" ? "Pressione Play nos controles do vídeo." : "O vídeo não iniciou. Confira o formato e a disponibilidade no provedor.");
    }
  };

  function stopVideo() {
    clearInterval(licenseTimer);
    if (saveProgress) saveProgress();
    saveProgress = null;
    if (currentHls) currentHls.destroy();
    currentHls = null;
    if (currentTs) { try { currentTs.pause(); currentTs.unload(); currentTs.detachMediaElement(); currentTs.destroy(); } catch {} }
    currentTs = null;
    if (currentVideo) {
      currentVideo.pause();
      currentVideo.removeAttribute("src");
      currentVideo.load();
    }
    currentVideo = null;
  }
  window.addEventListener("pagehide", stopVideo);
  new MutationObserver(() => {
    if (currentVideo && !active(currentVideo)) stopVideo();
  }).observe(document.documentElement, { subtree: true, childList: true });
  window.playCatalogItem = async (id,pos) => {
    const root = shell(
      "Detalhes",
      '<div class="cat-detail"></div><button class="cat-library">Voltar ao catálogo</button><div class="cat-guide"></div>',
    );
    el(root, ".cat-library").onclick = () => window.showCatalog(lastKind);
    try {
      const item = await api("play", pos==null ? {id} : {id,pos});
      if (!active(root)) return;
      if (H.parental && !(await H.parental(item.group_name))) {
        if (active(root)) window.showCatalog(lastKind);
        return;
      }
      const art = safeImage(item.logo);
      const detail = el(root, ".cat-detail");
      detail.innerHTML =
        (art
          ? '<img class="cat-cover" alt="" referrerpolicy="no-referrer" src="' +
            art +
            '">'
          : "") +
        "<div><small>" +
        H.esc(item.group_name) +
        "</small><h2>" +
        H.esc(item.name) +
        "</h2>" +
        (item.synopsis ? "<p>" + H.esc(item.synopsis) + "</p>" : "") +
        '<div class="cat-actions"><button class="cat-watch">Reproduzir</button><button class="cat-favorite"></button></div></div><div class="cat-player"></div>';
      const favorite = el(detail, ".cat-favorite");
      const sync = () => {
        const on = saved("favorites").some((r) => same(r, id, item.playlist));
        favorite.textContent = on
          ? "♥  Remover dos favoritos"
          : "♡  Favoritar";
        favorite.setAttribute("aria-pressed", String(on));
      };
      sync();
      favorite.onclick = () => {
        const rows = saved("favorites");
        if (rows.some((r) => same(r, id, item.playlist)))
          write(
            "favorites",
            rows.filter((r) => !same(r, id, item.playlist)),
          );
        else write("favorites", [{ id, playlist: item.playlist }, ...rows]);
        sync();
      };
      const watch = el(detail, ".cat-watch");
      watch.onclick = () => playback(root, item);
      if (item.kind === "live") scheduleGuide(root, item);
    } catch (e) {
      showError(root, e);
    }
  };

  let playbackRequest = 0;
  async function playback(root, item) {
    const request = ++playbackRequest;
    const box = el(root, ".cat-player");
    try {
      const current = await api("play", item.pos==null ? {id:item.id} : {id:item.id,pos:item.pos});
      if (request !== playbackRequest || !active(root)) return;
      if (current.playlist !== item.playlist) throw Error("A playlist selecionada mudou.");
      if (!active(root)) return;
      if (!/^(?:https?:\/\/|\/media\/)/i.test(current.url))
        throw new Error("Endereço de reprodução inválido.");
      if (location.protocol === "https:" && current.url.startsWith("http:"))
        throw new Error(
          "A playlist usa vídeo HTTP. Solicite uma origem HTTPS ao provedor para reproduzir neste navegador.",
        );
      stopVideo();
      box.innerHTML =
        '<video controls playsinline autoplay aria-label="Player de vídeo"></video>';
      const video = el(box, "video");
      currentVideo = video;
      let checking = false;
      licenseTimer = setInterval(async () => {
        if (checking || !active(video)) return;
        checking = true;
        try {
          const check = await api("play", item.pos==null ? {id:item.id} : {id:item.id,pos:item.pos});
          if (String(check.playlist) !== String(item.playlist))
            throw new Error("A playlist selecionada mudou.");
        } catch (e) {
          if (currentVideo === video) {
            stopVideo();
            message(root, e.message);
          }
        } finally {
          checking = false;
        }
      }, 60000);
      video.style.objectFit = H.playerFit?.() || "contain";
      const history = () => saved("history");
      const previous = history().find((r) => same(r, item.id, item.playlist));
      const save = () => {
        if (!video.currentSrc || !video.readyState) return;
        const offset =
          item.kind === "live" || video.ended
            ? 0
            : Math.floor(video.currentTime) || 0;
        write("history", [
          { id: item.id, playlist: item.playlist, offset },
          ...history().filter((r) => !same(r, item.id, item.playlist)),
        ]);
      };
      saveProgress = save;
      let lastSave = 0;
      video.ontimeupdate = () => {
        if (Date.now() - lastSave > 15000) {
          lastSave = Date.now();
          save();
        }
      };
      video.onplaying = () => {
        message(root, "");
        save();
      };
      video.onpause = video.onended = save;
      video.onloadedmetadata = () => {
        if (
          previous?.offset > 10 &&
          isFinite(video.duration) &&
          previous.offset < video.duration - 5
        )
          video.currentTime = previous.offset;
      };
      video.onerror = () =>
        message(
          root,
          "O player não conseguiu abrir este vídeo. Confira o formato e a disponibilidade da origem.",
        );
      await H.startMedia(video, {...current, kind:item.kind},
        () => active(video) && currentVideo === video,
        (msg) => message(root, msg),
        (hls, ts) => { currentHls = hls; currentTs = ts; });
    } catch (e) {
      if (request === playbackRequest) showError(root, e);
    }
  }
  async function scheduleGuide(root, item) {
    const guide = el(root, ".cat-guide");
    guide.innerHTML =
      '<h2>Guia de programação</h2><p class="cat-guide-note">Agende um lembrete ou solicite a gravação deste programa.</p><div class="cat-slots"></div><button class="cat-more-epg" hidden>Mais horários</button>';
    const slots = el(guide, ".cat-slots"),
      more = el(guide, ".cat-more-epg");
    let after = 0;
    async function load() {
      more.disabled = true;
      try {
        const [result, agenda] = await Promise.all([
          api("epg", { id: item.id, pos: item.pos, after, limit: 24 }),
          H.api("/api/schedules"),
        ]);
        if (!active(root)) return;
        for (const p of result.programmes) {
          const row = document.createElement("article");
          row.className = "cat-slot";
          row.innerHTML =
            "<div><small>" +
            H.esc(when(p.start)) +
            "</small><strong>" +
            H.esc(p.title) +
            "</strong>" +
            (p.description ? "<p>" + H.esc(p.description) + "</p>" : "") +
            "</div>";
          if (p.start > Date.now() / 1000 && p.stop > p.start) {
            const actions = document.createElement("div");
            actions.className = "cat-schedule-actions";
            const findExisting = (mode) =>
              (agenda.items || []).find(
                (r) =>
                  r.item_id === item.id &&
                  String(r.playlist) === String(item.playlist) &&
                  r.start === p.start &&
                  r.mode === mode &&
                  ["scheduled", "recording"].includes(r.status),
              );
            const addAction = (mode, label) => {
              const btn = document.createElement("button");
              btn.type = "button";
              const existing = findExisting(mode);
              btn.textContent = existing
                ? mode === "record" ? "Cancelar gravação" : "Cancelar lembrete"
                : label;
              if (mode === "record" && !agenda.recording_available && !existing) {
                btn.disabled = true;
                btn.title = agenda.recording_reason || "Gravação indisponível";
              }
              btn.onclick = async () => {
                btn.disabled = true;
                const currentExisting = findExisting(mode);
                try {
                  if (currentExisting) {
                    await H.api("/api/schedules/cancel", { id: currentExisting.id });
                    H.toast(mode === "record" ? "Gravação cancelada." : "Lembrete cancelado.");
                  } else {
                    await H.api("/api/schedules", {
                      item_id: item.id,
                      start: p.start,
                      stop: p.stop,
                      mode,
                    });
                    H.toast(mode === "record" ? "Gravação agendada." : "Lembrete agendado.");
                  }
                  const updated = await H.api("/api/schedules");
                  agenda.items = updated.items;
                  agenda.recording_available = updated.recording_available;
                  agenda.recording_reason = updated.recording_reason;
                  for (const button of actions.querySelectorAll("button")) {
                    const type = button.dataset.mode;
                    const activeSchedule = findExisting(type);
                    button.textContent = activeSchedule
                      ? type === "record" ? "Cancelar gravação" : "Cancelar lembrete"
                      : type === "record" ? "Gravar" : "Lembrete";
                    if (type === "record" && !agenda.recording_available && !activeSchedule) {
                      button.disabled = true;
                      button.title = agenda.recording_reason || "Gravação indisponível";
                    } else {
                      button.disabled = false;
                      button.title = "";
                    }
                  }
                } catch (e) {
                  H.toast(e.message || "Não foi possível agendar.");
                  btn.disabled = false;
                }
              };
              btn.dataset.mode = mode;
              actions.append(btn);
            };
            addAction("reminder", "Lembrete");
            addAction("record", "Gravar");
            row.append(actions);
          }
          slots.append(row);
        }
        after = result.next;
        more.hidden = after == null;
        if (!slots.childElementCount)
          slots.textContent = "Programação indisponível para este canal.";
      } catch (e) {
        if (active(root)) slots.textContent = e.message;
      } finally {
        more.disabled = false;
      }
    }
    more.onclick = load;
    load();
  }

  async function drawAgenda(root) {
    const grid = el(root, ".cat-grid");
    grid.replaceChildren();
    try {
      const result = await H.api("/api/schedules");
      if (!active(root)) return;
      const rows = result.items || [];
      if (!rows.length) {
        message(root, "Nenhuma programação agendada. Abra TV ao vivo, escolha um canal e selecione um horário no guia.");
        return;
      }
      message(root, result.recording_available
        ? "Lembretes e gravações são sincronizados com sua conta."
        : "Lembretes estão disponíveis. " + (result.recording_reason || "A gravação ainda não está configurada neste servidor."));
      for (const p of rows) {
        const row = document.createElement("article");
        row.className = "cat-slot";
        const mode = p.mode === "record" ? "Gravação" : "Lembrete";
        const status = {
          scheduled: "Agendado",
          recording: "Gravando agora",
          completed: p.mode === "record" ? "Gravação concluída" : "Concluído",
          failed: "Falhou",
          cancelled: "Cancelado",
          deleted: "Arquivo removido",
        }[p.status] || p.status;
        const media = p.media ? '<img class="cat-agenda-media" src="'+H.esc(p.media)+'" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<div class="cat-agenda-media cat-agenda-media-empty">◈</div>';
        row.classList.add("cat-agenda-card");
        row.innerHTML = media +
          "<div class=\"cat-agenda-copy\"><small>" + H.esc(when(p.start)) + " · " + H.esc(mode) + " · " + H.esc(status) + "</small><strong>" +
          H.esc(p.title) + "</strong><p>" + H.esc(p.content_kind === "live" ? p.channel : "Filme / Série") + "</p>" +
          (p.error ? "<p class=\"cat-error\">" + H.esc(p.error) + "</p>" : "") +
          "</div>";
        const agendaImg=row.querySelector("img.cat-agenda-media");if(agendaImg)agendaImg.onerror=()=>agendaImg.replaceWith(Object.assign(document.createElement("div"),{className:"cat-agenda-media cat-agenda-media-empty",textContent:"◈"}));
        const actions = document.createElement("div");
        actions.className = "cat-schedule-actions";
        if (["scheduled", "recording"].includes(p.status)) {
          const cancel = document.createElement("button");
          cancel.textContent = "Cancelar";
          cancel.onclick = async () => {
            cancel.disabled = true;
            try {
              await H.api("/api/schedules/cancel", { id: p.id });
              await drawAgenda(root);
            } catch (e) {
              H.toast(e.message);
              cancel.disabled = false;
            }
          };
          actions.append(cancel);
        }
        if (p.recording_ready) {
          const watch = document.createElement("button");
          watch.textContent = "Assistir gravação";
          watch.onclick = async () => {
            watch.disabled = true;
            try {
              const ticket = await H.api("/api/recordings/link", { id: p.id });
              const player = document.createElement("video");
              player.className = "cat-recording-player";
              player.controls = true;
              player.preload = "metadata";
              player.src = ticket.url;
              const old = grid.querySelector(".cat-recording-player");
              if (old) old.remove();
              grid.prepend(player);
              player.play().catch(() => H.toast("Use o botão de reprodução para iniciar."));
            } catch (e) {
              H.toast(e.message);
            } finally {
              watch.disabled = false;
            }
          };
          actions.append(watch);
          const remove = document.createElement("button");
          remove.textContent = "Excluir gravação";
          remove.onclick = async () => {
            remove.disabled = true;
            try {
              await H.api("/api/recordings/delete", { id: p.id });
              await drawAgenda(root);
            } catch (e) {
              H.toast(e.message);
              remove.disabled = false;
            }
          };
          actions.append(remove);
        }
        if (actions.childElementCount) row.append(actions);
        grid.append(row);
      }
    } catch (e) {
      showError(root, e);
    }
  }

  let reminderPollBusy = false;
  setInterval(async () => {
    if (!window.H?.device?.mac || !H.token || reminderPollBusy) return;
    reminderPollBusy = true;
    try {
      const result = await H.api("/api/schedules/due");
      for (const row of result.items || []) {
        const key = "hiperapps.reminder.notified." + row.id;
        if (sessionStorage.getItem(key)) continue;
        sessionStorage.setItem(key, "1");
        H.toast("Começou em " + row.channel + " · " + row.title);
      }
    } catch {
      // A agenda será sincronizada novamente na próxima verificação.
    } finally {
      reminderPollBusy = false;
    }
  }, 15000);

})();
