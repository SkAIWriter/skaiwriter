import { REQUIRED_FIELD_KEYS, REQUIRED_FIELD_LABELS, type ProjectFields } from '@skai/shared';
import { TextField } from './ui';

const PLACEHOLDERS: Record<string, string> = {
  targetFormat: 'ex: novel, short essay, executive report, children’s book, etc.',
  workingTitle: 'May be left blank',
  audienceEducation: 'e.g. high school, general adult, specialist',
  audienceMaturity: 'e.g. children, young adult, adult',
  targetLength: 'e.g. 30,000 words, one page',
  genreAndSubject: 'e.g. near-future domestic drama',
  sophistication: 'e.g. plain, literary, technical',
};

/** What the form asks, where it says more than the field's name (which the agents and lists use). */
const FORM_LABELS: Partial<Record<string, string>> = {
  targetFormat: 'Describe the target format for your work',
};

/** The required project fields, target format first (spec §3). */
const ORDER = ['targetFormat', ...REQUIRED_FIELD_KEYS.filter((k) => k !== 'targetFormat')] as const;

export function FieldsForm({
  fields,
  onChange,
  extra = {},
  missing = [],
}: {
  fields: ProjectFields;
  onChange: (f: ProjectFields) => void;
  extra?: Record<string, string>;
  /** Keys still empty that block prose; they are marked, and the first one takes focus. */
  missing?: string[];
}) {
  const set = (key: string) => (v: string) => onChange({ ...fields, [key]: v });
  const focus = missing.find((k) => !fields[k]?.trim()) ?? ORDER[0];
  const hint = (key: string) => (missing.includes(key) && !fields[key]?.trim() ? 'Needed before any prose is written' : undefined);
  return (
    <div className="space-y-3">
      {ORDER.map((key) => (
        <TextField
          key={key}
          autoFocus={key === focus}
          label={FORM_LABELS[key] ?? REQUIRED_FIELD_LABELS[key]}
          hint={hint(key)}
          hintTone="warn"
          value={fields[key] ?? ''}
          placeholder={PLACEHOLDERS[key]}
          onChange={set(key)}
        />
      ))}
      {Object.entries(extra).map(([key, label]) => (
        <TextField key={key} label={label} value={fields[key] ?? ''} hint={hint(key)} hintTone="warn" onChange={set(key)} />
      ))}
    </div>
  );
}
