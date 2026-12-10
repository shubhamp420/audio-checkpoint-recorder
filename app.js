'use strict';
const $ = id => document.getElementById(id);
let db, run, display, rec, timer, pulse, sequence, ended, saves, finalChunk, clock, startedAt;
const mime = 'audio/webm;codecs=opus';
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
    const result={id:crypto.randomUUID(),state:'recording',heartbeat:Date.now(),checkpoints:0};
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
async function batch(id,count) {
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
  files.push({name:'manifest.json',data:new Blob([JSON.stringify({runId:id,count,mediaType:mime,chunks:items},null,2)])});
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
      b.onclick=()=>batch(result.id,result.checkpoints).catch(e=>say(e.message));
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
  $('stop').disabled=true;
  if(rec?.state==='recording') rec.stop();
  display?.getTracks().forEach(track=>track.stop());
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
  } else say(reason);
}
function startChunk(audio) {
  const chunk=++sequence;
  const current=new MediaRecorder(audio,{mimeType:mime,audioBitsPerSecond:24000});
  rec=current;
  const parts=[];
  const startMs=Math.round(performance.now()-startedAt);
  let finishChunk;
  finalChunk=new Promise(resolve=>{finishChunk=resolve;});
  current.ondataavailable=e=>{if(e.data.size) parts.push(e.data);};
  current.onerror=e=>{void finish('Recording error: '+e.error.message);};
  current.onstop=()=>{
    if(!parts.length) {finishChunk(); return;}
    const blob={data:new Blob(parts,{type:mime}),startMs,endMs:Math.round(performance.now()-startedAt)};
    saves=saves.then(()=>post('/run/'+run+'/'+String(chunk).padStart(4,'0'),blob)).then(r=>{
      $('saved').value=String(r.checkpoints);
      if(!ended) say('Recording. Last saved checkpoint: '+r.checkpoints+'.');
    });
    finishChunk();
    saves.catch(e=>{void finish('Recording stopped because a checkpoint could not be saved. '+e.message);});
  };
  current.start();
  timer=setTimeout(()=>{
    if(ended) return;
    current.stop();
    try {startChunk(audio);} catch(e) {void finish(e.message);}
  },30000);
}
$('start').onclick=async ()=>{
  $('start').disabled=true;
  try {
    display=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true,systemAudio:'exclude',surfaceSwitching:'exclude'});
    const video=display.getVideoTracks()[0], audio=display.getAudioTracks()[0];
    if(!audio || video?.getSettings().displaySurface!=='browser')
      throw Error('No Chrome tab audio was shared. Choose a tab and enable Share tab audio.');
    const result=await post('/start');
    run=result.id; sequence=0; startedAt=performance.now(); $('saved').value='0'; tick(); clock=setInterval(tick,1000); saves=Promise.resolve(); ended=false;
    if(audio.readyState!=='live'||video.readyState!=='live') throw Error('Sharing already ended.');
    display.getTracks().forEach(t=>t.addEventListener('ended',()=>{void finish('Chrome sharing ended.');},{once:true}));
    $('stop').disabled=false;
    say('Tab audio live. Start synthetic playback now.');
    pulse=setInterval(()=>post('/run/'+run+'/heartbeat').catch(e=>{void finish('Connection lost: '+e.message);}),5000);
    startChunk(new MediaStream([audio]));
  }catch(e) {
    clearInterval(pulse); display?.getTracks().forEach(t=>t.stop());
    if(run&&!ended) await finish(e.message);
    else say(e.message);
    if(!run) $('start').disabled=false;
  }
};
$('stop').onclick=()=>{void finish('Stopped by user.');};
(async()=>{
  db=await openDB();
  await history();
  if(!navigator.mediaDevices?.getDisplayMedia || !globalThis.MediaRecorder?.isTypeSupported(mime)) throw Error('Storage can be opened, but Chrome tab capture is unavailable here.');
  $('start').disabled=false;
  say('Ready. Closing the tab can lose the in-flight chunk.');
})().catch(e=>say(e.message));
