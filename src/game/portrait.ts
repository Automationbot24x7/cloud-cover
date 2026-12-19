import { CRESTS } from './squad';

/** A larger, inked view of a courier for the two score screens.
 * Paint once per run, independently of the arena renderer. */
export function drawCourier(canvas: HTMLCanvasElement, perfect: number, record = false) {
  const c = canvas.getContext('2d', {willReadFrequently:true})!;
  c.setTransform(canvas.width/400, 0, 0, canvas.height/400, 0, 0);
  c.clearRect(0,0,400,400);
  type Paint = string | CanvasGradient;
  const ink = '#091f46', cream = '#fff6d6', amber = '#ffb119';
  function wash(y: number, span: number, ...colors: string[]) {
    const g = c.createLinearGradient(0,y,0,y+span);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    return g;
  }
  function fill(paint: Paint, width: number) {
    c.lineJoin = 'round';
    c.fillStyle = paint;
    c.fill();
    if (width) {
      c.lineWidth = width;
      c.strokeStyle = ink;
      c.stroke();
    }
  }
  function oval(x:number, y:number, w:number, h:number, paint:Paint, tilt=0, line=0) {
    c.beginPath();
    c.ellipse(x,y,w,h,tilt,0,Math.PI*2);
    fill(paint,line);
  }
  function shape(paint: Paint, d: string, width=0) {
    const p = new Path2D(d);
    c.fillStyle = paint;
    c.fill(p);
    if (width) {
      c.strokeStyle = ink;
      c.lineWidth = width;
      c.stroke(p);
    }
  }

  if (record) {
    const gold = wash(20,374,'#fff9c3','#ffb624','#fff4a8','#ff8b1d','#ffd95e');
    oval(205,210,183,183,gold,0,7);
    c.save();
    c.translate(205,210);
    for (let i=0; i<40; i++) {
      c.rotate(Math.PI/20);
      oval(0,-173,2.1,5,'#ad5908',.58);
    }
    c.restore();
  }
  oval(205,210,164,164,wash(50,320,'#10c9ff','#1b6bea','#072553'),0,7);
  c.beginPath();
  c.arc(205,210,157,0,Math.PI*2);
  c.strokeStyle = '#a5faff';
  c.lineWidth = 4;
  c.stroke();
  for (const [x,y,r] of [[42,125,19],[353,66,24],[321,35,9],[366,305,16],[116,342,14]]) {
    c.save();
    c.translate(x,y);
    c.scale(r,r);
    shape('#fff6ac','M0 -1 Q.18 -.18 .84 0 Q.18 .18 0 1 Q-.18 .18 -.84 0 Q-.18 -.18 0 -1');
    c.restore();
  }
  if (record) {
    const gold = wash(6,91,'#fff8bf','#ffca24','#ee7f0b');
    c.save();
    c.translate(73,64);
    c.rotate(-.48);
    c.translate(-70,-53);
    shape(gold,'M15 29 L54 52 L70 11 L91 49 L123 27 L110 83 L31 83Z',6);
    shape(gold,'M30 77 Q71 82 112 77 L111 94 Q68 99 31 94Z',5);
    shape('#15e9ea','M71 47 L81 60 L71 73 L61 60Z',3);
    for (const [x,y] of [[15,29],[70,11],[123,27]]) oval(x,y,6,6,'#ffec79',0,4);
    c.restore();
  }
  // Feet, belly and the two tails of the scarf.
  oval(183,347,33,18,'#ff6418',-.24,6);
  oval(272,332,31,24,'#ff811f',-.84,6);
  oval(273,333,17,12,'#ffae28',-.84);
  oval(217,279,69,65,wash(235,109,'#ff8210','#ffc52f'),-.2,6);
  oval(229,294,45,38,cream,-.25);
  shape('#157bf2','M172 242 Q101 283 19 232 L40 278 L15 306 Q111 323 173 267Z',6);
  shape('#7ceaff','M160 261 Q91 302 39 284 L33 293 Q87 314 160 261');
  shape('#165ad2','M164 257 Q134 309 71 328 L117 331 L124 353 Q155 333 183 270Z',6);
  shape(amber,'M267 259 Q330 263 361 208 C407 245 330 310 279 294Z',6);
  shape(cream,'M308 257 Q345 244 360 218 C381 249 339 271 315 267Z');
  oval(213,248,86,32,wash(222,61,'#1cd5ff','#0466ed','#103c9f'),-.08,6);
  oval(155,250,22,20,'#1785ff',0,5);

  // Two swept feathers, the same five crest colours as the flock.
  const crest = CRESTS[perfect % CRESTS.length];
  shape(crest,'M191 109 C134 84 77 42 109 22 C138 6 186 52 205 91 C200 22 271 6 245 54 L219 101Z',7);
  shape('#ffffffab','M117 31 Q132 18 165 60 Q125 32 117 42Z');
  oval(215,165,119,98,wash(66,199,'#ffe45c','#ffb21b','#f17710'),-.09,7);
  shape('#fff2a9','M125 127 Q154 75 224 81 Q167 93 125 127');
  oval(193,180,56,61,cream,-.15);
  oval(274,169,47,56,cream,-.16);
  for (const [x,y] of [[202,170],[280,161]]) {
    oval(x,y,15,24,'#201633',-.14);
    oval(x+4,y-10,6,7,'white');
    oval(x-3,y+12,3,3,'#8fcaff');
    oval(x+(x<230 ? -33 : 23),y+31,13,7,'#ff8659',-.13);
  }
  shape('#9e2733','M214 201 Q250 268 274 196Z',5);
  oval(246,219,12,6,'#ff7163',-.1);
  shape('#ff8317','M208 199 Q235 167 278 192 Q285 202 249 208 Q215 212 208 199Z',5);
  oval(235,191,10,3,'#ffe781',-.18);
  // Near wing up in a high five.
  shape(wash(153,148,'#ffe062','#ffac19'),'M173 273 C149 230 114 213 79 165 C60 132 39 167 55 200 C22 184 22 222 53 244 C27 246 57 283 111 288 Q169 308 173 273Z',7);
  shape(cream,'M115 220 Q89 199 72 166 Q47 146 68 213 Q22 192 59 234 Q109 271 115 220');
}
