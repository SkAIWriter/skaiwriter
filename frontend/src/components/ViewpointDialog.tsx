import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { api } from '../api/client';
import { Button, Dialog, ErrorNote, TextField } from './ui';

/** Ask one character a question from what they know at one time and place (spec §6.3). */
export function ViewpointDialog({ pid, onClose, onOpenFile }: { pid: string; onClose: () => void; onOpenFile: (path: string) => void }) {
  const qc = useQueryClient();
  const characters = useQuery({ queryKey: ['characters', pid], queryFn: () => api.characters(pid) });
  const [character, setCharacter] = useState('');
  const [time, setTime] = useState('');
  const [place, setPlace] = useState('');
  const [question, setQuestion] = useState('');
  const ask = useMutation({
    mutationFn: () => api.viewpoint(pid, { character, time, place, question }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tree', pid] }),
  });
  const ready = character.trim() && time.trim() && question.trim();

  return (
    <Dialog
      title="Ask a character"
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" disabled={!ready || ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? 'Asking…' : 'Ask'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">
        The simulator sees only what this character can know at that moment: real-world truth up to today, the story as they
        have lived it, and their private state. Everything else is withheld.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">Character</span>
          <input
            list="viewpoint-characters"
            value={character}
            onChange={(e) => setCharacter(e.target.value)}
            className="h-9 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent"
          />
          <datalist id="viewpoint-characters">
            {characters.data?.map((c) => <option key={c} value={c} />)}
          </datalist>
          {characters.data && characters.data.length > 0 && !character && (
            <span className="mt-1 flex flex-wrap gap-1">
              {characters.data.slice(0, 8).map((c) => (
                <button key={c} type="button" className="rounded bg-sunken px-1.5 py-0.5 text-[11px] text-muted hover:text-ink" onClick={() => setCharacter(c)}>
                  {c}
                </button>
              ))}
            </span>
          )}
        </label>
        <TextField label="Time" value={time} onChange={setTime} placeholder="2047-05-03 14:00" />
        <TextField label="Place" value={place} onChange={setPlace} placeholder="Paris, a café" />
      </div>
      <textarea
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        rows={3}
        placeholder="How does Jane react when Michael sits down at her table?"
        className="mt-3 w-full rounded-md border border-line bg-bg p-3 text-sm outline-none focus:border-accent"
      />
      <ErrorNote error={characters.error ?? ask.error} />
      {ask.data && (
        <div className="mt-4 space-y-2 rounded-md border border-line bg-sunken p-3 text-sm">
          <div className="prose-chat font-serif text-[15px]">
            <Markdown>{ask.data.answer}</Markdown>
          </div>
          {ask.data.gaps.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-muted">
              {ask.data.gaps.map((g) => <li key={g}>{g}</li>)}
            </ul>
          )}
          <p className="text-xs text-muted">
            Saw {ask.data.known.events} events, {ask.data.known.personal} private facts. Withheld {ask.data.withheld.events} events,{' '}
            {ask.data.withheld.otherCharacterFiles} other characters' files, {ask.data.withheld.workFiles} files about the work itself.{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => onOpenFile(ask.data.path)}>
              Open the full snapshot
            </button>
          </p>
        </div>
      )}
    </Dialog>
  );
}
