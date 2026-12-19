/**
 * Speaking a need on the caretaker's own phone, without Amazon Transcribe (which needs the Paid Plan).
 *
 * The phone's built-in speech recognition (the Web Speech API, the same engine the keyboard's mic uses)
 * turns Hindi or English speech into text on the device. That text then goes through the very same
 * keyword parser that reads typed and Telegram notes, so nothing new has to understand language here.
 * The caretaker always sees "40 → 60" and taps Yes before anything changes.
 *
 * This is the free fallback. With the Paid Plan, Telegram voice notes are read by Amazon Transcribe and
 * understood by Bedrock; this path needs neither and works offline, but only where the phone's browser
 * offers speech recognition (most Android Chrome, recent iOS Safari).
 */
import { applyChange, parseNeedKeywords, type ChangeMode } from '@razai/core/voice';
import type { Item } from '@razai/core/types';
import type { Lang } from './i18n';

export interface HeardChange {
  item: Item;
  mode: ChangeMode;
  quantity: number;
  /** What the shelter asks for now. */
  from: number;
  /** What it would ask for if the caretaker says Yes. */
  to: number;
}

export interface Heard {
  transcript: string;
  changes: HeardChange[];
}

/**
 * Turn what was heard into the changes the caretaker will confirm. Pure: the keyword parser and the
 * cap live in the core and are tested there; here we only pin each change to the current total and drop
 * the ones that would not move it (so "I still need twenty blankets" when it is already twenty says nothing).
 */
export function heardToProposal(transcript: string, current: { item: Item; requested: number }[]): Heard {
  const now = (item: Item) => current.find((n) => n.item === item)?.requested ?? 0;
  const changes = parseNeedKeywords(transcript)
    .map((c) => {
      const from = now(c.item);
      return { item: c.item, mode: c.mode, quantity: c.quantity, from, to: applyChange(from, c) };
    })
    .filter((c) => c.to !== c.from);
  return { transcript, changes };
}

// ---------------------------------------------------------------- the phone's speech engine (not unit-tested)

/** The small slice of the Web Speech API we use. */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

/** The constructor the browser offers, or undefined where there is none. */
export function recognitionCtor(): RecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function speechSupported(): boolean {
  return recognitionCtor() !== undefined;
}

export function recognitionLang(lang: Lang): string {
  return lang === 'hi' ? 'hi-IN' : 'en-IN';
}

/** Read the best transcript out of a result event, whatever shape the browser hands back. */
export function firstTranscript(e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }): string {
  const parts: string[] = [];
  for (let i = 0; i < e.results.length; i++) {
    const alt = e.results[i]?.[0];
    if (alt?.transcript) parts.push(alt.transcript);
  }
  return parts.join(' ').trim();
}
