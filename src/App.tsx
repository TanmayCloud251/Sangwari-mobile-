import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  MessageSquare, 
  Mic, 
  History, 
  Settings as SettingsIcon, 
  Plus, 
  Send, 
  User, 
  Menu, 
  X, 
  Trash2, 
  ChevronLeft,
  Phone,
  PhoneOff,
  Volume2
} from 'lucide-react';
import { format } from 'date-fns';
import { cn } from './lib/utils';
import { AppState, ChatSession, Message, UserSettings } from './types';
import { getSangwariResponse, getSangwariTTS, SYSTEM_PROMPT } from './services/gemini';
import { GeminiLiveClient } from './services/geminiLive';

const DEFAULT_SETTINGS: UserSettings = {
  primaryColor: '#FF9800',
  fontSize: 'medium',
  theme: 'earthy',
  userName: '',
};

const STORAGE_KEY = 'sangwari_app_state';

export default function App() {
  const [state, setState] = useState<AppState>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return JSON.parse(saved);
    return {
      sessions: [],
      currentSessionId: null,
      settings: DEFAULT_SETTINGS,
      isOnboarded: false,
    };
  });

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'voice' | 'settings'>('chat');
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isCalling, setIsCalling] = useState(false);
  const [audioLevels, setAudioLevels] = useState<number[]>(new Array(12).fill(10));
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  const [voiceResponse, setVoiceResponse] = useState<string | null>(null);
  
  const chatEndRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const liveClientRef = useRef<GeminiLiveClient | null>(null);
  const playbackContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  useEffect(() => {
    // Cleanup on unmount
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
      }
      stopVisualization();
      if (liveClientRef.current) {
        liveClientRef.current.stop();
      }
    };
  }, []);

  const playPCMData = (base64Data: string) => {
    if (!playbackContextRef.current) {
      playbackContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      nextStartTimeRef.current = playbackContextRef.current.currentTime;
    }

    const ctx = playbackContextRef.current;
    
    // Check if context is suspended (common in browsers)
    if (ctx.state === 'suspended') {
      ctx.resume();
    }

    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer);
    
    const buffer = ctx.createBuffer(1, pcm.length, 24000);
    const channelData = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channelData[i] = pcm[i] / 32768.0;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    
    // Smooth playback timing
    const startTime = Math.max(ctx.currentTime, nextStartTimeRef.current);
    source.start(startTime);
    nextStartTimeRef.current = startTime + buffer.duration;
  };

  const startVisualization = (stream: MediaStream) => {
    if (audioContextRef.current) stopVisualization();

    const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
    const analyser = audioContext.createAnalyser();
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);
    analyser.fftSize = 64;
    
    audioContextRef.current = audioContext;
    analyserRef.current = analyser;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const update = () => {
      analyser.getByteFrequencyData(dataArray);
      const newLevels = Array.from({ length: 12 }, (_, i) => {
        const value = dataArray[i % bufferLength];
        return Math.max(10, (value / 255) * 100);
      });
      setAudioLevels(newLevels);
      animationFrameRef.current = requestAnimationFrame(update);
    };
    update();
  };

  const stopVisualization = () => {
    if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    if (audioContextRef.current) {
      if (audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
    }
    setAudioLevels(new Array(12).fill(10));
  };

  const startCall = async () => {
    if (liveClientRef.current) return;

    setVoiceTranscription("Jai Johar! Sangwari se judat han...");
    setVoiceResponse(null);
    setIsCalling(true);

    liveClientRef.current = new GeminiLiveClient(SYSTEM_PROMPT, {
      onAudioData: (base64) => playPCMData(base64),
      onInterrupted: () => {
        if (playbackContextRef.current) {
          playbackContextRef.current.close().catch(() => {});
          playbackContextRef.current = null;
          nextStartTimeRef.current = 0;
        }
      },
      onTranscription: (text, role) => {
        if (role === 'user') {
          setVoiceTranscription(text);
          // Add user transcription to history
          if (state.currentSessionId && text) {
            const userMsg: Message = {
              id: Date.now().toString() + '-live-user',
              role: 'user',
              content: text,
              timestamp: Date.now(),
            };
            setState(prev => ({
              ...prev,
              sessions: prev.sessions.map(s => 
                s.id === prev.currentSessionId 
                  ? { ...s, messages: [...s.messages, userMsg], updatedAt: Date.now() }
                  : s
              ),
            }));
          }
        } else {
          setVoiceResponse(text);
          // Add model response to history
          if (state.currentSessionId && text) {
            const modelMsg: Message = {
              id: Date.now().toString() + '-live',
              role: 'model',
              content: text,
              timestamp: Date.now(),
            };
            setState(prev => ({
              ...prev,
              sessions: prev.sessions.map(s => 
                s.id === prev.currentSessionId 
                  ? { ...s, messages: [...s.messages, modelMsg], updatedAt: Date.now() }
                  : s
              ),
            }));
          }
        }
      },
      onStream: (stream) => {
        startVisualization(stream);
      },
      onOpen: () => setVoiceTranscription("Sangwari taiyaar he! Gothiyawa ga..."),
      onClose: () => {
        setIsCalling(false);
        liveClientRef.current = null;
        stopVisualization();
      },
      onError: (err) => {
        console.error(err);
        setVoiceTranscription("Kuch gadbad ho gaye ga.");
        setIsCalling(false);
        liveClientRef.current = null;
        stopVisualization();
      }
    });

    try {
      await liveClientRef.current.start();
    } catch (err) {
      console.error(err);
      setIsCalling(false);
      liveClientRef.current = null;
      stopVisualization();
    }
  };

  const stopCall = () => {
    if (liveClientRef.current) {
      liveClientRef.current.stop();
      liveClientRef.current = null;
    }
    setIsCalling(false);
    if (playbackContextRef.current) {
      playbackContextRef.current.close().catch(() => {});
      playbackContextRef.current = null;
    }
  };

  const handleVoiceInput = async (base64Audio: string) => {
    if (!state.currentSessionId) {
      const newSession: ChatSession = {
        id: Date.now().toString(),
        title: 'Voice Chat',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setState(prev => ({
        ...prev,
        sessions: [newSession, ...prev.sessions],
        currentSessionId: newSession.id,
      }));
    }

    setVoiceTranscription("Sangwari sochath he... (Thinking...)");
    setVoiceResponse(null);
    setIsLoading(true);
    setError(null);

    try {
      const session = state.sessions.find(s => s.id === state.currentSessionId);
      const history = session ? session.messages : [];
      
      // Start the API call
      const responsePromise = getSangwariResponse(history, base64Audio);
      
      const { transcription, response: responseText } = await responsePromise;
      
      setVoiceTranscription(transcription || "Sun na payen...");
      setVoiceResponse(responseText || "Kahe has mitan?");

      const userMsg: Message = {
        id: Date.now().toString(),
        role: 'user',
        content: transcription || "[Audio Message]",
        timestamp: Date.now(),
      };

      const modelMsg: Message = {
        id: (Date.now() + 1).toString(),
        role: 'model',
        content: responseText,
        timestamp: Date.now(),
      };

      setState(prev => ({
        ...prev,
        sessions: prev.sessions.map(s => 
          s.id === prev.currentSessionId 
            ? { ...s, messages: [...s.messages, userMsg, modelMsg], updatedAt: Date.now() }
            : s
        ),
      }));

      // Start TTS without blocking UI
      getSangwariTTS(responseText).then(base64Audio => {
        if (base64Audio) {
          try {
            const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
            const arrayBuffer = Uint8Array.from(atob(base64Audio), c => c.charCodeAt(0)).buffer;
            
            audioCtx.decodeAudioData(arrayBuffer, (buffer) => {
              const source = audioCtx.createBufferSource();
              source.buffer = buffer;
              source.connect(audioCtx.destination);
              source.start(0);
            }, (e) => {
              // Fallback if decodeAudioData fails (it expects a container)
              // For raw PCM 16-bit 24kHz:
              const data = atob(base64Audio);
              const buffer = new Int16Array(data.length / 2);
              for (let i = 0; i < buffer.length; i++) {
                buffer[i] = (data.charCodeAt(i * 2 + 1) << 8) | data.charCodeAt(i * 2);
              }
              
              const audioBuffer = audioCtx.createBuffer(1, buffer.length, 24000);
              const channelData = audioBuffer.getChannelData(0);
              for (let i = 0; i < buffer.length; i++) {
                channelData[i] = buffer[i] / 32768.0;
              }
              
              const source = audioCtx.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(audioCtx.destination);
              source.start(0);
            });
          } catch (e) {
            console.error("Audio playback error:", e);
          }
        }
      });
    } catch (error: any) {
      console.error(error);
      setVoiceTranscription("Kuch gadbad ho gaye ga.");
      setError(error.message || "Voice chat error occurred.");
    } finally {
      setIsLoading(false);
    }
  };

  const currentSession = state.sessions.find(s => s.id === state.currentSessionId);

  const handleOnboard = (name: string) => {
    setState(prev => ({
      ...prev,
      settings: { ...prev.settings, userName: name },
      isOnboarded: true,
    }));
  };

  const createNewSession = () => {
    const newSession: ChatSession = {
      id: Date.now().toString(),
      title: 'Nawa Gothiyari',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setState(prev => ({
      ...prev,
      sessions: [newSession, ...prev.sessions],
      currentSessionId: newSession.id,
    }));
    setActiveTab('chat');
    setIsSidebarOpen(false);
  };

  const deleteSession = (id: string) => {
    setState(prev => ({
      ...prev,
      sessions: prev.sessions.filter(s => s.id !== id),
      currentSessionId: prev.currentSessionId === id ? null : prev.currentSessionId,
    }));
  };

  const sendMessage = async (text: string) => {
    if (!text.trim() || !state.currentSessionId) return;

    const userMsg: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };

    setState(prev => ({
      ...prev,
      sessions: prev.sessions.map(s => 
        s.id === prev.currentSessionId 
          ? { ...s, messages: [...s.messages, userMsg], updatedAt: Date.now() }
          : s
      ),
    }));

    setInputText('');
    setIsLoading(true);
    setError(null);

    try {
      const session = state.sessions.find(s => s.id === state.currentSessionId);
      const history = session ? [...session.messages, userMsg] : [userMsg];
      const { response: responseText } = await getSangwariResponse(history);

      const modelMsg: Message = {
        id: (Date.now() + 1).toString(),
        role: 'model',
        content: responseText,
        timestamp: Date.now(),
      };

      setState(prev => ({
        ...prev,
        sessions: prev.sessions.map(s => 
          s.id === prev.currentSessionId 
            ? { 
                ...s, 
                messages: [...s.messages, modelMsg], 
                updatedAt: Date.now(),
                title: s.messages.length === 0 ? text.slice(0, 20) + '...' : s.title
              }
            : s
        ),
      }));
    } catch (error: any) {
      console.error(error);
      setError(error.message || "Kuch gadbad ho gaye ga. Fir se koshish kara.");
    } finally {
      setIsLoading(false);
    }
  };

  if (!state.isOnboarded) {
    return <Onboarding onComplete={handleOnboard} />;
  }

  const primaryColor = state.settings.primaryColor;

  return (
    <div className="flex h-screen overflow-hidden bg-sangwari-cream" style={{ '--primary-color': primaryColor } as React.CSSProperties}>
      {/* Sidebar / Drawer */}
      <AnimatePresence>
        {isSidebarOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsSidebarOpen(false)}
              className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden"
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              className="fixed inset-y-0 left-0 z-50 w-72 bg-sangwari-earth text-white shadow-2xl lg:relative lg:translate-x-0"
            >
              <div className="flex flex-col h-full">
                <div className="p-6 border-b border-white/10">
                  <div className="flex items-center justify-between">
                    <h2 className="text-2xl font-display font-bold" style={{ color: primaryColor }}>Sangwari</h2>
                    <button onClick={() => setIsSidebarOpen(false)} className="lg:hidden">
                      <X size={24} />
                    </button>
                  </div>
                  <p className="text-xs text-white/50 mt-1">Tor Mitan, hamesha sath ma</p>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-2">
                  <button
                    onClick={createNewSession}
                    style={{ backgroundColor: primaryColor }}
                    className="flex items-center gap-3 w-full p-3 rounded-xl text-white font-medium hover:opacity-90 transition-colors shadow-lg"
                  >
                    <Plus size={20} />
                    Nawa Goth (New Chat)
                  </button>

                  <div className="mt-8">
                    <h3 className="text-xs font-bold uppercase tracking-widest text-white/40 mb-4 px-2">History</h3>
                    {state.sessions.map(session => (
                      <div
                        key={session.id}
                        className={cn(
                          "group flex items-center justify-between p-3 rounded-xl cursor-pointer transition-all",
                          state.currentSessionId === session.id ? "bg-white/10" : "hover:bg-white/5 text-white/70"
                        )}
                        style={state.currentSessionId === session.id ? { color: primaryColor } : {}}
                        onClick={() => {
                          setState(prev => ({ ...prev, currentSessionId: session.id }));
                          setIsSidebarOpen(false);
                          setActiveTab('chat');
                        }}
                      >
                        <div className="flex items-center gap-3 overflow-hidden">
                          <MessageSquare size={18} className="shrink-0" />
                          <span className="truncate text-sm font-medium">{session.title}</span>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSession(session.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 hover:text-red-400 transition-all"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-4 border-t border-white/10">
                  <div className="flex items-center gap-3 p-3 rounded-xl bg-white/5">
                    <div className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold" style={{ backgroundColor: primaryColor }}>
                      {state.settings.userName[0]?.toUpperCase() || 'U'}
                    </div>
                    <div className="overflow-hidden">
                      <p className="text-sm font-bold truncate">{state.settings.userName}</p>
                      <p className="text-xs text-white/40">Sangwari hamesha sath he!</p>
                    </div>
                  </div>
                </div>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <main className="flex-1 flex flex-col relative h-full">
        {/* Header */}
        <header className="h-16 flex items-center justify-between px-4 bg-white border-b border-sangwari-earth/5 shadow-sm">
          <div className="flex items-center gap-3">
            <button 
              onClick={() => setIsSidebarOpen(true)}
              className="p-2 hover:bg-sangwari-cream rounded-lg transition-colors"
            >
              <Menu size={24} />
            </button>
            <div>
              <h1 className="text-lg font-display font-bold text-sangwari-earth">
                {activeTab === 'chat' ? 'Gothiyari' : activeTab === 'voice' ? 'Sangwari Call' : 'Settings'}
              </h1>
              <p className="text-[10px] font-bold uppercase tracking-tighter" style={{ color: primaryColor }}>
                {activeTab === 'chat' ? 'Chat Interface' : activeTab === 'voice' ? 'Real-time Audio' : 'Preferences'}
              </p>
            </div>
          </div>
          
          <div className="flex items-center gap-2">
            <button 
              onClick={() => setActiveTab('voice')}
              className={cn(
                "p-2 rounded-full transition-all",
                activeTab === 'voice' ? "text-white shadow-md" : "hover:bg-sangwari-cream text-sangwari-earth"
              )}
              style={activeTab === 'voice' ? { backgroundColor: primaryColor } : {}}
            >
              <Mic size={20} />
            </button>
            <button 
              onClick={() => setActiveTab('settings')}
              className={cn(
                "p-2 rounded-full transition-all",
                activeTab === 'settings' ? "text-white shadow-md" : "hover:bg-sangwari-cream text-sangwari-earth"
              )}
              style={activeTab === 'settings' ? { backgroundColor: primaryColor } : {}}
            >
              <SettingsIcon size={20} />
            </button>
          </div>
        </header>

        {/* Content Area */}
        <div className="flex-1 overflow-hidden relative">
          <AnimatePresence mode="wait">
            {activeTab === 'chat' && (
              <motion.div
                key="chat"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                className="h-full flex flex-col"
              >
                {!state.currentSessionId ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                    <div className="w-24 h-24 rounded-full flex items-center justify-center mb-6" style={{ backgroundColor: `${primaryColor}15` }}>
                      <MessageSquare size={48} style={{ color: primaryColor }} />
                    </div>
                    <h2 className="text-2xl font-display font-bold mb-2">Kaise has ga, {state.settings.userName}!</h2>
                    <p className="text-sangwari-earth/60 max-w-xs mb-8">
                      Kuch goth-bath ho jaye? Nawa chat suru kara ga.
                    </p>
                    <button
                      onClick={createNewSession}
                      style={{ backgroundColor: primaryColor }}
                      className="px-8 py-3 text-white rounded-full font-bold shadow-lg hover:scale-105 transition-transform"
                    >
                      Start Gothiyari!
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex-1 overflow-y-auto p-4 space-y-6">
                      {currentSession?.messages.map((msg, idx) => (
                        <motion.div
                          key={msg.id}
                          initial={{ opacity: 0, y: 10, scale: 0.95 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          transition={{ delay: idx * 0.05 }}
                          className={cn(
                            "flex flex-col max-w-[85%]",
                            msg.role === 'user' ? "ml-auto items-end" : "mr-auto items-start"
                          )}
                        >
                          <div className={cn(
                            "p-4 rounded-2xl shadow-sm relative",
                            msg.role === 'user' 
                              ? "text-white rounded-tr-none" 
                              : "bg-white text-sangwari-earth rounded-tl-none border border-sangwari-earth/5"
                          )}
                          style={msg.role === 'user' ? { backgroundColor: primaryColor } : {}}
                          >
                            <p className="text-sm leading-relaxed">{msg.content}</p>
                          </div>
                          <span className="text-[10px] text-sangwari-earth/40 mt-1 font-medium">
                            {format(msg.timestamp, 'hh:mm a')}
                          </span>
                        </motion.div>
                      ))}
                      {error && (
                        <div className="p-3 bg-red-50 border border-red-100 rounded-xl text-red-500 text-xs font-medium">
                          {error}
                        </div>
                      )}
                      {isLoading && (
                        <div className="flex items-center gap-2" style={{ color: primaryColor }}>
                          <div className="flex gap-1">
                            <motion.div animate={{ scale: [1, 1.2, 1] }} transition={{ repeat: Infinity, duration: 1 }} className="w-1.5 h-1.5 bg-current rounded-full" />
                            <motion.div animate={{ scale: [1, 1.2, 1] }} transition={{ repeat: Infinity, duration: 1, delay: 0.2 }} className="w-1.5 h-1.5 bg-current rounded-full" />
                            <motion.div animate={{ scale: [1, 1.2, 1] }} transition={{ repeat: Infinity, duration: 1, delay: 0.4 }} className="w-1.5 h-1.5 bg-current rounded-full" />
                          </div>
                          <span className="text-xs font-bold uppercase tracking-widest">Sangwari is typing...</span>
                        </div>
                      )}
                      <div ref={chatEndRef} />
                    </div>

                    <div className="p-4 bg-white border-t border-sangwari-earth/5">
                      <form 
                        onSubmit={(e) => {
                          e.preventDefault();
                          sendMessage(inputText);
                        }}
                        className="flex items-center gap-2 bg-sangwari-cream p-2 rounded-2xl border border-sangwari-earth/10"
                      >
                        <input
                          type="text"
                          value={inputText}
                          onChange={(e) => setInputText(e.target.value)}
                          placeholder="Kuch likha ya gothiyawa..."
                          className="flex-1 bg-transparent border-none focus:ring-0 text-sm px-2"
                        />
                        <button
                          type="submit"
                          disabled={!inputText.trim() || isLoading}
                          style={{ backgroundColor: primaryColor }}
                          className="p-3 text-white rounded-xl shadow-md disabled:opacity-50 disabled:shadow-none transition-all hover:scale-105 active:scale-95"
                        >
                          <Send size={20} />
                        </button>
                      </form>
                    </div>
                  </>
                )}
              </motion.div>
            )}

            {activeTab === 'voice' && (
              <motion.div
                key="voice"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                className="h-full flex flex-col items-center justify-center p-8 bg-sangwari-earth text-white"
              >
                <div className="text-center mb-12">
                  <div className="w-24 h-24 rounded-full flex items-center justify-center mx-auto mb-4 shadow-2xl animate-pulse" style={{ backgroundColor: primaryColor }}>
                    <User size={48} />
                  </div>
                  <h2 className="text-3xl font-display font-bold">Sangwari</h2>
                  <p className="font-bold uppercase tracking-widest text-xs mt-2" style={{ color: primaryColor }}>
                    {isCalling ? 'Tor baat sunat han...' : 'Gothiyaye bar taiyaar!'}
                  </p>
                </div>

                {/* Voice Wave Animation */}
                <div className="flex items-center justify-center gap-1 h-32 mb-16">
                  {audioLevels.map((level, i) => (
                    <motion.div
                      key={i}
                      animate={{
                        height: isCalling ? level : 10,
                      }}
                      transition={{
                        type: "spring",
                        stiffness: 300,
                        damping: 20
                      }}
                      style={{ backgroundColor: primaryColor }}
                      className="w-2 rounded-full"
                    />
                  ))}
                </div>

                <div className="flex gap-8">
                  {!isCalling ? (
                    <button
                      onClick={startCall}
                      style={{ backgroundColor: primaryColor }}
                      className="w-16 h-16 rounded-full flex items-center justify-center shadow-xl hover:scale-110 transition-transform"
                    >
                      <Phone size={28} />
                    </button>
                  ) : (
                    <button
                      onClick={stopCall}
                      className="w-16 h-16 bg-red-500 rounded-full flex items-center justify-center shadow-xl hover:scale-110 transition-transform"
                    >
                      <PhoneOff size={28} />
                    </button>
                  )}
                </div>
                
                <p className="mt-8 text-white/40 text-sm text-center max-w-xs">
                  {isCalling ? "Gothiyawa, Sangwari sunat he... (Talk, Sangwari is listening...)" : "Jai Johar bol ke gothiyana suru kara."}
                </p>

                {(voiceTranscription || voiceResponse) && (
                  <motion.div 
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="mt-8 p-4 bg-white/10 rounded-2xl w-full max-w-sm backdrop-blur-sm border border-white/5"
                  >
                    {voiceResponse && (
                      <div className="pt-3">
                        <p className="text-[10px] uppercase tracking-widest font-bold mb-1" style={{ color: primaryColor }}>Sangwari</p>
                        <p className="text-white text-base leading-relaxed">{voiceResponse}</p>
                      </div>
                    )}
                  </motion.div>
                )}
              </motion.div>
            )}

            {activeTab === 'settings' && (
              <motion.div
                key="settings"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                className="h-full overflow-y-auto p-6"
              >
                <div className="max-w-md mx-auto space-y-8">
                  <section>
                    <h3 className="text-sm font-bold uppercase tracking-widest mb-4" style={{ color: primaryColor }}>Profile</h3>
                    <div className="bg-white p-4 rounded-2xl border border-sangwari-earth/5 shadow-sm space-y-4">
                      <div>
                        <label className="text-xs font-bold text-sangwari-earth/40 block mb-1">Your Name</label>
                        <input
                          type="text"
                          value={state.settings.userName}
                          onChange={(e) => setState(prev => ({
                            ...prev,
                            settings: { ...prev.settings, userName: e.target.value }
                          }))}
                          className="w-full bg-sangwari-cream border-none rounded-xl text-sm p-3 focus:ring-2"
                          style={{ '--tw-ring-color': primaryColor } as React.CSSProperties}
                        />
                      </div>
                    </div>
                  </section>

                  <section>
                    <h3 className="text-sm font-bold uppercase tracking-widest mb-4" style={{ color: primaryColor }}>Appearance</h3>
                    <div className="bg-white p-4 rounded-2xl border border-sangwari-earth/5 shadow-sm space-y-6">
                      <div>
                        <label className="text-xs font-bold text-sangwari-earth/40 block mb-3">Primary Color</label>
                        <div className="flex gap-4">
                          {['#FF9800', '#0D9488', '#4B3F35', '#E91E63'].map(color => (
                            <button
                              key={color}
                              onClick={() => setState(prev => ({
                                ...prev,
                                settings: { ...prev.settings, primaryColor: color }
                              }))}
                              className={cn(
                                "w-10 h-10 rounded-full border-4 transition-all",
                                state.settings.primaryColor === color ? "border-white shadow-lg scale-110" : "border-transparent"
                              )}
                              style={{ backgroundColor: color }}
                            />
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-bold text-sangwari-earth/40 block mb-3">Font Size</label>
                        <div className="flex bg-sangwari-cream p-1 rounded-xl">
                          {(['small', 'medium', 'large'] as const).map(size => (
                            <button
                              key={size}
                              onClick={() => setState(prev => ({
                                ...prev,
                                settings: { ...prev.settings, fontSize: size }
                              }))}
                              className={cn(
                                "flex-1 py-2 text-xs font-bold rounded-lg transition-all capitalize",
                                state.settings.fontSize === size ? "bg-white shadow-sm" : "text-sangwari-earth/40"
                              )}
                              style={state.settings.fontSize === size ? { color: primaryColor } : {}}
                            >
                              {size}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </section>

                  <section>
                    <h3 className="text-sm font-bold uppercase tracking-widest mb-4" style={{ color: primaryColor }}>Danger Zone</h3>
                    <button
                      onClick={() => {
                        if (confirm('Are you sure you want to clear all data?')) {
                          localStorage.removeItem(STORAGE_KEY);
                          window.location.reload();
                        }
                      }}
                      className="w-full p-4 bg-red-50 text-red-500 rounded-2xl font-bold text-sm border border-red-100 hover:bg-red-100 transition-colors"
                    >
                      Reset App Data
                    </button>
                  </section>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Bottom Navigation (Mobile) */}
        <nav className="h-16 bg-white border-t border-sangwari-earth/5 flex items-center justify-around px-4 lg:hidden">
          <button 
            onClick={() => setActiveTab('chat')}
            className={cn("flex flex-col items-center gap-1", activeTab === 'chat' ? "" : "text-sangwari-earth/40")}
            style={activeTab === 'chat' ? { color: primaryColor } : {}}
          >
            <MessageSquare size={20} />
            <span className="text-[10px] font-bold uppercase">Chat</span>
          </button>
          <button 
            onClick={() => setActiveTab('voice')}
            className={cn("flex flex-col items-center gap-1", activeTab === 'voice' ? "" : "text-sangwari-earth/40")}
            style={activeTab === 'voice' ? { color: primaryColor } : {}}
          >
            <Mic size={20} />
            <span className="text-[10px] font-bold uppercase">Voice</span>
          </button>
          <button 
            onClick={() => setIsSidebarOpen(true)}
            className="flex flex-col items-center gap-1 text-sangwari-earth/40"
          >
            <History size={20} />
            <span className="text-[10px] font-bold uppercase">History</span>
          </button>
          <button 
            onClick={() => setActiveTab('settings')}
            className={cn("flex flex-col items-center gap-1", activeTab === 'settings' ? "" : "text-sangwari-earth/40")}
            style={activeTab === 'settings' ? { color: primaryColor } : {}}
          >
            <SettingsIcon size={20} />
            <span className="text-[10px] font-bold uppercase">Settings</span>
          </button>
        </nav>
      </main>
    </div>
  );
}

function Onboarding({ onComplete }: { onComplete: (name: string) => void }) {
  const [name, setName] = useState('');

  return (
    <div className="min-h-screen bg-sangwari-cream flex flex-col items-center justify-center p-6">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md bg-white p-8 rounded-[2rem] shadow-2xl border border-sangwari-earth/5 text-center"
      >
        <div className="w-20 h-20 bg-sangwari-orange rounded-3xl flex items-center justify-center mx-auto mb-8 rotate-12 shadow-lg">
          <User size={40} className="text-white -rotate-12" />
        </div>
        <h1 className="text-4xl font-display font-bold text-sangwari-earth mb-2">Sangwari</h1>
        <p className="text-sangwari-earth/60 mb-12">Jai Johar! Tor nawa Sangwari taiyaar he gothiyaye bar.</p>
        
        <div className="space-y-6">
          <div className="text-left">
            <label className="text-xs font-bold uppercase tracking-widest text-sangwari-teal mb-2 block px-2">Tor Naam (Tell me your name, Mitan)</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Eha apna naam likha..."
              className="w-full p-4 bg-sangwari-cream border-none rounded-2xl text-lg focus:ring-2 focus:ring-sangwari-orange transition-all"
            />
          </div>
          
          <button
            onClick={() => name.trim() && onComplete(name)}
            disabled={!name.trim()}
            className="w-full py-4 bg-sangwari-orange text-white rounded-2xl font-bold text-lg shadow-xl disabled:opacity-50 hover:scale-[1.02] active:scale-[0.98] transition-all"
          >
            Sath ma aage badha!
          </button>
        </div>
      </motion.div>
    </div>
  );
}
