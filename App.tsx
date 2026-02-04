
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { Language, TranscriptionEntry } from './types';
import LanguageSelector from './components/LanguageSelector';
import Visualizer from './components/Visualizer';
import { createPcmBlob, decode, decodeAudioData } from './services/audioProcessing';

// Constants for audio handling
const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

const App: React.FC = () => {
  const [isActive, setIsActive] = useState(false);
  const [language, setLanguage] = useState<Language>(Language.ENGLISH);
  const [entries, setEntries] = useState<TranscriptionEntry[]>([]);
  const [stream, setStream] = useState<MediaStream | null>(null);
  
  const currentInputRef = useRef<string>('');
  const currentOutputRef = useRef<string>('');
  const entriesEndRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<{ input: AudioContext; output: AudioContext } | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const activeRef = useRef<boolean>(false);

  // Scroll to bottom whenever entries update
  useEffect(() => {
    entriesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries]);

  const stopSession = useCallback(() => {
    activeRef.current = false;
    setIsActive(false);
    
    if (sessionRef.current) {
      try {
        sessionRef.current.close();
      } catch (e) {
        console.debug('Error closing session:', e);
      }
      sessionRef.current = null;
    }

    if (audioContextRef.current) {
      const { input, output } = audioContextRef.current;
      input.close().catch(() => {});
      output.close().catch(() => {});
      audioContextRef.current = null;
    }

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }

    nextStartTimeRef.current = 0;
    sourcesRef.current.forEach(s => {
      try { s.stop(); } catch(e) {}
    });
    sourcesRef.current.clear();
  }, [stream]);

  const startSession = async () => {
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setStream(micStream);

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: INPUT_SAMPLE_RATE });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: OUTPUT_SAMPLE_RATE });
      
      // Explicitly resume contexts for browser compatibility
      await inputCtx.resume();
      await outputCtx.resume();
      
      audioContextRef.current = { input: inputCtx, output: outputCtx };

      const systemInstruction = `You are a real-time speech-to-text and translation engine. 
Target Language: ${language}.
When the user speaks, translate their words into ${language} and speak it back using the AUDIO modality.
Rules:
1. Output ONLY the translation.
2. Provide partial translations immediately for low latency.
3. No conversation or commentary.`;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction,
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            console.log('Gemini Live session opened');
            activeRef.current = true;
            setIsActive(true);
            
            const source = inputCtx.createMediaStreamSource(micStream);
            const scriptProcessor = inputCtx.createScriptProcessor(4096, 1, 1);
            
            scriptProcessor.onaudioprocess = (e) => {
              if (!activeRef.current) return;
              
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createPcmBlob(inputData);
              
              sessionPromise.then(session => {
                if (activeRef.current) {
                  session.sendRealtimeInput({ media: pcmBlob });
                }
              }).catch(err => {
                console.error('Failed to send audio data:', err);
              });
            };

            source.connect(scriptProcessor);
            scriptProcessor.connect(inputCtx.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            if (!activeRef.current) return;

            let textUpdated = false;

            if (message.serverContent?.inputTranscription) {
              currentInputRef.current += message.serverContent.inputTranscription.text;
              textUpdated = true;
            }
            if (message.serverContent?.outputTranscription) {
              currentOutputRef.current += message.serverContent.outputTranscription.text;
              textUpdated = true;
            }

            if (textUpdated || message.serverContent?.turnComplete) {
              setEntries(prev => {
                const last = prev[prev.length - 1];
                const isPartial = !message.serverContent?.turnComplete;
                
                const original = currentInputRef.current || (last?.isPartial ? last.originalText : '');
                const translated = currentOutputRef.current || (last?.isPartial ? last.translatedText : '');

                if (!original && !translated && isPartial) return prev;

                const newEntry: TranscriptionEntry = {
                  id: (last?.isPartial) ? last.id : Math.random().toString(36).substr(2, 9),
                  originalText: original || '...',
                  translatedText: translated || '...',
                  isPartial: isPartial,
                  timestamp: Date.now(),
                };

                if (last?.isPartial) {
                  return [...prev.slice(0, -1), newEntry];
                }
                return [...prev, newEntry];
              });

              if (message.serverContent?.turnComplete) {
                currentInputRef.current = '';
                currentOutputRef.current = '';
              }
            }

            // Play audio parts
            const parts = message.serverContent?.modelTurn?.parts || [];
            for (const part of parts) {
              if (part.inlineData?.data && audioContextRef.current) {
                const { output } = audioContextRef.current;
                nextStartTimeRef.current = Math.max(nextStartTimeRef.current, output.currentTime);
                
                try {
                  const audioBuffer = await decodeAudioData(decode(part.inlineData.data), output, OUTPUT_SAMPLE_RATE, 1);
                  const source = output.createBufferSource();
                  source.buffer = audioBuffer;
                  source.connect(output.destination);
                  source.addEventListener('ended', () => sourcesRef.current.delete(source));
                  source.start(nextStartTimeRef.current);
                  nextStartTimeRef.current += audioBuffer.duration;
                  sourcesRef.current.add(source);
                } catch (audioErr) {
                  console.error('Error processing audio chunk:', audioErr);
                }
              }
            }

            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => {
                try { s.stop(); } catch(e) {}
              });
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onerror: (e) => {
            console.error('Gemini Live error:', e);
            stopSession();
          },
          onclose: (e) => {
            console.log('Gemini Live connection closed', e);
            stopSession();
          },
        },
      });

      sessionRef.current = await sessionPromise;
    } catch (err) {
      console.error('Failed to initialize startSession:', err);
      stopSession();
    }
  };

  return (
    <div className="min-h-screen flex flex-col max-w-5xl mx-auto px-4 py-8 md:py-12">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-10">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-600/20">
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
            </svg>
          </div>
          <div>
            <h1 className="text-2xl font-bold text-zinc-50 tracking-tight">Linguist Live</h1>
            <p className="text-zinc-500 text-sm font-medium">Real-time Multilingual Engine</p>
          </div>
        </div>

        <div className="w-full md:w-auto">
          <LanguageSelector 
            currentLanguage={language} 
            onLanguageChange={setLanguage} 
            disabled={isActive}
          />
        </div>
      </header>

      <main className="flex-1 flex flex-col bg-zinc-900/40 border border-zinc-800 rounded-2xl overflow-hidden backdrop-blur-sm shadow-2xl">
        <div className="flex-1 p-6 overflow-y-auto custom-scrollbar space-y-6">
          {entries.length === 0 && !isActive && (
            <div className="h-full flex flex-col items-center justify-center text-center px-4">
              <div className="w-20 h-20 bg-zinc-800/50 rounded-full flex items-center justify-center mb-4 border border-zinc-700/50">
                <svg className="w-10 h-10 text-zinc-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                </svg>
              </div>
              <h3 className="text-lg font-semibold text-zinc-300">Ready to Translate</h3>
              <p className="text-zinc-500 max-w-xs mt-2 text-sm">
                Choose your target language above and tap the mic to start speaking. Your translation will appear instantly.
              </p>
            </div>
          )}

          {entries.map((entry) => (
            <div key={entry.id} className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-both">
              <div className="flex flex-col gap-2 max-w-[90%] md:max-w-[80%]">
                <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest ml-4 mb-1">Source Speech</span>
                <div className="bg-zinc-800/20 border border-zinc-700/30 px-4 py-3 rounded-2xl text-zinc-400 text-sm italic backdrop-blur-sm">
                  {entry.originalText}
                </div>
                
                <div className="flex items-center gap-2 mt-2 ml-4">
                  <span className="text-[10px] font-bold text-blue-500 uppercase tracking-widest">{language} Translation</span>
                  {entry.isPartial && (
                    <span className="flex gap-1 items-center">
                      <span className="w-1 h-1 bg-blue-500 rounded-full animate-pulse"></span>
                      <span className="w-1 h-1 bg-blue-500 rounded-full animate-pulse [animation-delay:200ms]"></span>
                      <span className="w-1 h-1 bg-blue-500 rounded-full animate-pulse [animation-delay:400ms]"></span>
                    </span>
                  )}
                </div>
                <div className="bg-blue-600/10 border border-blue-500/20 px-5 py-4 rounded-2xl text-zinc-50 font-medium text-lg md:text-xl leading-relaxed shadow-lg">
                  {entry.translatedText}
                </div>
              </div>
            </div>
          ))}
          <div ref={entriesEndRef} />
        </div>

        <div className="p-6 bg-zinc-950/80 border-t border-zinc-800 backdrop-blur-md">
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                {isActive ? (
                  <Visualizer stream={stream} isActive={isActive} />
                ) : (
                  <div className="h-12 flex items-center px-4 bg-zinc-900/50 rounded-lg text-zinc-700 text-[10px] font-bold uppercase tracking-widest border border-zinc-800/50">
                    Neural Engine Paused
                  </div>
                )}
              </div>
              
              <button
                onClick={isActive ? stopSession : startSession}
                className={`group flex items-center justify-center w-16 h-16 rounded-full transition-all duration-500 shadow-2xl ${
                  isActive 
                  ? 'bg-red-500 hover:bg-red-600 shadow-red-500/30 hover:scale-105' 
                  : 'bg-blue-600 hover:bg-blue-500 shadow-blue-600/30 hover:scale-110 active:scale-95'
                }`}
                aria-label={isActive ? "Stop translation" : "Start translation"}
              >
                {isActive ? (
                  <svg className="w-7 h-7 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                ) : (
                  <svg className="w-7 h-7 text-white" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                    <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
                  </svg>
                )}
              </button>
            </div>
            
            <div className="flex items-center justify-center gap-8">
              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full transition-colors duration-500 ${isActive ? 'bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)] animate-pulse' : 'bg-zinc-800'}`}></div>
                <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-tighter">{isActive ? 'Session Active' : 'System Ready'}</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 flex items-center justify-center">
                   <svg className="w-full h-full text-zinc-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                   </svg>
                </div>
                <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-tighter">Ultra Low Latency</span>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 flex items-center justify-center">
                   <svg className="w-full h-full text-zinc-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                     <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                   </svg>
                </div>
                <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-tighter">Secure Stream</span>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer className="mt-8 text-center flex flex-col items-center gap-1">
        <p className="text-zinc-600 text-[10px] font-bold uppercase tracking-[0.2em]">Powered by Gemini 2.5 Flash Native Audio</p>
        <div className="h-0.5 w-8 bg-zinc-800 rounded-full"></div>
      </footer>
    </div>
  );
};

export default App;
