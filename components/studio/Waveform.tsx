"use client";

import { useEffect, useRef, useState } from "react";
import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/plugins/regions";
import type { Region } from "wavesurfer.js/plugins/regions";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { REGION_MAX_SEC, REGION_MIN_SEC } from "@/lib/audio/audio-engine";
import { formatTime } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";

type RegionsApi = InstanceType<typeof RegionsPlugin>;

interface WaveformProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

const REGION_ID = "grab-region";
const REGION_COLOR = "rgba(110, 30, 46, 0.2)";

/**
 * Visual waveform + draggable grab region.
 * Wavesurfer never plays audio here: it receives pre-computed peaks from the engine,
 * and its cursor is driven from the engine's transport every animation frame.
 */
export function Waveform({ engine, snapshot }: WaveformProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsApi | null>(null);
  const regionRef = useRef<Region | null>(null);
  const [wsReady, setWsReady] = useState(false);
  const [renderedLoadId, setRenderedLoadId] = useState(0);

  // 1) Create / destroy wavesurfer once.
  useEffect(() => {
    let cancelled = false;
    let unsubscribers: Array<() => void> = [];

    void (async () => {
      const [{ default: WaveSurferCtor }, { default: Regions }, { default: TimelinePlugin }] = await Promise.all([
        import("wavesurfer.js"),
        import("wavesurfer.js/plugins/regions"),
        import("wavesurfer.js/plugins/timeline"),
      ]);
      if (cancelled || !containerRef.current) return;

      const regions = Regions.create();
      const ws = WaveSurferCtor.create({
        container: containerRef.current,
        height: 52,
        waveColor: "#9C8B77",
        progressColor: "#4A3C32",
        cursorColor: "#6E1E2E",
        cursorWidth: 2,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        normalize: true,
        dragToSeek: false,
        autoScroll: false,
        plugins: [
          regions,
          TimelinePlugin.create({
            height: 16,
            style: { color: "#5C5046", fontSize: "10px" },
            secondaryLabelOpacity: 0.7,
            formatTimeCallback: (s: number) => formatTime(s),
          }),
        ],
      });

      unsubscribers = [
        // Click outside the region: move the region there. (Inside: handled by region-clicked.)
        ws.on("interaction", (time) => engine.seek(time)),
        regions.on("region-updated", (region) => engine.setRegion(region.start, region.end)),
        regions.on("region-clicked", (region, e) => {
          if (!e) return;
          e.stopPropagation();
          const wrapper = ws.getWrapper();
          const rect = wrapper.getBoundingClientRect();
          const ratio = (e.clientX - rect.left) / rect.width;
          engine.seek(ratio * ws.getDuration());
        }),
      ];

      wsRef.current = ws;
      regionsRef.current = regions;
      setWsReady(true);
    })();

    return () => {
      cancelled = true;
      unsubscribers.forEach((u) => u());
      unsubscribers = [];
      wsRef.current?.destroy();
      wsRef.current = null;
      regionsRef.current = null;
      regionRef.current = null;
      setWsReady(false);
    };
  }, [engine]);

  // 2) Load peaks whenever the engine decodes a new track.
  const { trackLoadId } = snapshot;
  useEffect(() => {
    const ws = wsRef.current;
    const regions = regionsRef.current;
    const data = engine.getWaveformData();
    if (!wsReady || !ws || !regions || !data || data.loadId !== trackLoadId) return;

    let cancelled = false;
    regions.clearRegions();
    regionRef.current = null;
    ws.load("", data.peaks, data.durationSec)
      .then(() => {
        if (cancelled) return;
        const { region } = engine.getSnapshot();
        regionRef.current = regions.addRegion({
          id: REGION_ID,
          start: region.startSec,
          end: region.endSec,
          color: REGION_COLOR,
          drag: true,
          resize: true,
          minLength: REGION_MIN_SEC,
          maxLength: REGION_MAX_SEC,
        });
        ws.setTime(engine.getPositionSec());
        setRenderedLoadId(data.loadId);
      })
      .catch((err: unknown) => {
        // A newer load superseded this one; nothing to do.
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("[Waveform] failed to render peaks", err);
      });

    return () => {
      cancelled = true;
    };
  }, [engine, wsReady, trackLoadId]);

  // 3) Keep the visual region in sync with engine state (snapping, seek, gestures, voice).
  const { startSec, endSec } = snapshot.region;
  useEffect(() => {
    const region = regionRef.current;
    if (!region || renderedLoadId !== trackLoadId) return;
    if (Math.abs(region.start - startSec) > 1e-3 || Math.abs(region.end - endSec) > 1e-3) {
      region.setOptions({ start: startSec, end: endSec });
    }
    wsRef.current?.setTime(engine.getPositionSec());
  }, [engine, startSec, endSec, renderedLoadId, trackLoadId]);

  // 4) Drive the cursor from the transport while playing.
  const { isPlaying } = snapshot;
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !isPlaying) {
      ws?.setTime(engine.getPositionSec());
      return;
    }
    let frame = 0;
    const tick = () => {
      ws.setTime(engine.getPositionSec());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [engine, isPlaying, wsReady]);

  const hasTrack = snapshot.track !== null;

  return (
    <div className="well relative min-h-[76px] min-w-0 px-2 py-1">
      <div ref={containerRef} className={hasTrack ? "" : "pointer-events-none opacity-30"} />
      {!hasTrack && (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center font-serif text-xl italic text-ink-soft">
          {snapshot.trackStatus === "loading" ? "Decoding audio…" : "Pull a record from the crate, or drop one in"}
        </div>
      )}
      {hasTrack && snapshot.trackStatus === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center bg-putty/85 font-serif text-xl italic">
          Decoding audio…
        </div>
      )}
    </div>
  );
}
