
export enum Language {
  ENGLISH = 'English',
  HINDI = 'Hindi',
  BENGALI = 'Bengali'
}

export interface TranscriptionEntry {
  id: string;
  originalText: string;
  translatedText: string;
  isPartial: boolean;
  timestamp: number;
}

export interface VoiceStreamConfig {
  targetLanguage: Language;
}
