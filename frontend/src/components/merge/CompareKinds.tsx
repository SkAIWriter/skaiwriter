import { useState } from 'react';
import { Info } from 'lucide-react';
import { MERGE_KINDS, type MergeKind } from '@skai/shared';
import { Button, Dialog } from '../ui';

/** Whether a kind of merge does a thing, with a few words where yes or no is not enough; or only words. */
type Cell = { mark?: 'yes' | 'no' | 'partly'; text?: string };
type Row = { what: string } & Record<MergeKind, Cell>;

const yes = (text?: string): Cell => ({ mark: 'yes', text });
const no = (text?: string): Cell => ({ mark: 'no', text });
const partly = (text: string): Cell => ({ mark: 'partly', text });
const says = (text: string): Cell => ({ text });

const COLUMNS: Record<MergeKind, string> = { full: 'Full', squash: 'Squash', 'as-is': 'As is' };

/** What each kind does, from the stages it runs (STAGES and SQUASH_STAGES in the backend's merge.ts): keep them in step. */
const GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: 'What goes in',
    rows: [
      { what: 'Your chapter edits', full: yes('agents may then adjust them'), squash: yes('then proofread'), 'as-is': yes('exactly as typed') },
      { what: 'Your sauce edits', full: yes(), squash: no('wait for a full merge'), 'as-is': yes('exactly as typed') },
      { what: 'Chat requests about wording', full: yes(), squash: yes(), 'as-is': no('wait') },
      { what: 'Chat requests that change the story', full: yes(), squash: no('wait for a full merge'), 'as-is': no('wait') },
      { what: 'Uploaded text', full: yes(), squash: partly('only if it just changes wording'), 'as-is': no('waits') },
    ],
  },
  {
    title: 'Writing',
    rows: [
      { what: 'Writes new or rewritten chapters', full: yes('several drafts, combined'), squash: no(), 'as-is': no() },
      { what: 'Plans new pictures', full: yes(), squash: no(), 'as-is': no() },
    ],
  },
  {
    title: 'Checks',
    rows: [
      { what: 'Spelling, typos and punctuation', full: partly('no dedicated check'), squash: yes(), 'as-is': no() },
      { what: 'Grammar', full: partly('no dedicated check'), squash: yes(), 'as-is': no() },
      { what: 'Consistent style, such as quotation marks', full: partly('no dedicated check'), squash: yes(), 'as-is': no() },
      { what: 'Continuity and timeline', full: yes(), squash: no(), 'as-is': no() },
      { what: 'Sounds like you (Voice)', full: yes(), squash: no(), 'as-is': no() },
      { what: 'Suits your readers (Audience)', full: yes(), squash: no(), 'as-is': no() },
      { what: 'Real-world facts, on the web', full: yes(), squash: no(), 'as-is': no() },
      { what: 'Which chapters are checked', full: says('Mainly the changed ones'), squash: says('The whole book, or only the changed ones'), 'as-is': says('None') },
    ],
  },
  {
    title: 'Sauce',
    rows: [{ what: 'Updated to match the story', full: yes(), squash: no('style rules only'), 'as-is': no() }],
  },
  {
    title: 'Running it',
    rows: [
      { what: 'Can run several rounds of fixes', full: yes(), squash: no('one pass'), 'as-is': no() },
      { what: 'Suggests further changes', full: yes('the Producer and every checker'), squash: partly('only what the Proofreader noticed'), 'as-is': no() },
      { what: 'You review before it saves', full: yes('unless you turn that off'), squash: yes('always'), 'as-is': no('saves at once') },
      { what: 'Cost', full: says('Highest'), squash: says('Lower'), 'as-is': says('Free') },
    ],
  },
];

const MARKS = {
  yes: { sign: '✓', name: 'Yes', tone: 'text-ok' },
  no: { sign: '✕', name: 'No', tone: 'text-muted' },
  partly: { sign: '–', name: 'Partly', tone: 'text-warn' },
} as const;

/** An ⓘ that opens a table of what each kind of merge does. A click, not a hover: it is too much for a tip, and is read at leisure. */
export function CompareKinds() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Compare the kinds of merge" title="Compare the kinds of merge" onClick={() => setOpen(true)} className="inline-flex rounded-full align-middle text-muted hover:text-ink">
        <Info size={14} />
      </button>
      {open && (
        <Dialog title="What each kind of merge does" size="huge" onClose={() => setOpen(false)} footer={<Button variant="primary" onClick={() => setOpen(false)}>Close</Button>}>
          <table className="w-full table-fixed text-left text-sm font-normal">
            <thead>
              <tr>
                <td className="w-[31%]" />
                {MERGE_KINDS.map((k) => (
                  <th key={k} scope="col" className="pb-1 pr-3 font-semibold">
                    {COLUMNS[k]}
                  </th>
                ))}
              </tr>
            </thead>
            {GROUPS.map((g) => (
              <tbody key={g.title}>
                <tr>
                  <th scope="rowgroup" colSpan={MERGE_KINDS.length + 1} className="pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted">
                    {g.title}
                  </th>
                </tr>
                {g.rows.map((row) => (
                  <tr key={row.what} className="border-t border-line align-top">
                    <th scope="row" className="py-1 pr-3 font-normal">
                      {row.what}
                    </th>
                    {MERGE_KINDS.map((k) => (
                      <td key={k} className="py-1 pr-3">
                        <Mark cell={row[k]} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </Dialog>
      )}
    </>
  );
}

function Mark({ cell }: { cell: Cell }) {
  const mark = cell.mark && MARKS[cell.mark];
  return (
    <>
      {mark && (
        <span role="img" aria-label={mark.name} className={`mr-1.5 font-semibold ${mark.tone}`}>
          {mark.sign}
        </span>
      )}
      {cell.text}
    </>
  );
}
