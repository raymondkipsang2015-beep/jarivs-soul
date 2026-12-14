import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ImagePlus,
  Trash2,
  Volume2,
  ExternalLink,
  X,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  Clock,
  XCircle,
  GitBranch,
} from 'lucide-react';
import { ChatMessage, PresenceState } from '../types/jarvis';

interface ChatPanelProps {
  messages: ChatMessage[];
  presenceState: PresenceState;
  liveTranscriptUser: string;
  liveTranscriptAssistant: string;
  visionActive: boolean;
  onCaptureVisionFrame: () => { base64: string; mimeType: string; preview: string } | null;
  onSendMessage: (
    text: string,
    attachment?: { base64: string; mimeType: string; preview: string } | null,
  ) => Promise<void>;
  onSpeakText: (text: string) => Promise<void>;
  onClearHistory: () => void;
  onInspectPipelineRun?: (runId?: string) => void;
  soulName: string;
}

const STARTER_PROMPTS = [
  'Walk forward, wave at me, and then take a seat.',
  'Forge a compound interest calculator tool and run a 10-year projection.',
  'Start a 5-minute focus sprint timer.',
  'Run a full system diagnostic check.',
];

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  presenceState,
  liveTranscriptUser,
  liveTranscriptAssistant,
  visionActive,
  onCaptureVisionFrame,
  onSendMessage,
  onSpeakText,
  onClearHistory,
  onInspectPipelineRun,
  soulName,
}) => {
  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState<{
    base64: string;
    mimeType: string;
    preview: string;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [expandedMsgSteps, setExpandedMsgSteps] = useState<Record<string, boolean>>({});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const toggleMsgSteps = (msgId: string) => {
    setExpandedMsgSteps((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveTranscriptUser, liveTranscriptAssistant, presenceState]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && !attachment) || sending) return;

    let finalAttachment = attachment;
    if (!finalAttachment && visionActive) {
      finalAttachment = onCaptureVisionFrame();
    }

    setSending(true);
    setInput('');
    setAttachment(null);
    setAttachError(null);
    try {
      await onSendMessage(trimmed || 'Inspect the current visual frame.', finalAttachment);
    } finally {
      setSending(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachError(null);
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_IMAGE_BYTES) {
      setAttachError('Image attachment exceeds the 10 MB limit.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      if (commaIdx > 0) {
        const base64 = result.slice(commaIdx + 1);
        setAttachment({
          base64,
          mimeType: file.type || 'image/png',
          preview: result,
        });
      }
    };
    reader.onerror = () => {
      setAttachError('Failed to read the selected image file.');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="flex flex-col h-full bg-[#0E131D] border border-white/10 rounded-xl overflow-hidden">
      {/* Panel Header */}
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-white">Dialogue Stream</h2>
          <p className="text-xs text-slate-400">
            Grounded search, tool execution, and live voice transcripts
          </p>
        </div>
        {messages.length > 0 && (
          <button
            onClick={onClearHistory}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-rose-300 border border-white/10 hover:border-rose-500/30 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Message List */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {messages.length === 0 && !liveTranscriptUser && !liveTranscriptAssistant ? (
          <div className="h-full flex flex-col justify-center max-w-md mx-auto py-8 space-y-5">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-white">
                {soulName} is standing by.
              </h3>
              <p className="text-sm text-slate-400 leading-relaxed">
                Speak directly using Live Voice, share your screen or camera, or type a command below. Memories and tasks update automatically.
              </p>
            </div>
            <div className="space-y-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  disabled={sending || presenceState === 'thinking'}
                  onClick={() => {
                    if (sending || presenceState === 'thinking') return;
                    void onSendMessage(prompt, null);
                  }}
                  className="w-full text-left px-3.5 py-2.5 text-xs text-slate-300 hover:text-white bg-[#141B28] hover:bg-[#192233] disabled:opacity-45 disabled:pointer-events-none border border-white/10 rounded-lg transition-colors cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-1.5`}
                >
                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    <span className="font-medium text-slate-300">
                      {isUser ? 'You' : soulName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {new Date(msg.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  <div
                    className={`max-w-[88%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      isUser
                        ? 'bg-amber-500/15 border border-amber-500/30 text-slate-100'
                        : 'bg-[#141B28] border border-white/10 text-slate-200'
                    }`}
                  >
                    {msg.imagePreview && (
                      <img
                        src={msg.imagePreview}
                        alt="Visual input"
                        referrerPolicy="no-referrer"
                        className="mb-2.5 max-h-44 rounded-lg border border-white/10 object-contain"
                      />
                    )}
                    <div>{msg.content}</div>

                    {msg.steps && msg.steps.length > 0 ? (
                      <div className="mt-2.5 pt-2.5 border-t border-white/10 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => toggleMsgSteps(msg.id)}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                          >
                            {expandedMsgSteps[msg.id] ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                            <span className="tabular-nums">
                              {expandedMsgSteps[msg.id] ? 'Hide' : 'View'} Execution Steps (
                              {msg.steps.length})
                            </span>
                          </button>

                          {msg.pipelineRunId && onInspectPipelineRun && (
                            <button
                              type="button"
                              onClick={() => onInspectPipelineRun(msg.pipelineRunId)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
                            >
                              <GitBranch className="w-3 h-3" />
                              <span>Inspect 12-Stage Pipeline</span>
                            </button>
                          )}
                        </div>

                        {expandedMsgSteps[msg.id] && (
                          <div className="bg-[#090C12] border border-white/10 rounded-lg divide-y divide-white/10">
                            {msg.steps.map((step) => (
                              <div key={step.step} className="p-2.5 space-y-1.5 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {step.status === 'completed' ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                    ) : step.status === 'awaiting_approval' ? (
                                      <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                    ) : (
                                      <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                                    )}
                                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                                      {String(step.step).padStart(2, '0')}.
                                    </span>
                                    <span className="font-medium text-slate-100 truncate">
                                      {step.title}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2 text-[11px] text-slate-400 tabular-nums shrink-0">
                                    <span>
                                      {step.status === 'awaiting_approval'
                                        ? 'Awaiting Approval'
                                        : step.status === 'error'
                                          ? 'Error'
                                          : 'Completed'}
                                    </span>
                                    {typeof step.durationMs === 'number' && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="font-mono">{step.durationMs}ms</span>
                                      </>
                                    )}
                                  </div>
                                </div>

                                {step.detail && (
                                  <p className="text-[11px] text-slate-300 leading-relaxed pl-5">
                                    {step.detail}
                                  </p>
                                )}

                                {step.input && Object.keys(step.input).length > 0 && (
                                  <pre className="ml-5 p-2 bg-[#10151F] border border-white/10 rounded text-[10px] font-mono text-slate-400 overflow-x-auto max-h-24">
                                    Input: {JSON.stringify(step.input, null, 2)}
                                  </pre>
                                )}

                                {step.output !== undefined && (
                                  <pre className="ml-5 p-2 bg-[#10151F] border border-white/10 rounded text-[10px] font-mono text-emerald-300/90 overflow-x-auto max-h-28">
                                    Output: {JSON.stringify(step.output, null, 2)}
                                  </pre>
                                )}

                                {step.pipelineRunId && onInspectPipelineRun && (
                                  <div className="pl-5 pt-0.5">
                                    <button
                                      type="button"
                                      onClick={() => onInspectPipelineRun(step.pipelineRunId)}
                                      className="text-[11px] text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
                                    >
                                      Open All 12 Stages in Skill Forge
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      msg.toolSummary && (
                        <div className="mt-2.5 pt-2 border-t border-white/10 text-xs font-mono text-emerald-400">
                          {msg.toolSummary}
                        </div>
                      )
                    )}

                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-white/10 space-y-1">
                        <div className="text-[11px] text-slate-400">Sources</div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {msg.sources.slice(0, 4).map((src, idx) => (
                            <a
                              key={`${src.uri}-${idx}`}
                              href={src.uri}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 underline-offset-2 hover:underline"
                            >
                              <span className="truncate max-w-[180px]">{src.title}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {!isUser && (
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        onClick={() => void onSpeakText(msg.content)}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>Read aloud</span>
                      </button>
                      {msg.providerMeta && (
                        <span className="text-[11px] font-mono text-slate-500">
                          {msg.providerMeta.label} · {msg.providerMeta.model} · {msg.providerMeta.latencyMs}ms
                          {msg.providerMeta.fallbackFrom.length > 0 && (
                            <span className="text-amber-400/90 ml-1.5">
                              (fallback from {msg.providerMeta.fallbackFrom.map((f) => f.provider).join(' → ')})
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {liveTranscriptUser && (
              <div className="flex flex-col items-end gap-1">
                <span className="text-[11px] text-sky-400">You (Live)</span>
                <div className="max-w-[88%] rounded-xl px-4 py-2.5 text-sm bg-sky-500/10 border border-sky-500/25 text-slate-200">
                  {liveTranscriptUser}
                </div>
              </div>
            )}

            {liveTranscriptAssistant && (
              <div className="flex flex-col items-start gap-1">
                <span className="text-[11px] text-amber-400">{soulName} (Live)</span>
                <div className="max-w-[88%] rounded-xl px-4 py-2.5 text-sm bg-[#141B28] border border-amber-500/25 text-slate-200">
                  {liveTranscriptAssistant}
                </div>
              </div>
            )}

            {presenceState === 'thinking' && (
              <div className="text-xs text-amber-400 font-mono">
                Reasoning and evaluating tools...
              </div>
            )}
          </>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="p-3.5 border-t border-white/10 bg-[#0B0F17] shrink-0 space-y-2.5"
      >
        {attachError && (
          <div className="flex items-center justify-between px-3 py-1.5 bg-rose-500/15 border border-rose-500/35 rounded-lg text-xs text-rose-200">
            <span>{attachError}</span>
            <button
              type="button"
              onClick={() => setAttachError(null)}
              className="text-rose-300 hover:text-white ml-2 cursor-pointer"
              aria-label="Dismiss attachment error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {attachment && (
          <div className="flex items-center justify-between px-3 py-2 bg-[#141B28] border border-white/10 rounded-lg">
            <div className="flex items-center gap-2.5">
              <img
                src={attachment.preview}
                alt="Attachment preview"
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded object-cover border border-white/10"
              />
              <span className="text-xs text-slate-300">Visual frame attached</span>
            </div>
            <button
              type="button"
              onClick={() => setAttachment(null)}
              className="text-slate-400 hover:text-white p-1 cursor-pointer"
              aria-label="Remove attachment"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach image for visual inspection"
            className="p-2.5 text-slate-400 hover:text-white bg-[#141B28] border border-white/10 rounded-lg transition-colors shrink-0 cursor-pointer"
            aria-label="Attach image"
          >
            <ImagePlus className="w-4 h-4" />
          </button>

          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            rows={1}
            placeholder={
              visionActive
                ? 'Ask about what is on your screen or camera...'
                : `Message ${soulName}...`
            }
            className="flex-1 resize-none bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 max-h-28"
          />

          <button
            type="submit"
            disabled={sending || (!input.trim() && !attachment)}
            className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:pointer-events-none text-slate-950 font-medium text-xs rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Send</span>
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
};
