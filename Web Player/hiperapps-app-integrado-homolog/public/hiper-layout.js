/* HIPER_R94_VOD_RETURN_20261124 | HIPER_EXACT_LAYOUT_20261122_V1: TV categories, lists, preview and real EPG. */
(() => {
  "use strict";
  if (!window.H?.api || typeof window.showCatalog !== "function") return;
  const prior = window.showCatalog;
  const titles = {live:"TV ao vivo",films:"Filmes",series:"Séries",all:"Lista M3U completa"};
  const esc = v => H.esc(String(v ?? ""));
  const pic = u => /^https?:\/\//i.test(u || "") ? esc(u) : "";
  const current = r => !!r?.isConnected;
  const $ = (r, s) => r.querySelector(s);
  const clock = n => new Date(n*1000).toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
  let releaseView = () => {};
  let generation = 0, video = null, hls = null, ts = null, saveVideo = null;
  let playbackAttempt = 0, startTimer, licenseTimer;
  const favKey = () => "hiperapps.favorites."+(H.device?.mac || "");
  const histKey = () => "hiperapps.history."+(H.device?.mac || "");
  function stored(key) {try {const v=JSON.parse(localStorage.getItem(key)||"[]"); return Array.isArray(v)?v:[];}catch{return [];}}
  function stop() {
    playbackAttempt++;
    clearTimeout(startTimer);
    clearInterval(licenseTimer);
    if (saveVideo) {try{saveVideo();}catch{}}
    saveVideo=null;
    if(hls){hls.destroy();hls=null;}
    if(ts){try{ts.pause();ts.unload();ts.detachMediaElement();ts.destroy();}catch{}ts=null;}
    if(video){try{video.pause();video.removeAttribute("src");video.load();}catch{} video=null;}
  }
  window.addEventListener("pagehide", stop);
  new MutationObserver(()=>{if(video&&!video.isConnected)stop();})
    .observe(document.documentElement,{subtree:true,childList:true});
  const alertMsg = (r,t) => {const e=$(r,".hp-exact-alert"); if(e){e.textContent=t||"";e.hidden=!t;}};

  let globalBranding=null, fetchingBranding=false;
  const originalMarks=new WeakMap();
  const favicon=document.querySelector('link[rel="icon"]');
  const originalFavicon=favicon && favicon.getAttribute('href');
  function safeBrandUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}}
  function applyBrandingElements(){
    if(!globalBranding)return;
    const globalLogo=safeBrandUrl(globalBranding.logo_url);
    const marks=document.querySelectorAll('.brand,.hp-mark,.hp-rotate-brand,.foot em');
    marks.forEach(el=>{
      const loading=el.closest('.loading,.hp-r02-loading');
      const source=globalLogo || safeBrandUrl(loading?globalBranding.loading_logo_url:
        el.closest('.hp103-brand')?globalBranding.activation_logo_url:'');
      function restore(){
        if(originalMarks.has(el)){
          el.innerHTML=originalMarks.get(el);
          originalMarks.delete(el);
          el.classList.remove('hp-custom-mark');
        }
      }
      if(!source){
        delete el.dataset.hpBrandSource;
        restore();
        return;
      }
      if(el.dataset.hpBrandSource===source)return;
      if(!originalMarks.has(el))originalMarks.set(el,el.innerHTML);
      el.dataset.hpBrandSource=source;
      const img=document.createElement('img');
      img.className=loading?'hp-custom-loading-logo':'hp-custom-brand-logo';
      img.alt='Logo';img.referrerPolicy='no-referrer';
      img.onload=()=>{
        if(el.dataset.hpBrandSource!==source)return;
        el.textContent='';el.appendChild(img);el.classList.add('hp-custom-mark');
      };
      img.onerror=()=>{if(el.dataset.hpBrandSource===source)restore();};
      img.src=source;
    });
  }
  function renderBranding(){
    if(!globalBranding)return;
    const logo=safeBrandUrl(globalBranding.logo_url);
    const bg=safeBrandUrl(globalBranding.background_url);
    const vertical=safeBrandUrl(globalBranding.background_vertical_url);
    const background=bg||(matchMedia('(orientation: portrait)').matches?vertical:'');
    const root=document.documentElement;
    function setImage(prop,url){
      if(url)root.style.setProperty(prop,'url('+JSON.stringify(url)+')');
      else root.style.removeProperty(prop);
    }
    setImage('--hp-custom-background',background);
    document.body.classList.toggle('hp-custom-background',!!background);
    setImage('--hp-loading-background',safeBrandUrl(globalBranding.loading_background_url)||background);
    const activation=safeBrandUrl(globalBranding.activation_background_url);
    setImage('--hp-activation-background',activation);
    H.tvBranding={logo:logo||safeBrandUrl(globalBranding.activation_logo_url),background:activation};
    if(favicon)favicon.setAttribute('href',logo||originalFavicon);
    applyBrandingElements();
    window.dispatchEvent(new Event('hiper-branding'));
  }
  async function applyGlobalBranding(){
    if(fetchingBranding || document.hidden)return;
    fetchingBranding=true;
    try{
      const r=await fetch('https://ativar.hiperapps.online/api/branding',{mode:'cors',credentials:'omit',cache:'no-store'});
      if(!r.ok)return;
      const next=await r.json();
      if(!next || typeof next!=='object' || Array.isArray(next))return;
      globalBranding=next;
      try{localStorage.setItem('hiperapps.visual.branding',JSON.stringify(next));}catch{}
      renderBranding();
    }catch{}finally{fetchingBranding=false;}
  }
  try{globalBranding=JSON.parse(localStorage.getItem('hiperapps.visual.branding')||'null');renderBranding();}catch{}
  new MutationObserver(applyBrandingElements).observe(document.getElementById('content'),{childList:true,subtree:true});
  applyGlobalBranding();
  const brandOrientation=matchMedia('(orientation: portrait)');if(brandOrientation.addEventListener)brandOrientation.addEventListener('change',renderBranding);else if(brandOrientation.addListener)brandOrientation.addListener(renderBranding);
  window.addEventListener('focus',applyGlobalBranding);
  window.addEventListener('pageshow',applyGlobalBranding);
  document.addEventListener('visibilitychange',applyGlobalBranding);
  window.setInterval(applyGlobalBranding,60000);
  window.showCatalog = async function(kind="all",options={}) {
    releaseView();
    if (!Object.prototype.hasOwnProperty.call(titles, kind)) return prior(kind);
    if (!H.token || !H.device?.active || !H.device?.active_list) return H.home();
    const expected = options.playlist ?? H.device.active_list;
    const api = (action, params={}, body) => H.api("/api/catalog/"+action+"?"+new URLSearchParams({...params,playlist:expected}),body);
    const seq=++generation;
    stop();
    H.page(titles[kind],
      '<div class="hp-exact-layout">'+
      '<aside class="hp-exact-cats"><strong>CATEGORIAS'+(kind==="live"?' DE CANAIS':'')+'</strong><div class="hp-exact-groups"></div><button class="hp-exact-moregroups" hidden>Mais categorias</button><div class="hp-exact-shortcuts" role="group" aria-label="Filtros"><button data-hp-group-mode="all">Todas as categorias</button><button data-hp-group-mode="favorites">☆ Favoritos</button></div></aside>'+
      '<section class="hp-exact-center"><div class="hp-exact-filter"><form class="hp-exact-search"><input aria-label="Buscar títulos" placeholder="Buscar canais, filmes ou séries…" type="search"><button>Buscar</button></form></div><div class="hp-exact-info"><strong class="hp-exact-group-title">Todos</strong><small class="hp-exact-list-title"></small></div><div class="hp-exact-items" role="list"></div><div class="hp-exact-pages" hidden><button class="hp-exact-prev" hidden></button><button class="hp-exact-next" hidden></button></div></section>'+
      '<aside class="hp-exact-details"><button class="hp-player-back" hidden>Voltar aos canais</button><div class="hp-exact-visual"><div class="hp-exact-placeholder">Selecione um '+(kind==='live'?'canal':'título')+'</div></div><div class="hp-exact-type"></div><h2 class="hp-exact-name">Selecione um título</h2><p class="hp-exact-desc">Veja os detalhes informados pela sua playlist.</p><div class="hp-exact-epg" hidden></div><div class="hp-exact-alert" role="status" hidden></div>'+(kind==='live'?'':'<div class="hp-vod-actions-r05">')+'<button class="hp-exact-favorite" hidden>☆ Favoritar</button><button class="hp-vod-reminder" hidden>'+(kind==='live'?'Lembrar de assistir':'Agendar')+'</button>'+(kind==='live'?'':'</div>')+'</aside></div>'+
      '<div class="hp-r02-loading" role="status"><span class="brand hp-r02-brand">HIPER<b>APPS</b></span><span class="hp-r02-spinner" aria-hidden="true"></span><h2>Carregando sua playlist</h2><p class="hp-r02-progress">Preparando catálogo…</p><button class="hp-r02-switch" type="button">Trocar playlist</button><button class="hp-r02-retry" type="button" hidden>Tentar novamente</button></div><div class="hp-exact-status" role="status"></div><button class="hp-exact-refresh" hidden>Atualizar lista</button>'
    );
    const root=document.querySelector(".hp-exact-layout");
    if(!root)return;
    root.classList.add(kind==='live'?'hp-exact-live':'hp-exact-vod');
    root.closest(".shell")?.classList.add("hp-exact-shell");
    const head=root.closest(".shell")?.querySelector(".subhead");
    if(head){
      const span=document.createElement("span");span.className="hp-exact-connected";span.textContent="Conectado • "+(H.device?.mac||"");head.append(span);
      const switchList=document.createElement("button");switchList.type="button";switchList.className="subback hp-exact-switch";
      switchList.textContent="Trocar playlist";switchList.onclick=()=>window.showPortal("playlist");head.append(switchList);
    }
    const details=$(root,".hp-exact-details");
    const itemsBox=$(root,".hp-exact-items");
    const isLive=kind==='live';
    itemsBox.classList.toggle('hp-exact-channels',isLive);
    const statusBox=root.parentNode.querySelector(".hp-exact-status");
    const retry=root.parentNode.querySelector(".hp-exact-refresh");
    let playlist=null, category=null, term="", onlyFav=false, cursor=0, next=null, loadIndex=0, selected=null;
    const loading=root.parentNode.querySelector('.hp-r02-loading');
    const progress=loading.querySelector('.hp-r02-progress');
    const loadRetry=loading.querySelector('.hp-r02-retry');
    const catalogShell=root.closest('.hp-exact-shell');
    catalogShell.classList.add('hp-catalog-wait');
    const loadScreen=(message,error=false)=>{catalogShell.classList.add('hp-catalog-wait');root.hidden=true;loading.hidden=false;loading.classList.toggle('hp-r02-error',error);progress.textContent=message;loading.querySelector('h2').textContent=error?'Não foi possível carregar a lista':'Carregando sua playlist';loadRetry.hidden=!error;};
    root.hidden=true;
    loading.querySelector('.hp-r02-switch').onclick=()=>window.showPortal('playlist');
    loadRetry.onclick=()=>retry.click();
    let groupsCursor=0, moreGroups=false, groupLoading=false, groupAvailable=null;
    let dueTimer, pollTimer;
    let tailPosition=0, available=0, version=null;
    let filmsLoading=false, armedFilm=null;
    let filmsRequest=0, choiceRequest=0, selectionRequest=0;

    let filmsCheckPending=false, reopenAfterPlayback=false;

    function checkFilmsScroll(){
      if(!alive() || root.hidden || filmsLoading || next==null)return;
      if(itemsBox.scrollTop + itemsBox.clientHeight >= itemsBox.scrollHeight - 240) load(false);
    }

    function scheduleFilmsCheck(){
      if(filmsCheckPending)return;
      filmsCheckPending=true;
      requestAnimationFrame(()=>{
        filmsCheckPending=false;
        checkFilmsScroll();
      });
    }
    const alive=()=>current(root)&&generation===seq;
    const setStatus=t=>{if(alive())statusBox.textContent=t||"";};
    function favorite(item) {
      const rows=stored(favKey()),on=rows.some(x=>x.id===item.id&&String(x.playlist)===String(playlist));
      const update=on?rows.filter(x=>!(x.id===item.id&&String(x.playlist)===String(playlist))):[{id:item.id,playlist},...rows];
      localStorage.setItem(favKey(),JSON.stringify(update));
      return !on;
    }
    function isFav(item){return stored(favKey()).some(x=>x.id===item.id&&String(x.playlist)===String(playlist));}
    function visual(item) {
      const v=$(details,'.hp-exact-visual');v.replaceChildren();
      const url=pic(item.logo);
      if(url){const img=document.createElement('img');img.alt='Capa';img.loading='lazy';img.referrerPolicy='no-referrer';img.src=item.logo;img.onerror=()=>img.remove();v.append(img);}
      else v.textContent='Imagem não informada pela playlist';
    }
    const back=$(details,'.hp-player-back');
    let returnScroll=null;
    function rememberReturn(){
      returnFocus=document.activeElement;
      if(!isLive)returnScroll=[itemsBox, $(root,'.hp-exact-groups'), details, root.closest('.shell'), document.scrollingElement].filter(Boolean).map(el=>[el,el.scrollLeft,el.scrollTop]);
    }
    let returnFocus=null, lastStart=0, lastItem=null, guideTimer, vodFullscreenEntered=false, closingPlayer=false;
    function closePlayer(){
      if(back.hidden)return;
      if(closingPlayer)return; closingPlayer=true;
      if(!isLive){
        const fs=document.fullscreenElement||document.webkitFullscreenElement;
        if(fs && (fs===details || details.contains(fs))){try{(document.exitFullscreen||document.webkitExitFullscreen)?.call(document)?.catch?.(()=>{});}catch{}}
      }
      stop();back.hidden=true;details.classList.toggle('hp-player-open',false);
      alertMsg(root,'');
      // R9.4: VOD nunca deixa um video morto/preview na ficha ao sair.
      // Reconstrui sempre o poster do item selecionado e preserva catalogo/scroll.
      if(selected)visual(selected);
      lastItem=null; vodFullscreenEntered=false;
      if(isLive)returnFocus?.focus?.();
      else {
        const positions=returnScroll;returnScroll=null;armedFilm=null;
        returnFocus?.focus?.({preventScroll:true});
        const restore=()=>{if(alive()&&back.hidden)positions?.forEach(([el,x,y])=>{el.scrollLeft=x;el.scrollTop=y;});};
        restore();requestAnimationFrame(restore);
      }
      closingPlayer=false;
      if(reopenAfterPlayback && alive())reopen();
    }
    back.onclick=closePlayer;
    const onFullscreenChange=()=>{
      const fs=document.fullscreenElement||document.webkitFullscreenElement;
      if(fs && !back.hidden && selected?.kind!=='live')vodFullscreenEntered=true;
      else if(!fs && vodFullscreenEntered && !back.hidden && selected?.kind!=='live')closePlayer();
    };
    document.addEventListener('fullscreenchange',onFullscreenChange);
    document.addEventListener('webkitfullscreenchange',onFullscreenChange);
    details.addEventListener?.('keydown',event=>{
      if(!back.hidden && ['Escape','Backspace','GoBack','BrowserBack'].includes(event.key)){
        event.preventDefault();event.stopPropagation();closePlayer();
      }
    });
    async function select(item, preview=true) {
      if(selected===item){if(preview && isLive && (!video || video.error || lastItem!==item))play(item,{preview:true});return true;}
      const click=++selectionRequest, choice=choiceRequest;
      if(H.parental && !(await H.parental(item.group_name)))return false;
      if(!alive() || click!==selectionRequest || choice!==choiceRequest)return false;
      const ticket=++loadIndex;selected=item;clearTimeout(guideTimer);stop();
      itemsBox.querySelectorAll('.hp-selected').forEach(b=>b.classList.remove('hp-selected'));
      itemsBox.querySelectorAll('[data-hp-pos="'+Number(item.pos)+'"]').forEach(b=>b.classList.add('hp-selected'));
      $(details,'.hp-exact-name').textContent=item.name;
      $(details,'.hp-exact-type').textContent=isLive?'TV AO VIVO':item.group_name;
      const desc=$(details,'.hp-exact-desc');
      desc.hidden=isLive;
      desc.textContent=isLive?'':(item.synopsis||(item.kind==='unknown'?'Tipo não informado pela playlist.':'Carregando sinopse…'));
      $(details,'.hp-exact-favorite').hidden=false;
      const reminder=$(details,'.hp-vod-reminder');reminder.hidden=!['films','series'].includes(item.kind);
      if(['films','series'].includes(item.kind) && !item.synopsis){
        api('metadata',{id:item.id,pos:item.pos}).then(meta=>{
          if(alive()&&ticket===loadIndex)desc.textContent=meta.synopsis||'Sinopse não disponível para este título.';
        }).catch(()=>{if(alive()&&ticket===loadIndex)desc.textContent='Sinopse não disponível para este título.';});
      }
      {const fb=$(details,'.hp-exact-favorite'),on=isFav(item);fb.textContent=on?'★ Favorito':'☆ Favoritar';fb.classList.toggle('hp-favorite-on',on);}
      const guide=$(details,'.hp-exact-epg');guide.replaceChildren();guide.hidden=item.kind!=='live';
      visual(item);
      alertMsg(root,'');
      if(item.kind==='live'){
        // R6: o stream ganha prioridade. O EPG entra depois, sem disputar a abertura do canal.
        guide.textContent='';
        if(preview && isLive)play(item,{preview:true});
        guideTimer=setTimeout(()=>{if(alive()&&ticket===loadIndex)updateGuide(item,ticket,guide);},1200);
      }
      return true;
    }
    function epgDayLabel(ts){
      const d=new Date(ts*1000),today=new Date(),tomorrow=new Date(Date.now()+86400000);
      const key=d.toLocaleDateString('pt-BR'),todayKey=today.toLocaleDateString('pt-BR'),tomorrowKey=tomorrow.toLocaleDateString('pt-BR');
      const weekday=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'][d.getDay()];
      const date=d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'});
      return {day:weekday,date:(key===todayKey?'Hoje · ':key===tomorrowKey?'Amanhã · ':'')+date};
    }
    async function fetchGuide(item,ticket){
      const now=Math.floor(Date.now()/1000),end=new Date(now*1000);end.setHours(0,0,0,0);end.setDate(end.getDate()+7);const cutoff=Math.floor(end.getTime()/1000);
      let after=0,data=[],pending=false,pages=0;
      while(pages<16){
        const result=await api('epg',{id:item.id,pos:item.pos,after,limit:100});
        if(!alive()||ticket!==loadIndex)return {cancelled:true,programmes:[]};
        if(result.pending){pending=true;break;}
        const batch=(result.programmes||[]).filter(p=>p.start<cutoff&&(p.stop>now||(!p.stop&&p.start>=now)));
        data.push(...batch);pages++;
        if(result.next==null||result.next>=cutoff||!(result.programmes||[]).length)break;
        after=result.next;
      }
      const unique=[],seen=new Set();
      for(const p of data.sort((a,b)=>a.start-b.start)){
        const key=p.start+'|'+p.stop+'|'+p.title;if(seen.has(key))continue;seen.add(key);unique.push(p);
      }
      return {pending,programmes:unique,now};
    }
    async function scheduleProgramme(item,programme,button){
      button.disabled=true;
      try{
        await H.api('/api/schedules',{item_id:item.id,start:programme.start,stop:programme.stop,mode:'reminder'});
        button.textContent='Agendado ✓';button.classList.add('hp-scheduled');
        H.toast?.('Programa agendado.');
      }catch(e){H.toast?.(e.message||'Não foi possível agendar.');button.disabled=false;}
    }
    function openEpgScheduleModal(item,programmes,now){
      document.querySelector('.hp-epg-modal')?.remove();
      const modal=document.createElement('div');modal.className='hp-epg-modal';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-label','Agendar programação');
      modal.innerHTML='<div class="hp-epg-modal-card"><div class="hp-epg-modal-head"><div><small>GUIA DE PROGRAMAÇÃO</small><h3>Agendar programação</h3><p class="hp-epg-channel"></p></div><button class="hp-epg-modal-close" aria-label="Fechar">×</button></div><div class="hp-epg-day-tabs" role="tablist"></div><div class="hp-epg-modal-list"></div></div>';
      document.body.append(modal);modal.querySelector('.hp-epg-channel').textContent=item.name;
      const future=programmes.filter(p=>p.start>now),tabs=modal.querySelector('.hp-epg-day-tabs'),list=modal.querySelector('.hp-epg-modal-list');
      const groups=[],byDay=new Map();
      const day=new Date(now*1000);day.setHours(0,0,0,0);
      for(let i=0;i<7;i++){const d=new Date(day);d.setDate(d.getDate()+i);const key=d.toLocaleDateString('pt-BR');const group={key,label:epgDayLabel(d.getTime()/1000),items:[]};groups.push(group);byDay.set(key,group);}
      for(const p of future){const group=byDay.get(new Date(p.start*1000).toLocaleDateString('pt-BR'));if(group)group.items.push(p);}
      const renderDay=(group,btn)=>{
        [...tabs.children].forEach(x=>{x.classList.toggle('active',x===btn);x.setAttribute('aria-selected',String(x===btn));});list.replaceChildren();
        if(!group.items.length){const p=document.createElement('p');p.className='hp-epg-modal-empty';p.textContent='Sem programação futura fornecida para esta data.';list.append(p);}
        for(const p of group.items){
          const row=document.createElement('article');row.className='hp-epg-modal-program';
          const info=document.createElement('div');info.className='hp-epg-modal-info';
          const time=document.createElement('span');time.className='hp-epg-modal-time';time.textContent=clock(p.start)+(p.stop?' – '+clock(p.stop):'');
          const title=document.createElement('strong');title.textContent=p.title;info.append(time,title);
          if(p.description){const d=document.createElement('p');d.textContent=p.description;info.append(d);}
          const ag=document.createElement('button');ag.className='hp-epg-modal-schedule';ag.textContent=p.stop?'Agendar':'Sem horário final';ag.disabled=!p.stop;ag.onclick=()=>scheduleProgramme(item,p,ag);
          row.append(info,ag);list.append(row);
        }
      };
      if(!groups.length){list.innerHTML='<div class="hp-epg-modal-empty">Nenhuma programação futura disponível no EPG deste canal.</div>';}
      groups.forEach((g,i)=>{const b=document.createElement('button');b.className='hp-epg-day-tab';const name=document.createElement('span'),date=document.createElement('small');name.textContent=g.label.day;date.textContent=g.label.date;b.append(name,date);b.setAttribute('role','tab');b.onclick=()=>renderDay(g,b);tabs.append(b);if(i===0)renderDay(g,b);});
      const close=()=>{modal.remove();document.querySelector('.hp-open-epg-schedule')?.focus?.();};modal.querySelector('.hp-epg-modal-close').onclick=close;modal.onclick=e=>{if(e.target===modal)close();};modal.onkeydown=e=>{
        if(e.key==='Escape'||e.key==='Backspace'){e.preventDefault();e.stopPropagation();close();return;}
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        const buttons=[...modal.querySelectorAll('button:not(:disabled)')],focused=document.activeElement;
        if(!buttons.includes(focused)){buttons[0]?.focus();return;}
        const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight',direction=e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1;
        if(focused.classList.contains('hp-epg-day-tab')&&horizontal){const days=[...tabs.children],i=days.indexOf(focused);const next=days[i+direction];if(next){next.focus();next.click();next.scrollIntoView({block:'nearest',inline:'nearest'});}return;}
        if(focused.classList.contains('hp-epg-day-tab')&&e.key==='ArrowDown'){(list.querySelector('button:not(:disabled)')||modal.querySelector('.hp-epg-modal-close')).focus();return;}
        if(focused.classList.contains('hp-epg-modal-schedule')&&e.key==='ArrowUp'&&focused===list.querySelector('button:not(:disabled)')){tabs.querySelector('.active')?.focus();return;}
        const next=buttons[buttons.indexOf(focused)+direction];if(next){next.focus();next.scrollIntoView({block:'nearest',inline:'nearest'});}
      };
      modal.querySelector('.hp-epg-modal-close').focus();
    }
    async function updateGuide(item, ticket, guide) {
      clearTimeout(guideTimer);guide.replaceChildren();
      const loading=document.createElement('p');loading.className='hp-epg-loading';loading.textContent='Carregando programação…';guide.append(loading);
      try{
        const result=await fetchGuide(item,ticket);if(result.cancelled)return;
        guide.replaceChildren();
        if(result.pending){guide.textContent='O guia será liberado ao concluir a importação.';return;}
        const unique=result.programmes,now=result.now;
        if(!unique.length){const msg=document.createElement('p');msg.textContent='Programação indisponível para este canal.';guide.append(msg);}
        const current=unique.find(p=>p.start<=now&&p.stop>now),next=unique.find(p=>p.start>now);
        const label=document.createElement('strong');label.className='hp-epg-summary-title';label.textContent='PROGRAMAÇÃO';guide.append(label);
        for(const pair of [['AGORA',current],['A SEGUIR',next]]){
          const p=pair[1];if(!p)continue;const box=document.createElement('div');box.className='hp-epg-summary';
          const small=document.createElement('small');small.textContent=pair[0];const b=document.createElement('b');b.textContent=clock(p.start)+(p.stop?' – '+clock(p.stop):'')+' • '+p.title;box.append(small,b);guide.append(box);
        }
        const open=document.createElement('button');open.className='hp-open-epg-schedule';open.textContent='📅 Agendar programação';open.onclick=()=>openEpgScheduleModal(item,unique,now);guide.append(open);
        const on=current,delay=on?Math.max(30,Math.min(300,on.stop-now+1)):120;guideTimer=setTimeout(()=>{if(alive()&&ticket===loadIndex)updateGuide(item,ticket,guide);},delay*1000);
      }catch(e){if(alive()&&ticket===loadIndex)guide.textContent='Programação indisponível no momento.';}
    }
    function openReminderDialog(){
      if(!selected||selected.kind==='live')return;
      const old=document.querySelector('.hp-reminder-modal');if(old)old.remove();
      const modal=document.createElement('div');modal.className='hp-reminder-modal';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-label','Lembrar de assistir');
      const tomorrow=new Date(Date.now()+24*3600*1000),date=tomorrow.toISOString().slice(0,10),time='20:00';
      modal.innerHTML='<div class="hp-reminder-card"><button class="hp-reminder-close" aria-label="Fechar">×</button><small>LEMBRETE</small><h3>Lembrar de assistir</h3><p class="hp-reminder-title"></p><div class="hp-reminder-fields"><label>Data<input class="hp-reminder-date" type="date"></label><label>Hora<input class="hp-reminder-time" type="time" step="300"></label></div><div class="hp-reminder-actions"><button class="hp-reminder-cancel">Cancelar</button><button class="hp-reminder-save">Salvar lembrete</button></div><p class="hp-reminder-error" hidden></p></div>';
      document.body.append(modal);modal.querySelector('.hp-reminder-title').textContent=selected.name;modal.querySelector('.hp-reminder-date').value=date;modal.querySelector('.hp-reminder-time').value=time;
      const close=()=>{modal.remove();$(details,'.hp-vod-reminder')?.focus?.();};modal.querySelector('.hp-reminder-close').onclick=close;modal.querySelector('.hp-reminder-cancel').onclick=close;
      modal.onclick=e=>{if(e.target===modal)close();};modal.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();close();}};
      modal.querySelector('.hp-reminder-save').onclick=async()=>{const err=modal.querySelector('.hp-reminder-error'),save=modal.querySelector('.hp-reminder-save'),dv=modal.querySelector('.hp-reminder-date').value,tv=modal.querySelector('.hp-reminder-time').value,d=new Date(dv+'T'+tv);if(!dv||!tv||!Number.isFinite(d.getTime())||d.getTime()<=Date.now()){err.textContent='Escolha uma data e hora futuras.';err.hidden=false;return;}save.disabled=true;err.hidden=true;try{await H.api('/api/schedules/vod',{item_id:selected.id,start:Math.floor(d.getTime()/1000)});H.toast?.('Lembrete salvo.');close();}catch(e){err.textContent=e.message||'Não foi possível salvar o lembrete.';err.hidden=false;save.disabled=false;}};
      modal.querySelector('.hp-reminder-date').focus();
    }
    $(details,'.hp-vod-reminder').onclick=openReminderDialog;
    function render(list,append=false) {
      if(!alive())return;

      if(!append)itemsBox.replaceChildren();
      const fragment=document.createDocumentFragment();
      const favoriteIds=new Set(isLive ? stored(favKey()).filter(x=>String(x.playlist)===String(playlist)).map(x=>x.id) : []);
      for(const item of list){
        const row=document.createElement('div');row.className=isLive?'hp-exact-channel':'hp-exact-movie';
        row.dataset.hpId=item.id;row.dataset.hpPos=String(item.pos);
        if(selected && selected.pos===item.pos)row.classList.add('hp-selected');
        const pick=document.createElement('button');pick.className='hp-exact-pick';pick.dataset.hpId=item.id;pick.dataset.hpPos=String(item.pos);
        const img=pic(item.logo)?'<img alt="" loading="lazy" referrerpolicy="no-referrer" src="'+pic(item.logo)+'">':'';
        pick.innerHTML='<span class="hp-exact-poster">'+img+'</span><span class="hp-exact-title"><b>'+esc(item.name)+'</b><small>'+esc(item.group_name)+'</small></span>'+(isLive?'<span aria-hidden="true">›</span>':'');
        const image=pick.querySelector('img');if(image)image.onerror=()=>image.remove();
        pick.onclick=async()=>{
          if(isLive){
            if(selected===item && video && lastItem===item)play(item,{fullscreen:true});
            else await select(item,true);
            return;
          }
          if(['films','series'].includes(item.kind) || ['films','series'].includes(kind)){
            if(armedFilm===item && selected===item){
              armedFilm=null;
              play(item,{fullscreen:true});
            }else{
              armedFilm=null;
              if(await select(item,false))armedFilm=item;
            }
            return;
          }
          if(await select(item,false))play(item,{fullscreen:true});
        };
        pick.ondblclick=event=>{event.preventDefault();};row.append(pick);
        if(isLive){const fav=document.createElement('button');fav.className='hp-exact-star';const favOn=favoriteIds.has(item.id);fav.textContent=favOn?'★':'☆';fav.classList.toggle('hp-favorite-on',favOn);fav.title=favOn?'Remover dos favoritos':'Favoritar';fav.onclick=()=>{favorite(item);const on=isFav(item);fav.textContent=on?'★':'☆';fav.classList.toggle('hp-favorite-on',on);fav.title=on?'Remover dos favoritos':'Favoritar';};row.append(fav);}
        fragment.append(row);
      }
      itemsBox.append(fragment);
    }
    // The API orders groups and items by original source position. Keep selection
    // explicit, including when a provider uses the same label as a UI shortcut.
    function markGroup(){
      root.querySelectorAll('[data-hp-group-mode]').forEach(b=>{
        const on=onlyFav?b.dataset.hpGroupMode==='favorites':category!==null&&(
          category===''?b.dataset.hpGroupMode==='all':b.dataset.hpGroupMode==='source'&&b.dataset.hpGroup===category);
        b.classList.toggle('hp-active',on);
      });
    }
    function reopen(){
      return window.showCatalog(kind,{playlist, group:category, favorites:onlyFav, term,
        visibleGroups:$(root,'.hp-exact-groups').childElementCount});
    }
    function matchingCatalog(result){
      if(result.version===version && String(result.playlist)===String(playlist))return true;
      if(alive())reopen();
      return false;
    }
    async function groups(fromStart=false) {
      if(groupLoading)return;groupLoading=true;
      try {
        const fetchPage=after=>api('groups',{kind,after,limit:50});
        let after=fromStart?0:groupsCursor;
        let result=await fetchPage(after);
        if(!alive()||!matchingCatalog(result))return;
        if(after && result.partial && result.available!==groupAvailable){
          // A later batch can introduce an earlier-ranked group in this type.
          after=0;result=await fetchPage(0);
          if(!alive()||!matchingCatalog(result))return;
        }
        groupAvailable=result.available;
        const wrap=$(root,'.hp-exact-groups');
        const focused=wrap.contains(document.activeElement) ? document.activeElement.dataset.hpGroup : undefined;
        if(after===0)wrap.querySelectorAll('[data-hp-group-mode="source"]').forEach(button=>button.remove());
        for(const g of result.groups||[]){const b=document.createElement('button');b.textContent=g;b.dataset.hpGroupMode='source';b.dataset.hpGroup=g;b.onclick=()=>choose(g);wrap.append(b);}
        markGroup();
        if(after===0 && focused!==undefined){
          const target=Array.from(wrap.querySelectorAll('[data-hp-group-mode="source"]')).find(button=>button.dataset.hpGroup===focused);
          if(target)target.focus();
        }
        groupsCursor=result.last ?? result.next ?? after;
        moreGroups=result.next!=null;
        $(root,'.hp-exact-moregroups').hidden=!moreGroups;
        return true;
      } catch(e){alertMsg(root,'Categorias indisponíveis: '+e.message);}finally{groupLoading=false;}
    }
    async function choose(g,favorites=false){
      const choice=++choiceRequest;
      if(g && H.parental&&!(await H.parental(g)))return;
      if(!alive() || choice!==choiceRequest)return;
      onlyFav=favorites;category=g;$(root,'.hp-exact-group-title').textContent=onlyFav?'Favoritos':g||'Todas as categorias';
      markGroup();
      itemsBox.scrollTop=0;
      return await load(true);
    }
    async function load(reset=false){
      if(category===null || (filmsLoading&&!reset))return;
      const request=++filmsRequest;
      filmsLoading=true;
      if(reset){
        ++loadIndex;++selectionRequest;clearTimeout(guideTimer);tailPosition=0;
        cursor=0;next=null;selected=null;lastItem=null;armedFilm=null;
        $(details,'.hp-exact-name').textContent='Selecione um título';
        $(details,'.hp-exact-type').textContent='';
        $(details,'.hp-exact-desc').textContent='';
        $(details,'.hp-exact-epg').hidden=true;
        $(details,'.hp-exact-favorite').hidden=true;
        $(details,'.hp-vod-reminder').hidden=true;
        $(details,'.hp-exact-visual').textContent=isLive?'Selecione um canal':'Selecione um título';
        alertMsg(root,'');
        back.hidden=true;details.classList.remove('hp-player-open');
        stop();
        itemsBox.replaceChildren();
      }
      setStatus('Carregando títulos…');
      try{
        const appendFilms=!reset;
        const params={kind,after:appendFilms ? tailPosition : cursor,limit:36};if(category)params.group=category;if(term)params.q=term;
        let result;
        if(onlyFav){
          const pins=stored(favKey()).filter(x=>String(x.playlist)===String(playlist));
          const begin=reset?0:cursor;
          const ids=pins.slice(begin,begin+36).map(x=>x.id);
          result=ids.length ? await api('items',{kind,ids:ids.join(','),q:term,limit:100}) : {items:[]};
          result.next=begin+36<pins.length ? begin+36 : null;
        }else result=await api('items',params);
        if(!alive()||request!==filmsRequest)return;
        if(Object.prototype.hasOwnProperty.call(result,"version")&&!matchingCatalog(result))return;
        const rows=result.items||[];
        const oldCursor=params.after;
        if(rows.length && !onlyFav)tailPosition=rows[rows.length-1].pos;
        next=result.next;
        if(!onlyFav&&next!=null&&String(next)===String(oldCursor))next=null;
        if(onlyFav && next!=null)cursor=next;
        if(appendFilms&&!rows.length&&!onlyFav)next=null;
        render(rows,appendFilms);
        if(appendFilms && !onlyFav)cursor=tailPosition;
        setStatus(itemsBox.childElementCount?'':'Nenhum conteúdo encontrado.');
        if(isLive&&!selected&&rows.length && !/(adult|xxx|18\s*\+|er[oó]tic)/i.test((rows[0].group_name||''))) await select(rows[0],false);
        return true;
      }catch(e){
        if(alive()&&request===filmsRequest){
          setStatus('Erro: '+e.message);
          next=null;
        }
      }finally{
        if(alive()&&request===filmsRequest){
          filmsLoading=false;
          scheduleFilmsCheck();
        }
      }
    }
    $(root,'[data-hp-group-mode="all"]').onclick=()=>choose('');
    $(root,'[data-hp-group-mode="favorites"]').onclick=()=>choose('',true);
    $(root,'.hp-exact-moregroups').onclick=()=>groups();
    {
      const pages=$(root,'.hp-exact-pages');
      pages.querySelectorAll('button').forEach(b=>b.hidden=true);
      itemsBox.addEventListener('scroll',scheduleFilmsCheck,{passive:true});
    }
    $(root,'.hp-exact-search').onsubmit=e=>{e.preventDefault();term=$(root,'.hp-exact-search input').value.trim();load(true);};
    retry.onclick=async()=>{retry.disabled=true;try{await api('refresh',{}, {});if(alive())await syncView();}catch(e){if(alive()){if(opened)setStatus(e.message);else loadScreen(e.message,true);}}finally{retry.disabled=false;}};
    async function play(item,options={}){
      if(lastItem===item && video && !options.preview && !video.error){
        if(back.hidden)rememberReturn();
        back.hidden=false; details.classList.toggle('hp-player-open',true);back.focus?.();
        video.muted=false;video.defaultMuted=false;video.volume=1;
        if(video.readyState>0)video.play().catch(()=>alertMsg(root,'Pressione Play nos controles do vídeo.'));
        if(options.fullscreen){
          const target=isLive?$(details,'.hp-exact-visual'):details;
          try{(target.requestFullscreen||target.webkitRequestFullscreen)?.call(target)?.catch?.(()=>{});}catch{}
        }
        return;
      }
      if(lastItem===item && Date.now()-lastStart<650)return;
      lastItem=item;lastStart=Date.now();
      const preview=!!options.preview && item.kind==='live';
      if(!preview){
        if(back.hidden)rememberReturn();
        back.hidden=false;
        details.classList.toggle('hp-player-open',true);
        back.focus?.();
      }else{
        back.hidden=true;
        details.classList.toggle('hp-player-open',false);
      }
      const target=$(details,'.hp-exact-visual');stop();
      const v=document.createElement('video');v.controls=true;v.playsInline=true;v.autoplay=true;v.muted=false;v.defaultMuted=false;v.volume=1;v.style.objectFit=preview?'cover':(H.playerFit?.()||'contain');
      target.replaceChildren(v);video=v;
      if(!isLive)v.addEventListener('webkitendfullscreen',()=>{if(video===v&&!back.hidden)closePlayer();});
      // VOD: fullscreen e solicitado ainda dentro do clique do usuario,
      // antes de qualquer await/requisicao de rede, para respeitar a politica do navegador.
      if(options.fullscreen && !preview){
        const screen=isLive?target:details;
        const fs=screen.requestFullscreen||screen.webkitRequestFullscreen||screen.msRequestFullscreen;
        try{const r=fs?.call(screen);r?.catch?.(()=>{});}catch{}
      }
      const attempt=playbackAttempt;
      const isCurrent=()=>alive() && playbackAttempt===attempt && selected?.id===item.id;
      const report=text=>{if(isCurrent()){clearTimeout(startTimer);alertMsg(root,text);if(text)lastItem=null;}};
      // Sem aviso de abertura: o vídeo aparece assim que o primeiro frame chega.
      alertMsg(root,'');
      startTimer=setTimeout(()=>{if(isCurrent())alertMsg(root,'Aguardando resposta do provedor de vídeo…');},12000);
      try {
        const full=await api('play',{id:item.id,pos:item.pos});if(!isCurrent())return;
        if(full.playlist!==playlist)throw Error('A playlist selecionada mudou.');
        if(!(/^(?:https?:\/\/|\/media\/)/i.test(full.url||'')))throw Error('Endereço de vídeo inválido.');
        const prior=stored(histKey()).find(x=>x.id===item.id&&String(x.playlist)===String(playlist));
        const save=()=>{
          if(!v.currentSrc||!v.readyState)return;
          const offset=item.kind==='live'||v.ended?0:Math.floor(v.currentTime)||0;
          localStorage.setItem(histKey(),JSON.stringify([{id:item.id,playlist,offset},...stored(histKey()).filter(x=>!(x.id===item.id&&String(x.playlist)===String(playlist)))].slice(0,100)));
        };saveVideo=save;
        let last=0;v.ontimeupdate=()=>{if(Date.now()-last>15000){last=Date.now();save();}};
        v.onplaying=()=>{report('');save();};v.onpause=save;v.onended=save;
        v.onloadedmetadata=()=>{if(item.kind!=='live'&&prior?.offset>10&&isFinite(v.duration)&&prior.offset<v.duration-5)v.currentTime=prior.offset;};
        let checking=false;
        licenseTimer=setInterval(async()=>{
          if(checking||!isCurrent())return;
          checking=true;
          try {
            const check=await api('play',{id:item.id,pos:item.pos});
            if(check.playlist!==playlist)throw Error('A playlist selecionada mudou.');
          } catch(e){if(isCurrent()){report(e.message);stop();}}
          finally{checking=false;}
        },60000);
        await H.startMedia(v, full, isCurrent, report, (newHls,newTs)=>{hls=newHls;ts=newTs;});
      }catch(e){if(isCurrent())lastItem=null;report(e.message||'Falha ao reproduzir.');}
    }
    let opened=false, retried=false, firstPollDelay=150;
    const sourceMessage=state=>String(state.message||'').replace(/^Erro:\s*/,'');
    function poll(){
      clearTimeout(pollTimer);
      if(!alive())return;
      pollTimer=setTimeout(syncView,opened?1000:firstPollDelay);
      firstPollDelay=Math.min(1000,firstPollDelay*2);
    }
    async function syncView(){
      if(!alive())return;
      try{
        const state=await api('status');
        if(!alive())return;
        if(String(state.playlist)!==String(expected)){
          loadScreen('O servidor não confirmou a playlist selecionada. Escolha a playlist novamente.',true);
          loadRetry.hidden=true;retry.hidden=true;return;
        }
        const waiting=['loading','queued'].includes(state.status)||state.partial;
        const count=Number(state.available ?? state.amount ?? 0);
        if(opened && state.version!==version){
          if(video && state.version){reopenAfterPlayback=true;return;}
          await reopen();return;
        }
        const grew=count>available;
        playlist=state.playlist;version=state.version;available=count;
        $(root,'.hp-exact-list-title').textContent=state.name||'';
        retry.hidden=waiting;
        if(waiting && (!version || !count)){
          loadScreen('Preparando sua playlist…');poll();return;
        }
        if(state.status==='error'&&!count){
          if(options.retryFailed&&!retried){retried=true;loadScreen('Tentando carregar a lista novamente…');await api('refresh',{}, {});poll();return;}
          loadScreen(sourceMessage(state)||'Falha na importação. Tente novamente.',true);return;
        }
        if(!count||!version){loadScreen('A lista não possui títulos disponíveis.',true);return;}
        if(!opened){
          if(state.partial && category!==null && !grew){poll();return;}
          const grouped=await groups(true);if(!alive())return;
          if(!grouped){loadScreen('Não foi possível carregar as categorias. Tente novamente.',true);return;}
          const nav=$(root,'.hp-exact-groups');
          const first=nav.querySelector('[data-hp-group-mode="source"]');
          let initial=kind==='all' || options.group==='' ? '' : first?.dataset.hpGroup || '';
          if(options.group){
            const containsSaved=()=>Array.from(nav.children).some(b=>b.dataset.hpGroup===options.group);
            // Restore the pages already opened before a generation change.
            while(!containsSaved() && moreGroups && nav.childElementCount<(options.visibleGroups||0)){
              if(!(await groups())||!alive())break;
            }
            if(!alive())return;
            if(containsSaved())initial=options.group;
            else if(moreGroups){
              // A refresh can move the selected group much further into the list.
              // An indexed exact lookup keeps its content open without scanning every page.
              const found=await api('items',{kind,group:options.group,limit:1});
              if(!alive()||!matchingCatalog(found))return;
              if(found.items.length)initial=options.group;
            }
          }
          term=options.term||'';$(root,'.hp-exact-search input').value=term;
          const loaded=await choose(initial,options.favorites===true);if(!alive())return;
          if(category!==null&&!loaded){loadScreen(statusBox.textContent||'Não foi possível carregar os títulos.',true);return;}
          if(state.partial && category!==null && !itemsBox.childElementCount){
            loadScreen('Preparando os títulos desta seção…');poll();return;
          }
          opened=true;catalogShell.classList.remove('hp-catalog-wait');loading.hidden=true;root.hidden=false;scheduleFilmsCheck();
          if(category===null)setStatus('Selecione uma categoria da sua lista.');
        }else if(state.partial && grew){
          if(groupAvailable!==count)await groups(true);
          if(!alive())return;
          if(next==null && !onlyFav && !filmsLoading){
            next=tailPosition;
            scheduleFilmsCheck();
          }
        }
        if(state.status==='error')setStatus('Atualização indisponível. Exibindo o último catálogo válido.');
        if(waiting)poll();
      }catch(e){if(alive()){if(opened){setStatus(e.message);poll();}else loadScreen(e.message||'Não foi possível abrir o catálogo.',true);retry.hidden=false;}}
    }

    if(kind==='films'||kind==='series')dueTimer=setInterval(async()=>{if(!alive())return;try{const due=await H.api('/api/schedules/vod/due');for(const row of due.items||[])H.toast?.('Lembrete: assistir '+row.title);}catch{}},15000);
    const cleanup=()=>{
      clearInterval(dueTimer);clearTimeout(guideTimer);clearTimeout(pollTimer);stop();
      document.removeEventListener('fullscreenchange',onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange',onFullscreenChange);
      observer.disconnect();releaseView=()=>{};
    };
    const observer=new MutationObserver(()=>{if(!current(root))cleanup();});
    observer.observe(document.getElementById('content'),{childList:true,subtree:true});
    releaseView=cleanup;
    if(options.refreshSelected){
      try{await api('refresh',{},{});}
      catch(e){if(alive())loadScreen(e.message,true);return;}
    }
    await syncView();
  };
})();
