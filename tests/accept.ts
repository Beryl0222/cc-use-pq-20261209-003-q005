import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { temp,store,identity } from "./support.js";
import { readFile } from "node:fs/promises";

const cli=fileURLToPath(new URL("../src/cli.js",import.meta.url));
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));
const reg=["--registry","samples/registry.json"];

await temp(async folder=>{
  assert.ok(run("--help").commands.includes("deliver"));
  const subtitle=join(folder,"input.vtt");
  const placed=run("author","--script","samples/script.json","--output",subtitle);
  const track=await store(folder,"track.json",JSON.stringify(placed.asset));
  const assets=["--file",subtitle,"--track",track];
  const compared=run("compare",...assets,"--widths","1,7,231");
  assert.equal(compared.same,true);
  const result=run("inspect",...assets,"--chunk","1");
  assert.equal(result.count,3);
  const view=run("preview",...assets,...reg,"--show","First","--from","106400","--to","108200");
  assert.equal(view.unshown[0].end,108000);
  assert.equal(view.display.length,2);
  const evidence=run("evidence",...assets,"--cue","Opening");
  assert.match(evidence.text,/ខ្មែរ|ភ្លៀង/);
  const quality=run("quality",...assets,...reg,"--show","Second");
  assert.equal(quality.ready,false);
  const exportFile=join(folder,"delivered");
  assert.equal(run("deliver",...assets,...reg,"--show","First","--output",exportFile).proof.count,4);
  assert.equal(run("verify",...assets,...reg,"--show","First","--delivery",exportFile).verified,true);
  const release=join(folder,"release");
  const request=["--request","samples/release.json"];
  assert.equal(run("release",...assets,...reg,...request,"--output",release).published.length,1);
  assert.equal(run("release-check",...assets,...reg,...request,"--receipt",release).verified,true);
  const original=await readFile(subtitle);
  const broken=Buffer.concat([original,Buffer.from("NoTail\n")]);
  const corruptFile=await store(folder,"broken.vtt",broken);
  const corruptTrack=await store(folder,"broken.json",JSON.stringify(identity(broken,placed.asset)));
  const options=["--file",corruptFile,"--track",corruptTrack];
  const check=run("inspect",...options,"--partial","yes","--chunk","1");
  assert.equal(check.fault.code,"truncated_cue");
  assert.equal(check.count,3);
  const denied=spawnSync(process.execPath,[cli,"deliver",...options,...reg,"--show","First"],{encoding:"utf8"});
  assert.equal(denied.status,2);
  assert.equal(JSON.parse(denied.stderr).code,"truncated_cue");
  const amendments={track:placed.asset,changes:[
    {id:"word-fix",cue:"Road",shows:["First"],rows:["改走小路"],source:"现场公示 2026-12-09 第 2 条"},
    {id:"word-fix-alt",cue:"Road",shows:["First"],rows:["请绕小路"],source:"另一份现场记录"},
  ]};
  const amendmentPath=await store(folder,"amendments.json",JSON.stringify(amendments));
  const conflicted=run("quality",...assets,...reg,"--show","First","--amendments",amendmentPath);
  assert.equal(conflicted.ready,false);
  assert.deepEqual(conflicted.violations.filter((row:{code:string})=>row.code==="amendment").map((row:{id:string})=>row.id),["Road"]);
  const blocked=spawnSync(process.execPath,[cli,"deliver",...assets,...reg,"--show","First","--amendments",amendmentPath],{encoding:"utf8"});
  assert.equal(blocked.status,2);
  assert.equal(JSON.parse(blocked.stderr).code,"quality");
  const cleanAmendments=await store(folder,"clean-amendments.json",JSON.stringify({
    track:placed.asset,changes:[amendments.changes[0]],
  }));
  for(const width of [1,64,8192]){
    const report=run("quality",...assets,...reg,"--show","First","--amendments",cleanAmendments,"--chunk",String(width));
    assert.equal(report.ready,true);
  }
  const revisedDelivery=join(folder,"revised-delivery.json");
  const revised=run("deliver",...assets,...reg,"--show","First","--amendments",cleanAmendments,"--output",revisedDelivery);
  const revisedCue=revised.proof.chosen.find((row:{cue:string})=>row.cue==="Road");
  assert.equal(revisedCue.amendments[0],"word-fix");
  assert.equal(revisedCue.sources[0],"现场公示 2026-12-09 第 2 条");
  assert.equal(run("verify",...assets,...reg,"--show","First","--amendments",cleanAmendments,"--delivery",revisedDelivery).verified,true);
  const recheck=run("evidence",...assets,"--cue","Road");
  assert.match(recheck.text,/走这条路/);
  console.log("跨块字幕、场次停显、原件回查、正式放映包、坏尾拒绝与改词复核均通过");
});
