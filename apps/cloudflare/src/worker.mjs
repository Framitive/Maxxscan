import {DurableObject} from "cloudflare:workers";
import {Coordinator,rejected} from "./coordinator.mjs";
import {policy} from "./ledger.mjs";
import {Slot} from "./slot.mjs";

// Fixed-target proof does not certify unrestricted hosted scans.
const HOSTED_NETWORK_CERTIFIED=false;
const canStage=env=>env.STAGING_SCAN_ENABLED==="on"&&env.EMERGENCY_KILL_SWITCH==="off";
export class ScanContainer extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.staging=canStage(env);
    const container=ctx.container;
    const image=container?.images?.base;
    if(!image)throw Error("pinned_container_image_required");
    this.slot=new Slot(container,ctx.storage,policy(env),undefined,undefined,{
      image,instance:"standard-3",enableInternet:true
    });
  }
  run(url) {
    if(!HOSTED_NETWORK_CERTIFIED&&!this.staging)throw Error("hosted_network_unverified");
    return this.slot.run(url);
  }
  alarm(){return this.slot.sleep();}
}
export class ScanCoordinator extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.staging=canStage(env);
    this.coordinator=new Coordinator(ctx,env,undefined,this.staging);
  }
  fetch(request){
    if(!HOSTED_NETWORK_CERTIFIED&&!this.staging)return rejected(503,"hosted_network_unverified");
    return this.coordinator.fetch(request);
  }
  alarm(){return this.coordinator.alarm();}
}
export default {
  fetch(request,env) {
    if(!HOSTED_NETWORK_CERTIFIED&&!canStage(env))return rejected(503,"hosted_network_unverified");
    return env.SCAN_COORDINATOR.getByName("global").fetch(request);
  }
};
