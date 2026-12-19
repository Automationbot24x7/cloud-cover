import { ARENA } from './levels';
import type { Vec } from '../core/types';

// Printed in world units. The flat deck and the 3D material use this same mould.
export function deckPrint() {
  const canvas = document.createElement('canvas');
  const { w, h } = ARENA;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const g = canvas.getContext('2d', { willReadFrequently:true })!;
  g.scale(2,2);
  const coat = g.createRadialGradient(760,380,70,760,380,890);
  coat.addColorStop(0,'#e0eef6');
  coat.addColorStop(1,'#a4c1d6');
  g.fillStyle = coat;
  g.fillRect(0,0,w,h);
  for (let row = 0; row < 5; row++) for (let col = -1; col < 6; col++) {
    const x = col * 300 + (row % 2) * 150, y = row * 148;
    g.beginPath();
    g.roundRect(x+1,y+1,298,146,10);
    g.strokeStyle = '#6087a84a';
    g.lineWidth = 1.4;
    g.stroke();
    g.fillStyle = (col+row)%3 ? '#ffffff0b' : '#618db10b';
    g.fill();
    g.fillStyle = '#7395ac88';
    for (const dx of [10,290]) for (const dy of [9,139]) {
      g.beginPath();
      g.arc(x+dx,y+dy,1.5,0,Math.PI*2);
      g.fill();
    }
    g.fillStyle = '#ffffff50';
    g.fillRect(x+10,y+2,280,2);
  }
  g.translate(w/2,h/2);
  g.strokeStyle = '#ffffff70';
  for (const r of [248,256,314]) {
    g.lineWidth = r === 314 ? 12 : 3;
    g.setLineDash(r === 314 ? [2,14.44] : []);
    g.beginPath();
    g.arc(0,0,r,0,Math.PI*2);
    g.stroke();
  }
  for (let i=0;i<4;i++) {
    const width = i%2 ? h : w, height = i%2 ? w : h;
    g.fillStyle = '#385f8a77';
    g.fillRect(-width/2,-height/2,width,6);
    for (let j=-width/2+22;j<width/2-20;j+=13) {
      g.fillRect(j,-height/2+9,2, j%5 === 0 ? 13 : 6);
    }
    g.rotate(Math.PI/2);
  }
  return canvas;
}

export function blockPrint() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const g = canvas.getContext('2d', { willReadFrequently:true })!;
  const coat = g.createLinearGradient(0,0,70,256);
  coat.addColorStop(0,'#345581');
  coat.addColorStop(1,'#132c52');
  g.fillStyle = coat;
  g.fillRect(0,0,512,256);
  g.lineWidth = 3;
  g.strokeStyle = '#142849';
  g.beginPath();
  g.roundRect(2,2,508,252,19);
  g.stroke();
  for (const x of [22,490]) for (const y of [22,234]) {
    g.fillStyle = '#8eabc8';
    g.beginPath();
    g.arc(x,y,4,0,Math.PI*2);
    g.fill();
  }
  for (let i=0;i<8;i++) {
    g.fillStyle = '#537399';
    g.fillRect(45+i*16,96,9,65);
    g.fillStyle = '#071d39';
    g.fillRect(45+i*16,96,9,62);
  }
  for (let i=0;i<3;i++) {
    g.fillStyle = i ? '#81a1bd' : '#55ddff';
    g.fillRect(408+i*18,216,11,10);
  }
  return canvas;
}

// All course shells are convex. Intersect adjacent inset edges so even
// diagonal bevels end at the collision boundary.
export function inset(poly: Vec[], width: number) {
  const edges = poly.map((p,i) => {
    const q = poly[(i+1)%poly.length];
    const l = Math.hypot(q.x-p.x,q.y-p.y);
    return {x:(p.y-q.y)/l,y:(q.x-p.x)/l};
  });
  const sign = Math.sign(poly.reduce((sum,p,i) => {
    const q = poly[(i+1)%poly.length];
    return sum + p.x*q.y - q.x*p.y;
  },0));
  return poly.map((p,i) => {
    const a = edges[(i+poly.length-1)%poly.length], b = edges[i];
    const scale = sign*width/(1+a.x*b.x+a.y*b.y);
    return {x:p.x+(a.x+b.x)*scale,y:p.y+(a.y+b.y)*scale};
  });
}
