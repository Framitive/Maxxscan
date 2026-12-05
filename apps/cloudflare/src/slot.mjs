import {boundedPayload} from "./ledger.mjs";
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export class Slot {
  busy=false;
  constructor(container,storage,limits,clock=Date.now,pause=delay,startOptions={enableInternet:false}) {
    this.release=0;this.container=container;this.storage=storage;
    this.limits=limits;this.clock=clock;this.pause=pause;this.startOptions=startOptions;
  }
  async run(url) {
    if(this.busy)throw Error("slot_busy");
    this.busy=true;
    const deadline=this.clock()+this.limits.timeout;
    const remaining=()=>Math.max(1,deadline-this.clock());
    const request=(path,options={})=>this.container.getTcpPort(8080).fetch("http://container"+path,{...options,signal:AbortSignal.timeout(remaining())});
    try {
      await this.storage.deleteAlarm();
      if(!this.container.running)this.container.start(this.startOptions);
      let ready=false;
      while(this.clock()<deadline){
        try {if((await request("/healthz")).ok){ready=true;break;}}catch{}
        await this.pause(250);
      }
      if(!ready)throw Error("startup_timeout");
      const submitted=await request("/api/v1/scans",{method:"POST",body:JSON.stringify({url}),headers:{"Content-Type":"application/json"}});
      if(submitted.status!==202)throw Error("container_rejected");
      const handle=await boundedPayload(submitted,4096);
      if(!/^[A-Za-z0-9_-]{1,64}$/.test(handle.scanId??"")||typeof handle.accessToken!=="string")throw Error("bad_handle");
      while(this.clock()<deadline){
        const status=await request("/api/v1/scans/"+handle.scanId,{headers:{Authorization:"Bearer "+handle.accessToken}});
        if(!status.ok)throw Error("container_report_unavailable");
        const report=await boundedPayload(status,this.limits.bytes);
        if(["complete","partial","failed"].includes(report.status))return report;
        await this.pause(350);
      }
      throw Error("scan_timeout");
    } catch(error) {
      if(this.container.running)await this.container.destroy("Aborted scan");
      throw error;
    } finally {
      this.busy=false;
      this.release=this.clock()+this.limits.idle;
      await this.storage.setAlarm(this.release);
    }
  }
  async sleep() {
    if(this.busy)return;
    if(this.release>this.clock()){await this.storage.setAlarm(this.release);return;}
    if(this.container.running)await this.container.destroy();
  }
}
