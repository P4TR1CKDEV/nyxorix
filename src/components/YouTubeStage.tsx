import { useEffect } from "react";
import { getEngine } from "../audio/AudioEngine";
import { isTauri } from "../lib/platform";
import { useUi } from "../store/useUi";

/**
 * Hidden, persistent off-screen YouTube IFrame host for Web Player audio playback.
 * Keeps playback alive at 144p ("tiny") data-saver quality with zero visible video frame in the UI.
 */
export function YouTubeStage() {
  useEffect(() => {
    if (isTauri()) return;
    const eng = getEngine();
    eng.ev.onQualityChange = (q) => useUi.setState({ ytQuality: q });
    eng.setVideoQuality("tiny");
  }, []);

  if (isTauri()) return null;

  return (
    <div
      aria-hidden="true"
      style={{
        position: "fixed",
        left: "-9999px",
        top: 0,
        width: "200px",
        height: "200px",
        visibility: "hidden",
        pointerEvents: "none",
      }}
    >
      <div id="nyxorix-yt-stage-inner" style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
