'use strict';
const $ = id => document.getElementById(id);
let db, run, display, rec, timer, pulse, sequence, ended, saves, finalChunk, clock, startedAt;
const mime = 'audio/webm;codecs=opus';
let captureMime=mime, diagnostic=false, meterCtx, meterTimer, rawTrack, selectedSurface, pickedSynthetic;
let monitorLast=0, monitorPeak=-120, monitorDB=-120;
const diagnosticPanel=document.createElement('section');
diagnosticPanel.innerHTML='<h2>Audio diagnostics</h2><p><label><input type="checkbox" id="avtest"> 30-second synthetic test (also records the selected test tab video)</label></p><button id="begin-test" disabled>Start 30-second sample</button><p><label>Audio level <meter id="audio-meter" min="0" max="60" value="0"></meter></label> <output id="audio-level">Not monitoring</output></p><pre id="audio-track"></pre>';
$('exports').before(diagnosticPanel);
function describe() {
  const settings=rawTrack?.getSettings()||{};
  $('audio-track').textContent=[
    'Surface: '+(selectedSurface||'none'),
    'Synthetic source identity: '+(pickedSynthetic?'verified':'not verified'),
    'Audio source: '+(rawTrack?.label||'not shared'),
    'Track: '+(rawTrack?rawTrack.readyState+', '+(rawTrack.enabled?'enabled':'disabled')+', '+(rawTrack.muted?'muted':'unmuted'):'none'),
    'Input: '+(settings.sampleRate||'?')+' Hz, '+(settings.channelCount||'?')+' ch',
    'Monitor: '+(meterCtx?.state||'not running'),
    'Recorder: '+captureMime
  ].join('\n');
}
function startMeter(audio) {
  if(!meterCtx) { $('audio-level').value='Web Audio monitoring unavailable'; return; }
  try {
    const input=meterCtx.createMediaStreamSource(new MediaStream([audio]));
    const analyser=meterCtx.createAnalyser();
    const sink=meterCtx.createGain();
    analyser.fftSize=2048;
    sink.gain.value=0;
    input.connect(analyser);
    analyser.connect(sink);
    sink.connect(meterCtx.destination); // keep analyser live; never play or reroute the signal
    const wave=new Float32Array(analyser.fftSize);
    monitorLast=performance.now(); monitorPeak=-120;
    meterTimer=setInterval(()=>{
      analyser.getFloatTimeDomainData(wave);
      let energy=0; for(const v of wave) energy+=v*v;
      monitorDB=Math.max(-120,20*Math.log10(Math.sqrt(energy/wave.length)));
      monitorPeak=Math.max(monitorPeak,monitorDB);
      if(monitorDB>-55) monitorLast=performance.now();
      const quiet=performance.now()-monitorLast>5000;
      $('audio-meter').value=Math.max(0,monitorDB+60);
      $('audio-level').value=meterCtx.state!=='running'?'Meter suspended':
        monitorDB.toFixed(0)+' dBFS · peak '+monitorPeak.toFixed(0)+' dBFS'+(quiet?' · no signal for 5+ seconds':'');
      describe();
    },125);
    describe();
  } catch(e) { $('audio-level').value='Meter error: '+e.message; }
}
function endMeter() {
  clearInterval(meterTimer); meterTimer=undefined;
  if(meterCtx && meterCtx.state!=='closed') void meterCtx.close().catch(()=>{});
  meterCtx=undefined;
  $('audio-meter').value=0;
  $('audio-level').value='Last level: '+monitorDB.toFixed(0)+' dBFS · peak '+monitorPeak.toFixed(0)+' dBFS';
  describe();
}

const say = value => $('message').textContent=value;
function openDB() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('private-audio-checkpoints',1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore('runs',{keyPath:'id'});
      req.result.createObjectStore('chunks',{keyPath:['id','seq']});
    };
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
}
function txRun(mode,fn) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['runs','chunks'],mode,mode==='readwrite'?{durability:'strict'}:undefined);
    const state={};
    tx.oncomplete=()=>resolve(state.result);
    tx.onabort=()=>reject(tx.error||state.error||Error('Browser storage transaction aborted.'));
    fn(tx.objectStore('runs'),tx.objectStore('chunks'),state,tx);
  });
}
const post = (path, blob) => txRun('readwrite',(runs,chunks,output,tx)=>{
  if(path==='/start') {
    const result={id:crypto.randomUUID(),state:'recording',heartbeat:Date.now(),checkpoints:0,mediaType:captureMime};
    runs.add(result); output.result=result; return;
  }
  const [, , id, action]=path.split('/');
  const read=runs.get(id);
  read.onsuccess=()=>{
    const data=read.result;
    if(!data) {output.error=Error('Missing recording run.');tx.abort();return;}
    if(action==='ended'||action==='heartbeat') {
      data.heartbeat=Date.now();
      if(action==='ended') data.state='ended';
    } else {
      const seq=Number(action);
      if(!blob?.data?.size||seq!==data.checkpoints+1) {output.error=Error('Checkpoint order or contents invalid.');tx.abort();return;}
      chunks.add({id,seq,blob:blob.data,startMs:blob.startMs,endMs:blob.endMs,savedAt:Date.now()});
      data.checkpoints=seq;
    }
    runs.put(data); output.result=data;
  };
});
async function download(id,seq) {
  const chunk=await txRun('readonly',(_runs,chunks,out)=>{
    const read=chunks.get([id,seq]);
    read.onsuccess=()=>{out.result=read.result;};
  });
  if(!chunk?.blob) throw Error('Checkpoint missing.');
  saveFile(chunk.blob,id+'-'+String(seq).padStart(4,'0')+'.webm');
}
function saveFile(blob,filename) {
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url; a.download=filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function batch(id,count,mediaType) {
  const files=[], items=[];
  if(count>240) throw Error('This run exceeds the 240-chunk ZIP limit. Use individual downloads.');
  for(let seq=1;seq<=count;seq++) {
    const item=await txRun('readonly',(_r,chunks,out)=>{
      const req=chunks.get([id,seq]); req.onsuccess=()=>out.result=req.result;
    });
    if(!item?.blob) throw Error('Checkpoint '+seq+' is missing.');
    const name=String(seq).padStart(4,'0')+'.webm';
    items.push({sequence:seq,name,startMs:item.startMs??null,endMs:item.endMs??null,bytes:item.blob.size});
    files.push({name,data:item.blob});
  }
  files.push({name:'manifest.json',data:new Blob([JSON.stringify({runId:id,count,mediaType:mediaType||mime,chunks:items},null,2)])});
  saveFile(await makeStoredZip(files), 'checkpoints-'+id+'.zip');
}
function tick() {
  const t=Math.floor((performance.now()-startedAt)/1000);
  $('elapsed').value=Math.floor(t/60)+':'+String(t%60).padStart(2,'0');
}
async function history() {
  const results=await txRun('readonly',(runs,_chunks,out)=>{
    const req=runs.getAll(); req.onsuccess=()=>{out.result=req.result;};
  });
  const persisted=await navigator.storage?.persisted?.().catch(()=>false)??'unsupported';
  $('history').textContent='Persistent storage granted: '+persisted+'\n'+JSON.stringify(results.map(r=>({
    ...r,inferred_termination:r.state==='recording'&&Date.now()-r.heartbeat>15000
  })),null,2);
  $('exports').replaceChildren();
  for(const result of results) {
    if(result.checkpoints) {
      const b=document.createElement('button');
      b.textContent='Export ZIP '+result.id.slice(0,8)+' ('+result.checkpoints+' chunks)';
      b.onclick=()=>batch(result.id,result.checkpoints,result.mediaType).catch(e=>say(e.message));
      $('exports').append(b);
    }
    for(let seq=1;seq<=result.checkpoints;seq++) {
    const b=document.createElement('button');
    b.textContent='Download '+result.id.slice(0,8)+' / '+seq;
    b.onclick=()=>download(result.id,seq).catch(e=>say(e.message));
    $('exports').append(b);
    }
  }
}
$('persist').onclick=async()=>{
  try {
    if(!navigator.storage?.persist) {say('Persistent storage is unsupported here.'); return;}
    const allowed=await navigator.storage.persist();
    say(allowed?'Persistent storage granted for this browser profile.':'Browser kept this data in best-effort storage.');
    await history();
  } catch(e) {say(e.message);}
};
$('status').onclick=()=>history().catch(e=>say(e.message));
async function finish(reason) {
  if(ended) return;
  ended=true;
  clearTimeout(timer); clearInterval(pulse); clearInterval(clock);
  $('stop').disabled=true; $('begin-test').disabled=true; $('avtest').disabled=false;
  if(rec?.state==='recording') rec.stop();
  display?.getTracks().forEach(track=>track.stop());
  endMeter();
  if(run) {
    try {
      await finalChunk;
      await saves;
      const result=await post('/run/'+run+'/ended');
      $('saved').value=String(result.checkpoints);
      say(reason+' Last saved checkpoint: '+result.checkpoints+'.');
      await history();
      $('start').disabled=false;
    } catch(e) {say(reason+' Save not confirmed: '+e.message+'. Check the saved checkpoints.');}
  } else {say(reason); $('start').disabled=false;}
}
function startChunk(stream) {
  const chunk=++sequence;
  const current=new MediaRecorder(stream,diagnostic?{mimeType:captureMime,videoBitsPerSecond:350000}:{mimeType:captureMime,audioBitsPerSecond:24000});
  rec=current;
  const parts=[];
  const startMs=Math.round(performance.now()-startedAt);
  let finishChunk;
  finalChunk=new Promise(resolve=>{finishChunk=resolve;});
  current.ondataavailable=e=>{if(e.data.size) parts.push(e.data);};
  current.onerror=e=>{void finish('Recording error: '+e.error.message);};
  current.onstop=()=>{
    if(!parts.length) {finishChunk(); return;}
    const blob={data:new Blob(parts,{type:captureMime}),startMs,endMs:Math.round(performance.now()-startedAt)};
    saves=saves.then(()=>post('/run/'+run+'/'+String(chunk).padStart(4,'0'),blob)).then(r=>{
      $('saved').value=String(r.checkpoints);
      if(!ended) say('Recording. Last saved checkpoint: '+r.checkpoints+'.');
    });
    finishChunk();
    saves.catch(e=>{void finish('Recording stopped because a checkpoint could not be saved. '+e.message);});
  };
  try { if(diagnostic) current.start(1000); else current.start(); } catch(e) { finishChunk(); throw e; }
  timer=setTimeout(()=>{
    if(ended) return;
    if(diagnostic) { void finish('30-second synthetic sample finished.'); return; }
    current.stop();
    try {startChunk(stream);} catch(e) {void finish(e.message);}
  },30000);
}
async function beginRecording(stream) {
  const result=await post('/start');
  run=result.id; sequence=0; startedAt=performance.now(); $('saved').value='0'; tick(); clock=setInterval(tick,1000);
  saves=Promise.resolve(); finalChunk=undefined;
  if(rawTrack?.readyState!=='live'||display.getVideoTracks()[0]?.readyState!=='live') throw Error('Sharing already ended.');
  say(diagnostic?'Recording the 30-second synthetic sample.':'Recording tab audio.');
  pulse=setInterval(()=>post('/run/'+run+'/heartbeat').catch(e=>{void finish('Storage error: '+e.message);}),5000);
  startChunk(stream);
}
$('start').onclick=async ()=>{
  $('start').disabled=true;
  $('avtest').disabled=true;
  run=undefined;rec=undefined;ended=false;finalChunk=undefined;rawTrack=undefined;selectedSurface=undefined;
  diagnostic=$('avtest').checked;
  captureMime=diagnostic?['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t)):mime;
  try {
    if(!captureMime) throw Error('Required MediaRecorder format unsupported.');
    if(globalThis.AudioContext){
      try {meterCtx=new AudioContext();void meterCtx.resume().catch(()=>{});} catch {}
    }
    // Standard Chrome picker, matching the minimal Stayput capture constraints.
    display=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:30}},audio:true});
    const video=display.getVideoTracks()[0];
    rawTrack=display.getAudioTracks()[0];
    selectedSurface=video?.getSettings().displaySurface;
    const handle=video?.getCaptureHandle?.();
    pickedSynthetic=handle?.handle==='synthetic-speech-source-ab1' && handle.origin===location.origin;
    if(diagnostic&&!pickedSynthetic) throw Error('Synthetic source identity not verified. Nothing recorded. Choose the Synthetic speech source test tab.');
    if(diagnostic) video.addEventListener('capturehandlechange',()=>{
      const current=video.getCaptureHandle?.();
      if(current?.handle!=='synthetic-speech-source-ab1'||current.origin!==location.origin)
        void finish('Synthetic test source changed.');
    });
    describe();
    if(!rawTrack || selectedSurface!=='browser') throw Error('No Chrome tab audio was shared. Choose a tab and enable Share tab audio.');
    display.getTracks().forEach(t=>t.addEventListener('ended',()=>{void finish('Chrome sharing ended.');},{once:true}));
    $('stop').disabled=false;
    startMeter(rawTrack);
    if(diagnostic){
      say('Tab shared. Play the synthetic source, then start the 30-second sample.');
      $('begin-test').disabled=false;
      $('begin-test').onclick=async()=>{
        $('begin-test').disabled=true;
        try {await beginRecording(new MediaStream([video,rawTrack]));}
        catch(e) {void finish(e.message);}
      };
    }else await beginRecording(new MediaStream([rawTrack]));
  }catch(e) {await finish(e.message);}
};
$('stop').onclick=()=>{void finish('Stopped by user.');};
(async()=>{
  db=await openDB();
  await history();
  if(!navigator.mediaDevices?.getDisplayMedia || !globalThis.MediaRecorder?.isTypeSupported(mime)) throw Error('Storage can be opened, but Chrome tab capture is unavailable here.');
  $('start').disabled=false;
  say('Ready. Closing the tab can lose the in-flight chunk.');
})().catch(e=>say(e.message));
