// 하모니카 소리를 계산으로 만든다(녹음이 아니다). 트레몰로는 음높이가 조금 다른 떨판 두 장이 함께 울려 물결치고, 다이아토닉과 크로매틱은 한 장이 울린다
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const hertz = (n) => 440 * 2 ** ((STEP[n[0]] + (n[1] === "#" ? 1 : n[1] === "b" ? -1 : 0) + 12 * (+n.at(-1) + 1) - 69) / 12);
export const wobble = (f) => 5.6 * (f / 523.25) ** 0.4; // 트레몰로가 1초에 물결치는 횟수. 높은 음일수록 빠르다(정한 값)
const HARM = { tremolo: [1, 0.64, 0.45, 0.32, 0.215, 0.16, 0.118, 0.088, 0.064, 0.048, 0.036, 0.028, 0.021, 0.016, 0.012, 0.009], diatonic: [1, 0.6, 0.47, 0.29, 0.22, 0.142, 0.1, 0.07, 0.05, 0.036, 0.026, 0.018, 0.013, 0.009], chromatic: [1, 0.5, 0.36, 0.19, 0.135, 0.082, 0.056, 0.038, 0.027, 0.019, 0.013, 0.009] };

export class Reeds {
  constructor(ctx, out = ctx.destination) {
    this.ctx = ctx; this.on = new Set(); const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; }, q = (type, f, Q, gain = 0) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = Q; n.gain.value = gain; return n; };
    this.wave = Object.fromEntries(Object.entries(HARM).map(([k, a]) => [k, ctx.createPeriodicWave(new Float32Array(a.length + 1), Float32Array.from([0, ...a.map((v, i) => v * (i % 3 === 1 ? -1 : 1))]))]));
    const N = Math.round(ctx.sampleRate * 1.7), rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 1073741823.5 - 1); })(); this.air = ctx.createBuffer(1, N, ctx.sampleRate); { const a = this.air.getChannelData(0); for (let i = 0; i < N; i++) a[i] = rnd(); }
    // 몸통의 울림 → 손이 막은 정도 → 방의 울림
    this.bus = g(1); const b1 = q("peaking", 1050, 1, 2.5), b2 = q("peaking", 2900, 1.1, 4); this.lp = q("lowpass", 12000, 0.5); this.pk = q("peaking", 820, 1.4, 0); this.lvl = g(1); this.main = g(0.3);
    this.bus.connect(b1).connect(b2).connect(this.lp).connect(this.pk).connect(this.lvl).connect(this.main); this.main.connect(out);
    const L = Math.round(ctx.sampleRate * 0.9), ir = ctx.createBuffer(2, L, ctx.sampleRate), d = Math.round(ctx.sampleRate * 0.011); for (let c = 0; c < 2; c++) { const a = ir.getChannelData(c); let y = 0; for (let i = d; i < L; i++) { const t = (i - d) / ctx.sampleRate; y += (rnd() * Math.exp(-t / 0.17) - y) * 0.42; a[i] = y; } }
    const room = ctx.createConvolver(), wet = g(0.42); room.buffer = ir; this.main.connect(room).connect(wet).connect(out); this.cup(1, ctx.currentTime, 0);
  }
  /** a: 손이 뒤를 막은 정도(0 = 감싸서 닫음, 1 = 열림) */
  cup(a, t = this.ctx.currentTime, tau = 0.012) { const v = Math.min(1, Math.max(0, a)); for (const [p, x] of [[this.lp.frequency, 1500 * 8 ** v], [this.pk.gain, 4.5 * (1 - v)], [this.lvl.gain, 0.48 + 0.52 * v]]) { if (tau) p.setTargetAtTime(x, t, tau); else p.setValueAtTime(x, t); } }
  note(kind, name, t0, t1, level = 1) {
    const c = this.ctx, f = hertz(name), g = c.createGain(), two = kind === "tremolo", b = two ? wobble(f) / 2 : 0, end = t1 + 0.16, A = level * (523.25 / f) ** 0.28, src = [];
    for (const [hz, a] of two ? [[f - b, 0.54], [f + b, 0.46]] : [[f, 0.96]]) { const o = c.createOscillator(), v = c.createGain(); o.setPeriodicWave(this.wave[kind]); o.frequency.setValueAtTime(hz * 0.9915, t0); o.frequency.setTargetAtTime(hz, t0, 0.017); v.gain.value = a; o.connect(v).connect(g); o.start(t0); o.stop(end); src.push(o); }
    const n = c.createBufferSource(), bp = c.createBiquadFilter(), ng = c.createGain(); n.buffer = this.air; n.loop = true; bp.type = "bandpass"; bp.frequency.value = 3300; bp.Q.value = 0.7; ng.gain.setValueAtTime(0, t0 - 0.012 < 0 ? 0 : t0 - 0.012); ng.gain.linearRampToValueAtTime(0.085, t0 + 0.02); ng.gain.setTargetAtTime(0.022, t0 + 0.03, 0.03); n.connect(bp).connect(ng).connect(g); n.start(Math.max(0, t0 - 0.012), (f * 7) % 1.5); n.stop(end); src.push(n);
    g.gain.setValueAtTime(0, Math.max(0, t0 - 0.012)); g.gain.linearRampToValueAtTime(A * 0.12, t0); g.gain.linearRampToValueAtTime(A, t0 + 0.042); g.gain.setTargetAtTime(A * 0.88, t0 + 0.05, 0.14); g.gain.setTargetAtTime(0, Math.max(t0 + 0.06, t1), 0.02); g.connect(this.bus);
    const one = { g, src, end }; this.on.add(one); src[0].onended = () => { this.on.delete(one); g.disconnect(); }; return one;
  }
  /** 울리거나 예약된 음을 모두 그친다 */
  hush(t = this.ctx.currentTime) { for (const n of this.on) { n.g.gain.cancelScheduledValues(t); n.g.gain.setTargetAtTime(0, t, 0.018); for (const s of n.src) try { s.stop(t + 0.14); } catch {} } }
}
