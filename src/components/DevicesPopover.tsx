import { Laptop, MonitorSpeaker, Pause, Play, SkipForward, Smartphone, ArrowRightLeft, Globe } from "lucide-react";
import { useState } from "react";
import { useDevices, type DeviceSession } from "../store/useDevices";
import { usePlayer } from "../store/usePlayer";
import { useUi } from "../store/useUi";

function DeviceIcon({ type }: { type: DeviceSession["deviceType"] }) {
  if (type === "desktop") return <Laptop size={15} />;
  if (type === "mobile") return <Smartphone size={15} />;
  return <Globe size={15} />;
}

export function DevicesButton() {
  const { deviceName, deviceType, others, activeOther, sendCommand, takeOverFrom } = useDevices();
  const player = usePlayer();
  const toast = useUi((s) => s.showToast);
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        aria-label="Connected devices"
        onClick={() => setOpen(!open)}
        className={`relative p-1.5 rounded-full transition hover:text-white ${
          open ? "text-white bg-white/15" : activeOther ? "text-cyan-300" : "hover:bg-white/10"
        }`}
      >
        <MonitorSpeaker size={16} />
        {activeOther && (
          <span className="absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-cyan-400 animate-pulse shadow-[0_0_8px_#22d3ee]" />
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 bottom-11 z-50 w-80 bg-[#121633]/96 backdrop-blur-2xl rounded-2xl border border-white/15 shadow-2xl p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-white/75 flex items-center gap-1.5">
                <MonitorSpeaker size={14} className="text-cyan-300" />Connected Devices
              </span>
              <span className="text-[10px] text-white/40">{others.length + 1} online</span>
            </div>

            {/* Current Device */}
            <div className="rounded-xl bg-white/[0.06] border border-white/10 p-2.5 flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-indigo-500 to-fuchsia-500 flex items-center justify-center text-white shrink-0">
                <DeviceIcon type={deviceType} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-white truncate">{deviceName} <span className="text-[10px] font-normal text-fuchsia-300">(This device)</span></div>
                <div className="text-[11px] text-white/50 truncate">
                  {player.current ? `${player.playing ? "Playing" : "Paused"} · ${player.current.title}` : "Idle"}
                </div>
              </div>
            </div>

            {/* Other Active Devices */}
            {others.length > 0 ? (
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {others.map((d) => (
                  <div key={d.deviceId} className="rounded-xl bg-white/[0.04] border border-white/[0.08] p-2.5 space-y-2">
                    <div className="flex items-center gap-2.5">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        d.isPlaying ? "bg-cyan-500/25 text-cyan-300" : "bg-white/10 text-white/60"
                      }`}>
                        <DeviceIcon type={d.deviceType} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-white truncate">{d.deviceName}</div>
                        <div className="text-[11px] text-white/55 truncate">
                          {d.track ? `${d.isPlaying ? "Listening to" : "Paused:"} ${d.track.title} — ${d.track.artist}` : "Open & idle"}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        onClick={() => void sendCommand(d.deviceId, { action: d.isPlaying ? "pause" : "play" }).then(() => toast(d.isPlaying ? `Stopped ${d.deviceName}` : `Resumed ${d.deviceName}`))}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white transition"
                      >
                        {d.isPlaying ? <><Pause size={11} />Stop</> : <><Play size={11} />Resume</>}
                      </button>
                      <button
                        onClick={() => void sendCommand(d.deviceId, { action: "next" }).then(() => toast(`Skipped on ${d.deviceName}`))}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white transition"
                      >
                        <SkipForward size={11} />Change
                      </button>
                      {d.track && (
                        <button
                          onClick={() => {
                            setOpen(false);
                            void takeOverFrom(d).then(() => toast(`Switched playback to ${deviceName}`));
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-indigo-500/80 to-fuchsia-500/80 hover:brightness-110 text-[11px] font-semibold text-white transition ml-auto"
                        >
                          <ArrowRightLeft size={11} />Play here
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-white/45 text-center py-2">
                Sign in with the same account on another device to see what it&apos;s playing and control it from here.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
