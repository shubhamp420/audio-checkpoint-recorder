'use strict';
// Minimal ZIP STORE writer; FFmpeg inputs remain separate, with no compression.
async function makeStoredZip(files) {
  const table=Uint32Array.from({length:256},(_,i)=>{
    for(let k=0;k<8;k++) i=(i&1)?(0xedb88320^(i>>>1)):(i>>>1);
    return i>>>0;
  });
  const parts=[],central=[];
  let offset=0, directoryBytes=0;
  const u=(buf,i,n)=>new DataView(buf.buffer).setUint32(i,n,true);
  const s=(buf,i,n)=>new DataView(buf.buffer).setUint16(i,n,true);
  for(const {name,data} of files) {
    if(!/^(?:[0-9]{4}\.webm|manifest\.json)$/.test(name)) throw Error('Unexpected ZIP member name.');
    if(offset+data.size>64*1024*1024) throw Error('ZIP exceeds 64 MiB. Download chunks individually.');
    const bytes=new Uint8Array(await data.arrayBuffer());
    let crc=0xffffffff;
    for(const b of bytes) crc=table[(crc^b)&255]^(crc>>>8);
    crc=(~crc)>>>0;
    const n=new TextEncoder().encode(name);
    const lh=new Uint8Array(30+n.length), ch=new Uint8Array(46+n.length);
    u(lh,0,0x04034b50); s(lh,4,20); s(lh,12,33);
    u(lh,14,crc); u(lh,18,data.size); u(lh,22,data.size); s(lh,26,n.length); lh.set(n,30);
    u(ch,0,0x02014b50); s(ch,4,20); s(ch,6,20); s(ch,14,33);
    u(ch,16,crc); u(ch,20,data.size); u(ch,24,data.size); s(ch,28,n.length);
    u(ch,42,offset); ch.set(n,46);
    parts.push(lh,data); central.push(ch); offset+=lh.length+data.size; directoryBytes+=ch.length;
  }
  const tail=new Uint8Array(22);
  u(tail,0,0x06054b50); s(tail,8,files.length); s(tail,10,files.length);
  u(tail,12,directoryBytes); u(tail,16,offset);
  return new Blob([...parts,...central,tail],{type:'application/zip'});
}
