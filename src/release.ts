import { createHash } from "node:crypto";
import type { Track } from "./assets.js";
import { amendedTrack,type AmendmentBundle } from "./amend.js";
import { delivery } from "./delivery.js";
import { demand,MaterialError } from "./line.js";
import { quality } from "./quality.js";
import { id,object,type Registry } from "./registry.js";
import { schedule } from "./schedule.js";

interface ReleaseRequest {
  label:string;
  shows:string[];
  policy:"all"|"partial";
}

export function releaseRequest(value:unknown):ReleaseRequest{
  const row=object(value,["label","shows","policy"],"release");
  const policy=row.policy;
  demand(policy==="all"||policy==="partial","release",0,0,"请选择整组或独立交付");
  demand(Array.isArray(row.shows)&&row.shows.length>0&&row.shows.length<=64,"release",0,0,"请选择一到六十四场");
  const shows=row.shows.map(show=>id(show,"show"));
  demand(new Set(shows).size===shows.length,"release",0,0,"放映场次重复选择");
  return {label:id(row.label,"label"),shows,policy};
}

type Candidate={
  show:string;
  ready:boolean;
  language:string|null;
  reason:string|null;
  details:Record<string,number>;
};

function candidate(registry:Registry,track:Track,show:string,bundle?:AmendmentBundle):Candidate{
  try{
    const revised=bundle?amendedTrack(track,bundle,show):track;
    const plan=schedule(registry,show,revised);
    const status=quality(plan);
    return {show,ready:revised.completed&&status.ready,language:plan.show.language,
      details:status.codes,reason:!revised.completed?"incomplete":status.ready?null:"quality"};
  }catch(error){
    if(!(error instanceof MaterialError)) throw error;
    return {show,ready:false,language:null,reason:error.code,details:{}};
  }
}

function canonical(value:unknown){
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function release(registry:Registry,track:Track,request:ReleaseRequest,bundle?:AmendmentBundle){
  const candidates=request.shows.map(show=>candidate(registry,track,show,bundle));
  const denied=candidates.filter(row=>!row.ready);
  const eligible=request.policy==="all"&&denied.length?[]:candidates.filter(row=>row.ready);
  const items=eligible.map(row=>{
    const revised=bundle?amendedTrack(track,bundle,row.show):track;
    const plan=schedule(registry,row.show,revised);
    const record=delivery(registry,revised,plan);
    return {show:row.show,registry:registry.digest,track:track.digest,seal:record.proof.seal,
      cues:record.proof.count,bytes:Buffer.byteLength(record.output)};
  });
  const details={label:request.label,policy:request.policy,track:track.digest,registry:registry.digest,
    published:items,review:denied,pending:candidates.filter(row=>row.ready&&!items.some(i=>i.show===row.show)).map(i=>i.show)};
  return {...details,seal:canonical(details)};
}

export function assertRelease(registry:Registry,track:Track,request:ReleaseRequest,value:unknown,bundle?:AmendmentBundle){
  const rebuilt=release(registry,track,request,bundle);
  demand(JSON.stringify(rebuilt)===JSON.stringify(value),"release_proof",0,0,"发放台账与登记或选择范围不一致");
  return {verified:true,label:rebuilt.label,shows:rebuilt.published.length,review:rebuilt.review.length,seal:rebuilt.seal};
}
