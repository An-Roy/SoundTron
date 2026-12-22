"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { validateAudioFile, type AudioEngine } from "@/lib/audio/audio-engine";
import type { LoadedTrack } from "@/types/audio";

/** A file the user added this session. It stays on the device; only the File handle is kept. */
export interface CrateUpload {
  key: string;
  title: string;
  file: File;
  /** Id the engine gave this file the last time it was loaded. */
  engineId: string | null;
}

export interface TrackCrate {
  uploads: CrateUpload[];
  /** Adds files to the crate and loads the first playable one. */
  addFiles: (files: readonly File[]) => void;
  loadUpload: (upload: CrateUpload) => void;
}

const keyFor = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

/** Remembers uploaded files (and any BPM typed for them), so the user can switch between them. */
export function useTrackCrate(engine: AudioEngine, track: LoadedTrack | null): TrackCrate {
  const [uploads, setUploads] = useState<CrateUpload[]>([]);
  const bpmByEngineId = useRef(new Map<string, number | null>());

  useEffect(() => {
    if (track?.origin === "upload") bpmByEngineId.current.set(track.id, track.bpm);
  }, [track]);

  const load = useCallback(
    async (key: string, file: File, previousId: string | null) => {
      const loaded = await engine.loadFile(file);
      const current = engine.getSnapshot().track;
      if (!loaded || !current) {
        // A new file that could not be decoded does not belong in the crate.
        if (previousId === null && engine.getSnapshot().trackStatus === "error") {
          setUploads((prev) => prev.filter((u) => u.key !== key));
        }
        return;
      }
      const bpm = previousId ? (bpmByEngineId.current.get(previousId) ?? null) : null;
      setUploads((prev) => prev.map((u) => (u.key === key ? { ...u, engineId: current.id } : u)));
      if (bpm !== null) engine.setTrackBpm(bpm);
    },
    [engine],
  );

  const addFiles = useCallback(
    (files: readonly File[]) => {
      const playable = files.filter((f) => validateAudioFile(f) === null);
      const rejected = files.find((f) => validateAudioFile(f) !== null);
      if (playable.length > 0) {
        setUploads((prev) => {
          const known = new Set(prev.map((u) => u.key));
          const added: CrateUpload[] = [];
          for (const file of playable) {
            const key = keyFor(file);
            if (known.has(key)) continue;
            known.add(key);
            added.push({ key, title: file.name.replace(/\.[^.]+$/, ""), file, engineId: null });
          }
          return [...prev, ...added];
        });
        void load(keyFor(playable[0]), playable[0], null);
      }
      // The engine rejects it with a readable message and leaves the current track alone.
      if (rejected) void engine.loadFile(rejected);
    },
    [engine, load],
  );

  const loadUpload = useCallback((u: CrateUpload) => void load(u.key, u.file, u.engineId), [load]);

  return { uploads, addFiles, loadUpload };
}
