import React, { useEffect, useMemo, useRef, useState } from "react";
import { Download, Pause, Play, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { extractWaveformPeaks, formatTimecode } from "../utils/audioProcessor";

interface WaveformPlayerProps {
  audioUrl: string;
  samples: Float32Array;
  durationSeconds: number;
  originalDurationSeconds: number;
  targetSeconds: number;
  isCalibrated: boolean;
  onToggleCalibrated: (calibrated: boolean) => void;
  currentTime: number;
  onTimeUpdate: (time: number) => void;
  voiceName: string;
  languageLabel?: string;
  onDownload: () => void;
}

export const WaveformPlayer: React.FC<WaveformPlayerProps> = ({
  audioUrl,
  samples,
  durationSeconds,
  originalDurationSeconds,
  targetSeconds,
  isCalibrated,
  onToggleCalibrated,
  currentTime,
  onTimeUpdate,
  voiceName,
  languageLabel,
  onDownload,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const isScrubbingRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const peaks = useMemo(() => extractWaveformPeaks(samples, 96), [samples]);

  // Reset playback state when audio source changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    setIsPlaying(false);
    onTimeUpdate(0);
  }, [audioUrl]);

  // Smooth playhead animation loop while playing
  useEffect(() => {
    const syncFrame = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused && !isScrubbingRef.current) {
        onTimeUpdate(audio.currentTime);
      }
      if (isPlaying) {
        rafRef.current = requestAnimationFrame(syncFrame);
      }
    };

    if (isPlaying) {
      rafRef.current = requestAnimationFrame(syncFrame);
    }
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [isPlaying, onTimeUpdate]);

  // Draw crisp high-DPI waveform bars and playhead
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const draw = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(240, Math.floor(rect.width));
      const height = 88;
      const dpr = window.devicePixelRatio || 1;

      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const barCount = peaks.length;
      const slotWidth = width / barCount;
      const barWidth = Math.max(2, Math.floor(slotWidth * 0.56));
      const progressRatio =
        durationSeconds > 0 ? Math.min(1, Math.max(0, currentTime / durationSeconds)) : 0;
      const playheadX = progressRatio * width;

      // Center baseline hairline
      ctx.fillStyle = "#E5E7EB";
      ctx.fillRect(0, Math.floor(height / 2), width, 1);

      for (let i = 0; i < barCount; i++) {
        const x = Math.round(i * slotWidth + (slotWidth - barWidth) / 2);
        const amp = peaks[i];
        const barHeight = Math.max(4, Math.round(amp * (height - 16)));
        const y = Math.round((height - barHeight) / 2);

        const isPlayed = x + barWidth / 2 <= playheadX;
        ctx.fillStyle = isPlayed ? "#C2410C" : "#CBD5E1";
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 1.5);
        ctx.fill();
      }

      // Playhead marker
      ctx.fillStyle = "#0F172A";
      ctx.fillRect(Math.min(width - 2, Math.max(0, Math.round(playheadX))), 4, 2, height - 8);
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(container);
    return () => observer.disconnect();
  }, [peaks, currentTime, durationSeconds]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  };

  const handleRestart = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = 0;
    onTimeUpdate(0);
  };

  const toggleMute = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = !audio.muted;
    setIsMuted(audio.muted);
  };

  const seekFromPointer = (clientX: number) => {
    const container = containerRef.current;
    const audio = audioRef.current;
    if (!container || !audio || durationSeconds <= 0) return;

    const rect = container.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const targetTime = ratio * durationSeconds;
    audio.currentTime = targetTime;
    onTimeUpdate(targetTime);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromPointer(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    seekFromPointer(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const deltaSeconds = originalDurationSeconds - targetSeconds;
  const formattedDelta =
    Math.abs(deltaSeconds) < 0.05
      ? "precisão exata"
      : deltaSeconds > 0
      ? `+${deltaSeconds.toFixed(1)}s acima da meta`
      : `${deltaSeconds.toFixed(1)}s abaixo da meta`;

  return (
    <div className="space-y-5">
      <audio
        ref={audioRef}
        src={audioUrl}
        preload="auto"
        onEnded={() => {
          setIsPlaying(false);
          onTimeUpdate(durationSeconds);
        }}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 text-xs text-neutral-600">
          <span className="font-medium text-neutral-900">Voz {voiceName}</span>
          {languageLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span>{languageLabel}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            Original {originalDurationSeconds.toFixed(2).replace(".", ",")}s ({formattedDelta})
          </span>
          <span aria-hidden="true">·</span>
          <span>WAV 24 kHz mono</span>
        </div>

        <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg border border-neutral-200">
          <button
            type="button"
            onClick={() => onToggleCalibrated(true)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isCalibrated
                ? "bg-white text-neutral-900 shadow-xs"
                : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            Calibrado ({targetSeconds}s exatos)
          </button>
          <button
            type="button"
            onClick={() => onToggleCalibrated(false)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              !isCalibrated
                ? "bg-white text-neutral-900 shadow-xs"
                : "text-neutral-600 hover:text-neutral-900"
            }`}
          >
            Original ({originalDurationSeconds.toFixed(1).replace(".", ",")}s)
          </button>
        </div>
      </div>

      {/* Interactive waveform scrub area */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        role="slider"
        aria-label="Linha do tempo do áudio"
        aria-valuemin={0}
        aria-valuemax={Math.round(durationSeconds * 10) / 10}
        aria-valuenow={Math.round(currentTime * 10) / 10}
        tabIndex={0}
        onKeyDown={(e) => {
          const audio = audioRef.current;
          if (!audio) return;
          if (e.key === "ArrowRight") {
            const next = Math.min(durationSeconds, audio.currentTime + 2);
            audio.currentTime = next;
            onTimeUpdate(next);
          } else if (e.key === "ArrowLeft") {
            const prev = Math.max(0, audio.currentTime - 2);
            audio.currentTime = prev;
            onTimeUpdate(prev);
          } else if (e.key === " ") {
            e.preventDefault();
            togglePlay();
          }
        }}
        className="relative w-full py-2 px-1 bg-neutral-50 border border-neutral-200 rounded-lg cursor-ew-resize select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
      >
        <canvas ref={canvasRef} className="block w-full h-[88px]" />
      </div>

      {/* Transport & export bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlay}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-neutral-900 rounded-lg hover:bg-neutral-800 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            <span>{isPlaying ? "Pausar" : "Reproduzir"}</span>
          </button>

          <button
            type="button"
            onClick={handleRestart}
            title="Voltar ao início"
            aria-label="Voltar ao início"
            className="inline-flex items-center justify-center w-10 h-10 text-neutral-700 bg-white border border-neutral-200 rounded-lg hover:bg-neutral-50 hover:text-neutral-900 transition-colors shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleMute}
            title={isMuted ? "Ativar som" : "Silenciar"}
            aria-label={isMuted ? "Ativar som" : "Silenciar"}
            className="inline-flex items-center justify-center w-10 h-10 text-neutral-700 bg-white border border-neutral-200 rounded-lg hover:bg-neutral-50 hover:text-neutral-900 transition-colors shrink-0 cursor-pointer"
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="pl-2 font-mono text-sm tabular-nums text-neutral-900">
            <span>{formatTimecode(currentTime)}</span>
            <span className="text-neutral-400 mx-1">/</span>
            <span className="text-neutral-500">{formatTimecode(durationSeconds)}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onDownload}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-[#C2410C] rounded-lg hover:bg-[#9A3412] active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C]"
        >
          <Download className="w-4 h-4" />
          <span>
            Baixar WAV ({isCalibrated ? `${targetSeconds},0s` : `${originalDurationSeconds.toFixed(1).replace(".", ",")}s`})
          </span>
        </button>
      </div>
    </div>
  );
};
