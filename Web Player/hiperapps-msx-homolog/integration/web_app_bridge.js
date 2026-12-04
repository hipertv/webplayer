/*
  HIPERAPPS Web/TV adapter - integration point for user's existing app.
  It intentionally does not choose the storage mechanism: a host app supplies
  persistent, secure get/set callbacks. Do not store the installation token
  in a URL or embed it into publicly served source code.
  Requires same-origin HTTPS API or an explicitly configured trusted CORS origin.
*/
export class HiperAppsDeviceBridge {
  constructor({apiBase='', getDevice, saveDevice}) {
    if(typeof getDevice!=='function'||typeof saveDevice!=='function')
      throw new Error('Provide getDevice/saveDevice persistent-storage callbacks');
    this.base=String(apiBase).replace(/\/$/,'');
    this.getDevice=getDevice;this.saveDevice=saveDevice;
  }
  async firstStart(){
    let saved=await this.getDevice();
    if(saved?.installation_token)return saved;
    const response=await fetch(this.base+'/api/device/register', {method:'POST'});
    if(!response.ok)throw new Error('Falha ao cadastrar dispositivo');
    const registration=await response.json();
    await this.saveDevice(registration); // Must survive app restarts; platform-specific.
    return registration;
  }
  async sync(){
    const saved=await this.getDevice();
    if(!saved?.installation_token)throw new Error('Dispositivo não cadastrado');
    const response=await fetch(this.base+'/api/tv/bootstrap',{
      method:'GET',headers:{'x-installation-token':saved.installation_token},cache:'no-store'
    });
    const result=await response.json();
    if(response.status===403 && result.error==='LICENCA_EXPIRADA'){
      return {status:'LICENCA_EXPIRADA',device:result.device,playlists:[]};
    }
    if(!response.ok)throw new Error('Falha ao sincronizar dispositivo');
    return {...result,status:result.device?.status};
  }
  // Real M3U/EPG ingestion and playback are implemented by the TV player,
  // not by this registration/licensing adapter.
}
