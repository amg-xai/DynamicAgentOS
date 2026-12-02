// Voice. Listening uses the browser's Web Speech API (Chrome, Edge, Safari) with live
// transcription and a real microphone level for the avatar. Answers are spoken by ElevenLabs
// when the server has a key (the mouth follows the audio's real loudness), otherwise by the
// browser's own voice, tuned lower and slower (the mouth follows word boundaries). Speech is
// interruptible. Every capability is detected; missing ones are reported, never faked.

/** Shared, per-frame values the 3D avatar reads without re-rendering React. */
export const levels = { mouth: 0, mic: 0 };

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const voiceSupport = () => ({
  listen: typeof window !== "undefined" && recognitionClass() !== null,
  speak: typeof window !== "undefined" && "speechSynthesis" in window,
});

const MIC_ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow it in your browser's site settings to talk to the assistant.",
  "service-not-allowed": "Speech recognition is blocked in this browser.",
  "no-speech": "I didn't hear anything. Try again a little closer to the microphone.",
  "audio-capture": "No microphone was found.",
  network: "Speech recognition needs a network connection in this browser.",
};

export interface Listening {
  stop: () => void;
}

/** Start listening. Interim text streams to onText; the final text goes to onFinal. */
export function listen(handlers: { onText: (text: string) => void; onFinal: (text: string) => void; onError: (message: string) => void; onEnd: () => void }): Listening | null {
  const Recognition = recognitionClass();
  if (!Recognition) {
    handlers.onError("Voice input is not supported in this browser. Chrome, Edge or Safari support it.");
    return null;
  }
  const recognition = new Recognition();
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.continuous = false;
  let finalText = "";
  let stream: MediaStream | null = null;
  let frame = 0;
  let context: AudioContext | null = null;

  // A real input level for the avatar (optional: recognition works without it).
  navigator.mediaDevices
    ?.getUserMedia({ audio: true })
    .then((media) => {
      stream = media;
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(media).connect(analyser);
      const data = new Uint8Array(analyser?.fftSize ?? 512);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        levels.mic = Math.min(1, Math.sqrt(sum / data.length) * 4);
        frame = requestAnimationFrame(tick);
      };
      tick();
    })
    .catch(() => undefined);

  const cleanup = () => {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((t) => t.stop());
    void context?.close().catch(() => undefined);
    levels.mic = 0;
  };
  recognition.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) finalText += result[0].transcript;
      else interim += result[0].transcript;
    }
    handlers.onText((finalText + interim).trim());
  };
  recognition.onerror = (event) => {
    if (event.error !== "aborted") handlers.onError(MIC_ERRORS[event.error] ?? `Voice input failed (${event.error}).`);
  };
  recognition.onend = () => {
    cleanup();
    if (finalText.trim()) handlers.onFinal(finalText.trim());
    handlers.onEnd();
  };
  try {
    recognition.start();
  } catch {
    cleanup();
    handlers.onError("Voice input could not start.");
    return null;
  }
  return { stop: () => recognition.stop() };
}

// ---------------------------------------------------------------- speaking

export type VoiceProvider = "elevenlabs" | "browser";
interface Handlers {
  onStart: () => void;
  onEnd: () => void;
}

let utterance: SpeechSynthesisUtterance | null = null;
let audio: HTMLAudioElement | null = null;
let audioContext: AudioContext | null = null; // one for the page, unlocked by a click
let fetching: AbortController | null = null;
let mouthFrame = 0;
let session = 0; // a newer speech cancels an older one, even mid-download

function clean(text: string) {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>|]/g, "")
    .replace(/https?:\/\/\S+/g, "the link");
}

/** A deep, measured browser voice: a British English male voice where the browser has one. */
function trickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  const pick = (test: (v: SpeechSynthesisVoice) => boolean) => english.find(test);
  return (
    pick((v) => /en-gb/i.test(v.lang) && /male|daniel|george|arthur|ryan|thomas|oliver/i.test(v.name) && !/female/i.test(v.name)) ??
    pick((v) => /en-gb/i.test(v.lang)) ??
    pick((v) => /male|david|mark|guy/i.test(v.name) && !/female/i.test(v.name)) ??
    english[0] ??
    null
  );
}

function speakWithBrowser(text: string, handlers: Handlers, id: number): boolean {
  if (!voiceSupport().speak) return false;
  const u = new SpeechSynthesisUtterance(clean(text));
  const voice = trickVoice();
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? "en-GB";
  u.pitch = 0.78; // lower and slower: a sly, theatrical delivery
  u.rate = 0.94;
  let pulse = 0;
  u.onboundary = () => {
    pulse = 1; // a word started
  };
  u.onstart = () => {
    if (id !== session) return;
    handlers.onStart();
    const tick = (t: number) => {
      pulse *= 0.86;
      levels.mouth = Math.min(1, 0.25 + pulse * 0.6 + 0.15 * Math.abs(Math.sin(t / 70)));
      mouthFrame = requestAnimationFrame(tick);
    };
    mouthFrame = requestAnimationFrame(tick);
  };
  const finish = () => {
    cancelAnimationFrame(mouthFrame);
    levels.mouth = 0;
    if (utterance === u) utterance = null;
    handlers.onEnd();
  };
  u.onend = finish;
  u.onerror = finish;
  utterance = u;
  window.speechSynthesis.speak(u);
  return true;
}

/** ElevenLabs audio from the server; the mouth follows the audio's real loudness. */
async function speakWithElevenLabs(text: string, handlers: Handlers, id: number): Promise<boolean> {
  fetching = new AbortController();
  const response = await fetch("/assistant/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text: text.slice(0, 4000) }),
    signal: fetching.signal,
  });
  if (!response.ok || id !== session) return false;
  const url = URL.createObjectURL(await response.blob());
  if (id !== session) {
    URL.revokeObjectURL(url);
    return true; // stopped while downloading: say nothing
  }
  const player = new Audio(url);
  audio = player;
  // Browsers keep an audio context created outside a click suspended (silent): resume it.
  const context = unlockAudio();
  await context?.resume().catch(() => undefined);
  const analyser = context?.createAnalyser();
  let source: MediaElementAudioSourceNode | undefined;
  if (context && analyser && context.state === "running") {
    analyser.fftSize = 512;
    source = context.createMediaElementSource(player);
    source.connect(analyser);
    analyser.connect(context.destination);
  }
  const data = new Uint8Array(analyser?.fftSize ?? 512);
  const finish = () => {
    cancelAnimationFrame(mouthFrame);
    levels.mouth = 0;
    URL.revokeObjectURL(url);
    if (audio === player) audio = null;
    source?.disconnect();
    analyser?.disconnect();
    handlers.onEnd();
  };
  player.onended = finish;
  player.onerror = finish;
  player.onplay = () => {
    handlers.onStart();
    const tick = (t: number) => {
      let level = 0.35 + 0.3 * Math.abs(Math.sin(t / 90)); // no analyser: a steady talking rhythm
      if (source && analyser) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        level = Math.min(1, Math.sqrt(sum / data.length) * 5);
      }
      levels.mouth += (level - levels.mouth) * 0.5;
      mouthFrame = requestAnimationFrame(tick);
    };
    mouthFrame = requestAnimationFrame(tick);
  };
  await player.play();
  return true;
}

/**
 * Read an answer aloud. ElevenLabs when the server has a key (falls back to the browser
 * voice if it fails); otherwise the browser's own voice. Returns false if no voice exists.
 */
export async function speak(text: string, handlers: Handlers, provider: VoiceProvider = "browser"): Promise<boolean> {
  stopSpeaking();
  const id = ++session;
  if (provider === "elevenlabs") {
    try {
      if (await speakWithElevenLabs(text, handlers, id)) return true;
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return true;
    }
    if (id !== session) return true;
  }
  return speakWithBrowser(text, handlers, id);
}

/**
 * Create or resume the page's audio context. Call it from a click or key press (asking a
 * question, turning read-aloud on): browsers only let audio start after such a gesture.
 */
export function unlockAudio(): AudioContext | null {
  try {
    audioContext ??= new AudioContext();
    if (audioContext.state === "suspended") void audioContext.resume().catch(() => undefined);
    return audioContext;
  } catch {
    return null;
  }
}

export function stopSpeaking() {
  session++;
  fetching?.abort();
  fetching = null;
  if (voiceSupport().speak) window.speechSynthesis.cancel();
  if (audio) {
    audio.pause();
    audio.dispatchEvent(new Event("ended"));
  }
  cancelAnimationFrame(mouthFrame);
  levels.mouth = 0;
  utterance = null;
}

export const isSpeaking = () => utterance !== null || audio !== null;
