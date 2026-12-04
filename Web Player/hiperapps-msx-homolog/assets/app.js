/* HIPERAPPS - portal conectado a API isolada (sem localStorage para credenciais).
   As telas de TV são prévias; o player do usuário é um aplicativo separado. */
(() => {
  'use strict';
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const state = {csrf:'', device:null, lists:[], providers:[], admin:null, selectedPlan:'trial', screen:''};
  const escape = s => String(s ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const show = (el,visible) => el?.classList.toggle('hidden',!visible);
  let toastTimer;
  function toast(msg){
    const el=$('#toast'); if(!el){alert(msg);return;}
    el.textContent=msg;el.classList.add('show');clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>el.classList.remove('show'),6000);
  }
  function api(path,opts={}){
    const method=opts.method||'GET'; const headers={'Accept':'application/json',...(opts.data?{'Content-Type':'application/json'}:{})};
    if(method!=='GET' && state.csrf)headers['x-csrf-token']=state.csrf;
    return fetch(path,{method,credentials:'same-origin',headers,...opts,body:opts.data?JSON.stringify(opts.data):undefined}).then(async r=>{
      let j={};try{j=await r.json()}catch(_){j={}}
      if(!r.ok){const detail=j.detail;throw new Error(typeof detail==='string'?detail:(Array.isArray(detail)?'Verifique os dados preenchidos.':`Falha HTTP ${r.status}`));}
      return j;
    });
  }
  function showScreen(name){
    if(name==='admin' && !state.admin){location.assign('/admin');return;}
    if(name==='portal' && !state.device){location.assign('/login');return;}
    if(!$('#screen-'+name))return;
    $$('.screen').forEach(s=>s.classList.toggle('active',s.id==='screen-'+name));
    if(window.HiperBranding)window.HiperBranding.render();
    state.screen=name; if(name==='portal')showPortal('playlist');
    if(name==='sales')loadSalesPrices();
    window.scrollTo(0,0);
  }
  function showPortal(name){
    if(!state.device)return;
    $$('.portal-panel').forEach(p=>p.classList.toggle('active',p.id==='portal-'+name));
    $$('#screen-portal [data-portal]').forEach(b=>b.classList.toggle('is-active',b.dataset.portal===name));
    if(name==='provider')$('#providerMac').value=state.device.mac;
    if(name==='playlist')fetchLists();
    if(name==='activation')loadPaymentPlans();
  }
  function showAdmin(name){
    if(!state.admin){location.assign('/admin');return;}
    $$('.admin-panel').forEach(p=>p.classList.toggle('active',p.id==='admin-'+name));
    $$('#screen-admin [data-admin]').forEach(b=>b.classList.toggle('is-active',b.dataset.admin===name));
    if(name==='providers')fetchProviders();
    if(name==='licenses')loadAdminDevices();
    if(name==='payments')loadAdminOrders();
    if(name==='config')loadPaymentSettings();
  }
  function deviceView(d){
    state.device=d;
    for(const [id,value] of [['portalMac',d.mac],['activationMac',d.mac],['portalStatus',d.status],['portalExpiry',d.expires||'Sem vencimento'],['activationExpiry',d.expires||'Sem vencimento']]){
      if($('#'+id))$('#'+id).textContent=value;
    }
    $$('#portal-activation .license-summary strong').forEach(el=>{
      if(el.id==='activationMac')return;
      if(el.classList.contains('status-live'))el.textContent=d.status;
    });
    if($('#providerMac'))$('#providerMac').value=d.mac;
    if(d.status==='EXPIRADO')toast('Licença do aplicativo expirada. Consulte os planos ou o administrador.');
  }
  async function refreshMe(){
    const x=await api('/api/me');state.csrf=x.csrf;deviceView(x.device);
    return x;
  }
  async function doLogin(ev){
    ev.preventDefault(); const mac=$('#loginMac').value.trim().toUpperCase();const key=$('#loginKey').value.trim();
    try{
      const x=await api('/api/login',{method:'POST',data:{mac,key}});state.csrf=x.csrf;deviceView(x.device);
      history.replaceState({},'', '/portal');showScreen('portal');await fetchLists();
    }catch(err){toast(err.message)}
  }
  async function logout(){
    try{await api('/api/logout',{method:'POST'})}catch(_){}
    clearTimeout(pixTimer);state.pixOrder=null;state.csrf='';state.device=null;state.admin=null;location.assign('/login');
  }
  async function fetchLists(){
    if(!state.device)return;
    try{state.lists=(await api('/api/playlists')).items;drawLists();}catch(err){toast(err.message)}
  }
  function drawLists(){
    const rows=$('#playlistRows');if(!rows)return;rows.textContent='';
    if($('#playlistCounter'))$('#playlistCounter').textContent=`${state.lists.length} lista(s) cadastrada(s)`;
    if(!state.lists.length){const tr=document.createElement('tr');const td=document.createElement('td');td.colSpan=5;td.textContent='Nenhuma lista cadastrada. Clique em Adicionar M3U.';tr.append(td);rows.append(tr);return;}
    for(const p of state.lists){
      const tr=document.createElement('tr');
      for(const str of [p.name,p.kind.toUpperCase(),p.host||'Fonte privada',p.expired?'LISTA EXPIRADA':'Cadastrada']){
        const td=document.createElement('td');td.textContent=str;tr.append(td);
      }
      const actions=document.createElement('td');
      for(const [text,act,cls] of [['Editar','edit','btn-outline'],['Excluir','delete','btn-red']]){
        const btn=document.createElement('button');btn.type='button';btn.className=cls;btn.textContent=text;
        btn.style.margin='3px';btn.addEventListener('click',()=>playlistAction(act,p.id));actions.append(btn);
      }
      tr.append(actions);rows.append(tr);
    }
  }
  function editVisible(open){show($('#playlistEditor'),open);if(open)$('#playlistEditor').scrollIntoView({behavior:'smooth',block:'center'})}
  function newList(kind){
    $('#playlistEditId').value='';$('#playlistForm').reset();$('#playlistKind').value=kind==='xtream'?'xc':'m3u';
    $('#playlistEditorTitle').textContent='Adicionar playlist';editVisible(true);
  }
  async function playlistAction(action,id){
    const p=state.lists.find(x=>x.id===id);if(!p)return;
    try{
      if(action==='delete'){
        if(!confirm(`Remover a lista “${p.name}”?`))return;
        await api(`/api/playlists/${id}`,{method:'DELETE'});await fetchLists();toast('Lista excluída.');return;
      }
      if(action==='edit'){
        const detail=await api(`/api/playlists/${id}/details`);
        $('#playlistEditId').value=String(id);$('#playlistName').value=p.name;
        $('#playlistKind').value=p.kind;$('#playlistUrl').value=detail.url;
        $('#playlistUsername').value=detail.username||'';$('#playlistPassword').value='';
        $('#playlistEditorTitle').textContent='Editar playlist';editVisible(true);
      }
    }catch(err){toast(err.message)}
  }
  async function savePlaylist(ev){
    ev.preventDefault();const id=$('#playlistEditId').value;
    const data={name:$('#playlistName').value,kind:$('#playlistKind').value,
      url:$('#playlistUrl').value,username:$('#playlistUsername').value,password:$('#playlistPassword').value};
    if(id && !data.password)data.keep_existing_password=true;
    try{await api(id?`/api/playlists/${id}`:'/api/playlists',
                 {method:id?'PUT':'POST',data});editVisible(false);await fetchLists();toast('Playlist salva no servidor.');}
    catch(err){toast(err.message)}
  }
  async function activateProvider(ev){
    ev.preventDefault();const data={mac:$('#providerMac').value.toUpperCase(),
      provider_code:$('#providerCode').value,name:$('#providerPlaylistName').value,url:$('#providerPlaylistUrl').value};
    try{
      const x=await api('/api/provider/activate-with-playlist',{method:'POST',data});
      deviceView(x.device);$('#providerPlaylistName').value='';$('#providerPlaylistUrl').value='';
      const result=$('#providerResult');result.textContent='Provedor validado! Lista salva no servidor e associada ao seu dispositivo.';
      show(result,true);toast('Lista vinculada ao dispositivo.');await fetchLists();
    }catch(err){toast(err.message)}
  }
  async function loadAdmin(){
    const data=await api('/api/admin/overview');state.admin=data;state.csrf=data.csrf;
    if($('#dashboardProviderCount'))$('#dashboardProviderCount').textContent=data.providers_count;
    if($('#kpiClients'))$('#kpiClients').textContent=data.devices_count;
    if($('#kpiActivated'))$('#kpiActivated').textContent=data.active_count;
    if($('#kpiToday'))$('#kpiToday').textContent=data.today_count;
    if($('#trialDays'))$('#trialDays').value=data.trial_days;
    if($('#tmdbEnabled'))$('#tmdbEnabled').value=data.tmdb_enabled?'1':'0';
    if($('#tmdbStatus'))$('#tmdbStatus').textContent=data.tmdb_configured?'TMDB configurada no servidor. O token permanece oculto.':'TMDB ainda sem token configurado.';
    if(data.branding)loadBrandingFields(data.branding);
    state.providers=data.providers;drawProviders();
    if($('#mockChart')){
      const chart=$('#mockChart');chart.textContent='';
      const max=Math.max(1,...data.daily.map(x=>x.count));
      for(const day of data.daily){
        const el=document.createElement('div');el.style.setProperty('--h',`${Math.max(3,day.count/max*100)}%`);
        el.title=`${day.day}: ${day.count} dispositivo(s)`;
        const bar=document.createElement('b'),caption=document.createElement('span');
        caption.textContent=day.day;el.append(bar,caption);chart.append(el);
      }
    }
  }
  async function fetchProviders(){
    try{await loadAdmin()}catch(err){toast(err.message)}
  }
  function drawProviders(){
    const rows=$('#providerRows');if(!rows)return;rows.textContent='';
    for(const p of state.providers){const tr=document.createElement('tr');
      for(const value of [p.code,p.name,p.dns,p.validity_days+' dias','R$ '+(p.price_cents/100).toFixed(2)]){
        const td=document.createElement('td');td.textContent=value;tr.append(td);
      }
      const td=document.createElement('td'), btn=document.createElement('button');btn.className='btn-outline';
      btn.textContent=p.enabled?'Desativar':'Ativar';btn.onclick=async()=>{
        try{await api('/api/admin/providers/'+p.code,{method:'PATCH',data:{enabled:!p.enabled}});await fetchProviders();}
        catch(err){toast(err.message)}
      };td.append(btn);tr.append(td);rows.append(tr);
    }
  }
  async function createProvider(ev){ev.preventDefault();try{
    const x=await api('/api/admin/providers',{method:'POST',data:{
      name:$('#adminProviderName').value,dns:$('#adminProviderDns').value,
      validity_days:Number($('#adminProviderDays').value),
      price_cents:Math.round(Number($('#adminProviderPrice').value)*100)}});
    toast('Provedor criado! ID: '+x.code);$('#adminProviderForm').reset();await fetchProviders();
  }catch(err){toast(err.message)}}
  async function updateTmdb(ev){ev.preventDefault();try{
    const token=$('#tmdbToken').value.trim();
    const data={enabled:$('#tmdbEnabled').value==='1'};if(token)data.token=token;
    const x=await api('/api/admin/tmdb',{method:'PUT',data});
    $('#tmdbToken').value='';toast(x.enabled?'TMDB ativada para todos os clientes.':'TMDB desativada.');await loadAdmin();
  }catch(err){toast(err.message)}}
  function previewBrand(box,url){const img=box.querySelector('[data-brand-preview]');img.style.display=url?'block':'none';if(url)img.src=url;else img.removeAttribute('src');}
  function loadBrandingFields(b){$$('[data-brand-slot]').forEach(box=>{if(box.dataset.dirty==='1')return;const url=b[box.dataset.brandSlot]||'';box.querySelector('[data-brand-url]').value=url.includes('/api/branding/image/')?'':url;previewBrand(box,url);box.querySelector('[data-brand-state]').textContent=url?'Imagem configurada':'Visual padrão';});}
  async function brandPng(file){
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>15*1024*1024)throw new Error('Escolha PNG, JPG ou WEBP de até 15 MB.');
    const object=URL.createObjectURL(file);try{
      const im=new Image();await new Promise((resolve,reject)=>{im.onload=resolve;im.onerror=()=>reject(new Error('Imagem inválida'));im.src=object;});
      if(!im.naturalWidth||!im.naturalHeight||im.naturalWidth*im.naturalHeight>40000000)throw new Error('Dimensões excessivas.');
      const c=document.createElement('canvas');let scale=Math.min(1,1920/Math.max(im.naturalWidth,im.naturalHeight));
      for(let i=0;i<8;i++){c.width=Math.max(1,Math.round(im.naturalWidth*scale));c.height=Math.max(1,Math.round(im.naturalHeight*scale));c.getContext('2d').drawImage(im,0,0,c.width,c.height);const png=c.toDataURL('image/png').split(',')[1];if(png.length<=4*1024*1024)return png;scale*=.75;}
      throw new Error('Não foi possível reduzir a imagem.');
    }finally{URL.revokeObjectURL(object);}
  }
  function initBrandingFields(){
    const form=$('#brandingForm');if(!form)return;form.addEventListener('submit',e=>e.preventDefault());
    $$('[data-brand-slot]').forEach(box=>{
      const file=box.querySelector('[data-brand-file]'),url=box.querySelector('[data-brand-url]'),status=box.querySelector('[data-brand-state]');let local='';
      const clear=()=>{if(local)URL.revokeObjectURL(local);local='';};
      file.addEventListener('change',()=>{clear();box.dataset.dirty='1';if(file.files[0]){url.value='';local=URL.createObjectURL(file.files[0]);previewBrand(box,local);}});
      url.addEventListener('input',()=>{clear();box.dataset.dirty='1';file.value='';try{const u=new URL(url.value);previewBrand(box,u.protocol==='https:'?u.href:'');}catch{previewBrand(box,'');}});
      const save=async reset=>{const buttons=box.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);try{
        if(!reset&&!file.files[0]&&!url.value.trim())throw new Error('Selecione uma imagem ou use Restaurar padrão.');
        status.textContent='Salvando…';const data=reset?{}:file.files[0]?{png:await brandPng(file.files[0])}:{url:url.value.trim()};
        const result=await api('/api/admin/branding/item/'+box.dataset.brandSlot,{method:'PUT',data});clear();file.value='';url.value=result.url.includes('/api/branding/image/')?'':result.url;box.dataset.dirty='0';previewBrand(box,result.url);status.textContent=result.url?'Imagem salva para todos os clientes':'Visual padrão restaurado';toast(status.textContent);if(window.HiperBranding)window.HiperBranding.changed();
      }catch(err){status.textContent=err.message;toast(err.message);}finally{buttons.forEach(b=>b.disabled=false);}};
      box.querySelector('[data-brand-save]').addEventListener('click',()=>save(false));box.querySelector('[data-brand-reset]').addEventListener('click',()=>{if(confirm('Restaurar a imagem padrão?'))save(true);});
    });
  }
  async function updateTrial(ev){ev.preventDefault();try{
    const x=await api('/api/admin/trial',{method:'PUT',data:{days:Number($('#trialDays').value)}});
    toast('Teste grátis: '+x.trial_days+' dia(s) para novos dispositivos.');await loadAdmin();
  }catch(err){toast(err.message)}}
  async function loadAdminDevices(){
    try{const data=await api('/api/admin/devices');const el=$('#adminLicenseStatus');
      el.textContent=data.items.length+' dispositivo(s) no banco';
      if($('#licenseMac') && data.items[0])$('#licenseMac').placeholder=data.items[0].mac;
      const history=$('#transferHistory');if(history){const x=await api('/api/admin/devices/transfers');history.textContent='';for(const t of x.items){const line=document.createElement('p');line.textContent=t.old_mac+' → '+t.new_mac+' • '+t.created_at;history.append(line);}if(!x.items.length)history.textContent='Nenhuma transferência registrada.';}
    }catch(err){toast(err.message)}
  }
  async function lookupTransfer(){
    const field=$('#transferOldMac'),result=$('#transferLookup');
    try{const mac=field.value.trim().toUpperCase();if(!mac)throw new Error('Informe a MAC atual.');
      const x=await api('/api/admin/devices?mac='+encodeURIComponent(mac));const d=x.items[0];
      if(!d)throw new Error('MAC não encontrada.');field.value=d.mac;if($('#transferCurrentMac'))$('#transferCurrentMac').textContent=d.mac;if($('#licenseMac'))$('#licenseMac').value=d.mac;result.textContent=(mac!==d.mac?'MAC anterior localizada. MAC atual: ':'')+d.mac+' • '+d.status+' • '+(d.expires||'Sem vencimento');
    }catch(e){result.textContent=e.message;}
  }
  async function transferMac(ev){
    ev.preventDefault();const button=$('#transferSubmit'),result=$('#transferResult');if(button.disabled)return;
    const old_mac=$('#transferOldMac').value.trim().toUpperCase(),new_mac=$('#transferNewMac').value.trim().toUpperCase(),new_key=$('#transferNewKey').value.trim();
    if(old_mac===new_mac){result.textContent='As MACs devem ser diferentes.';return;}
    if(!confirm('Transferir '+old_mac+' para '+new_mac+'? A instalação anterior será desativada.'))return;
    button.disabled=true;result.textContent='Transferindo…';
    try{const x=await api('/api/admin/devices/transfer',{method:'POST',data:{old_mac,new_mac,new_key}});result.textContent='MAC atualizada: '+x.device.mac+'. Abra o novo aplicativo e verifique a ativação.';$('#transferNewKey').value='';$('#transferOldMac').value=x.device.mac;await loadAdminDevices();}
    catch(e){result.textContent=e.message;}
    finally{button.disabled=false;}
  }
  async function adminLicense(kind){
    if(kind==='trial'){await loadAdminDevices();return;}
    const mac=$('#licenseMac')?.value.trim().toUpperCase();
    if(!mac){toast('Digite a MAC do dispositivo no campo acima.');return;}
    if(!confirm('Conceder licença '+kind+' manualmente a '+mac+' neste ambiente?'))return;
    try{const x=await api('/api/admin/licenses/manual',{method:'POST',data:{mac,kind}});
      $('#adminLicenseStatus').textContent=x.device.status;toast('Licença manual concedida.');
    }catch(err){toast(err.message)}
  }
  async function loadAdminOrders(){
    const wrapper=$('#admin-payments .empty-state');if(!wrapper)return;
    try{const [x,mp]=await Promise.all([api('/api/admin/orders'),api('/api/admin/payments/status')]);wrapper.textContent='';
      const status=document.createElement('p');status.textContent=mp.checkout_enabled?'Mercado Pago: novos pagamentos habilitados.':(mp.configured?'Mercado Pago: novos pagamentos pausados.':'Mercado Pago: configuração incompleta.');wrapper.append(status);
      const prices=document.createElement('p');prices.textContent='Anual: R$ '+((mp.annual_cents||0)/100).toFixed(2)+' · Vitalício: R$ '+((mp.lifetime_cents||0)/100).toFixed(2);wrapper.append(prices);
      const title=document.createElement('h3');title.textContent='Pedidos registrados: '+x.items.length;wrapper.append(title);
      for(const item of x.items){const p=document.createElement('p');p.textContent=`${item.ref} · ${item.plan} · ${item.status} · R$ ${(item.value_cents/100).toFixed(2)}`;wrapper.append(p)}
      if(!x.items.length){const p=document.createElement('p');p.textContent='Nenhum pagamento registrado. Mercado Pago depende das credenciais e HTTPS.';wrapper.append(p)}
    }catch(err){toast(err.message)}
  }
  const moneyBR=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  function applyPrices(p){
    for(const [plan,cents] of [['annual',p.annual_cents],['lifetime',p.lifetime_cents]]){
      const el=$(`[data-sales-price="${plan}"]`);if(el)el.textContent=cents>0?moneyBR.format(cents/100):'A definir';
    }
    const t=$('[data-sales-price="trial"]');if(t)t.textContent=Number(p.trial_days)+' dias';
  }
  async function loadSalesPrices(){try{applyPrices(await api('/api/payments/plans',{cache:'no-store'}));}catch(_){} }
  async function loadPaymentSettings(){
    if(!$('#paymentSettingsForm'))return;
    const button=$('#savePaymentSettings');button.disabled=true;
    try{
      const p=await api('/api/admin/payments/status',{cache:'no-store'});
      $('#mpAnnual').value=p.annual_cents?(p.annual_cents/100).toFixed(2):'';
      $('#mpLifetime').value=p.lifetime_cents?(p.lifetime_cents/100).toFixed(2):'';
      $('#mpEnabled').checked=p.enabled===true;
      if($('#mpPixEnabled'))$('#mpPixEnabled').checked=p.pix_enabled===true;
      $('#mpEnabled').disabled=!(p.access_token&&p.webhook_secret&&p.seller_id&&p.https);
      $('#mpConfigStatus').textContent=(p.access_token&&p.webhook_secret&&p.seller_id&&p.https)?'Credenciais carregadas no servidor. '+(p.checkout_enabled?'Novos pagamentos habilitados.':'Novos pagamentos pausados.'):'Credenciais pendentes. Você já pode salvar os preços.';
      button.disabled=false;
    }catch(e){$('#mpConfigStatus').textContent=e.message;}
  }
  function centsFromInput(el){
    const v=el.value.trim().replace(',','.');
    if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(v))throw new Error('Informe um valor em reais com até duas casas decimais.');
    const [a,b='']=v.split('.');const cents=Number(a)*100+Number(b.padEnd(2,'0'));
    if(cents<1||cents>10000000)throw new Error('Preço fora do limite permitido.');return cents;
  }
  async function savePaymentSettings(ev){
    ev.preventDefault();const button=$('#savePaymentSettings');button.disabled=true;
    try{
      const data={annual_cents:centsFromInput($('#mpAnnual')),lifetime_cents:centsFromInput($('#mpLifetime')),enabled:$('#mpEnabled').checked,pix_enabled:$('#mpPixEnabled')?.checked??false};
      if(data.enabled&&!confirm('Habilitar novos pagamentos reais pelo Mercado Pago? Faça isso apenas após homologação.'))return;
      await api('/api/admin/payments/settings',{method:'PUT',data});toast('Preços e disponibilidade salvos.');await loadPaymentSettings();
    }catch(e){toast(e.message);}finally{button.disabled=false;}
  }
  async function loadPaymentPlans(){
    const btn=$('#simulateActivation'),status=$('#checkoutAvailability');if(!btn||!status)return;
    btn.disabled=true;state.checkoutEnabled=false;status.textContent='Consultando disponibilidade de pagamento…';
    try{const p=await api('/api/payments/plans',{cache:'no-store'});state.pixEnabled=p.pix_enabled===true;state.checkoutEnabled=p.checkout_enabled===true&&state.pixEnabled;state.quotedPrices={annual:p.annual_cents,lifetime:p.lifetime_cents};
      const brl=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
      for(const [plan,cents] of [['annual',p.annual_cents],['lifetime',p.lifetime_cents]]){
        const price=$(`[data-plan="${plan}"] b`);if(price)price.textContent=cents>0?brl.format(cents/100):'A definir';
      }
      const trial=$('[data-plan="trial"] b');if(trial)trial.textContent=Number(p.trial_days)+' DIA(S)';
      status.textContent=state.checkoutEnabled?'Escolha um plano e gere o PIX. A licença é renovada após confirmação.':'PIX indisponível no momento. Consulte o administrador.';
      btn.textContent='Gerar QR Code PIX';
      show($('#pixPayer'),false);
      if(state.device?.status==='VITALICIO')state.checkoutEnabled=false;
      if(!state.pixOrder)restorePix();
      btn.disabled=!state.checkoutEnabled||state.selectedPlan==='trial';
    }catch(e){status.textContent='Não foi possível consultar o pagamento. Tente novamente.';}
  }
  async function checkout(){
    const btn=$('#simulateActivation');if(!state.checkoutEnabled||!state.pixEnabled||!btn||btn.disabled||!['annual','lifetime'].includes(state.selectedPlan))return;
    return createPix();
  }
  async function copyText(text,field){
    try{await navigator.clipboard.writeText(text);toast('Copiado.');}catch(e){field.focus();field.select();try{if(document.execCommand('copy')){toast('Copiado.');return;}}catch(_){}toast('Selecione e copie o texto.');}
  }
  function paidReceipt(order){
    const lifetime=order.license_kind==='lifetime';
    const expiry=lifetime?'SEM VENCIMENTO':(Number.isFinite(order.license_until)&&order.license_until>0?new Date(order.license_until*1000).toLocaleDateString('pt-BR',{timeZone:'America/Sao_Paulo'}):null);
    const field=$('#pixReceiptText');
    field.value=expiry?'APLICATIVO RENOVADO COM SUCESSO. SEU PRÓXIMO VENCIMENTO É '+expiry+'.':'PAGAMENTO APROVADO. Consulte sua licença atual.';
    show($('#pixReceipt'),true);show($('#pixPayDetails'),false);
    $('#pixReceiptCopy').onclick=()=>copyText(field.value,field);
  }
  let pixTimer, pixChecking=false;
  function drawPix(order){
    if(!state.device)return;
    state.pixOrder=order;clearTimeout(pixTimer);show($('#pixBox'),true);
    const status=$('#pixStatus'),image=$('#pixImage'),code=$('#pixCode');
    show($('#pixReceipt'),false);show($('#pixPayDetails'),true);
    if(order.status==='paid'){
      image.removeAttribute('src');image.hidden=true;code.value='';status.textContent='Pagamento aprovado!';
      $('#pixCopy').disabled=true;$('#pixCheck').disabled=true;paidReceipt(order);refreshMe().then(()=>{if(state.device?.status==='VITALICIO'){state.checkoutEnabled=false;$('#simulateActivation').disabled=true;show($('#pixPayer'),false);}}).catch(()=>{});return;
    }
    if(['expired','unavailable'].includes(order.status)){
      image.removeAttribute('src');image.hidden=true;code.value='';status.textContent='PIX indisponível ou expirado. Não pague este código.';$('#pixCopy').disabled=true;$('#pixCheck').disabled=false;$('#pixCheck').onclick=()=>pollPix(order.order_ref);return;
    }
    const text=order.qr_code||'';code.value=text;image.hidden=!order.qr_code_base64;
    if(order.qr_code_base64)image.src='data:image/png;base64,'+order.qr_code_base64;else image.removeAttribute('src');
    status.textContent=moneyBR.format(order.amount_cents/100)+' · '+(order.plan==='annual'?'Anual':'Vitalícia')+' · '+(text?'Aguardando pagamento':'Aguardando geração; consulte o pedido antes de tentar novamente')+' · Expira '+new Date(order.expires_at*1000).toLocaleString('pt-BR');
    $('#pixCopy').disabled=!text;$('#pixCheck').disabled=false;
    $('#pixCopy').onclick=()=>copyText(code.value,code);
    $('#pixCheck').onclick=()=>pollPix(order.order_ref);
    pixTimer=setTimeout(()=>pollPix(order.order_ref),12000);
  }
  async function pollPix(ref){
    if(!state.device||!ref||pixChecking)return;pixChecking=true;clearTimeout(pixTimer);
    try{const r=await api('/api/payments/pix/'+encodeURIComponent(ref),{cache:'no-store'});if(state.device&&state.pixOrder?.order_ref===ref)drawPix(r);}
    catch(e){if(state.device){$('#pixStatus').textContent='Consulta indisponível. Aguardando nova tentativa.';pixTimer=setTimeout(()=>pollPix(ref),20000);}}finally{pixChecking=false;}
  }
  async function restorePix(){
    try{const r=await api('/api/payments/pix/current',{cache:'no-store'});if(r.status!=='none'&&state.device&&!state.pixOrder){drawPix(r);if(r.status!=='paid')pollPix(r.order_ref);}}catch(_){}
  }
  async function createPix(){
    const btn=$('#simulateActivation');if(state.checkoutBusy)return;
    state.checkoutBusy=true;btn.disabled=true;
    try{const order=await api('/api/payments/pix',{method:'POST',data:{plan:state.selectedPlan,quoted_cents:state.quotedPrices?.[state.selectedPlan]}});drawPix(order);}
    catch(e){toast(e.message);restorePix();}finally{state.checkoutBusy=false;btn.disabled=!state.checkoutEnabled||state.selectedPlan==='trial';}
  }

  function settings(name){
    const names={general:'Informação Geral',player:'Player de Vídeo',mode:'Modo do App',language:'Idioma / Language',
      parental:'Controle Parental',watched:'Limpar Assistidos',cache:'Limpar Cache'};
    $$('#screen-settings [data-setting]').forEach(b=>b.classList.toggle('is-active',b.dataset.setting===name));
    if($('#settingHeading'))$('#settingHeading').textContent=names[name]||'Configurações';
    if($('#settingCaption'))$('#settingCaption').textContent='Configurações do player disponíveis no aplicativo. Esta seção é uma representação visual.';
    if($('#settingContent'))$('#settingContent').innerHTML=`<div class="settings-card"><h3>${escape(names[name]||'Configurações')}</h3><p>As configurações reais são gerenciadas no aplicativo HIPERAPPS instalado na TV.</p><p><a href="https://hiperapps-tv.thrivingmalt1.chatgpt.site/" target="_blank" rel="noopener">Abrir seu aplicativo HIPERAPPS ↗</a></p></div>`;
  }
  document.addEventListener('click', async ev=>{
    const screen=ev.target.closest('[data-screen]');
    if(screen){if(screen.dataset.screen==='login' && state.device)await logout();else showScreen(screen.dataset.screen);return;}
    const portal=ev.target.closest('[data-portal]');if(portal){showPortal(portal.dataset.portal);return;}
    const admin=ev.target.closest('[data-admin]');if(admin){showAdmin(admin.dataset.admin);return;}
    const nw=ev.target.closest('[data-newlist]');if(nw){newList(nw.dataset.newlist);return;}
    const plan=ev.target.closest('[data-plan]');if(plan){state.selectedPlan=plan.dataset.plan;$$('[data-plan]').forEach(b=>b.classList.toggle('selected-plan',b===plan));const btn=$('#simulateActivation');if(btn)btn.disabled=!state.checkoutEnabled||state.selectedPlan==='trial';return;}
    const lic=ev.target.closest('[data-license]');if(lic){adminLicense(lic.dataset.license);return;}
    const buy=ev.target.closest('[data-buy]');if(buy){state.selectedPlan=buy.dataset.buy;showScreen('login');toast('Entre com MAC e chave para escolher este plano.');return;}
    const tv=ev.target.closest('[data-tv]');if(tv){tv.dataset.tv==='lists'?showScreen('portal'):toast('O player completo está no aplicativo HIPERAPPS já publicado.');return;}
    const setting=ev.target.closest('[data-setting]');if(setting){settings(setting.dataset.setting);return;}
    const segment=ev.target.closest('[data-segment]');if(segment){$$(`[data-segment="${segment.dataset.segment}"]`).forEach(b=>b.classList.toggle('pick',b===segment));return;}
  });
  const bind=(id,event,fn)=>{const el=$('#'+id);if(el)el.addEventListener(event,fn)};
  bind('macTransferForm','submit',transferMac);bind('findTransferMac','click',lookupTransfer);
  bind('loginForm','submit',doLogin); bind('playlistForm','submit',savePlaylist);
  bind('providerForm','submit',activateProvider);bind('adminProviderForm','submit',createProvider);initBrandingFields();
  bind('paymentSettingsForm','submit',savePaymentSettings);bind('trialForm','submit',updateTrial);bind('tmdbForm','submit',updateTmdb);bind('simulateActivation','click',checkout);
  bind('cancelEditor','click',()=>editVisible(false));bind('cancelEditor2','click',()=>editVisible(false));
  bind('loginMac','input',ev=>{ev.target.value=ev.target.value.toUpperCase()});
  bind('loginKey','input',ev=>{ev.target.value=ev.target.value.replace(/\D/g,'').slice(0,6)});
  bind('providerCode','input',ev=>{ev.target.value=ev.target.value.replace(/\D/g,'').slice(0,6)});
  bind('providerMac','input',ev=>{ev.target.value=ev.target.value.toUpperCase()});
  async function init(){
    const page=location.pathname;
    if(page==='/painel'){
      try{await loadAdmin();showScreen('admin');}catch(_){location.assign('/admin');}
    }else if(page==='/portal'){
      try{await refreshMe();showScreen('portal');await fetchLists()}catch(_){location.assign('/login')}
    }else if(page==='/vendas'){showScreen('sales')}
    else if(page==='/tv'){showScreen('tv')}
    else if(page==='/settings'){showScreen('settings');settings('general')}
    else showScreen('login');
  }
  init().catch(err=>toast(err.message));
  window.addEventListener('focus',()=>{if(state.screen==='sales')loadSalesPrices();if(state.screen==='portal'&&$('#portal-activation')?.classList.contains('active')&&!state.checkoutBusy)loadPaymentPlans();});
})();
