import assert from "node:assert/strict";
import test from "node:test";
import { amendedTrack,appliesTo,readAmendmentBundle } from "../src/amend.js";
import { delivery } from "../src/delivery.js";
import { quality } from "../src/quality.js";
import { release,releaseRequest,assertRelease } from "../src/release.js";
import { schedule } from "../src/schedule.js";
import { showEvidence } from "../src/evidence.js";
import { compareTracks,loadTrack } from "../src/assets.js";
import { identity,read,sample,store,temp } from "./support.js";

function bundle(digest:string,size:number,changes:unknown[],version="runOne"){
  return readAmendmentBundle({track:{film:"River",language:"km",version,digest,size},changes});
}

function change(id:string,cue:string,rows:string[],shows:string[]=[],source="改词回执 A/3"){
  return {id,cue,shows,rows,source};
}

test("改词只替换允许的一句，时间、定位与其他字幕继续有效",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"source.vtt",draft.vtt);
    const bytes=Buffer.from(draft.vtt);
    const meta=identity(bytes,draft.asset);
    const parsed=await loadTrack(path,meta,7);
    const pack=bundle(meta.digest,meta.size,[change("fix-1","Road",["改走小路"])]);
    const revised=amendedTrack(parsed,pack,"First");
    const road=revised.cues.find(cue=>cue.id==="Road")!;
    const original=parsed.cues.find(cue=>cue.id==="Road")!;
    assert.equal(road.rows.map(row=>row.text).join("|"),"改走小路");
    assert.equal(road.start,original.start);
    assert.equal(road.end,original.end);
    assert.equal(road.align,original.align);
    assert.equal(road.line,original.line);
    assert.deepEqual(road.original,original.original);
    assert.equal(road.revision?.amendment,"fix-1");
    assert.equal(road.rows[0].source,"改词回执 A/3");
    const lantern=revised.cues.find(cue=>cue.id==="Lantern")!;
    const originalLantern=parsed.cues.find(cue=>cue.id==="Lantern")!;
    assert.equal(lantern.revision,undefined);
    assert.deepEqual(originalLantern.rows,lantern.rows);
    const report=quality(schedule(registry,"First",revised));
    assert.equal(report.ready,true);
    assert.deepEqual(revised.amendments.applied.map(row=>row.cue),["Road"]);
    assert.deepEqual(revised.amendments.disputes,[]);
  });
});

test("同一句同场次的不同替代词只挂起该句，其余对白与其他场次继续准备",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await loadTrack(await store(folder,"source.vtt",draft.vtt),identity(Buffer.from(draft.vtt),draft.asset),3);
    const meta=identity(Buffer.from(draft.vtt),draft.asset);
    const pack=bundle(meta.digest,meta.size,[
      change("fix-a","Road",["改走小路"],["First"]),
      change("fix-b","Road",["请走另一边"],["First"]),
      change("fix-c","Opening",["雨停了"],["Second"]),
    ]);
    const first=amendedTrack(parsed,pack,"First");
    const road=first.cues.find(cue=>cue.id==="Road")!;
    assert.deepEqual(road.dispute?.amendments,["fix-a","fix-b"]);
    const firstReport=quality(schedule(registry,"First",first));
    assert.equal(firstReport.ready,false);
    assert.deepEqual(firstReport.violations.filter(row=>row.code==="amendment").map(row=>[row.id,row.peers]),
      [["Road",["fix-a","fix-b"]]]);
    const opening=first.cues.find(cue=>cue.id==="Opening")!;
    assert.equal(opening.revision,undefined);
    const second=amendedTrack(parsed,pack,"Second");
    assert.equal(second.cues.find(cue=>cue.id==="Road")?.dispute,undefined);
    assert.equal(second.cues.find(cue=>cue.id==="Opening")?.revision?.amendment,"fix-c");
    assert.equal(appliesTo(pack.changes[2],"Second"),true);
    assert.equal(appliesTo(pack.changes[2],"First"),false);
  });
});

test("相同替代词不构成冲突；改词后放映包回执保留原条范围与新文字出处",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await loadTrack(await store(folder,"source.vtt",draft.vtt),identity(Buffer.from(draft.vtt),draft.asset),5);
    const meta=identity(Buffer.from(draft.vtt),draft.asset);
    const pack=bundle(meta.digest,meta.size,[
      change("fix-a","Road",["改走小路"]),
      change("fix-b","Road",["改走小路"],["First"]),
    ]);
    const revised=amendedTrack(parsed,pack,"First");
    assert.equal(revised.cues.find(cue=>cue.id==="Road")?.dispute,undefined);
    const plan=schedule(registry,"First",revised);
    const record=delivery(registry,revised,plan);
    const chosen=record.proof.chosen.find(row=>row.cue==="Road")!;
    assert.equal(chosen.amendments?.[0],"fix-a");
    assert.deepEqual(chosen.sources,["改词回执 A/3"]);
    const base=parsed.cues.find(cue=>cue.id==="Road")!;
    assert.deepEqual(chosen.source,base.original);
    assert.equal(record.proof.amendments?.show,"First");
  });
});

test("更宽的新译文按场地规则复核，超限报告仍带场次且原记录可回查",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"source.vtt",draft.vtt);
    const bytes=Buffer.from(draft.vtt);
    const meta=identity(bytes,draft.asset);
    const parsed=await loadTrack(path,meta,11);
    const pack=bundle(meta.digest,meta.size,[change("wide","Road",["一条非常非常非常非常长的替换句子"],["Second"])]);
    const revised=amendedTrack(parsed,pack,"Second");
    const report=quality(schedule(registry,"Second",revised));
    assert.equal(report.ready,false);
    assert.equal(report.show,"Second");
    assert.ok(report.violations.some(row=>row.id==="Road"&&(row.code==="width"||row.code==="rate")));
    const evidence=await showEvidence(path,revised,"Road");
    assert.equal(evidence.text,bytes.subarray(evidence.cue.original.from,evidence.cue.original.to).toString());
    assert.match(evidence.text,/走这条路/);
  });
});

test("改词资格与读取分块无关，任意分块复算结果相同",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"source.vtt",draft.vtt);
    const bytes=Buffer.from(draft.vtt);
    const meta=identity(bytes,draft.asset);
    const pack=bundle(meta.digest,meta.size,[change("fix-1","Road",["改走小路"],["First"])]);
    const signatures=[];
    for(const width of [1,7,64,4096]){
      const parsed=await loadTrack(path,meta,width);
      const revised=amendedTrack(parsed,pack,"First");
      const report=quality(schedule(registry,"First",revised));
      signatures.push(JSON.stringify([report.ready,revised.cues.map(cue=>[cue.id,cue.rows.map(row=>row.text),cue.dispute??null])]));
    }
    assert.equal(new Set(signatures).size,1);
    const compare=await compareTracks(path,meta,[1,13,512]);
    assert.equal(compare.same,true);
  });
});

test("改词单参与逐场发放台账，冲突场次进复核，干净场次独立交付",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await loadTrack(await store(folder,"source.vtt",draft.vtt),identity(Buffer.from(draft.vtt),draft.asset),3);
    const meta=identity(Buffer.from(draft.vtt),draft.asset);
    const pack=bundle(meta.digest,meta.size,[
      change("fix-a","Road",["改走小路"],["First"]),
      change("fix-b","Road",["另一个说法"],["First"]),
    ]);
    const request=releaseRequest(await read("release.json"));
    const result=release(registry,parsed,request,pack);
    assert.deepEqual(result.published,[]);
    assert.deepEqual(result.review.map(row=>[row.show,row.reason]),[["First","quality"],["Second","quality"]]);
    assert.ok(result.review.find(row=>row.show==="First")!.details.amendment===1);
    const clean=bundle(meta.digest,meta.size,[change("fix-1","Road",["改走小路"],["First"])]);
    const partial=release(registry,parsed,request,clean);
    assert.deepEqual(partial.published.map(row=>row.show),["First"]);
    assert.equal(assertRelease(registry,parsed,request,partial,clean).verified,true);
  });
});

test("改词单严格绑定原轨与版本，目标不存在或身份不符均被拒绝",async()=>{
  const {draft}=await sample();
  await temp(async folder=>{
    const parsed=await loadTrack(await store(folder,"source.vtt",draft.vtt),identity(Buffer.from(draft.vtt),draft.asset),2);
    const meta=identity(Buffer.from(draft.vtt),draft.asset);
    const wrong=bundle("a".repeat(64),meta.size,[change("x","Road",["新句"])]);
    assert.throws(()=>amendedTrack(parsed,wrong,"First"),/不属于这份原轨/);
    const missing=bundle(meta.digest,meta.size,[change("x","Ghost",["新句"])]);
    assert.throws(()=>amendedTrack(parsed,missing,"First"),/不在原轨内/);
    assert.throws(()=>readAmendmentBundle({track:{...meta},changes:[]}),/一到六十四条/);
    assert.throws(()=>readAmendmentBundle({track:{...meta},changes:[change("x","Road",[""])]}),/空行|显示/);
  });
});
