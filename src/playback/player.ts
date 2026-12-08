/**
 * Web Audio による全声部再生（簡易音色）。
 * スケジュールは buildPlayNotes で作り、少し先読みして AudioContext の時刻に予約する。
 */
import type { Project } from '../domain/types';
import { buildPlayNotes, qToSec, secToQ, tempoMap, type MixOptions, type TempoSegment } from './schedule';

export interface PlayRequest {
  readonly project: Project;
  readonly fromQ: number;
  /** 終了位置（ループ時はループ終端）。 */
  readonly toQ?: number;
  readonly loop: boolean;
  /** 速度倍率（1 = 指定テンポ）。 */
  readonly speed: number;
  readonly mix: MixOptions;
}

type Listener = (q: number | null) => void;

export class Player {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private raf = 0;
  private timer = 0;
  private listener: Listener = () => undefined;
  private playing = false;

  onPosition(l: Listener) {
    this.listener = l;
  }

  get isPlaying() {
    return this.playing;
  }

  private context(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  play(req: PlayRequest) {
    this.stop();
    const ctx = this.context();
    const map = tempoMap(req.project);
    const notes = buildPlayNotes(req.project, req.fromQ, req.toQ, req.mix);
    const endQ = req.toQ ?? notes.reduce((m, n) => Math.max(m, n.endQ), req.fromQ);
    if (endQ <= req.fromQ) {
      this.listener(null);
      return;
    }
    const t0 = ctx.currentTime + 0.08;
    const base = qToSec(map, req.fromQ);
    const at = (q: number) => t0 + (qToSec(map, q) - base) / req.speed;
    for (const n of notes) this.voice(ctx, n.midi, at(n.startQ), at(n.endQ), n.gain);
    this.playing = true;
    const loopLen = at(endQ) - t0;
    const tick = () => {
      if (!this.playing) return;
      const elapsed = ctx.currentTime - t0;
      if (elapsed >= loopLen) {
        if (req.loop) {
          this.play(req);
          return;
        }
        this.stop();
        return;
      }
      this.listener(posQ(map, base, Math.max(0, elapsed) * req.speed));
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    // タブが非表示で rAF が止まっても終わりを検出する
    this.timer = window.setTimeout(() => {
      if (this.playing && !req.loop) this.stop();
    }, (loopLen + 0.3) * 1000);
  }

  stop() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.timer);
    for (const n of this.nodes) {
      try {
        n.stop();
      } catch {
        /* 既に停止 */
      }
    }
    this.nodes = [];
    this.listener(null);
  }

  /** 簡易ピアノ風の音：三角波＋正弦波、減衰しながら保持し、終端でリリース。 */
  private voice(ctx: AudioContext, m: number, start: number, end: number, gain: number) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    const g = ctx.createGain();
    const peak = 0.18 * gain;
    const dur = Math.max(0.05, end - start);
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(peak, start + 0.01);
    g.gain.exponentialRampToValueAtTime(peak * 0.35, start + Math.min(dur, 0.6) + 0.001);
    g.gain.setValueAtTime(peak * 0.35, start + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur + 0.12);
    g.connect(this.master!);
    for (const [type, mul, level] of [
      ['triangle', 1, 1],
      ['sine', 2, 0.25],
    ] as const) {
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.type = type;
      o.frequency.value = f * mul;
      og.gain.value = level;
      o.connect(og).connect(g);
      o.start(start);
      o.stop(start + dur + 0.15);
      this.nodes.push(o);
    }
  }
}

function posQ(map: readonly TempoSegment[], baseSec: number, elapsedSec: number): number {
  return secToQ(map, baseSec + elapsedSec);
}
