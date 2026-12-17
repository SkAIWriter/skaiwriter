/**
 * Key SkAIWriter terms, in the order a newcomer meets them. Shown at the bottom of Help, and in the
 * README under the same heading, word for word (the About test checks).
 */
export const KEY_TERMS: { word: string; meaning: string }[] = [
  { word: 'Producer', meaning: 'Your main contact, in the chat on the right. It talks things through with you, turns what you ask for into intents, and runs the team of agents.' },
  { word: 'Intent', meaning: 'One change you want, captured from a chat message, an edit you make, a file you upload or a note you speak. Intents wait for a merge; you can drop any of them first.' },
  { word: 'Merge', meaning: 'Merge your changes is where the team turns the waiting intents into the next version: it plans, updates the sauce, writes, reviews its own work, and shows you the result to approve or send back.' },
  { word: 'Version', meaning: 'One approved state of the whole work (v0001, v0002…). Every version is kept, with a record of what went into it and what it cost.' },
  { word: 'Draft', meaning: 'The text of the work itself, chapter by chapter. What you read and edit is the latest version’s draft.' },
  { word: 'Sauce', meaning: 'The facts and plan behind the work, kept apart from the prose: characters, places, timeline, style and the like. The agents write from it and check the draft against it.' },
  {
    word: 'Agents',
    meaning:
      'The AI team. Drafters write, the composer combines several drafts into one, Continuity keeps the sauce and story straight, critics check voice and audience, the fact-checker checks real-world claims, the designer lays out PDFs, and the Maverick offers bold ideas. Agents, on the left, shows each one’s model and lets you coach it.',
  },
  { word: 'Ask a character', meaning: 'Interview a character from their own point of view: they know only what they would know at that point in the story.' },
  { word: 'Publish', meaning: 'What you make from a version to put out in the world: a print-ready PDF, a cover, an ebook, audio, and the authorship report, which says which words came from you and which from AI. Download everything downloads it all in one zip file.' },
  { word: 'Spend cap', meaning: 'The most a project may spend on AI. At the cap every model call stops until you raise it. It is under the gear icon.' },
  { word: 'Snapshot', meaning: 'A copy of the whole project, kept on this computer, that you can go back to. Under the save icon.' },
  { word: 'Clone', meaning: 'A separate copy of the project, to try another direction without touching the original. Under the save icon.' },
  {
    word: 'Git and GitHub',
    meaning:
      'GitHub is a website that keeps copies of files; git is the tool it uses to record each saved state. Save to GitHub backs a project up and lets you work on it from another computer; Get the latest brings in a save made on another computer.',
  },
];
