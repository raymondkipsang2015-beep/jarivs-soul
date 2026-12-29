import React, { useEffect, useState } from 'react';
import { Plus, Search, Trash2, Volume2, Check } from 'lucide-react';
import { OrbSettingsSection } from './OrbSettingsSection';
import {
  ARCHETYPE_PRESETS,
  AutonomyLevel,
  MemoryCategory,
  MemoryEntry,
  OrbSettings,
  OrbStateSnapshot,
  SoulArchetype,
  SoulConfig,
  VoiceName,
} from '../types/jarvis';

interface SoulMemoryPanelProps {
  soul: SoulConfig;
  memories: MemoryEntry[];
  orbState: OrbStateSnapshot;
  orbSettings: OrbSettings;
  isElectron: boolean;
  onSaveSoul: (next: SoulConfig) => Promise<void>;
  onAddMemory: (fact: string, category: MemoryCategory) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onPreviewVoice: (voice: VoiceName) => Promise<void>;
  onUpdateOrbSettings: (patch: Partial<OrbSettings>) => Promise<void>;
  onResetOrbPosition: () => Promise<void>;
  onAckOrbError: () => Promise<void>;
}

const VOICES: Array<{ id: VoiceName; gender: 'Female' | 'Male'; desc: string; isDefault?: boolean }> = [
  { id: 'Kore', gender: 'Female', desc: 'Clear, poised, articulate studio tone (Default)', isDefault: true },
  { id: 'Zephyr', gender: 'Female', desc: 'Bright, calm, balanced conversational tone' },
  { id: 'Aoede', gender: 'Female', desc: 'Warm, breezy, relaxed natural delivery' },
  { id: 'Despina', gender: 'Female', desc: 'Smooth, polished, executive register' },
  { id: 'Leda', gender: 'Female', desc: 'Vibrant, youthful, expressive tone' },
  { id: 'Charon', gender: 'Male', desc: 'Deep, steady informative tone (Optional)' },
  { id: 'Fenrir', gender: 'Male', desc: 'Direct, energetic analytical register (Optional)' },
  { id: 'Puck', gender: 'Male', desc: 'Upbeat, agile delivery (Optional)' },
];

const CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'preference', label: 'Preference' },
  { id: 'project', label: 'Project' },
  { id: 'context', label: 'Context' },
  { id: 'identity', label: 'Identity' },
  { id: 'other', label: 'Other' },
];

export const SoulMemoryPanel: React.FC<SoulMemoryPanelProps> = ({
  soul,
  memories,
  orbState,
  orbSettings,
  isElectron,
  onSaveSoul,
  onAddMemory,
  onDeleteMemory,
  onPreviewVoice,
  onUpdateOrbSettings,
  onResetOrbPosition,
  onAckOrbError,
}) => {
  const [draft, setDraft] = useState<SoulConfig>(soul);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setDraft(soul);
  }, [soul]);

  const [memSearch, setMemSearch] = useState('');
  const [memFilter, setMemFilter] = useState<'all' | MemoryCategory>('all');
  const [newFact, setNewFact] = useState('');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('preference');
  const [addingMemory, setAddingMemory] = useState(false);

  const handlePresetChange = (archetype: Exclude<SoulArchetype, 'custom'>) => {
    const preset = ARCHETYPE_PRESETS[archetype];
    setDraft({
      ...draft,
      archetype,
      voiceName: preset.voice,
      soulMarkdown: preset.markdown,
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSoul(draft);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFact.trim() || addingMemory) return;
    setAddingMemory(true);
    try {
      await onAddMemory(newFact.trim(), newCategory);
      setNewFact('');
    } finally {
      setAddingMemory(false);
    }
  };

  const filteredMemories = memories.filter((m) => {
    const matchesCat = memFilter === 'all' || m.category === memFilter;
    const matchesQuery =
      !memSearch.trim() || m.fact.toLowerCase().includes(memSearch.trim().toLowerCase());
    return matchesCat && matchesQuery;
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* SOUL.md Personality Architecture */}
      <section className="lg:col-span-7 bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">SOUL.md Personality Architecture</h2>
            <p className="text-xs text-slate-400">
              Governs voice, tone, reasoning posture, and autonomous tool behavior
            </p>
          </div>
          <button
            onClick={() => void handleSave()}
            disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {savedNotice ? <Check className="w-3.5 h-3.5" /> : null}
            <span>{saving ? 'Saving...' : savedNotice ? 'Saved' : 'Save Soul'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-slate-300">Companion Name</span>
            <input
              type="text"
              maxLength={64}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-full bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-sm text-white"
            />
          </label>

          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-slate-300">Autonomy Posture</span>
            <select
              value={draft.autonomyLevel}
              onChange={(e) =>
                setDraft({ ...draft, autonomyLevel: e.target.value as AutonomyLevel })
              }
              className="w-full bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="advisory">Advisory (Ask before saving)</option>
              <option value="collaborative">Collaborative (Auto-save facts & tasks)</option>
              <option value="autonomous">Autonomous (Proactive skill & queue updates)</option>
            </select>
          </label>
        </div>

        {/* Archetype Presets */}
        <div className="space-y-2">
          <span className="text-xs font-medium text-slate-300 block">Soul Archetype</span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(Object.keys(ARCHETYPE_PRESETS) as Array<Exclude<SoulArchetype, 'custom'>>).map(
              (key) => {
                const preset = ARCHETYPE_PRESETS[key];
                const active = draft.archetype === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handlePresetChange(key)}
                    className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                      active
                        ? 'bg-amber-500/15 border-amber-500/50 text-white'
                        : 'bg-[#141B28] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="text-xs font-semibold">{preset.label}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                      {preset.summary}
                    </div>
                  </button>
                );
              },
            )}
          </div>
        </div>

        {/* Voice Synthesis Profile */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">
              Neural Voice Profile <span className="text-slate-500 font-normal">(Female Default)</span>
            </span>
            <button
              type="button"
              onClick={() => void onPreviewVoice(draft.voiceName)}
              className="inline-flex items-center gap-1.5 text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>Preview {draft.voiceName}</span>
            </button>
          </div>
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-slate-400">Female Voices</div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {VOICES.filter((v) => v.gender === 'Female').map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setDraft({ ...draft, voiceName: v.id })}
                  title={v.desc}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    draft.voiceName === v.id
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-[#141B28] text-slate-300 border-white/10 hover:border-white/25'
                  }`}
                >
                  {v.id}
                  {v.isDefault ? ' *' : ''}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-slate-500">Optional Male Voices</div>
            <div className="grid grid-cols-3 gap-2">
              {VOICES.filter((v) => v.gender === 'Male').map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setDraft({ ...draft, voiceName: v.id })}
                  title={v.desc}
                  className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    draft.voiceName === v.id
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-[#141B28] text-slate-400 border-white/10 hover:border-white/25'
                  }`}
                >
                  {v.id}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* SOUL.md Markdown Editor */}
        <label className="space-y-1.5 block">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">SOUL.md Constitution</span>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {draft.soulMarkdown.length} / 8000 chars
            </span>
          </div>
          <textarea
            rows={11}
            maxLength={8000}
            value={draft.soulMarkdown}
            onChange={(e) =>
              setDraft({ ...draft, archetype: 'custom', soulMarkdown: e.target.value })
            }
            className="w-full font-mono text-xs leading-relaxed bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg p-3.5 text-slate-200"
          />
        </label>
      </section>

      {/* MEMORY.md Persistent Vault */}
      <section className="lg:col-span-5 bg-[#0E131D] border border-white/10 rounded-xl p-6 flex flex-col space-y-4">
        <div className="border-b border-white/10 pb-4">
          <h2 className="text-lg font-semibold text-white">MEMORY.md Long-Term Vault</h2>
          <p className="text-xs text-slate-400">
            Facts retained across sessions ({memories.length} stored)
          </p>
        </div>

        {/* Add Memory Form */}
        <form onSubmit={(e) => void handleCreateMemory(e)} className="space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              maxLength={1000}
              value={newFact}
              onChange={(e) => setNewFact(e.target.value)}
              placeholder="Store a preference, constraint, or project fact..."
              className="flex-1 bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
              className="bg-[#141B28] border border-white/10 rounded-lg px-2.5 py-2 text-xs text-slate-200 focus:outline-none"
            >
              <option value="preference">Preference</option>
              <option value="project">Project</option>
              <option value="context">Context</option>
              <option value="identity">Identity</option>
              <option value="other">Other</option>
            </select>
            <button
              type="submit"
              disabled={!newFact.trim() || addingMemory}
              className="px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </form>

        {/* Search & Filter */}
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={memSearch}
              onChange={(e) => setMemSearch(e.target.value)}
              placeholder="Filter memories..."
              className="w-full bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg pl-8 pr-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </div>

          <div className="flex flex-wrap gap-1 p-1 bg-[#141B28] rounded-lg">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setMemFilter(cat.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  memFilter === cat.id
                    ? 'bg-[#222B3D] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Memory List */}
        <div className="flex-1 overflow-y-auto space-y-2.5 max-h-[430px] pr-1">
          {filteredMemories.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm text-slate-300">No memories recorded yet.</p>
              <p className="text-xs text-slate-500">
                Tell Jarvis-Soul your preferences in dialogue or add a fact above.
              </p>
            </div>
          ) : (
            filteredMemories.map((m) => (
              <div
                key={m.id}
                className="p-3.5 bg-[#141B28] border border-white/10 rounded-lg flex items-start justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <p className="text-xs text-slate-200 leading-relaxed break-words">{m.fact}</p>
                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    <span className="capitalize">{m.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>Added by {m.source === 'jarvis' ? soul.name : 'You'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {new Date(m.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() => void onDeleteMemory(m.id)}
                  className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
                  aria-label="Delete memory"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>
      </div>

      <OrbSettingsSection
        orbState={orbState}
        settings={orbSettings}
        isElectron={isElectron}
        onUpdateSettings={onUpdateOrbSettings}
        onResetPosition={onResetOrbPosition}
        onAckError={onAckOrbError}
      />
    </div>
  );
};
