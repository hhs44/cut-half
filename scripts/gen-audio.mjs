/**
 * 音频生成器 —— 纯代码合成（无第三方依赖、无外部素材）。
 *
 * 用法：node scripts/gen-audio.mjs [输出目录，默认 public/audio]
 *
 * 产物（16-bit PCM / 22050 Hz / 单声道 WAV）：
 *   bgm.wav      ~8s 背景音乐（柔和琶音垫，首尾相接可循环）
 *   knife.wav    0.25s 挥刀 whoosh（带通噪声 + 下滑包络）
 *   perfect.wav  0.7s 通关铃（C-E-G-C 琶音，钟形衰减）
 *   fail.wav     0.5s 失败闷响（正弦下滑 + 短噪声）
 *   tick.wav     0.06s 倒计时滴答
 *
 * 来源声明：全部由本脚本的确定性数学公式合成（正弦/噪声/包络），
 * 不含任何第三方采样 —— 无版权风险。改参数重新生成即可。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT_DIR = resolve(process.argv[2] ?? 'public/audio');
const SR = 22050;

/* ------------------------------------------------------------ WAV 写出 */

function writeWav(name, samples) {
  const n = samples.length;
  const dataSize = n * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  for (let i = 0; i < n; i += 1) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  writeFileSync(resolve(OUT_DIR, name), buf);
  console.log(`[gen-audio] ${name}  ${n} samples  ${(n / SR).toFixed(2)}s  ${buf.length} B`);
}

/* ------------------------------------------------------------ 工具 */

const TAU = Math.PI * 2;
const sine = (f, t) => Math.sin(TAU * f * t);

/** 确定性伪随机（同一 seed 同一序列） */
function makeNoise(seed = 20261220) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/** 简单一阶低通 */
function lowpass(samples, cutoff) {
  const dt = 1 / SR;
  const rc = 1 / (TAU * cutoff);
  const a = dt / (rc + dt);
  let y = 0;
  return samples.map((x) => {
    y += a * (x - y);
    return y;
  });
}

/** 简单一阶高通 */
function highpass(samples, cutoff) {
  const dt = 1 / SR;
  const rc = 1 / (TAU * cutoff);
  const a = rc / (rc + dt);
  let xPrev = 0;
  let yPrev = 0;
  return samples.map((x) => {
    const y = a * (yPrev + x - xPrev);
    xPrev = x;
    yPrev = y;
    return y;
  });
}

const seconds = (s) => Math.round(s * SR);

/* ------------------------------------------------------------ BGM */

function genBgm() {
  const dur = 8;
  const n = seconds(dur);
  const out = new Float64Array(n);

  // C 大调祥和进行：Cmaj7 → Am7 → Fmaj7 → G6，每个 2 秒
  const chords = [
    [261.63, 329.63, 392.0, 493.88],
    [220.0, 261.63, 329.63, 392.0],
    [174.61, 220.0, 261.63, 349.23],
    [196.0, 246.94, 293.66, 392.0],
  ];
  const chordDur = dur / chords.length;

  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const chord = chords[Math.min(chords.length - 1, Math.floor(t / chordDur))];
    let v = 0;
    for (let k = 0; k < chord.length; k += 1) {
      // 每个音带一点缓慢颤音，避免死板
      const vib = 1 + 0.0015 * sine(0.18 + k * 0.05, t);
      v += sine(chord[k] * vib, t) * (k === 0 ? 0.32 : 0.2);
    }
    // 缓慢的整体呼吸包络（8s 一个周期，首尾都接近同一相位 → 循环接缝不炸）
    v *= 0.55 + 0.45 * Math.sin(TAU * t / dur - Math.PI / 2) * 0.5 + 0.5;
    out[i] = v * 0.32;
  }

  // 首尾 30ms 交叉淡化，保证循环无缝
  const fade = seconds(0.03);
  for (let i = 0; i < fade; i += 1) {
    const w = i / fade;
    out[i] = out[i] * w + out[n - fade + i] * (1 - w);
  }

  writeWav('bgm.wav', Array.from(out));
}

/* ------------------------------------------------------------ 挥刀 whoosh */

function genKnife() {
  const dur = 0.28;
  const n = seconds(dur);
  const noise = makeNoise(7);
  const raw = Array.from({ length: n }, (_, i) => noise());

  // 频率扫降的低通：先亮后闷
  const out = new Float64Array(n);
  let y = 0;
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const progress = t / dur;
    const cutoff = 4200 * Math.pow(0.18, progress) + 240;
    const dt = 1 / SR;
    const rc = 1 / (TAU * cutoff);
    const a = dt / (rc + dt);
    y += a * (raw[i] - y);
    // 挥刀包络：快起、慢落
    const env = Math.pow(1 - progress, 1.6) * Math.min(1, progress * 14);
    out[i] = y * env * 1.4;
  }
  writeWav('knife.wav', Array.from(out));
}

/* ------------------------------------------------------------ 通关铃 */

function genPerfect() {
  const dur = 0.75;
  const n = seconds(dur);
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  const step = 0.11;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    let v = 0;
    for (let k = 0; k < notes.length; k += 1) {
      const start = k * step;
      if (t < start) continue;
      const local = t - start;
      // 钟形：基频 + 一个八度上的泛音，指数衰减
      const decay = Math.exp(-local * 4.2);
      v += (sine(notes[k], t) * 0.55 + sine(notes[k] * 2, t) * 0.18) * decay;
    }
    out[i] = v * 0.5;
  }
  writeWav('perfect.wav', Array.from(out));
}

/* ------------------------------------------------------------ 失败闷响 */

function genFail() {
  const dur = 0.5;
  const n = seconds(dur);
  const noise = makeNoise(99);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / SR;
    const progress = t / dur;
    const f = 200 * Math.pow(0.35, progress) + 55;
    const env = Math.exp(-progress * 5.2);
    out[i] = (sine(f, t) * 0.8 + noise() * 0.08 * env) * env * 0.7;
  }
  writeWav('fail.wav', Array.from(out));
}

/* ------------------------------------------------------------ 滴答 */

function genTick() {
  const dur = 0.07;
  const n = seconds(dur);
  const noise = makeNoise(3);
  const raw = Array.from({ length: n }, () => noise());
  const hp = highpass(lowpass(raw, 5200), 1400);
  const out = hp.map((v, i) => {
    const t = i / SR;
    const env = Math.exp(-(t / dur) * 7);
    return v * env * 0.65;
  });
  writeWav('tick.wav', out);
}

mkdirSync(OUT_DIR, { recursive: true });
genBgm();
genKnife();
genPerfect();
genFail();
genTick();
console.log(`[gen-audio] 全部生成到 ${OUT_DIR}（纯代码合成，无第三方素材）`);
