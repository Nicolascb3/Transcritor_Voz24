import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Copy, Download, Languages, Loader2, Mic, RotateCcw, Sparkles } from "lucide-react";
import { WaveformPlayer } from "./components/WaveformPlayer";
import {
  base64ToUint8Array,
  decodeWavBytes,
  encodeWavBytes,
  timeStretchToExactDuration,
} from "./utils/audioProcessor";
import { loadTakeRecords, saveTakeRecord } from "./utils/takeStorage";

const LANGUAGE_OPTIONS = [
  { id: "pt-BR", label: "Português", short: "PT" },
  { id: "en-US", label: "Inglês", short: "EN" },
  { id: "de-DE", label: "Alemão", short: "DE" },
  { id: "fr-FR", label: "Francês", short: "FR" },
] as const;

type LanguageCode = (typeof LANGUAGE_OPTIONS)[number]["id"];

const DEFAULT_SCRIPTS_BY_LANGUAGE: Record<LanguageCode, string> = {
  "pt-BR": `em julho de 2025, a polícia diz que a senha de um funcionário abriu o caminho para desviar cerca de R$ 800 milhões via Pix.

• Segundo a polícia, um funcionário terceirizado repassou o acesso
• O desvio estimado passou de R$ 800 milhões (valores ainda em apuração)
• Senha não se empresta: nem pra amigo, nem por dinheiro

Quem tem acesso e senha é a brecha mais valiosa. Manda pra quem trabalha com sistema de banco.`,
  "en-US": `In July 2025, police say an employee's password opened the door to siphon roughly 800 million reais via Pix.

• According to police, an outsourced worker handed over the credentials
• The estimated diversion exceeded 800 million reais, with figures still under investigation
• Never share your password: not for a friend, not for money

Anyone holding access and a password is the most valuable breach. Send this to someone who works with banking systems.`,
  "de-DE": `Im Juli 2025 soll laut Polizei das Passwort eines Mitarbeiters den Weg freigemacht haben, um rund 800 Millionen Real über Pix abzuzweigen.

• Nach Angaben der Polizei gab ein externer Mitarbeiter den Zugang weiter
• Die geschätzte Summe überstieg 800 Millionen Real, genaue Zahlen werden noch ermittelt
• Passwörter verleiht man nicht: weder an Freunde noch für Geld

Wer Zugang und Passwort besitzt, ist das wertvollste Einfallstor. Leite das an alle weiter, die mit Bankensystemen arbeiten.`,
  "fr-FR": `En juillet 2025, la police affirme que le mot de passe d'un employé a permis de détourner environ 800 millions de réaux via Pix.

• Selon la police, un prestataire externe a transmis les accès
• Le détournement estimé dépasse 800 millions de réaux, un montant encore en cours d'évaluation
• Un mot de passe ne se prête jamais : ni à un ami, ni contre de l'argent

Celui qui détient l'accès et le mot de passe est la faille la plus précieuse. Partagez à ceux qui travaillent sur les systèmes bancaires.`,
};

const DEFAULT_SCRIPT = DEFAULT_SCRIPTS_BY_LANGUAGE["pt-BR"];

interface VoiceOption {
  id: "Charon" | "Fenrir" | "Kore" | "Puck" | "Zephyr";
  label: string;
  description: string;
}

const VOICE_OPTIONS: VoiceOption[] = [
  { id: "Charon", label: "Charon", description: "Grave, firme e jornalístico" },
  { id: "Fenrir", label: "Fenrir", description: "Intenso, direto e incisivo" },
  { id: "Kore", label: "Kore", description: "Claro, articulado e neutro" },
  { id: "Puck", label: "Puck", description: "Ágil e dinâmico para vídeo curto" },
  { id: "Zephyr", label: "Zephyr", description: "Calmo, didático e equilibrado" },
];

const STYLE_OPTIONS = [
  { id: "jornalistico", label: "Jornalístico" },
  { id: "urgente", label: "Urgente (Reels)" },
  { id: "informativo", label: "Informativo" },
  { id: "documentario", label: "Documentário" },
] as const;

const PACE_OPTIONS = [
  { id: "pausado", label: "Pausado" },
  { id: "equilibrado", label: "Equilibrado" },
  { id: "dinamico", label: "Dinâmico" },
] as const;

const MODEL_OPTIONS = [
  { id: "flash-lite", label: "Flash Lite TTS", description: "Rápido (padrão)" },
  { id: "flash", label: "Flash TTS", description: "Alta expressividade" },
] as const;

interface GeneratedTake {
  id: string;
  createdAt: string;
  voiceName: string;
  language: LanguageCode;
  style: string;
  pace: string;
  model: string;
  targetSeconds: number;
  originalDuration: number;
  sampleRate: number;
  originalSamples: Float32Array;
  calibratedSamples: Float32Array;
  originalUrl: string;
  calibratedUrl: string;
}

interface ScriptBlock {
  text: string;
  wordCount: number;
  startSec: number;
  endSec: number;
}

export default function App() {
  const [language, setLanguage] = useState<LanguageCode>("pt-BR");
  const [script, setScript] = useState(DEFAULT_SCRIPT);
  const [voiceName, setVoiceName] = useState<VoiceOption["id"]>("Charon");
  const [style, setStyle] = useState<(typeof STYLE_OPTIONS)[number]["id"]>("jornalistico");
  const [pace, setPace] = useState<(typeof PACE_OPTIONS)[number]["id"]>("equilibrado");
  const [ttsModel, setTtsModel] = useState<(typeof MODEL_OPTIONS)[number]["id"]>("flash-lite");
  const [targetSeconds, setTargetSeconds] = useState<number>(24);
  const [isCalibrated, setIsCalibrated] = useState<boolean>(true);

  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isTranslating, setIsTranslating] = useState<boolean>(false);
  const [isRestoring, setIsRestoring] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [takes, setTakes] = useState<GeneratedTake[]>([]);
  const [activeTakeId, setActiveTakeId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [copiedScript, setCopiedScript] = useState<boolean>(false);

  const takesRef = useRef<GeneratedTake[]>([]);
  takesRef.current = takes;

  // Cleanup object URLs only on unmount
  useEffect(() => {
    return () => {
      for (const take of takesRef.current) {
        URL.revokeObjectURL(take.originalUrl);
        URL.revokeObjectURL(take.calibratedUrl);
      }
    };
  }, []);

  const activeTake = useMemo(
    () => takes.find((t) => t.id === activeTakeId) ?? takes[0] ?? null,
    [takes, activeTakeId]
  );

  const wordCount = useMemo(() => {
    const cleaned = script.replace(/[•\-–—]/g, " ").trim();
    if (!cleaned) return 0;
    return cleaned.split(/\s+/).length;
  }, [script]);

  const estimatedSeconds = useMemo(() => {
    // Average PT-BR broadcast narration is ~185 words/min (~3.08 words/sec)
    // "R$ 800" speaks as "oitocentos reais", adding slight verbal weight
    const currencyExtraWords = (script.match(/R\$/g) || []).length * 2;
    const effectiveWords = wordCount + currencyExtraWords;
    return Number((effectiveWords / 3.1).toFixed(1));
  }, [script, wordCount]);

  const activeDuration = activeTake
    ? isCalibrated
      ? activeTake.targetSeconds
      : activeTake.originalDuration
    : targetSeconds;

  // Split script into readable blocks with proportional timing for live teleprompter sync
  const scriptBlocks: ScriptBlock[] = useMemo(() => {
    const lines = script
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const counts = lines.map((line) => line.replace(/[•\-–—]/g, "").trim().split(/\s+/).length);
    const total = counts.reduce((acc, c) => acc + c, 0) || 1;
    let cursor = 0;

    return lines.map((text, idx) => {
      const share = (counts[idx] / total) * activeDuration;
      const block: ScriptBlock = {
        text,
        wordCount: counts[idx],
        startSec: cursor,
        endSec: cursor + share,
      };
      cursor += share;
      return block;
    });
  }, [script, activeDuration]);

  const activeLanguageLabel = useMemo(
    () => LANGUAGE_OPTIONS.find((l) => l.id === language)?.label ?? "Português",
    [language]
  );

  const isUsingDefaultPreset = useMemo(
    () => Object.values(DEFAULT_SCRIPTS_BY_LANGUAGE).includes(script),
    [script]
  );

  const handleLanguageSelect = (nextLang: LanguageCode) => {
    setLanguage(nextLang);
    if (isUsingDefaultPreset) {
      setScript(DEFAULT_SCRIPTS_BY_LANGUAGE[nextLang]);
    }
  };

  const handleTranslateScript = async () => {
    if (!script.trim()) return;
    setIsTranslating(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script,
          targetLanguage: language,
          targetSeconds,
        }),
      });
      const payload = (await res.json()) as {
        translatedScript?: string;
        error?: string;
      };
      if (!res.ok || !payload.translatedScript) {
        throw new Error(payload.error || "Não foi possível traduzir o roteiro.");
      }
      setScript(payload.translatedScript);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Erro ao traduzir roteiro.";
      setErrorMessage(message);
    } finally {
      setIsTranslating(false);
    }
  };

  const handleGenerate = useCallback(
    async (overrideParams?: {
      scriptText?: string;
      voice?: VoiceOption["id"];
      langId?: LanguageCode;
      styleId?: (typeof STYLE_OPTIONS)[number]["id"];
      paceId?: (typeof PACE_OPTIONS)[number]["id"];
      modelId?: (typeof MODEL_OPTIONS)[number]["id"];
      target?: number;
    }) => {
      const textToSend = overrideParams?.scriptText ?? script;
      const voiceToSend = overrideParams?.voice ?? voiceName;
      const langToSend = overrideParams?.langId ?? language;
      const styleToSend = overrideParams?.styleId ?? style;
      const paceToSend = overrideParams?.paceId ?? pace;
      const modelToSend = overrideParams?.modelId ?? ttsModel;
      const targetToSend = overrideParams?.target ?? targetSeconds;

      if (!textToSend.trim()) {
        setErrorMessage("Digite ou cole um roteiro antes de gerar o áudio.");
        return;
      }

      setIsGenerating(true);
      setErrorMessage(null);

      try {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            script: textToSend,
            voiceName: voiceToSend,
            language: langToSend,
            style: styleToSend,
            pace: paceToSend,
            targetSeconds: targetToSend,
            model: modelToSend,
          }),
        });

        const payload = (await res.json()) as {
          audioBase64?: string;
          durationSeconds?: number;
          model?: string;
          language?: LanguageCode;
          error?: string;
        };

        if (!res.ok || !payload.audioBase64) {
          throw new Error(payload.error || "Não foi possível gerar o áudio.");
        }

        const rawBytes = base64ToUint8Array(payload.audioBase64);
        const decoded = decodeWavBytes(rawBytes);

        const stretchedSamples = timeStretchToExactDuration(
          decoded.samples,
          decoded.sampleRate,
          targetToSend
        );
        const calibratedWavBytes = encodeWavBytes(stretchedSamples, decoded.sampleRate);

        const originalBlob = new Blob([rawBytes.buffer as ArrayBuffer], {
          type: "audio/wav",
        });
        const calibratedBlob = new Blob([calibratedWavBytes.buffer as ArrayBuffer], {
          type: "audio/wav",
        });

        const originalUrl = URL.createObjectURL(originalBlob);
        const calibratedUrl = URL.createObjectURL(calibratedBlob);

        const takeId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const now = new Date();
        const createdAt = now.toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });

        const usedModel = payload.model || modelToSend;
        const usedLang = payload.language || langToSend;

        const newTake: GeneratedTake = {
          id: takeId,
          createdAt,
          voiceName: voiceToSend,
          language: usedLang,
          style: styleToSend,
          pace: paceToSend,
          model: usedModel,
          targetSeconds: targetToSend,
          originalDuration: decoded.durationSeconds,
          sampleRate: decoded.sampleRate,
          originalSamples: decoded.samples,
          calibratedSamples: stretchedSamples,
          originalUrl,
          calibratedUrl,
        };

        setTakes((prev) => [newTake, ...prev]);
        setActiveTakeId(takeId);
        setCurrentTime(0);

        await saveTakeRecord({
          id: takeId,
          createdAt,
          voiceName: voiceToSend,
          language: usedLang,
          style: styleToSend,
          pace: paceToSend,
          model: usedModel,
          targetSeconds: targetToSend,
          originalDuration: decoded.durationSeconds,
          sampleRate: decoded.sampleRate,
          rawWavBytes: rawBytes,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Erro ao gerar áudio.";
        setErrorMessage(message);
      } finally {
        setIsGenerating(false);
      }
    },
    [script, voiceName, language, style, pace, ttsModel, targetSeconds]
  );

  // Restore previously generated takes from IndexedDB without burning API quota on reload
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const records = await loadTakeRecords();
      if (cancelled) return;

      const restored: GeneratedTake[] = [];
      for (const rec of records) {
        try {
          const decoded = decodeWavBytes(rec.rawWavBytes);
          const stretchedSamples = timeStretchToExactDuration(
            decoded.samples,
            decoded.sampleRate,
            rec.targetSeconds
          );
          const calibratedWavBytes = encodeWavBytes(stretchedSamples, decoded.sampleRate);
          const originalUrl = URL.createObjectURL(
            new Blob([rec.rawWavBytes.buffer as ArrayBuffer], { type: "audio/wav" })
          );
          const calibratedUrl = URL.createObjectURL(
            new Blob([calibratedWavBytes.buffer as ArrayBuffer], { type: "audio/wav" })
          );
          restored.push({
            id: rec.id,
            createdAt: rec.createdAt,
            voiceName: rec.voiceName,
            language: (rec.language as LanguageCode) || "pt-BR",
            style: rec.style,
            pace: rec.pace,
            model: rec.model,
            targetSeconds: rec.targetSeconds,
            originalDuration: rec.originalDuration,
            sampleRate: rec.sampleRate,
            originalSamples: decoded.samples,
            calibratedSamples: stretchedSamples,
            originalUrl,
            calibratedUrl,
          });
        } catch {
          // Skip corrupted cached take
        }
      }

      if (restored.length > 0) {
        setTakes(restored);
        setActiveTakeId(restored[0].id);
      }
      setIsRestoring(false);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const downloadTake = (take: GeneratedTake, calibrated: boolean) => {
    const url = calibrated ? take.calibratedUrl : take.originalUrl;
    const durationLabel = calibrated
      ? `${take.targetSeconds}s`
      : `${take.originalDuration.toFixed(1).replace(".", "_")}s`;
    const a = document.createElement("a");
    a.href = url;
    a.download = `locucao-${take.voiceName.toLowerCase()}-${durationLabel}.wav`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleCopyScript = async () => {
    try {
      await navigator.clipboard.writeText(script);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F6F3] text-neutral-900 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 bg-[#F6F6F3]/95 backdrop-blur-xs border-b border-neutral-200">
        <div className="max-w-[1280px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#roteiro"
            className="font-display text-lg font-bold tracking-tight text-neutral-900 whitespace-nowrap shrink-0"
          >
            Voz24
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-neutral-600">
            <a
              href="#roteiro"
              className="hover:text-neutral-900 transition-colors whitespace-nowrap shrink-0"
            >
              Roteiro
            </a>
            <a
              href="#player"
              className="hover:text-neutral-900 transition-colors whitespace-nowrap shrink-0"
            >
              Monitor de áudio
            </a>
            <a
              href="#direcao"
              className="hover:text-neutral-900 transition-colors whitespace-nowrap shrink-0"
            >
              Voz e ritmo
            </a>
            <a
              href="#takes"
              className="hover:text-neutral-900 transition-colors whitespace-nowrap shrink-0"
            >
              Takes gerados
            </a>
          </nav>

          <button
            type="button"
            disabled={isGenerating}
            onClick={() => handleGenerate()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-neutral-900 rounded-lg hover:bg-neutral-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Mic className="w-4 h-4" />
            )}
            <span>{isGenerating ? "Gerando..." : "Gerar áudio"}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-[1280px] w-full mx-auto px-6 py-8 md:py-10 space-y-8">
        {/* Studio Header */}
        <section className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-neutral-200">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-medium text-neutral-500">
              Estúdio de Locução em {activeLanguageLabel} · Meta de duração: {targetSeconds},0s
            </p>
            <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight text-neutral-900 text-balance">
              Locução calibrada para exatos {targetSeconds} segundos
            </h1>
          </div>

          <div className="flex items-center gap-6 text-sm text-neutral-600 shrink-0">
            <div>
              <div className="text-xs text-neutral-500">Extensão do texto</div>
              <div className="font-mono font-semibold text-neutral-900 tabular-nums">
                {wordCount} palavras
              </div>
            </div>
            <div className="h-8 w-px bg-neutral-200" aria-hidden="true" />
            <div>
              <div className="text-xs text-neutral-500">Leitura estimada</div>
              <div className="font-mono font-semibold text-neutral-900 tabular-nums">
                ~{estimatedSeconds.toFixed(1).replace(".", ",")}s
              </div>
            </div>
            <div className="h-8 w-px bg-neutral-200" aria-hidden="true" />
            <div>
              <div className="text-xs text-neutral-500">Saída WAV</div>
              <div className="font-mono font-semibold text-[#C2410C] tabular-nums">
                {activeTake
                  ? `${activeDuration.toFixed(2).replace(".", ",")}s`
                  : `${targetSeconds},00s`}
              </div>
            </div>
          </div>
        </section>

        {/* Primary Workspace Split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left 7 Columns: Audio Monitor + Script & Sync */}
          <div className="lg:col-span-7 space-y-8">
            {/* Audio Monitor & Waveform */}
            <section
              id="player"
              className="bg-white border border-neutral-200 rounded-xl p-6 space-y-5"
            >
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-display text-lg font-semibold text-neutral-900">
                  Monitor de áudio e exportação
                </h2>
                {activeTake && (
                  <span className="font-mono text-xs text-neutral-500 tabular-nums">
                    Take das {activeTake.createdAt}
                  </span>
                )}
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="flex items-start justify-between gap-4 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-900"
                >
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                    <p>{errorMessage}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleGenerate()}
                    className="px-3 py-1.5 text-xs font-medium text-red-900 bg-white border border-red-200 rounded-md hover:bg-red-100 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                </div>
              )}

              {isGenerating || isRestoring ? (
                <div className="py-10 px-4 bg-neutral-50 border border-neutral-200 rounded-lg flex flex-col items-center justify-center text-center gap-3">
                  <Loader2 className="w-6 h-6 text-[#C2410C] animate-spin" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-neutral-900">
                      {isRestoring
                        ? "Carregando takes salvos..."
                        : `Sintetizando locução em ${activeLanguageLabel} com a voz ${voiceName}...`}
                    </p>
                    <p className="text-xs text-neutral-500">
                      {isRestoring
                        ? "Verificando áudios armazenados localmente"
                        : `Ajustando cadência e calibrando a linha do tempo para ${targetSeconds} segundos`}
                    </p>
                  </div>
                </div>
              ) : activeTake ? (
                <WaveformPlayer
                  audioUrl={isCalibrated ? activeTake.calibratedUrl : activeTake.originalUrl}
                  samples={isCalibrated ? activeTake.calibratedSamples : activeTake.originalSamples}
                  durationSeconds={
                    isCalibrated ? activeTake.targetSeconds : activeTake.originalDuration
                  }
                  originalDurationSeconds={activeTake.originalDuration}
                  targetSeconds={activeTake.targetSeconds}
                  isCalibrated={isCalibrated}
                  onToggleCalibrated={setIsCalibrated}
                  currentTime={currentTime}
                  onTimeUpdate={setCurrentTime}
                  voiceName={activeTake.voiceName}
                  languageLabel={
                    LANGUAGE_OPTIONS.find((l) => l.id === activeTake.language)?.label ?? "Português"
                  }
                  onDownload={() => downloadTake(activeTake, isCalibrated)}
                />
              ) : (
                <div className="py-10 px-4 bg-neutral-50 border border-neutral-200 rounded-lg text-center space-y-3">
                  <p className="text-sm text-neutral-700 font-medium">
                    Roteiro pronto para síntese ({wordCount} palavras · ~{estimatedSeconds.toFixed(1).replace(".", ",")}s)
                  </p>
                  <p className="text-xs text-neutral-500 max-w-md mx-auto">
                    Clique abaixo para gerar a locução em {activeLanguageLabel} com a voz {voiceName} e calibrar a saída para exatos {targetSeconds} segundos.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleGenerate()}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-neutral-900 rounded-lg hover:bg-neutral-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Gerar áudio de {targetSeconds}s</span>
                  </button>
                </div>
              )}
            </section>

            {/* Script Editor & Live Sync Blocks */}
            <section
              id="roteiro"
              className="bg-white border border-neutral-200 rounded-xl p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-neutral-900">
                    Roteiro da locução
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Marcadores como “•” são convertidos em pausas naturais e “R$” é lido como reais.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isUsingDefaultPreset && (
                    <button
                      type="button"
                      disabled={isTranslating}
                      onClick={handleTranslateScript}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-900 bg-orange-50 border border-orange-200 rounded-md hover:bg-orange-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isTranslating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Languages className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isTranslating ? "Traduzindo..." : `Traduzir para ${activeLanguageLabel}`}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleCopyScript}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedScript ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedScript ? "Copiado" : "Copiar texto"}</span>
                  </button>

                  {script !== DEFAULT_SCRIPTS_BY_LANGUAGE[language] && (
                    <button
                      type="button"
                      onClick={() => setScript(DEFAULT_SCRIPTS_BY_LANGUAGE[language])}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 rounded-md hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restaurar original</span>
                    </button>
                  )}
                </div>
              </div>

              <textarea
                value={script}
                onChange={(e) => setScript(e.target.value)}
                rows={8}
                aria-label="Texto do roteiro"
                className="w-full p-4 text-[15px] leading-relaxed text-neutral-900 bg-neutral-50 border border-neutral-200 rounded-lg focus:outline-none focus:border-neutral-900 focus:bg-white transition-colors resize-y"
                placeholder="Cole ou edite seu roteiro aqui..."
              />

              {/* Synchronized Segment Breakdown */}
              {scriptBlocks.length > 0 && (
                <div className="pt-2 border-t border-neutral-200 space-y-2.5">
                  <div className="flex items-center justify-between text-xs text-neutral-500">
                    <span>Marcação estimada por trecho</span>
                    <span className="font-mono tabular-nums">
                      0,0s — {activeDuration.toFixed(1).replace(".", ",")}s
                    </span>
                  </div>
                  <div className="divide-y divide-neutral-100">
                    {scriptBlocks.map((block, index) => {
                      const isCurrent =
                        activeTake &&
                        currentTime > 0 &&
                        currentTime >= block.startSec &&
                        currentTime <= block.endSec + 0.05;
                      return (
                        <div
                          key={`${index}-${block.startSec}`}
                          className={`py-2.5 px-3 rounded-md transition-colors flex items-baseline justify-between gap-4 ${
                            isCurrent ? "bg-orange-50/80 text-neutral-900" : "text-neutral-700"
                          }`}
                        >
                          <p className="text-sm leading-snug">{block.text}</p>
                          <span className="font-mono text-xs tabular-nums text-neutral-400 shrink-0">
                            {block.startSec.toFixed(1).replace(".", ",")}s–
                            {block.endSec.toFixed(1).replace(".", ",")}s
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right 5 Columns: Voice Direction & Session Takes */}
          <div className="lg:col-span-5 space-y-8">
            <section
              id="direcao"
              className="bg-white border border-neutral-200 rounded-xl p-6 space-y-6"
            >
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-display text-lg font-semibold text-neutral-900">
                  Direção de voz e tempo
                </h2>
                <span className="font-mono text-xs text-neutral-500 tabular-nums">
                  Meta {targetSeconds}s
                </span>
              </div>

              {/* Language Selector */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Idioma da locução
                </label>
                <div className="grid grid-cols-4 gap-1.5 p-1 bg-neutral-100 rounded-lg border border-neutral-200">
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleLanguageSelect(opt.id)}
                      className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        language === opt.id
                          ? "bg-white text-neutral-900 shadow-xs"
                          : "text-neutral-600 hover:text-neutral-900"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Target Duration Selector */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Duração alvo do áudio
                </label>
                <div className="grid grid-cols-4 gap-1.5 p-1 bg-neutral-100 rounded-lg border border-neutral-200">
                  {[15, 24, 30, 45].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setTargetSeconds(sec)}
                      className={`py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        targetSeconds === sec
                          ? "bg-white text-neutral-900 shadow-xs"
                          : "text-neutral-600 hover:text-neutral-900"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>

              {/* Voice Picker */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Locutor
                </label>
                <div className="divide-y divide-neutral-200 border border-neutral-200 rounded-lg overflow-hidden">
                  {VOICE_OPTIONS.map((v) => {
                    const selected = voiceName === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setVoiceName(v.id)}
                        className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          selected
                            ? "bg-neutral-900 text-white"
                            : "bg-white text-neutral-900 hover:bg-neutral-50"
                        }`}
                      >
                        <div>
                          <div className="text-sm font-medium">{v.label}</div>
                          <div
                            className={`text-xs ${
                              selected ? "text-neutral-300" : "text-neutral-500"
                            }`}
                          >
                            {v.description}
                          </div>
                        </div>
                        {selected && <Check className="w-4 h-4 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Style & Pace Controls */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Estilo de narração
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setStyle(opt.id)}
                      className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        style === opt.id
                          ? "bg-neutral-900 text-white border-neutral-900"
                          : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Cadência de leitura
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-neutral-100 rounded-lg border border-neutral-200">
                  {PACE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPace(opt.id)}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        pace === opt.id
                          ? "bg-white text-neutral-900 shadow-xs"
                          : "text-neutral-600 hover:text-neutral-900"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-neutral-600">
                  Modelo de síntese
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-neutral-100 rounded-lg border border-neutral-200">
                  {MODEL_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTtsModel(opt.id)}
                      className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        ttsModel === opt.id
                          ? "bg-white text-neutral-900 shadow-xs"
                          : "text-neutral-600 hover:text-neutral-900"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={isGenerating}
                onClick={() => handleGenerate()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-neutral-900 rounded-lg hover:bg-neutral-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isGenerating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
                <span>
                  {isGenerating ? "Gerando locução..." : `Gerar novo take (${targetSeconds}s)`}
                </span>
              </button>
            </section>

            {/* Session Takes History */}
            <section
              id="takes"
              className="bg-white border border-neutral-200 rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-display text-lg font-semibold text-neutral-900">
                  Takes da sessão
                </h2>
                <span className="font-mono text-xs text-neutral-500 tabular-nums">
                  {takes.length} {takes.length === 1 ? "take" : "takes"}
                </span>
              </div>

              {takes.length === 0 ? (
                <p className="text-sm text-neutral-500 py-4">
                  Os áudios gerados aparecerão aqui para comparação e download rápido.
                </p>
              ) : (
                <div className="divide-y divide-neutral-200">
                  {takes.map((take, idx) => {
                    const isSelected = activeTake?.id === take.id;
                    return (
                      <div
                        key={take.id}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTakeId(take.id);
                            setCurrentTime(0);
                          }}
                          className="text-left flex-1 min-w-0 cursor-pointer group"
                        >
                          <div className="flex items-center gap-2 text-sm font-medium text-neutral-900">
                            <span className={isSelected ? "text-[#C2410C]" : "group-hover:underline"}>
                              Take {takes.length - idx} · {take.voiceName} ·{" "}
                              {LANGUAGE_OPTIONS.find((l) => l.id === take.language)?.short ?? "PT"}
                            </span>
                            {isSelected && (
                              <span className="text-xs font-normal text-neutral-500">
                                (ativo)
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-neutral-500 font-mono tabular-nums mt-0.5">
                            {take.createdAt} · original {take.originalDuration.toFixed(1).replace(".", ",")}s · meta {take.targetSeconds}s
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => downloadTake(take, isCalibrated)}
                          title="Baixar WAV"
                          aria-label={`Baixar Take ${takes.length - idx}`}
                          className="inline-flex items-center justify-center w-9 h-9 text-neutral-700 bg-neutral-100 rounded-lg hover:bg-neutral-200 hover:text-neutral-900 transition-colors shrink-0 cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
