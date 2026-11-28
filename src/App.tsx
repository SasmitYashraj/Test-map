import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Flashlight,
  Moon,
  RotateCcw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ForestEngine } from './game/ForestEngine';
import type { CameraSettings, HudSnapshot, WaystoneInfo } from './game/types';

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const COMPASS_LABELS: Array<{ deg: number; label: string }> = [
  { deg: 0, label: 'N' },
  { deg: 30, label: '30' },
  { deg: 60, label: '60' },
  { deg: 90, label: 'E' },
  { deg: 120, label: '120' },
  { deg: 150, label: '150' },
  { deg: 180, label: 'S' },
  { deg: 210, label: '210' },
  { deg: 240, label: '240' },
  { deg: 270, label: 'W' },
  { deg: 300, label: '300' },
  { deg: 330, label: '330' },
];

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ForestEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(true);
  const [contextLost, setContextLost] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [joystickKnob, setJoystickKnob] = useState<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });
  const [settings, setSettings] = useState<CameraSettings>({
    dofStrength: 1.05,
    cameraPitchDeg: 63,
    lanternOn: false,
    soundEnabled: false,
    lightingMode: 'morning',
  });

  const joystickRef = useRef<HTMLDivElement | null>(null);
  const joystickPointerIdRef = useRef<number | null>(null);
  const toastTimeoutRef = useRef<number | null>(null);

  const handleAttuneToast = useCallback((ws: WaystoneInfo) => {
    setToast(`${ws.name} attuned`);
    if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const engine = new ForestEngine(
      el,
      (snapshot) => {
        setHud(snapshot);
        setSettings((prev) =>
          prev.lanternOn === snapshot.lanternOn && prev.lightingMode === snapshot.lightingMode
            ? prev
            : {
                ...prev,
                lanternOn: snapshot.lanternOn,
                lightingMode: snapshot.lightingMode,
              },
        );
      },
      handleAttuneToast,
      (lost) => setContextLost(lost),
    );
    engineRef.current = engine;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyH') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (toastTimeoutRef.current) window.clearTimeout(toastTimeoutRef.current);
      engine.dispose();
      engineRef.current = null;
    };
  }, [handleAttuneToast]);

  const updateSetting = useCallback(<K extends keyof CameraSettings>(key: K, value: CameraSettings[K]) => {
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      engineRef.current?.updateSettings({ [key]: value });
      return next;
    });
  }, []);

  const handleReset = useCallback(() => {
    engineRef.current?.resetGame();
    setJoystickKnob({ x: 0, y: 0, active: false });
    setToast(null);
  }, []);

  const updateJoystickFromPointer = useCallback((clientX: number, clientY: number) => {
    const pad = joystickRef.current;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxRadius = rect.width * 0.36;
    const dx = clientX - cx;
    const dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, maxRadius);
    const nx = dist > 0.001 ? (dx / dist) * (clamped / maxRadius) : 0;
    const ny = dist > 0.001 ? (dy / dist) * (clamped / maxRadius) : 0;
    setJoystickKnob({ x: nx, y: ny, active: true });
    engineRef.current?.setJoystickInput(nx, ny);
  }, []);

  const handleJoystickDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      joystickPointerIdRef.current = e.pointerId;
      updateJoystickFromPointer(e.clientX, e.clientY);
    },
    [updateJoystickFromPointer],
  );

  const handleJoystickMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (joystickPointerIdRef.current !== e.pointerId) return;
      e.preventDefault();
      updateJoystickFromPointer(e.clientX, e.clientY);
    },
    [updateJoystickFromPointer],
  );

  const handleJoystickRelease = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (joystickPointerIdRef.current !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    joystickPointerIdRef.current = null;
    setJoystickKnob({ x: 0, y: 0, active: false });
    engineRef.current?.setJoystickInput(0, 0);
  }, []);

  const mapSize = hud ? hud.mapHalfSize * 2 : 32;
  const toRadarPct = (coord: number) => {
    const half = hud ? hud.mapHalfSize : 16;
    return Math.max(4, Math.min(96, ((coord + half) / (half * 2)) * 100));
  };

  const camBoxW = hud ? Math.min(95, ((hud.viewportHalfW * 2) / mapSize) * 100) : 30;
  const camBoxH = hud ? Math.min(95, ((hud.viewportHalfH * 2) / mapSize) * 100) : 20;

  // Player heading converted to compass bearing (0..360)
  const headingDeg = hud
    ? (((Math.PI - hud.playerHeading) * 180) / Math.PI + 360) % 360
    : 270;

  const staminaPct = Math.round((hud?.stamina ?? 1) * 100);

  return (
    <div className="w-full h-full flex items-center justify-center bg-[#020503] overflow-hidden">
      <div className="relative aspect-video w-full max-w-[min(100vw,calc(100vh*16/9))] max-h-[min(100vh,calc(100vw*9/16))] overflow-hidden bg-[#050d08] shadow-2xl">
        {/* Dedicated WebGL Canvas Container */}
        <div ref={mountRef} className="absolute inset-0 w-full h-full cursor-default" />

      {/* Top-Center Tactical Compass Ribbon (Reference-Matched) */}
      <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center">
        <div className="relative w-72 sm:w-96 h-7 overflow-hidden">
          <div className="absolute inset-x-0 top-3.5 h-px bg-gradient-to-r from-transparent via-[#d8e3da]/35 to-transparent" />
          {COMPASS_LABELS.map((item) => {
            let delta = item.deg - headingDeg;
            while (delta > 180) delta -= 360;
            while (delta < -180) delta += 360;
            if (Math.abs(delta) > 75) return null;
            const leftPct = 50 + (delta / 75) * 48;
            return (
              <div
                key={item.deg}
                className="absolute top-0 -translate-x-1/2 flex flex-col items-center"
                style={{ left: `${leftPct}%` }}
              >
                <span className="font-mono-tabular text-[10px] tracking-wider text-[#d8e4da]/80">
                  {item.label}
                </span>
                <span className="mt-0.5 w-px h-1.5 bg-[#d8e4da]/45" />
              </div>
            );
          })}
          {/* Center Bearing Caret */}
          <div className="absolute left-1/2 -translate-x-1/2 bottom-0 text-[9px] text-[#e7f0e9]">
            ▲
          </div>
        </div>
      </div>

      {/* Top-Left Minimal Objective Readout */}
      <header className="pointer-events-none absolute top-4 left-5 z-10 flex flex-col gap-0.5">
        <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-wide text-[#e5eee7]/90">
          Sylvan Verge
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#a7bfb0]">
          <span className="font-mono-tabular text-[#d5e8d9]">
            {hud ? `${hud.attunedCount}/${hud.totalWaystones}` : '0/5'} Relays
          </span>
          <span aria-hidden="true">·</span>
          {hud?.allAttuned ? (
            <span className="text-[#e7cf8b]">All Relays Attuned</span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Compass
                className="w-3 h-3 text-[#8bb697]"
                style={{
                  transform:
                    hud?.nearestUnattunedAngle != null
                      ? `rotate(${(hud.nearestUnattunedAngle * 180) / Math.PI}deg)`
                      : undefined,
                }}
              />
              <span className="font-mono-tabular">
                {hud?.nearestUnattunedDist != null
                  ? `${Math.round(hud.nearestUnattunedDist)}m · ${hud.nearestWaystoneName}`
                  : 'Explore the forest'}
              </span>
            </span>
          )}
        </div>
      </header>

      {/* Bottom-Left Transparent Virtual Joystick */}
      <div
        ref={joystickRef}
        onPointerDown={handleJoystickDown}
        onPointerMove={handleJoystickMove}
        onPointerUp={handleJoystickRelease}
        onPointerCancel={handleJoystickRelease}
        role="application"
        aria-label="Movement Joystick"
        className={`absolute bottom-5 left-5 z-20 w-28 h-28 rounded-full border flex items-center justify-center touch-none select-none cursor-grab active:cursor-grabbing transition-colors ${
          joystickKnob.active
            ? 'border-[#e4efe7]/45 bg-[#050d08]/25'
            : 'border-[#d3dfd6]/25 bg-[#050d08]/12 hover:border-[#d3dfd6]/38'
        }`}
      >
        {/* Subtle cardinal hairlines */}
        <span className="pointer-events-none absolute top-1.5 w-px h-2 bg-[#d3dfd6]/30" />
        <span className="pointer-events-none absolute bottom-1.5 w-px h-2 bg-[#d3dfd6]/30" />
        <span className="pointer-events-none absolute left-1.5 h-px w-2 bg-[#d3dfd6]/30" />
        <span className="pointer-events-none absolute right-1.5 h-px w-2 bg-[#d3dfd6]/30" />
        <span className="pointer-events-none absolute w-14 h-14 rounded-full border border-[#d3dfd6]/15" />

        {/* Translucent Thumb Knob */}
        <div
          className={`pointer-events-none w-11 h-11 rounded-full border shadow-lg ${
            joystickKnob.active
              ? 'bg-[#d5e3d8]/35 border-[#edf5ef]/75'
              : 'bg-[#d3dfd6]/18 border-[#d3dfd6]/45 transition-transform duration-150 ease-out'
          }`}
          style={{
            transform: `translate(${joystickKnob.x * 36}px, ${joystickKnob.y * 36}px)`,
          }}
        />
      </div>

      {/* Bottom-Left Tactical Stamina Meter */}
      <div className="pointer-events-none absolute bottom-6 left-36 z-10 flex items-center gap-2.5">
        <span className="font-mono-tabular text-[11px] text-[#d3dfd6]/85 w-6 text-right">
          {staminaPct}
        </span>
        <div className="w-24 sm:w-32 h-1.5 bg-[#0e1912]/70 border border-[#d3dfd6]/25 overflow-hidden">
          <div
            className="h-full bg-[#c9d6cc]/85 transition-[width] duration-75"
            style={{ width: `${staminaPct}%` }}
          />
        </div>
      </div>

      {/* Brief Relay Attunement Notice */}
      {toast && (
        <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-20 px-4 py-1.5 rounded bg-[#08120c]/90 border border-[#a3c4aa]/25 text-xs font-medium tracking-wide text-[#e8f2ea]">
          {toast}
        </div>
      )}

      {/* Completion Banner */}
      {hud?.allAttuned && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 flex items-center gap-4 px-5 py-3 rounded-lg bg-[#07130c]/95 border border-[#d6be7a]/35 shadow-xl">
          <div className="flex flex-col">
            <span className="font-display text-lg font-semibold text-[#f1e1b3]">
              All Five Forest Relays Attuned
            </span>
            <span className="text-xs text-[#a8bfb0] font-mono-tabular">
              Sector cleared in {formatElapsed(hud.elapsedSeconds)}
            </span>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="px-3.5 py-1.5 rounded bg-[#1d3927] hover:bg-[#274d35] text-xs font-medium text-[#eaf3ec] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Play Again
          </button>
        </div>
      )}

      {/* WebGL Context Loss Guard */}
      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#050d08]/95">
          <div className="px-6 py-4 rounded-lg bg-[#0b1710] border border-[#a3c4aa]/20 text-center">
            <p className="font-display text-xl text-[#e8f2ea]">Graphics Context Paused</p>
            <p className="mt-1 text-xs text-[#9cb4a3]">
              Restoring forest renderer automatically...
            </p>
          </div>
        </div>
      )}

      {/* Collapsible Bottom-Center Control Dock (Collapsed by Default for Pure Reference View) */}
      <div
        className={`absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center transition-transform duration-300 ease-out ${
          dockCollapsed ? 'translate-y-[calc(100%-24px)]' : 'translate-y-0'
        }`}
      >
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="flex items-center gap-1.5 px-3 py-1 rounded-t bg-[#07120b]/88 border border-b-0 border-[#b2cbb8]/15 text-[11px] font-medium text-[#b3c9b9] hover:text-[#edf5ef] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          title="Toggle Controls (H)"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Controls (H)</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Hide Controls</span>
            </>
          )}
        </button>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-4 px-4 py-2.5 rounded-lg bg-[#07120b]/92 border border-[#b2cbb8]/15 shadow-2xl max-w-[94vw]">
          {/* Survey Radar (Shows ~10% Camera Footprint) */}
          <div className="flex items-center gap-2.5 pr-3 border-r border-[#b2cbb8]/12 shrink-0">
            <div
              className="relative w-11 h-11 rounded bg-[#040a06] border border-[#b2cbb8]/20 overflow-hidden"
              title="Forest map & camera coverage (~10%)"
            >
              {hud?.waystones.map((ws) => (
                <span
                  key={ws.id}
                  className={`absolute w-1.5 h-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ${
                    ws.attuned ? 'bg-[#e8cf86]' : 'bg-[#6ee7a8]/75'
                  }`}
                  style={{ left: `${toRadarPct(ws.x)}%`, top: `${toRadarPct(ws.z)}%` }}
                />
              ))}
              {hud && (
                <div
                  className="absolute -translate-x-1/2 -translate-y-1/2 border border-[#cbe0d0]/60 bg-[#9ec2a7]/10 pointer-events-none"
                  style={{
                    left: `${toRadarPct(hud.playerX)}%`,
                    top: `${toRadarPct(hud.playerZ)}%`,
                    width: `${camBoxW}%`,
                    height: `${camBoxH}%`,
                  }}
                />
              )}
              {hud && (
                <span
                  className="absolute w-1.5 h-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white"
                  style={{
                    left: `${toRadarPct(hud.playerX)}%`,
                    top: `${toRadarPct(hud.playerZ)}%`,
                  }}
                />
              )}
            </div>
            <div className="hidden md:flex flex-col text-[11px] leading-tight text-[#9bb1a2]">
              <span className="text-[#dce8df] font-medium">Joystick / WASD</span>
              <span>Shift boost · F lamp · M sun</span>
            </div>
          </div>

          <label className="flex flex-col gap-1 min-w-[104px] shrink-0">
            <div className="flex items-center justify-between text-[11px] text-[#9bb1a2]">
              <span>Shallow Focus</span>
              <span className="font-mono-tabular text-[#d5e7d9]">
                {settings.dofStrength.toFixed(1)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1.6}
              step={0.05}
              value={settings.dofStrength}
              onChange={(e) => updateSetting('dofStrength', parseFloat(e.target.value))}
              className="forest-slider w-26"
            />
          </label>

          <label className="flex flex-col gap-1 min-w-[104px] shrink-0">
            <div className="flex items-center justify-between text-[11px] text-[#9bb1a2]">
              <span>Camera Tilt</span>
              <span className="font-mono-tabular text-[#d5e7d9]">
                {settings.cameraPitchDeg}°
              </span>
            </div>
            <input
              type="range"
              min={56}
              max={76}
              step={1}
              value={settings.cameraPitchDeg}
              onChange={(e) => updateSetting('cameraPitchDeg', parseInt(e.target.value, 10))}
              className="forest-slider w-26"
            />
          </label>

          <div className="flex items-center gap-1.5 pl-2 border-l border-[#b2cbb8]/12 shrink-0">
            <button
              type="button"
              onClick={() =>
                updateSetting(
                  'lightingMode',
                  settings.lightingMode === 'morning' ? 'dusk' : 'morning',
                )
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                settings.lightingMode === 'morning'
                  ? 'bg-[#314626] text-[#f6f1cc] border border-[#e3d28f]/35'
                  : 'bg-[#0c1911] text-[#9bb1a2] hover:text-[#e7f2ea] border border-transparent'
              }`}
              title="Toggle Morning Sun / Dusk (M)"
            >
              {settings.lightingMode === 'morning' ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
              <span>{settings.lightingMode === 'morning' ? 'Morning' : 'Dusk'}</span>
            </button>

            <button
              type="button"
              onClick={() => updateSetting('lanternOn', !settings.lanternOn)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                settings.lanternOn
                  ? 'bg-[#263d2c] text-[#e8f5eb] border border-[#9fc4a8]/35'
                  : 'bg-[#0c1911] text-[#9bb1a2] hover:text-[#e7f2ea] border border-transparent'
              }`}
              title="Toggle Headlamp (F)"
            >
              <Flashlight className="w-3.5 h-3.5" />
              <span>Lamp</span>
            </button>

            <button
              type="button"
              onClick={() => updateSetting('soundEnabled', !settings.soundEnabled)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                settings.soundEnabled
                  ? 'bg-[#1a3423] text-[#d5ebdb] border border-[#8bb697]/30'
                  : 'bg-[#0c1911] text-[#9bb1a2] hover:text-[#e7f2ea] border border-transparent'
              }`}
              title="Toggle Forest Audio"
            >
              {settings.soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" />
              )}
              <span>Sound</span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#0c1911] hover:bg-[#15281c] text-[#9bb1a2] hover:text-[#e7f2ea] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Reset"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
