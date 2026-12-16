import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ProjectFields } from '@skai/shared';
import type { ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { FieldsForm } from './FieldsForm';
import { Button, Dialog, ErrorNote, TextField, usd } from './ui';

export function ProjectSettings({ pid, project, onClose }: { pid: string; project: ProjectState; onClose: () => void }) {
  const qc = useQueryClient();
  const [fields, setFields] = useState<ProjectFields>(project.meta.fields);
  const [alertUsd, setAlert] = useState(String(project.meta.budget.alertUsd));
  const [capUsd, setCap] = useState(String(project.meta.budget.capUsd));
  const alertN = Number(alertUsd);
  const capN = Number(capUsd);
  const valid = Number.isFinite(alertN) && Number.isFinite(capN) && alertN >= 0 && capN >= 0;

  const save = useMutation({
    mutationFn: () => api.saveFields(pid, fields, { alertUsd: alertN, capUsd: capN }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', pid] });
      onClose();
    },
  });

  return (
    <Dialog
      title="Project settings"
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <h3 className="mb-2 text-sm font-semibold">Required fields</h3>
      <p className="mb-3 text-xs text-muted">The Producer can brainstorm and build sauce without these, but writes no prose until all are filled.</p>
      <FieldsForm fields={fields} onChange={setFields} extra={project.meta.extraRequiredFields} missing={project.missingFields.map((f) => f.key)} />

      <h3 className="mb-2 mt-6 text-sm font-semibold">Spending</h3>
      <p className="mb-3 text-xs text-muted">Spent so far: {usd(project.cost.totalUsd)}. At the cap, every model call stops until you raise it.</p>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Alert at (USD)" value={alertUsd} onChange={setAlert} />
        <TextField label="Hard cap (USD)" value={capUsd} onChange={setCap} />
      </div>
      <div className="mt-3">
        <ErrorNote error={save.error} />
      </div>
    </Dialog>
  );
}
