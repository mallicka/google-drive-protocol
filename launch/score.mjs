// Original plucked synth score, 120 bpm. Render a deterministic stereo master.
import {execFileSync} from "node:child_process";
const rate=44100,n=42*rate,a=new Float32Array(n*2)
let seed=9937
function play(time,length,volume,pan,fn){
  for(let i=0,k=2*Math.round(time*rate);i<length*rate&&k<a.length;i++,k+=2){
    const t=i/rate
    const sample=fn(t)*volume*Math.min(1,t*160,(length-t)*22)
    a[k]+=sample*(1-pan);a[k+1]+=sample*(1+pan)
  }
}
const sin=Math.sin
function note(time,midi,gain,life,pan=0){
 const w=2*Math.PI*440*2**((midi-69)/12)
 play(time,life,gain,pan,t=>Math.exp(-3.5*t/life)*(sin(w*t+.46*sin(w*2*t)*Math.exp(-6*t))+.18*sin(w*2.003*t)))
}
function dust(t,vol,life){
 let old=0
 play(t,life,vol,-.14,x=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;let r=seed/2147483648-1,d=r-old;old=r;return d*Math.exp(-6*x/life)})
}
const chords=[[50,57,61,66,69,76],[45,52,59,61,68,73],[49,56,59,64,68,71],[42,49,57,61,64,69]]
for(let i=0;i<21;i++){
 const t=i*2,c=chords[i%4]
 if(i===20)break
 note(t,c[0]-12,.21,1.7)
 for(let j=0;j<4;j++)note(t+.038*j,c[j+1],.069,2.2,(j%2?.31:-.31))
 if(i===11)continue
 for(let j=0;j<6;j++){
 const at=t+[0,.375,.75,1,1.25,1.75][j]
 note(at,c[[2,4,3,5,4,3][j]]+(i%3===2?0:12),.057,.54,j%2?.4:-.4)
 note(at+.375,c[[2,4,3,5,4,3][j]]+12,.018,.46,j%2?-.55:.55)
 }
 if(i>0&&i<19){
 for(const offset of [0,1,1.75])play(t+offset,.28,.25,0,x=>sin(310*x+9*(1-Math.exp(-50*x)))*Math.exp(-16*x))
 for(let j=0;j<4;j++)dust(t+.25+j*.5,.046,.083)
 dust(t+.5,.095,.14);dust(t+1.5,.095,.14)
 }
}
for(const t of [2,4,10,15,17,19,21,23.5,26,28,31.9,33.5,35,37,38]){
 dust(t,.17,.073);note(t,80,.15,.083);note(t+.045,72,.07,.09)
}
for(const t of [19,34,38.5]) [69,73,76].forEach((v,j)=>note(t+j*.117,v,.13,1.1))
for(const m of [38,57,61,66,69,76])note(40,m,.115,2)
execFileSync('ffmpeg',['-loglevel','error','-y','-f','f32le','-ar','44100','-ac','2','-i','pipe:0','-af','loudnorm=I=-17:TP=-2:LRA=9,afade=t=out:st=40.7:d=1.28','-ar','48000','-c:a','aac','-b:a','192k','assets/score.m4a'],{input:Buffer.from(a.buffer)})
