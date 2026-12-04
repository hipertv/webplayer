(()=>{"use strict";
window.hpR04Reason=function(d){
 if(!d)return "connection";
 if(d.active===false)return d.plan==="trial"?"trial":"license";
 if(d.active!==true)return "connection";
 const lists=Array.isArray(d.lists)?d.lists:[];
 const selected=lists.find(x=>String(x.id)===String(d.active_list));
 const expired=x=>{if(!x||!x.expires)return false;const v=String(x.expires);const t=Date.parse(v.length===10?v+"T23:59:59":v);return !Number.isFinite(t)||t<=Date.now();};
 if(selected&&expired(selected)||!selected&&lists.length&&lists.every(expired))return "playlist";
 if(!lists.length)return "missing";
 if(!selected)return "choose";
 if(!selected.unlocked)return "choose";
 if(!selected.url)return "unavailable";
 return "ready";
};
const messages={trial:["Seu período de teste terminou","Ative sua licença para continuar assistindo."],license:["Sua licença expirou","Renove sua licença para continuar assistindo."],playlist:["Sua playlist expirou","Renove ou cadastre uma nova lista."],removed:["Sua playlist foi removida","Cadastre uma nova lista para continuar."],unavailable:["Playlist indisponível","Verifique sua lista ou tente novamente."],connection:["Conexão indisponível","Verifique sua conexão e tente novamente."],revoked:["Dispositivo não vinculado","Solicite a recuperação ao administrador."]};
window.hpR04Notice=function(reason){
 const m=messages[reason]||messages.connection, ident=H.identity||{}, d=H.device||{};
 H.page("Acesso ao dispositivo",'<section class="hp-r04-expiry" data-reason="'+reason+'" aria-label="'+m[0]+'"><img class="expiry-art" src="/expiry-original.png?v=R04" alt=""><img class="expiry-logo" alt="Logo" hidden><output class="expiry-value expiry-mac" aria-label="MAC do dispositivo"></output><output class="expiry-value expiry-key" aria-label="Chave do dispositivo"></output><a class="expiry-action" href="https://ativar.hiperapps.online/portal" target="_blank" rel="noopener noreferrer" aria-label="Ativar ou renovar licença"></a></section>');
 const root=document.querySelector('.hp-r04-expiry');const header=root.closest('.shell').querySelector('.subhead');if(header)header.hidden=true;
 root.querySelector('.expiry-mac').textContent=d.mac||ident.mac||'Indisponível';root.querySelector('.expiry-key').textContent=ident.key||'Indisponível';
 if(reason!=="trial"){for(const [cls,value] of [['expiry-heading',m[0]],['expiry-message',m[1]]]){const e=document.createElement('div');e.className=cls;e.textContent=value;root.appendChild(e);}}
 const logo=root.querySelector('.expiry-logo');function brand(){const u=H.tvBranding&&H.tvBranding.logo;if(!u){logo.hidden=true;logo.removeAttribute('src');return;}if(logo.getAttribute('src')!==u)logo.src=u;}logo.onload=()=>{logo.hidden=false;};logo.onerror=()=>{logo.hidden=true;};brand();window.addEventListener('hiper-branding',brand);const obs=new MutationObserver(()=>{if(!root.isConnected){obs.disconnect();window.removeEventListener('hiper-branding',brand);}});obs.observe(document.getElementById('content'),{childList:true,subtree:true});root.querySelector('a').focus();
};})();
