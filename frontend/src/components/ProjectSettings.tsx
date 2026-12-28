import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import type { ProjectFields, ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { moveUnsaved } from '../lib/drafts';
import { AudioOutputPicker } from './AudioOutputPicker';
import { FieldsForm } from './FieldsForm';
import { Button, Dialog, ErrorNote, TextField, usd } from './ui';

/** Everything about the project itself, in one place: its name, its fields, and its spending. */
export function ProjectSettings({ pid, project, onClose }: { pid: string; project: ProjectState; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const current = project.id.split('/').pop() ?? '';
  const [name, setName] = useState(current);
  const [fields, setFields] = useState<ProjectFields>(project.meta.fields);
  const workingTitle = fields.workingTitle?.trim() ?? '';
  // Offered ticked when the title went with the old name, so the two don't drift apart unnoticed.
  const [alsoTitle, setAlsoTitle] = useState(!workingTitle || workingTitle === current);
  const [alertUsd, setAlert] = useState(String(project.meta.budget.alertUsd));
  const [capUsd, setCap] = useState(String(project.meta.budget.capUsd));
  const [narration, setNarration] = useState(project.meta.narration);
  const alertN = Number(alertUsd);
  const capN = Number(capUsd);
  const renamed = name.trim() !== '' && name.trim() !== current;
  const titleWouldChange = renamed && name.trim() !== workingTitle;
  const valid = Number.isFinite(alertN) && Number.isFinite(capN) && alertN >= 0 && capN >= 0 && name.trim() !== '';

  const save = useMutation({
    mutationFn: async () => {
      await api.saveFields(pid, fields, { alertUsd: alertN, capUsd: capN }, narration);
      // Last, because the project's address changes with its name.
      return renamed ? api.rename(pid, name, alsoTitle && titleWouldChange) : null;
    },
    onSuccess: async (res) => {
      if (res) moveUnsaved(pid, res.pid);
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      await qc.invalidateQueries({ queryKey: ['project', res?.pid ?? pid] });
      onClose();
      if (res) navigate(`/p/${res.pid}`, { replace: true });
    },
  });

  return (
    <Dialog
      title="Project settings"
      wide
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      }
    >
      <button type="button" onClick={onClose} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft size={15} /> Back
      </button>

      <h3 className="mb-2 text-sm font-semibold">Name</h3>
      <TextField label="Project name" value={name} onChange={setName} hint="The project’s folder, and its name in the project list. Versions, history and costs stay as they are." />
      {titleWouldChange && (
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={alsoTitle} onChange={(e) => setAlsoTitle(e.target.checked)} />
          {workingTitle ? `Also change the working title (now “${workingTitle}”)` : 'Also use it as the working title'}
        </label>
      )}

      <h3 className="mb-2 mt-6 text-sm font-semibold">Required fields</h3>
      <p className="mb-3 text-xs text-muted">The Producer can brainstorm and build sauce without these, but writes no prose until all are filled.</p>
      <FieldsForm fields={fields} onChange={setFields} extra={project.meta.extraRequiredFields} missing={project.missingFields.map((f) => f.key)} />

      <h3 className="mb-2 mt-6 text-sm font-semibold">Spending</h3>
      <p className="mb-3 text-xs text-muted">Spent so far: {usd(project.cost.totalUsd)}. At the cap, every model call stops until you raise it.</p>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Alert at (USD)" value={alertUsd} onChange={setAlert} />
        <TextField label="Hard cap (USD)" value={capUsd} onChange={setCap} />
      </div>

      <h3 className="mb-2 mt-6 text-sm font-semibold">Reading aloud</h3>
      <p className="mb-3 text-xs text-muted">
        How the voice reads this project. Changing the style makes new audio for everything. For names and words, tell the Producer how to say them.
      </p>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted">Reading style</span>
        <textarea
          value={narration.style}
          onChange={(e) => setNarration({ ...narration, style: e.target.value })}
          rows={3}
          maxLength={4000}
          className="w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent"
        />
      </label>
      <p className="mb-3 mt-1 text-xs text-muted">In your own words. ElevenLabs voices can’t follow it.</p>
      <TextField
        label="Say before a chapter’s heading"
        value={narration.chapterWord}
        onChange={(chapterWord) => setNarration({ ...narration, chapterWord })}
        hint="“Chapter” reads the heading “One” as “Chapter One”, in files whose name starts with that word. Leave it empty to read headings as they are."
      />

      <h3 className="mb-2 mt-6 text-sm font-semibold">Sound</h3>
      <p className="mb-3 text-xs text-muted">For read-aloud, and Listen & edit. Kept in this browser as soon as you choose, for all your projects.</p>
      <AudioOutputPicker />
      <div className="mt-3">
        <ErrorNote error={save.error} />
      </div>
    </Dialog>
  );
}
