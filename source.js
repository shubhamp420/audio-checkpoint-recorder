'use strict';
const picker=document.querySelector('input');
const player=document.querySelector('audio');
let url;
picker.addEventListener('change',()=>{
  if(url) URL.revokeObjectURL(url);
  if(picker.files[0]) {url=URL.createObjectURL(picker.files[0]); player.src=url;}
});
