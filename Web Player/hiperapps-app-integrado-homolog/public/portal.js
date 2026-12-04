(() => {
  "use strict";

  const planNames = {
    trial: "Teste grátis",
    annual: "Anual",
    lifetime: "Vitalício",
    partner: "Parceria",
  };
  let portalToken = sessionStorage.getItem("hiper.client") || "";
  let adminToken = "";
  let sequence = 0;
  let state = {};
  const esc = (value) => H.esc(String(value ?? ""));
  const price = (value) =>
    Number(value).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
  const date = (value) => {
    if (!value) return "Sem vencimento";
    const parsed = new Date(
      String(value).length === 10 ? value + "T12:00:00" : value,
    );
    return Number.isNaN(parsed.valueOf())
      ? String(value)
      : parsed.toLocaleDateString("pt-BR");
  };
  const mark = '<span class="hp-mark">HIPER<b>APPS</b></span>';
  const action = (label, cmd, style = "", id = "") =>
    '<button type="button" class="hp-btn ' +
    style +
    '" data-hp="' +
    cmd +
    '" data-id="' +
    esc(id) +
    '">' +
    label +
    "</button>";
  const field = (name, label, options = {}) => {
    const {
      type = "text",
      value = "",
      required = true,
      extra = "",
      placeholder = "",
      hint = "",
    } = options;
    return (
      '<label class="hp-field"><span>' +
      label +
      '</span><input type="' +
      type +
      '" name="' +
      name +
      '" value="' +
      esc(value) +
      '" placeholder="' +
      esc(placeholder) +
      '" ' +
      (required ? "required " : "") +
      extra +
      ">" +
      (hint ? "<small>" + hint + "</small>" : "") +
      "</label>"
    );
  };
  const submit = (label) =>
    '<button class="hp-btn primary" type="submit">' + label + "</button>";
  const panel = (title, body) =>
    '<section class="hp-panel"><h2>' + title + "</h2>" + body + "</section>";
  const chip = (label, live) =>
    '<span class="hp-chip' +
    (live ? " hp-active" : "") +
    '">' +
    esc(label) +
    "</span>";
  const pairFields = () =>
    field("mac", "MAC do dispositivo", {
      placeholder: "02:00:00:00:00:00",
      extra: 'autocomplete="username" maxlength="17"',
    }) +
    field("key", "Chave do dispositivo", {
      type: "password",
      extra: 'autocomplete="current-password"',
      placeholder: "Chave exibida na TV",
    });
  const providerCode = () =>
    field("code", "Código do provedor", {
      extra:
        'inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off"',
      placeholder: "6 dígitos",
    });
  const lookup = (id) =>
    state.device?.lists?.find((list) => String(list.id) === String(id));

  function page(title, contents) {
    H.page(
      title,
      '<div class="hp-portal"><div class="hp-message" role="alert" hidden></div>' +
        contents +
        "</div>",
    );
    const root = document.querySelector(".hp-portal");
    const header = document.querySelector(".subhead");
    if (
      header &&
      root?.querySelector(".hp-banner,.hp-login-brand,.hp-device-logo")
    )
      header.hidden = true;
    const back = document.querySelector("#goHome");
    if (back && !header?.hidden) {
      if (state.view === "restore")
        back.onclick = () =>
          H.identity ? showPortal("account") : showPortal("login");
      else if (state.view === "playlist") back.onclick = () => H.home();
      else if (state.device) back.onclick = () => devicePage(state.view);
    }
  }

  function notice(message, error = false) {
    const tvFeedback = document.querySelector(".hp-tv-access .hp-tv-feedback");
    if (tvFeedback) {
      tvFeedback.textContent = message;
      return;
    }
    const el = document.querySelector(".hp-portal .hp-message");
    if (!el) return;
    el.hidden = false;
    el.classList.toggle("error", error);
    el.textContent = message;
    el.scrollIntoView({ block: "nearest" });
  }

  async function readDevice() {
    const token = state.scope === "web" ? portalToken : H.token;
    if (!token) throw new Error("Entre com a MAC e a chave do dispositivo.");
    return H.api("/api/me", undefined, token);
  }

  function header(title, subtitle, right = "") {
    return (
      '<div class="hp-banner"><div>' +
      mark +
      "<div><h1>" +
      title +
      "</h1><p>" +
      subtitle +
      "</p></div></div>" +
      right +
      "</div>"
    );
  }

  function login() {
    page(
      "Área do cliente",
      '<div class="hp-signin"><div class="hp-login-brand">' +
        mark +
        '<h2>Plataforma de ativação de aplicativos</h2></div><form class="hp-login-card" data-hp-form="login">' +
        '<span class="hp-play">&#9655;</span><h1>Acesse seu aplicativo</h1><p>Informe os dados que aparecem na tela da sua TV.</p>' +
        pairFields() +
        submit("Entrar") +
        '</form><div class="hp-actions">' +
        action("Conhecer os planos", "site") +
        (H.identity ? action("Dados desta TV", "account") : "") +
        "</div></div>",
    );
  }

  function publicSite(config) {
    page(
      "HiperApps",
      header(
        "HiperApps",
        "Player para Smart TV",
        action("Área do cliente", "login", "primary"),
      ) +
        '<section class="hp-site-hero"><div><h2>Seu entretenimento<br><em>em um só lugar.</em></h2>' +
        "<p>Assista aos canais, filmes e séries das suas playlists na TV.</p>" +
        action("Ativar agora", "login", "primary") +
        '</div><div class="hp-tv"><div>' +
        mark +
        "<span>TV AO VIVO</span></div></div></section>" +
        '<div class="hp-public-plans"><h2>Escolha seu plano</h2>' +
        planCards(config, true) +
        "</div>" +
        panel(
          "Como ativar",
          '<ol class="hp-steps"><li>Abra o HiperApps na TV e consulte a MAC e a chave.</li><li>Entre na área do cliente e adicione sua playlist.</li><li>Escolha o plano e conclua a ativação.</li></ol>',
        ) +
        '<div class="hp-actions">' +
        action("Painel administrativo", "admin") +
        "</div>",
    );
  }

  function planCards(device, publicView = false) {
    const duration = device?.trial_days ?? state.admin?.trial_days;
    const cards = [
      [
        "trial",
        "Teste grátis",
        duration != null
          ? duration + (Number(duration) === 1 ? " dia" : " dias")
          : "Período de teste",
        "Inicia com a primeira instalação.",
      ],
      [
        "annual",
        "Plano anual",
        "12 meses",
        "Ativação por um ano neste dispositivo.",
      ],
      [
        "lifetime",
        "Plano vitalício",
        "Vitalício",
        "Ativação permanente neste dispositivo.",
      ],
    ];
    return (
      '<div class="hp-plans">' +
      cards
        .map(
          ([plan, name, term, detail]) =>
            '<article class="hp-plan ' +
            (plan === "annual" ? "featured" : "") +
            '"><span>' +
            name +
            "</span><h3>" +
            term +
            "</h3><p>" +
            detail +
            "</p>" +
            (plan !== "trial" && Number(device?.prices?.[plan]) > 0
              ? "<strong>" + price(device.prices[plan]) + "</strong>"
              : "") +
            (publicView
              ? action("Acessar", "login")
              : plan === "trial"
                ? chip(
                    device.plan === "trial" && device.active
                      ? "Em teste"
                      : "Teste da instalação",
                    device.plan === "trial" && device.active,
                  )
                : device.plan === "lifetime" && device.active
                  ? chip("Licença vitalícia ativa", true)
                  : Number(device?.prices?.[plan]) > 0
                    ? action("Pagar com Mercado Pago", "pay", "primary", plan)
                    : chip("Preço em configuração", false)) +
            "</article>",
        )
        .join("") +
      "</div>"
    );
  }

  function statusBlock(device) {
    return (
      '<div class="hp-status"><span>MAC <b>' +
      esc(device.mac) +
      "</b></span><span>Licença " +
      chip(
        device.active ? planNames[device.plan] || device.plan : "Expirada",
        device.active,
      ) +
      "</span><span>Validade <b>" +
      esc(date(device.expires)) +
      "</b></span></div>"
    );
  }

  function playlistTable(device) {
    const list = device.lists || [];
    return (
      '<div class="hp-panel-head"><h2>Gerenciamento de playlists</h2><div class="hp-actions">' +
      action("+ Playlist M3U", "add", "primary") +
      action("+ Lista Xtream", "add-xc") +
      "</div></div>" +
      (list.length
        ? '<div class="hp-scroll"><table><thead><tr><th>Nome</th><th>Validade</th><th>Lista</th><th>Ações</th></tr></thead><tbody>' +
          list
            .map((item) => {
              const active = String(device.active_list) === String(item.id);
              const expired =
                item.expires &&
                Date.parse(
                  item.expires.length === 10
                    ? item.expires + "T23:59:59"
                    : item.expires,
                ) < Date.now();
              return (
                "<tr><td><strong>" +
                esc(item.name) +
                "</strong>" +
                (item.locked ? "<small>Protegida por senha</small>" : "") +
                "</td><td>" +
                esc(date(item.expires)) +
                "</td><td>" +
                (expired
                  ? chip("Lista expirada", false)
                  : active
                    ? chip("Selecionada", true)
                    : chip("Disponível", false)) +
                '</td><td><div class="hp-actions">' +
                action("Selecionar", "choose", "", item.id) +
                action("Editar", "edit", "", item.id) +
                action("Excluir", "remove", "danger", item.id) +
                "</div></td></tr>"
              );
            })
            .join("") +
          "</tbody></table></div>"
        : '<div class="hp-empty"><strong>Nenhuma playlist cadastrada</strong><p>Adicione a primeira lista para abrir seus canais na TV.</p></div>')
    );
  }

  function providerForm(tv) {
    return (
      '<form class="hp-fields" data-hp-form="' +
      (tv ? "provider-xc" : "provider-url") +
      '">' +
      providerCode() +
      (tv
        ? field("username", "Usuário do provedor", {
            extra: 'autocomplete="username"',
          }) +
          field("password", "Senha do provedor", {
            type: "password",
            extra: 'autocomplete="current-password"',
          })
        : field("name", "Nome da playlist", { placeholder: "Minha playlist" }) +
          field("url", "URL da playlist M3U", {
            type: "url",
            placeholder: "https://provedor.com/lista.m3u",
          })) +
      submit(tv ? "Entrar" : "Verificar e ativar") +
      "</form>"
    );
  }

  function account(device) {
    const identity = H.identity || {};
    const expired = device.active === false;
    const heading = expired ? "Ativação necessária" : "Meu dispositivo";
    const message = expired
      ? (device.plan === "trial" ? "Seu período de teste terminou." : "Seu período de acesso terminou.")
      : (!device.active_list ? 'Aguardando uma playlist válida. Use os dados abaixo no portal de ativação.' : 'Use os dados abaixo para gerenciar seu aplicativo.');
    page(heading,
      '<div class="hp103-stage'+(expired?' hp103-expired':'')+'"><section class="hp103-card" '+(expired?'role="dialog" aria-modal="true" ':'')+'aria-labelledby="hp103-title">'+
      '<div class="hp103-brand">'+mark+'</div><div class="hp103-heading"><span class="hp103-kicker">IDENTIFICAÇÃO DO DISPOSITIVO</span><h2 id="hp103-title">'+heading+'</h2><p>'+message+(expired?' Para continuar, faça a ativação no portal.':'')+'</p></div>'+
      '<div class="hp103-data"><div><small>MAC do dispositivo</small><strong>'+esc(device.mac || identity.mac || 'Indisponível')+'</strong></div><div><small>Chave do dispositivo</small><strong>'+esc(identity.key || 'Indisponível')+'</strong></div><div><small>Status</small><strong>'+ (expired?'Expirado':(device.plan==='trial'?'Em teste':'Ativo'))+'</strong></div><div><small>Validade</small><strong>'+esc(device.expires?date(device.expires):'Sem prazo')+'</strong></div></div>'+
      '<div class="hp103-instruction"><small>Acesse pelo celular ou computador</small><strong>ativar.hiperapps.online</strong></div><div class="hp103-actions">'+action('Verificar ativação','hp103-check','primary')+action('Entrar com provedor','provider')+(expired?'':action('Playlist','playlist')+action('Voltar à TV','home'))+'</div><p class="hp103-feedback" role="status" aria-live="polite"></p></section></div>');
    const root=document.querySelector('.hp103-stage');
    document.body.classList.add('hp103-active');
    const header=document.querySelector('.subhead');if(header)header.hidden=true;
    const button=root.querySelector('[data-hp="hp103-check"]');
    // Local handler: keep all portal operations and identity untouched.
    button.removeAttribute('data-hp');
    button.onclick=async()=>{
      button.disabled=true;
      const feedback=root.querySelector('.hp103-feedback');
      feedback.textContent='Verificando…';
      try {
        await H.refresh();
        if(H.device?.active===true && (typeof playerReady!=='function' || playerReady())) { await H.home(); return; }
        if(H.device && H.device.active!==device.active) { await H.home(); return; }
        feedback.textContent=H.device?.active===true?'Ativação válida. Cadastre ou selecione uma lista no portal.':'Ativação ainda não confirmada.';
      } catch(e) { feedback.textContent='Não foi possível verificar agora. Tente novamente.'; }
      finally { button.disabled=false; }
    };
    if(expired) button.focus();
  }

  function devicePage(view) {
    const device = state.device;
    if (view === "provider" && state.scope === "tv")
      return window.showTVAccess(page, device, () =>
        playerReady() ? H.home() : showPortal("account"));

    if (device?.portal_linked && view === "playlist" && device.active) {
      const rows=(device.lists||[]).map(item=>{
        const expired=item.expires&&Date.parse(item.expires.length===10?item.expires+"T23:59:59":item.expires)<=Date.now();
        const selected=String(item.id)===String(device.active_list);
        const label=expired?'Expirada':selected?'Em uso':item.locked?'Protegida por senha':'Disponível';
        return '<button type="button" class="hp-playlist-card'+(selected?' is-selected':'')+'" data-hp="choose" data-id="'+esc(item.id)+'" '+(expired?'disabled':'')+' aria-label="'+esc(item.name+' · '+label)+'"><span class="hp-playlist-symbol" aria-hidden="true">▤</span><span class="hp-playlist-text"><strong>'+esc(item.name)+'</strong><small>'+label+(item.expires?' · '+esc(date(item.expires)):'')+'</small></span><span class="hp-playlist-indicator" aria-hidden="true">'+(selected?'✓':expired?'—':'›')+'</span></button>';
      }).join('');
      return page("Playlist",panel("Escolha sua playlist",'<div class="hp-playlist-grid">'+(rows||'<p>Nenhuma playlist cadastrada. Adicione no portal de ativação.</p>')+'</div>')+'<div class="hp-actions">'+action("Voltar à TV","home")+'</div>');
    }
    if (device?.portal_linked) return account(device);
    if (view === "account") return account(device);
    const tab = state.tab || "lists";
    const tabs = [
      ["lists", "Playlists"],
      ["plans", "Ativar aplicativo"],
      ["partner", "Ativar com ID do provedor"],
    ];
    page(
      "Painel de ativação",
      header(
        "Painel de ativação",
        "Gerencie sua ativação e playlists",
        statusBlock(device),
      ) +
        '<nav class="hp-tabs" aria-label="Painel de ativação">' +
        tabs
          .map(([id, text]) =>
            action(text, "tab", tab === id ? "current" : "", id),
          )
          .join("") +
        (state.scope === "web"
          ? action("Sair", "logout")
          : action("Voltar à TV", "home")) +
        "</nav>" +
        (!device.active
          ? '<p class="hp-expired">Licença expirada. Escolha um plano ou ative pelo provedor para voltar a assistir.</p>'
          : "") +
        (tab === "lists"
          ? '<section class="hp-panel">' + playlistTable(device) + "</section>"
          : tab === "plans"
            ? panel("Escolha seu plano", planCards(device))
            : panel(
                "Ativar com ID do provedor",
                "<p>Vincule a MAC <strong>" +
                  esc(device.mac) +
                  "</strong> ao seu provedor.</p>" +
                  providerForm(false),
              )),
    );
  }

  function editor(mode, item) {
    const locked = Boolean(item?.locked);
    const schema =
      mode === "xc"
        ? field("dns", "Endereço do servidor", {
            type: "url",
            placeholder: "https://provedor.com",
          }) +
          field("username", "Usuário do provedor") +
          field("xcpassword", "Senha do provedor", { type: "password" })
        : field("url", "URL da playlist M3U", {
            type: "url",
            value: item?.url,
            required: !locked,
            placeholder: locked
              ? "Manter endereço salvo"
              : "https://provedor.com/lista.m3u",
          });
    page(
      "Playlist",
      panel(
        item
          ? "Editar playlist"
          : mode === "xc"
            ? "Adicionar lista Xtream"
            : "Adicionar playlist M3U",
        '<form data-hp-form="save" data-mode="' +
          mode +
          '" data-id="' +
          esc(item?.id) +
          '" class="hp-fields">' +
          field("name", "Nome da playlist", { value: item?.name }) +
          schema +
          field("epg", "URL do guia XMLTV (opcional)", {
            type: "url",
            value: item?.epg,
            required: false,
          }) +
          field("expires", "Validade da lista (opcional)", {
            type: "date",
            value: item?.expires?.slice(0, 10),
            required: false,
          }) +
          (locked
            ? field("current_password", "Senha atual da playlist", {
                type: "password",
              })
            : "") +
          field(
            "password",
            locked ? "Nova senha (opcional)" : "Proteger com senha (opcional)",
            {
              type: "password",
              required: false,
              extra: 'autocomplete="new-password"',
            },
          ) +
          (locked
            ? '<label class="hp-check"><input type="checkbox" name="unlock"> Remover proteção por senha</label>'
            : "") +
          '<div class="hp-actions">' +
          submit("Salvar playlist") +
          action("Cancelar", "back-list") +
          "</div></form>",
      ),
    );
  }

  function listPrompt(item, remove) {
    page(
      "Playlist",
      panel(
        remove ? "Excluir playlist" : "Abrir playlist",
        "<p>" +
          (remove ? "Confirmar a exclusão de " : "Informe a senha de ") +
          "<strong>" +
          esc(item.name) +
          "</strong>" +
          (remove ? "?" : ".") +
          '</p><form data-hp-form="' +
          (remove ? "delete" : "unlock") +
          '" data-id="' +
          esc(item.id) +
          '" class="hp-fields">' +
          (item.locked
            ? field("password", "Senha da playlist", { type: "password" })
            : "") +
          '<div class="hp-actions">' +
          submit(remove ? "Excluir playlist" : "Selecionar playlist") +
          action("Cancelar", "back-list") +
          "</div></form>",
      ),
    );
  }

  function adminLogin() {
    page(
      "Administração",
      header(
        "Painel administrativo",
        "Acesso do administrador",
        action("Voltar ao site", "site"),
      ) +
        panel(
          "Entrar no painel",
          '<form data-hp-form="admin-login" class="hp-fields">' +
            field("token", "Chave de administrador", {
              type: "password",
              extra: 'autocomplete="current-password"',
            }) +
            submit("Entrar") +
            "</form>",
        ),
    );
  }

  function adminDashboard(data) {
    const devices = data.devices || [];
    const active = devices.filter((item) => item.active).length;
    const payments = data.payments || [],
      today = new Date();
    const sameMonth = (d) =>
      d.getMonth() === today.getMonth() &&
      d.getFullYear() === today.getFullYear();
    const revenue = payments.reduce(
      (sum, item) =>
        sum + (sameMonth(new Date(item.paid_at)) ? Number(item.amount) : 0),
      0,
    );
    const week = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - 6 + i,
      );
      return {
        label: d.toLocaleDateString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
        }),
        count: payments.filter(
          (item) => new Date(item.paid_at).toDateString() === d.toDateString(),
        ).length,
      };
    });
    const maxCount = Math.max(1, ...week.map((day) => day.count));
    const points = week.map((day, index) => ({
      x: 30 + index * 150,
      y: 138 - (day.count / maxCount) * 114,
    }));
    const line = points.map((p) => p.x + "," + p.y).join(" ");
    const chart =
      '<figure class="hp-trend"><svg viewBox="0 0 960 158" preserveAspectRatio="none" role="img" aria-label="' +
      week
        .map((day) => esc(day.label + ", " + day.count + " ativações"))
        .join(". ") +
      '"><defs><linearGradient id="hp-series-fill" x2="0" y2="1"><stop stop-color="#ff283b" stop-opacity=".9"/><stop offset="1" stop-color="#a50016" stop-opacity=".15"/></linearGradient></defs>' +
      [24, 62, 100, 138]
        .map(
          (y) =>
            '<path d="M30 ' +
            y +
            ' H930" stroke="#452c34" vector-effect="non-scaling-stroke"/>',
        )
        .join("") +
      '<polygon fill="url(#hp-series-fill)" points="30,138 ' +
      line +
      ' 930,138"/><polyline points="' +
      line +
      '" fill="none" stroke="#ff344a" stroke-width="2.5" vector-effect="non-scaling-stroke"/>' +
      points
        .map(
          (p, i) =>
            '<circle cx="' +
            p.x +
            '" cy="' +
            p.y +
            '" r="4.8" fill="#fff0f1" stroke="#fd2439"><title>' +
            esc(week[i].label + " · " + week[i].count) +
            "</title></circle>",
        )
        .join("") +
      "</svg><figcaption>" +
      week
        .map(
          (day) =>
            "<span><strong>" + day.count + "</strong>" + day.label + "</span>",
        )
        .join("") +
      "</figcaption></figure>";
    const stats = [
      [devices.length, "Dispositivos", "user"],
      [active, "Licenças ativas", "tv"],
      [week[6].count, "Ativações pagas hoje", "play"],
      [price(revenue), "Receita do mês", "crown"],
    ];
    const latest = payments.slice(0, 6);
    const summary = panel(
      "Últimas ativações pagas",
      latest.length
        ? '<div class="hp-scroll"><table><thead><tr><th>MAC</th><th>Plano</th><th>Data</th></tr></thead><tbody>' +
            latest
              .map(
                (item) =>
                  "<tr><td>" +
                  esc(item.mac) +
                  "</td><td>" +
                  esc(planNames[item.plan] || item.plan) +
                  "</td><td>" +
                  esc(date(item.paid_at)) +
                  "</td></tr>",
              )
              .join("") +
            "</tbody></table></div>"
        : "<p>Ainda não há pagamentos aprovados.</p>",
    );
    const quick = panel(
      "Ações rápidas",
      '<div class="hp-quick">' +
        action("Criar provedor", "admin-tab", "primary", "providers") +
        action("Gerenciar planos", "admin-tab", "", "settings") +
        action("Ver pagamentos", "admin-tab", "", "payments") +
        "</div>",
    );
    return (
      '<div class="hp-stats">' +
      stats
        .map(
          ([v, k, icon]) =>
            "<div><i>" +
            H.icon(icon) +
            "</i><strong>" +
            v +
            "</strong><span>" +
            k +
            "</span></div>",
        )
        .join("") +
      "</div>" +
      panel("Ativações pagas nos últimos 7 dias", chart) +
      '<div class="hp-admin-lower">' +
      summary +
      quick +
      "</div>" +
      panel(
        "Dispositivos",
        devices.length
          ? '<div class="hp-scroll"><table><thead><tr><th>MAC</th><th>Plano</th><th>Validade</th><th>Status</th></tr></thead><tbody>' +
              devices
                .map(
                  (item) =>
                    "<tr><td>" +
                    esc(item.mac) +
                    "</td><td>" +
                    esc(planNames[item.plan] || item.plan) +
                    "</td><td>" +
                    esc(date(item.expires)) +
                    "</td><td>" +
                    chip(item.active ? "Ativa" : "Expirada", item.active) +
                    "</td></tr>",
                )
                .join("") +
              "</tbody></table></div>"
          : "<p>Nenhum dispositivo registrado.</p>",
      )
    );
  }

  function adminProviders(data) {
    return (
      panel(
        "Criar provedor",
        '<form data-hp-form="admin-provider" class="hp-form-grid">' +
          field("name", "Nome do provedor") +
          field("dns", "DNS do provedor", {
            type: "url",
            placeholder: "https://provedor.com:443",
          }) +
          field("expires", "Validade", { type: "date" }) +
          field("price", "Valor (R$)", {
            type: "number",
            extra: 'min="0" step="0.01"',
          }) +
          submit("Gerar código de provedor") +
          "</form>",
      ) +
      panel(
        "Provedores cadastrados",
        (data.providers || []).length
          ? '<div class="hp-scroll"><table><thead><tr><th>Nome</th><th>Código</th><th>DNS</th><th>Validade</th><th>Valor</th></tr></thead><tbody>' +
              data.providers
                .map(
                  (item) =>
                    "<tr><td>" +
                    esc(item.name) +
                    "</td><td><strong>" +
                    esc(item.code) +
                    "</strong></td><td>" +
                    esc(item.dns) +
                    "</td><td>" +
                    esc(date(item.expires)) +
                    "</td><td>" +
                    price(item.price) +
                    "</td></tr>",
                )
                .join("") +
              "</tbody></table></div>"
          : "<p>Nenhum provedor cadastrado.</p>",
      )
    );
  }

  function adminPayments(data) {
    const rows = data.payments || [];
    return panel(
      "Pagamentos aprovados",
      rows.length
        ? '<div class="hp-scroll"><table><thead><tr><th>MAC</th><th>Plano</th><th>Valor</th><th>Data</th></tr></thead><tbody>' +
            rows
              .map(
                (item) =>
                  "<tr><td>" +
                  esc(item.mac) +
                  "</td><td>" +
                  esc(planNames[item.plan] || item.plan) +
                  "</td><td>" +
                  price(item.amount) +
                  "</td><td>" +
                  esc(date(item.paid_at)) +
                  "</td></tr>",
              )
              .join("") +
            "</tbody></table></div>"
        : "<p>Nenhum pagamento aprovado.</p>",
    );
  }

  function adminPanel() {
    const data = state.admin,
      tab = state.tab || "overview";
    const settings = () =>
      panel(
        "Configurações de ativação",
        '<form data-hp-form="admin-settings" class="hp-fields">' +
          field("trial_days", "Dias de teste para novas instalações", {
            type: "number",
            value: data.trial_days,
            extra: 'min="0" step="1"',
          }) +
          field("annual", "Preço anual (R$)", {
            type: "number",
            value: data.prices.annual,
            extra: 'min="0.01" step="0.01"',
          }) +
          field("lifetime", "Preço vitalício (R$)", {
            type: "number",
            value: data.prices.lifetime,
            extra: 'min="0.01" step="0.01"',
          }) +
          submit("Salvar configurações") +
          "</form>",
      );
    page(
      "Painel administrativo",
      header(
        "Painel administrativo",
        "Administração HiperApps",
        '<div class="hp-admin-account">' +
          H.icon("user") +
          "<strong>Admin</strong>" +
          action("Sair", "admin-logout") +
          "</div>",
      ) +
        '<div class="hp-admin"><nav aria-label="Administração">' +
        [
          ["overview", "Dashboard", "tv"],
          ["providers", "Provedores", "server"],
          ["payments", "Pagamentos", "crown"],
          ["settings", "Configurações", "settings"],
        ]
          .map(([id, name, icon]) =>
            action(
              H.icon(icon) + name,
              "admin-tab",
              tab === id ? "current" : "",
              id,
            ),
          )
          .join("") +
        "</nav><div>" +
        (tab === "providers"
          ? adminProviders(data)
          : tab === "settings"
            ? settings()
            : tab === "payments"
              ? adminPayments(data)
              : adminDashboard(data)) +
        "</div></div>",
    );
  }

  async function showPortal(input) {
    const aliases = {
      activation: "client",
      playlists: "playlist",
      device: "account",
    };
    const view = aliases[input] || input;
    const run = ++sequence;
    state = { view, scope: view === "client" ? "web" : "tv" };
    if (view === "restore" || view === "login" || view === "client" || view === "site" || view === "admin") {
      if(H.token && H.identity) return showPortal("account");
      return page("Identificação do dispositivo",panel("Identificação indisponível",'<p>Entre em contato com o administrador para recuperar o vínculo deste dispositivo.</p>'));
    }
    if (view === "site") {
      publicSite(null);
      try {
        const config = await H.api("/api/config", undefined, "");
        if (run === sequence && document.querySelector(".hp-public-plans"))
          publicSite(config);
      } catch {
        /* The access instructions remain available when the API is offline. */
      }
      return;
    }
    if (view === "login" || (view === "client" && !portalToken)) return login();
    if (view === "admin" && !adminToken) return adminLogin();
    page(
      view === "admin" ? "Administração" : "HiperApps",
      '<p role="status">Carregando dados…</p>',
    );
    try {
      if (view === "admin") {
        const data = await H.api("/api/admin", undefined, adminToken);
        if (run === sequence) {
          state.admin = data;
          adminPanel();
        }
      } else {
        const device = await readDevice();
        if (run === sequence && document.querySelector(".hp-portal")) {
          state.device = device;
          devicePage(view);
        }
      }
    } catch (e) {
      if (run !== sequence) return;
      if (view === "admin") adminLogin();
      else if (state.scope === "web") login();
      else
        page(
          "Dispositivo",
          panel("Conexão com o servidor", action("Tentar novamente", "retry")),
        );
      notice(e.message, true);
    }
  }

  async function updateDevice(message) {
    const run = sequence;
    const device = await readDevice();
    if (run !== sequence) return;
    state.device = device;
    if (state.scope === "tv" && typeof H.refresh === "function")
      await H.refresh();
    if (run !== sequence) return;
    devicePage(state.view);
    if (message) notice(message);
  }

  const mutate = (path, data) =>
    H.api(path, data, state.scope === "web" ? portalToken : H.token);

  let tvSelectionBusy=false;
  async function selectTV(item, password) {
    if (!item || tvSelectionBusy) return;
    const view=document.querySelector(".hp-portal");
    const run=sequence, cards=[...view.querySelectorAll('[data-hp="choose"]:not(:disabled)')];
    tvSelectionBusy=true;cards.forEach(card=>card.disabled=true);
    try {
      const result=await mutate('/api/list/select', {id:item.id, ...(password===undefined?{}:{password})});
      if(run!==sequence || !view.isConnected)return;
      const device=result.device || await H.refresh();
      if(run!==sequence || !view.isConnected)return;
      if(!device?.active || String(device.active_list)!==String(item.id))throw new Error('Não foi possível confirmar a playlist selecionada.');
      H.acceptSelection(device);
      state.device=device;
      return H.openSelectedPlaylist(item.id);
    } finally { tvSelectionBusy=false;cards.forEach(card=>card.disabled=false); }
  }


  async function adminRefresh(message) {
    state.admin = await H.api("/api/admin", undefined, adminToken);
    adminPanel();
    if (message) notice(message);
  }

  async function click(el) {
    const cmd = el.dataset.hp,
      id = el.dataset.id,
      item = lookup(id);
    if (
      [
        "site",
        "login",
        "client",
        "provider",
        "playlist",
        "account",
        "admin",
      ].includes(cmd)
    )
      return showPortal(cmd);
    if (cmd === "home") return H.home();
    if (cmd === "retry") return showPortal(state.view);
    if (cmd === "logout") {
      portalToken = "";
      sessionStorage.removeItem("hiper.client");
      return showPortal("login");
    }
    if (cmd === "admin-logout") {
      adminToken = "";
      return showPortal("site");
    }
    if (cmd === "tab") {
      state.tab = id;
      return devicePage(state.view);
    }
    if (cmd === "admin-tab") {
      state.tab = id;
      return adminPanel();
    }
    if (cmd === "add" || cmd === "add-xc" || cmd === "edit")
      return editor(cmd === "add-xc" ? "xc" : "m3u", item);
    if (cmd === "back-list") return devicePage(state.view);
    if (cmd === "remove") return listPrompt(item, true);
    if (cmd === "choose") {
      if (item.locked) return listPrompt(item, false);
      if(state.scope === "tv")return selectTV(item);
      await mutate("/api/list/select", { id: item.id });
      return updateDevice("Playlist selecionada.");
    }
    if (cmd === "pay") {
      const result = await mutate("/api/checkout", { plan: id });
      const dest = new URL(result.url);
      if (
        dest.protocol !== "https:" ||
        !/(^|\.)mercadopago\.com(\.br)?$/i.test(dest.hostname)
      )
        throw new Error("Endereço de pagamento inválido.");
      location.assign(dest.href);
    }
    if (cmd === "restore") return showPortal("restore");
  }

  async function formAction(form) {
    const mode = form.dataset.hpForm;
    const data = Object.fromEntries(new FormData(form)),
      id = form.dataset.id,
      item = lookup(id);
    if (mode === "restore") throw new Error("Transferência de dispositivo somente pelo administrador.");
    if (mode === "login") {
      const result = await H.api("/api/login", {
        mac: data.mac.trim(),
        key: data.key.trim(),
      });
      if (mode === "restore") {
        if (typeof H.restore !== "function")
          throw new Error("A recuperação do dispositivo está indisponível.");
        await H.restore({
          mac: result.device.mac,
          key: data.key.trim(),
          token: result.token,
        });
        sessionStorage.removeItem("hiper.exited");
        return showPortal("account");
      }
      portalToken = result.token;
      sessionStorage.setItem("hiper.client", portalToken);
      return showPortal("client");
    }
    if (mode === "admin-login") {
      const result = await H.api("/api/admin", undefined, data.token.trim());
      adminToken = data.token.trim();
      state.admin = result;
      adminPanel();
      return;
    }
    if (mode === "admin-settings" || mode === "admin-provider") {
      const settings = mode === "admin-settings";
      const payload = settings
        ? {
            trial_days: Number(data.trial_days),
            annual: Number(data.annual),
            lifetime: Number(data.lifetime),
          }
        : { ...data, price: Number(data.price) };
      const result = await H.api(
        "/api/admin/" + (settings ? "settings" : "provider"),
        payload,
        adminToken,
      );
      return adminRefresh(
        settings
          ? "Configurações salvas."
          : "Provedor criado." + (result.code ? " Código " + result.code : ""),
      );
    }
    if (mode === "save") {
      const payload = { name: data.name.trim(), expires: data.expires };
      if (id) payload.id = item.id;
      if (form.dataset.mode === "xc") {
        const base = new URL(data.dns);
        if (!["https:", "http:"].includes(base.protocol))
          throw new Error("Informe uma URL HTTP ou HTTPS.");
        const server = new URL(
          base.href.endsWith("/") ? base.href : base.href + "/",
        );
        const playlist = new URL("get.php", server);
        playlist.search = new URLSearchParams({
          username: data.username,
          password: data.xcpassword,
          type: "m3u_plus",
          output: "ts",
        }).toString();
        payload.url = playlist.href;
        const guide = new URL("xmltv.php", server);
        guide.search = new URLSearchParams({
          username: data.username,
          password: data.xcpassword,
        }).toString();
        payload.epg = data.epg || guide.href;
      } else {
        if (data.url || !item?.locked) payload.url = data.url.trim();
        if (data.epg || !item?.locked || item.epg)
          payload.epg = data.epg.trim();
      }
      if (item?.locked) payload.current_password = data.current_password;
      if (data.unlock) payload.password = "";
      else if (data.password) payload.password = data.password;
      const saved = await mutate("/api/list", payload);
      if (state.scope === "tv") {
        await H.refresh();
        if (playerReady() && H.device.active_list === (item?.id ?? saved.id))
          return H.openSelectedPlaylist(H.device.active_list);
      }
      return updateDevice("Playlist salva.");
    }
    if (mode === "unlock" || mode === "delete") {
      const deleting = mode === "delete";
      if(!deleting && state.scope === "tv")return selectTV(item,data.password);
      await mutate(
        "/api/list/" + (deleting ? "delete" : "select"),
        deleting
          ? { id: item.id, current_password: data.password }
          : { id: item.id, password: data.password },
      );
      return updateDevice(deleting ? "Playlist excluída." : "Playlist selecionada.");
    }
    if (mode === "provider-xc" || mode === "provider-url") {
      if (mode === "provider-xc" && state.device?.portal_linked) data.device_key = H.identity?.key;
      await mutate("/api/provider", data);
      if (mode === "provider-xc") {
        await H.refresh();
        if (playerReady()) return H.openSelectedPlaylist(H.device.active_list);
        return H.home();
      }
      state.tab = "lists";
      return updateDevice("Ativação por parceria concluída.");
    }
  }

  async function handle(el, work) {
    const button = el.matches("form")
      ? el.querySelector('button[type="submit"]')
      : el;
    if (button.disabled) return;
    button.disabled = true;
    try {
      await work(el);
    } catch (e) {
      notice(e.message || "Não foi possível concluir a operação.", true);
    } finally {
      button.disabled = false;
    }
  }
  document.addEventListener("click", (e) => {
    const el = e.target.closest(".hp-portal [data-hp]");
    if (el) handle(el, click);
  });
  document.addEventListener("submit", (e) => {
    const form = e.target.closest(".hp-portal form[data-hp-form]");
    if (form) {
      e.preventDefault();
      handle(form, formAction);
    }
  });
  window.showPortal = showPortal;
})();
