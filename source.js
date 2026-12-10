'use strict';
const picker=document.querySelector('input');
const player=document.querySelector('audio');
let url;
picker.addEventListener('change',()=>{
  if(url) URL.revokeObjectURL(url);
  if(picker.files[0]) {url=URL.createObjectURL(picker.files[0]); player.src=url;}
});
// Opt-in identity is available only to the recorder's own origin.
if(navigator.mediaDevices?.setCaptureHandleConfig){
  navigator.mediaDevices.setCaptureHandleConfig({handle:'synthetic-speech-source-ab1',exposeOrigin:true,permittedOrigins:[location.origin]});
}
const badge=document.createElement('canvas');
badge.width=350;badge.height=68;
badge.setAttribute('aria-label','Synthetic capture test marker');
document.querySelector('h1').after(badge);
const b=badge.getContext('2d');
b.fillStyle='#d7289f';b.fillRect(0,0,110,68);
b.fillStyle='#00ddbd';b.fillRect(110,0,115,68);
b.fillStyle='#f8dd17';b.fillRect(225,0,125,68);
b.fillStyle='#151515';b.font='bold 23px sans-serif';b.fillText('SYNTHETIC AB TEST',18,43);
