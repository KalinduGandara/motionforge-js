import { theme } from "../render/channel-theme.js";
import type { Canvas2DLike } from "../render/renderer.js";
import type { MotionScene, SceneContext } from "./types.js";

const names = ["Rock", "Paper", "Scissors"];
const colors = [theme.coral, theme.cyan, theme.lilac];
const arena = 392;
const radius = 16;
const tau = 2 * Math.PI;
interface Piece { x: number; y: number; vx: number; vy: number; team: number }

function icon(c: CanvasRenderingContext2D, team: number, x: number, y: number) {
  c.save();
  c.translate(x, y);
  c.fillStyle = c.strokeStyle = colors[team];
  c.lineWidth = 3;
  c.beginPath();
  if (team === 0) {
    c.moveTo(-14, 3); c.lineTo(-8, -10); c.lineTo(5, -14); c.lineTo(14, -2);
    c.lineTo(9, 11); c.lineTo(-7, 12); c.closePath(); c.fill();
  } else if (team === 1) {
    c.moveTo(-10,-14); c.lineTo(4,-14); c.lineTo(11,-7); c.lineTo(11,14);
    c.lineTo(-10,14); c.closePath(); c.fill();
    c.fillStyle = theme.bg; c.fillRect(-6,-3,13,2); c.fillRect(-6,3,9,2);
  } else {
    for (const side of [-1,1]) {
      c.moveTo(side*12,9); c.arc(side*7,9,5,0,tau);
      c.moveTo(side*5,5); c.lineTo(-side*10,-14);
    }
    c.stroke();
  }
  c.restore();
}

export class RpsArenaScene implements MotionScene {
  readonly id = "rps-arena";
  readonly title = "Rock Paper Scissors";
  readonly defaultHook = "Which team takes the circle?";
  readonly accentColor = theme.cyan;
  readonly defaultAudio = {mode:"midi-note" as const, instrument:"kalimba" as const};
  private ctx!: SceneContext;
  private pieces: Piece[] = [];
  private counts = [16,16,16];
  private time = 0;
  private done = false;
  private tone = -1;

  setup(ctx: SceneContext) {
    this.ctx = ctx;
    for (let team = 0; team < 3; team++) {
      for (let i = 0; i < 16; i++) {
        const column = i % 4, row = Math.floor(i / 4);
        const a = team*tau/3 + (column-1.5)*0.26;
        const r = 146 + row*55;
        const heading = a + Math.PI + ctx.rng.range(-1.2,1.2);
        this.pieces.push({x:r*Math.cos(a),y:r*Math.sin(a),vx:225*Math.cos(heading),vy:225*Math.sin(heading),team});
      }
    }
  }

  step(dt: number, time: number) {
    if (this.done) return;
    this.time = time;
    for (const p of this.pieces) {
      p.x += dt*p.vx; p.y += dt*p.vy;
      const d = Math.hypot(p.x,p.y);
      if (d > arena-radius) {
        const nx=p.x/d, ny=p.y/d;
        const radial=Math.max(0,p.vx*nx+p.vy*ny);
        p.vx-=2*radial*nx; p.vy-=2*radial*ny;
        p.x=(arena-radius)*nx; p.y=(arena-radius)*ny;
      }
    }
    for (let i=0; i<this.pieces.length; i++) {
      const a=this.pieces[i];
      for (let j=i+1; j<this.pieces.length; j++) {
        const b=this.pieces[j], dx=b.x-a.x, dy=b.y-a.y;
        if (dx*dx+dy*dy >= 4*radius*radius) continue;
        const d=Math.hypot(dx,dy)||0.001, nx=dx/d, ny=dy/d;
        const shift=(2*radius-d)/2;
        a.x-=nx*shift; a.y-=ny*shift; b.x+=nx*shift; b.y+=ny*shift;
        const impulse=(a.vx-b.vx)*nx+(a.vy-b.vy)*ny;
        if (impulse<=0) continue;
        a.vx-=impulse*nx; a.vy-=impulse*ny; b.vx+=impulse*nx; b.vy+=impulse*ny;
        if (a.team===b.team) continue;
        const winner=(a.team-b.team+3)%3===1?a:b;
        const loser=winner===a?b:a;
        this.counts[loser.team]--; this.counts[winner.team]++;
        loser.team=winner.team;
        if (time-this.tone>0.16) {
          this.ctx.emitAudio({timeSec:time,kind:"melody",midiNote:[60,67,72][winner.team],pan:winner.x/arena,velocity:0.48});
          this.tone=time;
        }
      }
    }
    this.done=Math.max(...this.counts)===this.pieces.length || time>=22;
  }

  draw(gfx:Canvas2DLike) {
    gfx.clear(theme.bg);
    gfx.setWorldTransform(this.ctx.viewWidth,this.ctx.viewHeight);
    const c=gfx.raw;
    c.beginPath(); c.arc(0,0,arena,0,tau); c.fillStyle="#101D2A"; c.fill();
    c.strokeStyle=theme.cyan; c.lineWidth=3; c.stroke();
    for (const p of this.pieces) icon(c,p.team,p.x,p.y);
    c.font = '700 29px "Outfit", sans-serif'; c.textAlign="center";
    this.counts.forEach((n,team)=>{
      c.fillStyle=colors[team];
      c.fillText(names[team]+"  "+n,(team-1)*257,458);
    });
  }

  getSnapshot() {
    const max=Math.max(...this.counts);
    const leader=names[this.counts.indexOf(max)];
    const result=this.counts.filter(n=>n===max).length>1?"Tied at the bell":leader+(max===48?" takes the circle":" leads at the bell");
    return {fillRatio:max/48,count:48,metricLabel:this.done?result:
      this.time<4?"Win a collision to convert a rival":Math.ceil(22-this.time)+" seconds left",
      isComplete:this.done,climaxReached:this.done};
  }
}
