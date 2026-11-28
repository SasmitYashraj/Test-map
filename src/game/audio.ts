export class ForestAudio {
  private ctx: AudioContext | null = null;
  private windGain: GainNode | null = null;
  private enabled = false;
  private initialized = false;
  private stepCooldown = 0;

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (next) {
      this.ensureInit();
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.windGain && this.ctx) {
        this.windGain.gain.setTargetAtTime(0.055, this.ctx.currentTime, 0.35);
      }
    } else if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.2);
    }
  }

  public unlockFromGesture(): void {
    if (!this.enabled) return;
    this.ensureInit();
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private ensureInit(): void {
    if (this.initialized) return;
    this.initialized = true;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Subtle filtered pink-ish forest canopy wind
      const bufferSize = ctx.sampleRate * 3;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2) * 0.25;
      }

      const source = ctx.createBufferSource();
      source.buffer = noiseBuffer;
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 340;
      filter.Q.value = 0.85;

      const windGain = ctx.createGain();
      windGain.gain.value = this.enabled ? 0.055 : 0;

      source.connect(filter);
      filter.connect(windGain);
      windGain.connect(ctx.destination);
      source.start();

      this.windGain = windGain;
    } catch {
      this.ctx = null;
    }
  }

  public playFootstep(sprinting: boolean, dt: number): void {
    this.stepCooldown -= dt;
    if (this.stepCooldown > 0 || !this.enabled || !this.ctx || this.ctx.state !== 'running') {
      return;
    }
    this.stepCooldown = sprinting ? 0.16 : 0.24;

    const now = this.ctx.currentTime;
    const dur = 0.085;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) {
      const env = Math.sin((i / ch.length) * Math.PI);
      ch[i] = (Math.random() * 2 - 1) * env * 0.22;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = sprinting ? 440 : 300;
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(sprinting ? 0.045 : 0.028, now);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);
  }

  public playLanternClick(on: boolean): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(on ? 540 : 380, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 880 : 220, now + 0.06);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  public playAttuneChime(): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const freqs = [293.66, 440.0, 587.33, 880.0]; // D minor / forest fifths
    freqs.forEach((f, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.06);
      gain.gain.setValueAtTime(0.001, now + idx * 0.06);
      gain.gain.linearRampToValueAtTime(0.075, now + idx * 0.06 + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.06 + 1.6);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 1.65);
    });
  }

  public dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
