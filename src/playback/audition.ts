/**
 * 単音試聴（簡易）。本格的な全声部再生は Phase 2。
 * Web Audio はユーザー操作後でないと開始できないため、最初の発音時に生成・resume する。
 */
import { midi, type Pitch } from '../domain/pitch';

let ctx: AudioContext | null = null;

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function frequency(p: Pitch): number {
  return 440 * Math.pow(2, (midi(p) - 69) / 12);
}

export function playPitches(pitches: readonly Pitch[], seconds = 0.45): void {
  const ac = context();
  if (!ac || pitches.length === 0) return;
  const now = ac.currentTime;
  const master = ac.createGain();
  master.gain.value = 0.22 / Math.sqrt(pitches.length);
  master.connect(ac.destination);
  for (const p of pitches) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.value = frequency(p);
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(1, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    osc.connect(g).connect(master);
    osc.start(now);
    osc.stop(now + seconds + 0.05);
  }
}
