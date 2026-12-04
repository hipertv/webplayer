(()=>{
'use strict';
const panel=document.getElementById('hb-business');
function mountDashboard(panel, prefix) {
  'use strict';
  const $ = s => panel.querySelector(s);
  const el = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = String(text); return n; };
  const roles = {admin:'Admin Principal',ultra:'Ultra Master',master:'Master',reseller:'Revenda',sub:'Sub Revenda'};
  const modes = {dns:'DNS',active:'MACs ativos',unlimited:'Ilimitado'};
  const statuses = {ATIVA:'Ativa',ATIVO:'Ativo',BLOQUEADA:'Bloqueada',BLOQUEADO:'Bloqueado',EXPIRADA:'Expirada',EXPIRADO:'Expirado',ARQUIVADA:'Arquivada',ARQUIVADO:'Arquivado',BLOQUEADA_POR_SUPERIOR:'Bloqueada pelo superior',BLOQUEADO_POR_DNS_OU_SUPERIOR:'DNS ou superior indisponível'};
  const money = v => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(v/100);
  const date = v => v ? new Date(v*1000).toLocaleString('pt-BR') : 'Sem prazo';
  const datetime = v => { if(!v) return '';const d = new Date(v*1000);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16); };
  const ints = (obj, fields) => { for(const k of fields) obj[k] = Number(obj[k]); return obj; };
  let data, tab='accounts', term='', includeArchived=false, busy=false;
  async function api(path, body) {
    const options={credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}};
    if(body !== undefined) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json','X-Hiper-Request':'1'},body:JSON.stringify(body)});
    const response=await fetch(prefix+path,options);
    let result;try { result=await response.json(); } catch { throw Error('O servidor não retornou uma resposta válida. Recarregue a página.'); }
    if(!response.ok) throw Error(result.error || result.detail || 'Não foi possível concluir.');
    return result;
  }
  function message(text) { $('#hb-message').textContent=text; }
  async function run(fn) { try { message(''); await fn(); } catch(error) { message(error.message || 'Falha ao executar a operação.'); } }
  const ownerName = id => data.accounts.find(a=>a.id===id)?.username || 'Conta superior';
  const children = () => data.accounts.filter(a=>a.id!==data.me.id&&!a.archived_at);
  const ownerOptions = () => data.accounts.filter(a=>a.effective).map(a=>[a.id,a.username+' · '+roles[a.role]]);
  function planOptions(ownerId, exactRole) {
    const owner=data.accounts.find(a=>a.id===Number(ownerId)) || data.me;
    return data.plans.filter(p=>p.enabled && (exactRole ? p.role===exactRole : Object.keys(roles).indexOf(p.role)>Object.keys(roles).indexOf(owner.role))
      && (owner.mode==='unlimited'||(p.mode===owner.mode&&p.capacity<=owner.capacity)))
      .map(p=>[p.id,roles[p.role]+' · '+p.name+' · '+money(p.price_cents)+' / '+p.days+' dias']);
  }
  function replaceOptions(input,options) { input.textContent='';for(const [value,label] of options){ const o=el('option',label);o.value=value;input.append(o); } }
  function field(form,spec) {
    const label=el('label',spec.label),input=el(spec.options?'select':'input');input.name=spec.name;
    if(spec.options) replaceOptions(input,spec.options);else input.type=spec.type||'text';
    input.required=spec.required!==false;
    if(spec.value!==undefined) input.value=spec.value;
    if(spec.min!==undefined) input.min=spec.min;
    if(spec.max!==undefined) input.max=spec.max;
    if(spec.maxlength) input.maxLength=spec.maxlength;
    if(input.type==='password'){input.autocomplete='new-password';input.minLength=12;input.maxLength=256;}
    label.append(input);form.append(label);return input;
  }
  function makeForm(container,title,fields,handler,options={}) {
    const section=el('section');section.className='hb-form-section';section.append(el('h2',title));
    if(options.note) section.append(el('p',options.note));
    const form=el('form');for(const spec of fields) field(form,spec);
    const submit=el('button',options.submit||'Salvar');submit.type='submit';form.append(submit);
    if(options.cancel){const cancel=el('button','Cancelar');cancel.type='button';cancel.className='hb-secondary';cancel.onclick=options.cancel;form.append(cancel);}
    form.onsubmit=event=>{event.preventDefault();if(busy)return;run(async()=>{busy=true;submit.disabled=true;try{await handler(Object.fromEntries(new FormData(form)));}finally{busy=false;submit.disabled=false;}});};
    section.append(form);container.append(section);return form;
  }
  function edit(title, fields, action, transform=x=>x, note='') {
    const editor=$('#hb-editor');editor.textContent='';editor.hidden=false;
    const f=makeForm(editor,title,fields,async value=>{await api('/'+action,transform(value));editor.hidden=true;await refresh();message('Alteração salva.');},{note,cancel:()=>{editor.hidden=true;editor.textContent='';}});
    editor.scrollIntoView({block:'start',behavior:'smooth'});f.querySelector('input,select')?.focus();return f;
  }
  function action(label, handler, secondary=true) {
    const b=el('button',label);b.type='button';if(secondary)b.className='hb-secondary';
    b.onclick=()=>{if(busy)return;run(async()=>{busy=true;b.disabled=true;try{await handler();}finally{busy=false;b.disabled=false;}});};return b;
  }
  function actions(...buttons){const group=el('div');group.className='hb-actions';buttons.filter(Boolean).forEach(b=>group.append(b));return group;}
  function toggle(kind,row){return action(row.enabled?'Bloquear':'Habilitar',async()=>{await api('/toggle',{kind,id:row.id,enabled:row.enabled?0:1});await refresh();message('Status atualizado. Os limites de toda a árvore foram conferidos.');});}
  function archive(kind,row){return action('Excluir / arquivar',async()=>{const label=kind==='accounts'?'a conta e toda a árvore abaixo, incluindo DNS e clientes':kind==='dns'?'a DNS e seus clientes':'o cliente';
    if(!window.confirm('Arquivar '+label+'? Os acessos serão bloqueados e o histórico será preservado.'))return;
    await api('/archive',{kind,id:row.id,cascade:true});await refresh();message('Registro arquivado. O histórico foi preservado.');});}
  function restore(kind,row){return action('Restaurar bloqueado',async()=>{await api('/restore',{kind,id:row.id});await refresh();message('Restaurado e mantido bloqueado. Habilite após conferir prazo e limite.');});}
  function table(container,headers,rows){const wrap=el('div');wrap.className='scroll';const t=el('table'),head=el('tr');for(const h of headers)head.append(el('th',h));const thead=el('thead');thead.append(head);t.append(thead);const body=el('tbody');for(const row of rows){const tr=el('tr');for(const v of row){const td=el('td');if(v instanceof Node)td.append(v);else td.textContent=v;tr.append(td);}body.append(tr);}t.append(body);wrap.append(t);container.append(wrap);if(!rows.length)container.append(el('p','Nenhum registro encontrado.'));}
  function searchable(row){return (!row.archived_at||includeArchived)&&(!term||JSON.stringify(row).toLocaleLowerCase('pt-BR').includes(term));}
  function rowStatus(row){const tag=el('span',statuses[row.status]||row.status||'');tag.className='hb-badge '+(row.effective||row.active?'hb-active':'hb-inactive');return tag;}
  function toolbar(w){const bar=el('div');bar.className='hb-toolbar';const search=el('input');search.type='search';search.placeholder='Buscar nesta aba';search.setAttribute('aria-label','Buscar registros');search.value=term;
    search.onchange=()=>{term=search.value.trim().toLocaleLowerCase('pt-BR');render();};bar.append(search);
    if(['accounts','dns','clients'].includes(tab)){const lab=el('label'),cb=el('input');cb.type='checkbox';cb.checked=includeArchived;cb.onchange=()=>{includeArchived=cb.checked;render();};lab.append(cb,document.createTextNode('Mostrar arquivados'));bar.append(lab);}
    bar.append(action('Atualizar',refresh));w.append(bar);}
  function newAccount(w){if(data.me.role==='sub')return;const owners=ownerOptions().filter(([id])=>data.accounts.find(a=>a.id===id).role!=='sub');if(!owners.length)return;
    const form=makeForm(w,'Criar conta',[
      {name:'parent_id',label:'Conta superior',options:owners},
      {name:'username',label:'Usuário',maxlength:48},
      {name:'password',label:'Senha inicial (mínimo 12 caracteres)',type:'password'},
      {name:'plan_id',label:'Nível e plano',options:planOptions(owners[0][0])}
    ],async d=>{await api('/accounts',ints(d,['parent_id','plan_id']));await refresh();message('Conta criada. Envie o usuário e a senha ao parceiro por um canal privado.');},{note:'O limite é compartilhado com os superiores. A criação respeita o nível e o modelo contratados.'});
    form.elements.parent_id.onchange=()=>replaceOptions(form.elements.plan_id,planOptions(form.elements.parent_id.value));
  }
  function editAccount(a){const fields=[{name:'username',label:'Usuário',value:a.username,maxlength:48},{name:'expires',label:'Vencimento',type:'datetime-local',value:datetime(a.expires)}];
    const parents=ownerOptions().filter(([id])=>id!==a.id&&Object.keys(roles).indexOf(data.accounts.find(x=>x.id===id).role)<Object.keys(roles).indexOf(a.role));
    fields.push({name:'parent_id',label:'Conta superior',options:parents,value:a.parent_id});
    fields.push({name:'plan_id',label:'Nível e plano',options:[[0,'Manter contrato atual'],...planOptions(a.parent_id)],value:0});
    const form=edit('Editar '+a.username,fields,'account-edit',d=>{const r={id:a.id,username:d.username,parent_id:Number(d.parent_id),expires:Math.floor(new Date(d.expires).getTime()/1000)};if(Number(d.plan_id))r.plan_id=Number(d.plan_id);return r;},'As sessões desta conta e de seus dependentes serão encerradas. O servidor impede ciclos e mudanças que excedam os limites.');
    form.elements.parent_id.onchange=()=>replaceOptions(form.elements.plan_id,[[0,'Manter contrato atual'],...planOptions(form.elements.parent_id.value)]);
  }
  function renewAccount(a){const parent=data.accounts.find(x=>x.id===a.parent_id);edit('Renovar '+a.username,[{name:'plan_id',label:'Plano',options:planOptions(parent?.id,a.role),value:a.plan_id}],'renew',d=>({id:a.id,plan_id:Number(d.plan_id)}),'Renovação manual: adiciona o prazo do plano, limitado ao vencimento dos superiores. Esta ação não confirma pagamento.');}
  function renderAccounts(w){newAccount(w);table(w,['Conta / superior','Nível','Uso / limite','Vencimento','Status','Gerenciar'],data.accounts.filter(searchable).map(a=>{
    const controls=a.id===data.me.id?'Sua conta':a.archived_at?restore('accounts',a):actions(action('Editar',()=>editAccount(a)),action('Renovar',()=>renewAccount(a)),toggle('accounts',a),action('Redefinir senha',()=>edit('Redefinir senha de '+a.username,[{name:'password',label:'Nova senha',type:'password'}],'password-reset',d=>({id:a.id,password:d.password}),'A senha não é exibida depois de salva. As sessões da árvore serão encerradas.')),archive('accounts',a));
    return [a.username+' / '+(a.parent_id?ownerName(a.parent_id):'Principal'),roles[a.role],(a.usage?.dns||0)+' DNS · '+(a.usage?.active||0)+' MACs / '+(a.mode==='unlimited'?'Ilimitado':a.capacity+' '+modes[a.mode]),date(a.expires),rowStatus(a),controls];}));}
  function renderDNS(w){makeForm(w,'Cadastrar DNS',[{name:'owner_id',label:'Conta responsável',options:ownerOptions()},{name:'url',label:'Origem HTTP(S)',type:'url',maxlength:300}],async d=>{await api('/dns',ints(d,['owner_id']));await refresh();message('DNS criada com código de provedor exclusivo.');},{note:'A ativação pelo aplicativo exige uma DNS com HTTPS válido e credenciais aceitas pelo provedor.'});
    table(w,['Conta','DNS','Código de provedor','Clientes','Status','Gerenciar'],data.dns.filter(searchable).map(r=>[ownerName(r.owner),r.url,r.code,r.clients_count,r.archived_at?'Arquivada':r.effective?'Ativa':r.enabled?'Superior indisponível':'Bloqueada',r.archived_at?restore('dns',r):actions(action('Editar',()=>edit('Editar DNS',[{name:'url',label:'Origem HTTP(S)',type:'url',value:r.url}],'dns-edit',d=>({id:r.id,url:d.url}))),toggle('dns',r),action('Trocar código',async()=>{if(!window.confirm('Trocar o código desta DNS? O código anterior deixará de funcionar.'))return;await api('/dns-edit',{id:r.id,rotate_code:true});await refresh();}),archive('dns',r))]));}
  function renderClients(w){const opts=data.dns.filter(d=>d.effective).map(d=>[d.id,d.url+' · '+ownerName(d.owner)]);
    if(opts.length)makeForm(w,'Cadastrar cliente por MAC',[{name:'mac',label:'MAC',maxlength:17},{name:'dns_id',label:'DNS responsável',options:opts},{name:'days',label:'Validade em dias',type:'number',value:30,min:1,max:3650}],async d=>{ints(d,['dns_id','days']);d.owner_id=data.dns.find(x=>x.id===d.dns_id).owner;await api('/clients',d);await refresh();message('MAC cadastrado. Várias listas do mesmo aparelho continuam contando como um MAC.');});
    else w.append(el('p','Cadastre ou habilite uma DNS para adicionar clientes.'));
    table(w,['MAC','Conta / DNS','Vencimento','Status','Gerenciar'],data.clients.filter(searchable).map(r=>[r.mac,ownerName(r.owner)+' / '+(data.dns.find(x=>x.id===r.dns_id)?.url||r.dns_id),date(r.expires),rowStatus(r),r.archived_at?restore('clients',r):actions(action('Editar',()=>edit('Editar cliente',[{name:'mac',label:'MAC',value:r.mac,maxlength:17},{name:'dns_id',label:'DNS da mesma conta',options:data.dns.filter(x=>x.owner===r.owner&&x.effective).map(x=>[x.id,x.url]),value:r.dns_id},{name:'expires',label:'Vencimento',type:'datetime-local',value:datetime(r.expires)}],'client-edit',d=>({id:r.id,mac:d.mac,dns_id:Number(d.dns_id),expires:Math.floor(new Date(d.expires).getTime()/1000)}))),action('Renovar',()=>edit('Renovar MAC',[{name:'days',label:'Dias adicionais',type:'number',value:30,min:1,max:3650}],'client-edit',d=>({id:r.id,days:Number(d.days)}))),toggle('clients',r),archive('clients',r))]));}
  function renderPlans(w){if(data.me.role==='admin'){const form=makeForm(w,'Criar ou editar plano',[
    {name:'id',label:'Plano',options:[[0,'Novo plano'],...data.plans.map(p=>[p.id,roles[p.role]+' · '+p.name])]},
    {name:'name',label:'Nome',maxlength:80},{name:'role',label:'Nível',options:Object.entries(roles).slice(1)},
    {name:'mode',label:'Modelo',options:Object.entries(modes)},{name:'capacity',label:'Limite (0 para ilimitado)',type:'number',value:10,min:0},
    {name:'price',label:'Preço em R$',type:'number',value:'0',min:0},{name:'days',label:'Dias',type:'number',value:30,min:1,max:3650},
    {name:'enabled',label:'Disponível no site',options:[[1,'Sim'],[0,'Não']]}
  ],async d=>{d.price_cents=Math.round(Number(d.price)*100);delete d.price;await api('/plans',ints(d,['id','capacity','price_cents','days','enabled']));await refresh();message('Catálogo atualizado. Os contratos existentes mantêm os limites contratados até renovação ou edição.');},{note:'Os preços publicados usam o mesmo catálogo do administrador. Alterar o catálogo não muda contratos já concedidos.'});
    form.elements.price.step='0.01';form.elements.id.onchange=()=>{const p=data.plans.find(x=>x.id===Number(form.elements.id.value));if(p){for(const key of ['name','role','mode','capacity','days','enabled'])form.elements[key].value=p[key];form.elements.price.value=(p.price_cents/100).toFixed(2);}};}
    table(w,['Nível','Plano','Limite','Preço / prazo','Status'],data.plans.filter(searchable).map(p=>[roles[p.role],p.name,p.mode==='unlimited'?'Ilimitado':p.capacity+' '+modes[p.mode],money(p.price_cents)+' / '+p.days+' dias',p.enabled?'Disponível':'Desabilitado']));}
  function renderInvitations(w){if(data.me.role!=='sub'){const owners=ownerOptions().filter(([id])=>data.accounts.find(a=>a.id===id).role!=='sub');const form=makeForm(w,'Criar link de indicação',[
      {name:'owner_id',label:'Conta superior',options:owners},{name:'plan_id',label:'Plano do convidado',options:planOptions(owners[0]?.[0])},
      {name:'test_days',label:'Dias de teste',type:'number',value:2,min:1,max:90},{name:'valid_days',label:'Validade do link em dias',type:'number',value:7,min:1,max:90},
      {name:'max_uses',label:'Máximo de cadastros',type:'number',value:1,min:1,max:10000},{name:'message',label:'Mensagem de boas-vindas',required:false,maxlength:300}
    ],async d=>{const r=await api('/invitations',ints(d,['owner_id','plan_id','test_days','valid_days','max_uses']));await refresh();const share=$('#hb-editor');share.hidden=false;share.append(el('h2','Link criado'));share.append(el('p','Copie agora. O código completo não fica armazenado no servidor.'));
      const input=el('input');input.readOnly=true;input.value=location.origin+'/revendas?convite='+encodeURIComponent(r.token);input.setAttribute('aria-label','Link de indicação');share.append(input,action('Copiar link',async()=>{await navigator.clipboard.writeText(input.value);message('Link copiado.');}));input.focus();input.select();},{note:'O convite cria uma conta de teste, sem cobrança. Plano, limites e vencimentos continuam subordinados à conta superior.'});
      form.elements.owner_id.onchange=()=>replaceOptions(form.elements.plan_id,planOptions(form.elements.owner_id.value));}
    table(w,['Conta','Plano','Teste','Usos','Validade','Ação'],(data.invitations||[]).filter(searchable).map(r=>[ownerName(r.owner),data.plans.find(p=>p.id===r.plan_id)?.name||r.plan_id,r.test_days+' dias',r.uses+' / '+r.max_uses,date(r.expires),action(r.enabled?'Desativar':'Habilitar',async()=>{await api('/invitation-toggle',{id:r.id,enabled:r.enabled?0:1});await refresh();})]));}
  function renderSales(w){const accounts=children();if(accounts.length){const form=makeForm(w,'Registrar venda manual',[
      {name:'account_id',label:'Conta compradora',options:accounts.map(a=>[a.id,a.username+' · '+roles[a.role]])},
      {name:'plan_id',label:'Plano',options:planOptions(accounts[0].parent_id,accounts[0].role)},
      {name:'method',label:'Forma de recebimento',options:[['pix','PIX conferido por você'],['transfer','Transferência'],['cash','Dinheiro'],['other','Outra']]},
      {name:'note',label:'Observação',required:false,maxlength:500}
    ],async d=>{await api('/sales',ints(d,['account_id','plan_id']));await refresh();message('Venda registrada em aberto. Nenhuma cobrança externa foi criada.');},{note:'Livro de vendas da rede. O recebimento é conferido manualmente. Este formulário não gera PIX e não acessa conta bancária.'});
      form.elements.account_id.onchange=()=>{const a=accounts.find(x=>x.id===Number(form.elements.account_id.value));replaceOptions(form.elements.plan_id,planOptions(a.parent_id,a.role));};}
    const sales=data.sales||[];w.append(el('p','Últimos 500 registros. “Recebido manualmente” indica uma confirmação registrada pelo responsável, sem validação automática no banco.'));
    table(w,['Data','Conta / vendedor','Valor','Situação','Renovação','Ações'],sales.filter(searchable).map(s=>[date(s.created),ownerName(s.account)+' / '+ownerName(s.seller),money(s.amount_cents),s.status==='OPEN'?'Em aberto':s.status==='MANUAL_PAID'?'Recebido manualmente':'Cancelado',s.renewed?'Prazo adicionado':'Não aplicada',s.status==='OPEN'&&(data.me.role==='admin'||s.seller===data.me.id)?actions(action('Confirmar recebimento',()=>edit('Confirmar recebimento de '+money(s.amount_cents),[
      {name:'reference',label:'Referência da sua conferência',maxlength:160},{name:'renew_contract',label:'Adicionar prazo contratado?',options:[['false','Não, somente registrar recebimento'],['true','Sim, renovar esta conta']]}
    ],'sale-settle',d=>({id:s.id,reference:d.reference,renew_contract:d.renew_contract==='true'}),'Use depois de conferir o recebimento. A confirmação é manual e fica no histórico. O sistema impede confirmação duplicada.')),action('Cancelar',async()=>{if(!window.confirm('Cancelar esta venda em aberto?'))return;await api('/sale-cancel',{id:s.id});await refresh();})):'—']));}
  function renderEvents(w){w.append(el('p','Últimos 200 eventos da sua árvore. Senhas, tokens e chaves privadas não são incluídos.'));
    table(w,['Data','Responsável','Ação','Registro'],(data.events||[]).filter(searchable).map(e=>[date(e.at),ownerName(e.actor),e.action,e.target??'—']));}
  function render(){const w=$('#hb-workspace');w.textContent='';const editor=el('div');editor.id='hb-editor';editor.hidden=true;w.append(editor);toolbar(w);
    for(const b of panel.querySelectorAll('#hb-nav [data-tab]')){b.setAttribute('aria-current',b.dataset.tab===tab?'page':'false');}
    ({accounts:renderAccounts,dns:renderDNS,clients:renderClients,plans:renderPlans,invitations:renderInvitations,sales:renderSales,events:renderEvents}[tab]||renderAccounts)(w);}
  async function refresh(){data=await api('/me');$('#hb-dashboard').hidden=false;$('#hb-welcome').textContent=data.me.role==='admin'?'Admin Principal':data.me.username+' · '+roles[data.me.role];const metric=$('#hb-metrics');metric.textContent='';
    for(const [label,value] of [['DNS ativos',data.usage.dns],['MACs ativos',data.usage.active],['Contas ativas',data.stats?.accounts_active||0],['Contas vencendo em 7 dias',data.stats?.accounts_expiring||0],['MACs vencendo em 7 dias',data.stats?.clients_expiring||0],['Limite da conta',data.me.mode==='unlimited'?'Ilimitado':data.me.capacity+' '+modes[data.me.mode]]]){const block=el('div');block.className='metric';block.append(el('small',label),el('strong',value));metric.append(block);}render();return data;}
  $('#hb-nav').onclick=event=>{const button=event.target.closest('[data-tab]');if(button){tab=button.dataset.tab;term='';render();}};
  return {api,run,refresh,message,clear:()=>{data=null;$('#hb-dashboard').hidden=true;$('#hb-workspace').textContent='';$('#hb-metrics').textContent='';},roles};
}

const dashboard=mountDashboard(panel,'/api/business');
const login=document.getElementById('hb-login'),signout=document.getElementById('hb-signout');
async function openSession(){await dashboard.refresh();login.hidden=true;signout.hidden=false;}
login.onsubmit=event=>{event.preventDefault();const button=login.querySelector('button');if(button.disabled)return;button.disabled=true;dashboard.run(async()=>{try{await dashboard.api('/login',Object.fromEntries(new FormData(login)));login.reset();await openSession();}finally{button.disabled=false;}});};
signout.onclick=()=>dashboard.run(async()=>{await dashboard.api('/logout',{});dashboard.clear();login.hidden=false;signout.hidden=true;});
const token=new URLSearchParams(location.search).get('convite');
if(token){history.replaceState(null,'',location.pathname);login.hidden=true;signout.hidden=true;dashboard.run(async()=>{
  const inv=await dashboard.api('/invite/'+encodeURIComponent(token)).catch(error=>{login.hidden=false;throw error;});
  const form=document.createElement('form');form.id='hb-invitation';form.className='hb-invitation-form';
  const title=document.createElement('h1');title.textContent='Criar conta de '+(dashboard.roles[inv.role]||'parceiro');
  const details=document.createElement('p');details.textContent=inv.plan_name+' · '+inv.test_days+' dias de teste. O acesso segue a disponibilidade da conta superior.';
  form.append(title,details);
  for(const [name,label,type] of [['username','Usuário','text'],['password','Senha (12+ caracteres)','password']]){const l=document.createElement('label');l.textContent=label;const input=document.createElement('input');input.name=name;input.type=type;input.required=true;input.maxLength=name==='username'?48:256;if(type==='password'){input.minLength=12;input.autocomplete='new-password';}l.append(input);form.append(l);}
  const button=document.createElement('button');button.type='submit';button.textContent='Criar minha conta';form.append(button);panel.querySelector('.hb-body').append(form);
  form.onsubmit=event=>{event.preventDefault();if(button.disabled)return;button.disabled=true;dashboard.run(async()=>{try{const r=await dashboard.api('/invite/'+encodeURIComponent(token),Object.fromEntries(new FormData(form)));form.remove();login.hidden=false;dashboard.message(r.message);}finally{button.disabled=false;}});};
});}else{openSession().catch(()=>{dashboard.clear();login.hidden=false;signout.hidden=true;});}
})();
