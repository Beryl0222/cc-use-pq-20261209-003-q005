import { demand } from "./line.js";
import { id,object } from "./registry.js";
import { readRows } from "./author.js";
import { trackIdentity,type Identity,type Track } from "./assets.js";
import type { Cue } from "./vtt.js";

export interface AmendmentChange {
  id:string;
  cue:string;
  shows:string[];
  rows:string[];
  source:string;
}

export interface AmendmentBundle {
  track:Identity;
  changes:AmendmentChange[];
}

function source(value:unknown,index:number){
  demand(typeof value==="string"&&value.trim().length>0&&value.length<=180&&!/[\u0000-\u001f]/.test(value),
    "amendment_source",index,0,"改词出处需要非空且有限长度的文本");
  return value.normalize("NFC").trim();
}

export function readAmendmentBundle(value:unknown):AmendmentBundle{
  const row=object(value,["track","changes"],"amendments");
  const track=trackIdentity(row.track);
  demand(Array.isArray(row.changes)&&row.changes.length>=1&&row.changes.length<=64,
    "amendments",0,0,"改词单需要一到六十四条改词");
  const changeIds=new Set<string>();
  const changes=row.changes.map((input,index):AmendmentChange=>{
    const entry=object(input,["id","cue","shows","rows","source"],"amendment",index);
    const changeId=id(entry.id,"amendment");
    demand(!changeIds.has(changeId),"amendment",index,0,"改词编号重复："+changeId);
    changeIds.add(changeId);
    const cueId=id(entry.cue,"cue");
    demand(Array.isArray(entry.shows)&&entry.shows.length<=64,"amendment",index,0,"适用场次需要数组，最多六十四场");
    const shows=entry.shows.map(show=>id(show,"show"));
    demand(new Set(shows).size===shows.length,"amendment",index,0,"同一条改词重复选择场次");
    return {id:changeId,cue:cueId,shows,rows:readRows(entry.rows,index),source:source(entry.source,index)};
  });
  return {track,changes};
}

function sameTrack(track:Track,identity:Identity){
  return track.film===identity.film&&track.language===identity.language&&track.version===identity.version
    &&track.digest===identity.digest&&track.size===identity.size;
}

/** 改词单的空场次列表代表适用于所有场次。 */
export function appliesTo(change:AmendmentChange,show:string){
  return change.shows.length===0||change.shows.includes(show);
}

export interface AppliedAmendment {
  cue:string;
  amendment:string;
  source:string;
}

export interface AmendmentState {
  show:string;
  track:string;
  applied:AppliedAmendment[];
  disputes:{cue:string;amendments:string[]}[];
}

/**
 * 按场次把改词单套用到已完整读取的原轨，生成虚拟修订轨。
 * 不改写任何原件：时间、定位与原字节区间全部沿用，新文字另外登记改词编号与出处。
 * 同一条字幕在同一场次收到不同替代词时只挂起该句（dispute），其余语句照常准备；
 * 不适用本场或挂在其他场次的改词不影响本场资格。
 */
export function amendedTrack(base:Track,bundle:AmendmentBundle,showId:string):Track&{amendments:AmendmentState}{
  demand(base.completed,"amendments",0,0,"原轨未读完整，不能套用改词");
  demand(sameTrack(base,bundle.track),"amendments",0,0,"改词单不属于这份原轨与版本");
  const byId=new Map(base.cues.map(cue=>[cue.id,cue]));
  const scoped=bundle.changes.filter(change=>{
    demand(byId.has(change.cue),"amendment_cue",0,0,"改词目标字幕不在原轨内："+change.cue);
    return appliesTo(change,showId);
  });
  const groups=new Map<string,AmendmentChange[]>();
  for(const change of scoped){
    const list=groups.get(change.cue)??[];
    list.push(change);
    groups.set(change.cue,list);
  }
  const cues:Cue[]=base.cues.map(cue=>({...cue,rows:cue.rows.map(row=>({...row}))}));
  const applied:AppliedAmendment[]=[];
  const disputes:AmendmentState["disputes"]=[];
  for(const [cueId,list] of groups){
    const target=cues.find(cue=>cue.id===cueId)!;
    const variants=new Map<string,AmendmentChange>();
    for(const change of list) variants.set(JSON.stringify(change.rows),change);
    if(variants.size>1){
      target.dispute={amendments:list.map(change=>change.id)};
      disputes.push({cue:cueId,amendments:list.map(change=>change.id)});
      continue;
    }
    const change=list[0];
    target.revision={amendment:change.id,source:change.source};
    target.rows=change.rows.map(text=>({
      text,bytes:target.original,amendment:change.id,source:change.source,
    }));
    applied.push({cue:cueId,amendment:change.id,source:change.source});
  }
  return {
    ...base,
    cues,
    amendments:{show:showId,track:bundle.track.digest,applied,disputes},
  };
}
