import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_VOICES = ["Charon", "Fenrir", "Kore", "Puck", "Zephyr"] as const;
type VoiceName = (typeof ALLOWED_VOICES)[number];

const ALLOWED_LANGUAGES = ["pt-BR", "en-US", "de-DE", "fr-FR"] as const;
type LanguageCode = (typeof ALLOWED_LANGUAGES)[number];

const LANGUAGE_CONFIG: Record<
  LanguageCode,
  { name: string; promptLabel: string }
> = {
  "pt-BR": { name: "Português", promptLabel: "Brazilian Portuguese" },
  "en-US": { name: "Inglês", promptLabel: "English" },
  "de-DE": { name: "Alemão", promptLabel: "German" },
  "fr-FR": { name: "Francês", promptLabel: "French" },
};

// Standard text client for fast script translation
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated TTS client using v1beta as required by Gemini 3.8 speechConfig/speechMetadata
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

function prepareSpokenText(rawScript: string, language: LanguageCode): string {
  return rawScript
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.replace(/^[•\-–—*]\s*/, ""))
    .map((line) => {
      let normalized = line;
      if (language === "pt-BR") {
        normalized = normalized.replace(
          /R\$\s*([\d.,]+(?:\s*(?:mil|milh(?:ão|ões)|bilh(?:ão|ões)))?)/gi,
          (_match, amount: string) => {
            const lower = amount.toLowerCase();
            if (lower.includes("milh") || lower.includes("bilh")) {
              return `${amount} de reais`;
            }
            return `${amount} reais`;
          }
        );
      }
      return /[.!?:;]$/.test(normalized) ? normalized : `${normalized}.`;
    })
    .join(" ");
}

function getWavDurationSeconds(wavBuffer: Buffer): number {
  if (wavBuffer.length <= 44) {
    return 0;
  }
  const riff = wavBuffer.subarray(0, 4).toString("ascii");
  if (riff === "RIFF") {
    const byteRate = wavBuffer.readUInt32LE(28);
    if (byteRate > 0) {
      return Number(((wavBuffer.length - 44) / byteRate).toFixed(2));
    }
  }
  // Fallback for 24kHz, 16-bit, mono (48,000 bytes/sec)
  return Number(((wavBuffer.length - 44) / 48000).toFixed(2));
}

const ttsCache = new Map<
  string,
  {
    audioBase64: string;
    durationSeconds: number;
    spokenText: string;
    voiceName: VoiceName;
    language: LanguageCode;
    model: string;
  }
>();

function isQuotaError(err: unknown): boolean {
  const error = err as { status?: number; message?: string };
  return (
    error.status === 429 ||
    Boolean(error.message?.includes("RESOURCE_EXHAUSTED")) ||
    Boolean(error.message?.includes('"code":429'))
  );
}

function formatRetryWait(message?: string): string {
  if (!message) return "";
  const match = message.match(/retry in\s+([0-9hms.]+)/i);
  if (!match) return "";
  return ` Tempo estimado informado pela API: ${match[1]}.`;
}

async function synthesizeSpeech(
  model: string,
  spokenText: string,
  styleInstruction: string,
  voiceName: VoiceName
) {
  const response = await ttsAi.models.generateContent({
    model,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: spokenText,
            speechMetadata: {
              style: styleInstruction,
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  const base64Audio =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

  if (!base64Audio) {
    throw new Error("O serviço de síntese de voz não retornou dados de áudio.");
  }

  return base64Audio;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.post("/api/translate", async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error:
            "Chave de API não configurada no servidor. Verifique a variável GEMINI_API_KEY em Settings > Secrets.",
        });
      }

      const { script, targetLanguage = "en-US", targetSeconds = 24 } =
        req.body as {
          script?: string;
          targetLanguage?: string;
          targetSeconds?: number;
        };

      if (!script || typeof script !== "string" || !script.trim()) {
        return res.status(400).json({ error: "O roteiro não pode estar vazio." });
      }

      const selectedLang: LanguageCode = ALLOWED_LANGUAGES.includes(
        targetLanguage as LanguageCode
      )
        ? (targetLanguage as LanguageCode)
        : "en-US";

      const langLabel = LANGUAGE_CONFIG[selectedLang].promptLabel;

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: script,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: `You are an expert broadcast voiceover script translator. Translate the user's narration script naturally into ${langLabel}, preserving the exact line breaks and bullet structure (•), factual accuracy, and spoken conciseness so it fits naturally in roughly ${targetSeconds} seconds of spoken voiceover. Return ONLY the translated script text with no commentary or quotes.`,
        },
      });

      const translatedScript = (response.text ?? "").trim();
      if (!translatedScript) {
        return res.status(502).json({
          error: "Não foi possível traduzir o roteiro no momento.",
        });
      }

      return res.json({
        translatedScript,
        targetLanguage: selectedLang,
      });
    } catch (err: unknown) {
      const error = err as { status?: number; message?: string };
      if (isQuotaError(err)) {
        return res.status(429).json({
          error:
            "Limite de requisições atingido ao traduzir o roteiro. Aguarde alguns instantes ou verifique sua chave em Settings > Secrets.",
        });
      }
      console.warn("Erro ao traduzir roteiro:", error.message || err);
      return res.status(500).json({
        error: error.message || "Falha ao traduzir o roteiro.",
      });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error:
            "Chave de API não configurada no servidor. Verifique a variável GEMINI_API_KEY em Settings > Secrets.",
        });
      }

      const {
        script,
        voiceName = "Charon",
        language = "pt-BR",
        style = "jornalistico",
        pace = "equilibrado",
        targetSeconds = 24,
        model = "flash-lite",
        forceRefresh = false,
      } = req.body as {
        script?: string;
        voiceName?: string;
        language?: string;
        style?: string;
        pace?: string;
        targetSeconds?: number;
        model?: "flash-lite" | "flash";
        forceRefresh?: boolean;
      };

      if (!script || typeof script !== "string" || !script.trim()) {
        return res.status(400).json({ error: "O roteiro não pode estar vazio." });
      }

      if (script.length > 4000) {
        return res
          .status(400)
          .json({ error: "O roteiro excede o limite de 4.000 caracteres." });
      }

      const selectedVoice: VoiceName = ALLOWED_VOICES.includes(voiceName as VoiceName)
        ? (voiceName as VoiceName)
        : "Charon";

      const selectedLanguage: LanguageCode = ALLOWED_LANGUAGES.includes(
        language as LanguageCode
      )
        ? (language as LanguageCode)
        : "pt-BR";

      const langPromptLabel = LANGUAGE_CONFIG[selectedLanguage].promptLabel;

      const styleDescriptions: Record<string, string> = {
        jornalistico: `${langPromptLabel} investigative news anchor, firm, crisp, credible and engaging, clear pauses between key facts`,
        urgente: `${langPromptLabel} short-form video narrator, brisk, punchy, urgent and direct tone ideal for Reels and Shorts`,
        informativo: `${langPromptLabel} cybersecurity educator, calm, articulate, reassuring and clear`,
        documentario: `${langPromptLabel} documentary narrator, serious, resonant, deliberate cadence with strong emphasis on the final warning`,
      };

      const paceHints: Record<string, string> = {
        pausado: "Speak slightly slower with deliberate pauses between sentences.",
        equilibrado: `Maintain a steady, natural broadcast cadence aimed at finishing in roughly ${targetSeconds} seconds.`,
        dinamico: "Speak with brisk, energetic newsroom momentum and tight transitions.",
      };

      const styleInstruction = `${
        styleDescriptions[style] || styleDescriptions.jornalistico
      }. ${paceHints[pace] || paceHints.equilibrado}`;

      const spokenText = prepareSpokenText(script, selectedLanguage);
      const primaryModel =
        model === "flash" ? "gemini-3.8-flash-tts" : "gemini-3.8-flash-lite-tts";
      const fallbackModel =
        primaryModel === "gemini-3.8-flash-lite-tts"
          ? "gemini-3.8-flash-tts"
          : "gemini-3.8-flash-lite-tts";

      const cacheKey = `${primaryModel}|${selectedLanguage}|${selectedVoice}|${style}|${pace}|${targetSeconds}|${spokenText}`;
      if (!forceRefresh && ttsCache.has(cacheKey)) {
        const cached = ttsCache.get(cacheKey)!;
        return res.json({
          ...cached,
          mimeType: "audio/wav",
          cached: true,
        });
      }

      let usedModel = primaryModel;
      let base64Audio: string;

      try {
        base64Audio = await synthesizeSpeech(
          primaryModel,
          spokenText,
          styleInstruction,
          selectedVoice
        );
      } catch (primaryErr: unknown) {
        if (isQuotaError(primaryErr)) {
          console.warn(
            `Cota 429 atingida em ${primaryModel}; tentando modelo alternativo ${fallbackModel}.`
          );
          usedModel = fallbackModel;
          base64Audio = await synthesizeSpeech(
            fallbackModel,
            spokenText,
            styleInstruction,
            selectedVoice
          );
        } else {
          throw primaryErr;
        }
      }

      const wavBuffer = Buffer.from(base64Audio, "base64");
      const durationSeconds = getWavDurationSeconds(wavBuffer);

      const resultPayload = {
        audioBase64: base64Audio,
        durationSeconds,
        spokenText,
        voiceName: selectedVoice,
        language: selectedLanguage,
        model: usedModel,
      };

      if (ttsCache.size >= 20) {
        const oldestKey = ttsCache.keys().next().value;
        if (oldestKey) ttsCache.delete(oldestKey);
      }
      ttsCache.set(cacheKey, resultPayload);

      return res.json({
        ...resultPayload,
        mimeType: "audio/wav",
      });
    } catch (err: unknown) {
      const error = err as { status?: number; message?: string };

      if (error.status === 403 || error.message?.includes("PERMISSION_DENIED")) {
        console.warn("TTS API returned 403 PERMISSION_DENIED.");
        return res.status(403).json({
          error:
            "Permissão negada ao gerar áudio. Verifique sua chave em Settings > Secrets.",
        });
      }
      if (isQuotaError(err)) {
        const waitInfo = formatRetryWait(error.message);
        console.warn("TTS API returned 429 RESOURCE_EXHAUSTED.");
        return res.status(429).json({
          error:
            `Limite diário gratuito de síntese de voz atingido (10 requisições/dia no plano gratuito).${waitInfo} Para ampliar sua cota imediatamente, selecione uma chave de API com faturamento ativo em Settings > Secrets.`,
        });
      }
      if (error.status === 400 || error.message?.includes("API_KEY_INVALID")) {
        console.warn("TTS API returned 400 INVALID_ARGUMENT / API_KEY_INVALID.");
        return res.status(400).json({
          error:
            "Requisição inválida ou chave de API incorreta. Verifique Settings > Secrets.",
        });
      }

      console.error("Erro inesperado ao gerar áudio TTS:", error.message || err);
      return res.status(500).json({
        error: error.message || "Falha interna ao gerar o áudio.",
      });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Voz24 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
